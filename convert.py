#!/usr/bin/env python3
"""
MyAtmos Converter (v1.0)
Converts Dolby Digital Plus 5.1 Atmos (E-AC-3 JOC) or 5.1/7.1 movies/audio
into a portable `.myatmos` package (video + 4 synchronized stereo AAC stems = 8 channels 5.1.2).

Channel mapping (5.1.2):
  - stem_front.m4a      : FL (L), FR (R)
  - stem_center_lfe.m4a : C  (L), LFE (R)
  - stem_surround.m4a   : SL (L), SR (R)
  - stem_height.m4a     : TopL (L), TopR (R)
"""

import argparse
import json
import math
import os
import shutil
import struct
import subprocess
import sys
import tempfile
import wave
import xml.etree.ElementTree as ET
import zipfile
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent
TOOLS_DIR = BASE_DIR / "tools"
LIBRARY_DIR = BASE_DIR / "library"
CREATE_NO_WINDOW = 0x08000000 if os.name == "nt" else 0


def _resolve_ffmpeg_bin(tool: str) -> str:
    local = TOOLS_DIR / "ffmpeg" / f"{tool}.exe"
    if local.is_file():
        return str(local)
    sys_bin = shutil.which(tool)
    if sys_bin:
        return sys_bin
    if tool == "ffmpeg":
        try:
            import imageio_ffmpeg
            return imageio_ffmpeg.get_ffmpeg_exe()
        except Exception:
            pass
    return tool


def run(cmd: list[str], check: bool = True, env: dict | None = None) -> subprocess.CompletedProcess:
    if cmd and cmd[0] in ("ffmpeg", "ffprobe"):
        cmd = [_resolve_ffmpeg_bin(cmd[0]), *cmd[1:]]
    print(f"[cmd] {' '.join(str(c) for c in cmd)}")
    return subprocess.run(cmd, check=check, capture_output=True, text=True, env=env, creationflags=CREATE_NO_WINDOW)


def find_oadec_decoder() -> Path | None:
    """Locate built-in blast1see/oadec Rust decoder (TrueHD Atmos + E-AC-3 JOC)."""
    oadec_dir = TOOLS_DIR / "oadec"
    if oadec_dir.is_dir():
        for p in oadec_dir.rglob("oadec.exe"):
            if p.is_file():
                return p
    direct = TOOLS_DIR / "oadec.exe"
    if direct.is_file():
        return direct
    in_path = shutil.which("oadec.exe") or shutil.which("oadec")
    if in_path:
        return Path(in_path)
    return None


def find_cavern_decoder() -> Path | None:
    candidates = [
        TOOLS_DIR / "cavernize" / "CavernizeGUI.exe",
        TOOLS_DIR / "CavernizeGUI.exe",
        Path(shutil.which("CavernizeGUI.exe") or "") if shutil.which("CavernizeGUI.exe") else None,
    ]
    for c in candidates:
        if c and c.is_file():
            return c
    return None


def find_ebu_adm_renderer() -> tuple[Path | None, Path | None]:
    """Return (ear_render_exe, addons_py_dir) when the EBU ADM 3D add-on is installed and enabled."""
    try:
        import addons_manager
        if not addons_manager.is_addon_active("ebu_adm"):
            return None, None
        py_dir = addons_manager.get_addons_py_dir()
        for cand in (
            py_dir / "bin" / "ear-render.exe",
            py_dir / "Scripts" / "ear-render.exe",
        ):
            if cand.is_file():
                return cand, py_dir
        in_path = shutil.which("ear-render.exe") or shutil.which("ear-render")
        if in_path:
            return Path(in_path), py_dir
    except Exception:
        pass
    return None, None


_ADM_OBJ_COLORS = [
    "#ff9f43", "#feca57", "#ff6b6b", "#48dbfb", "#1dd1a1",
    "#f368e0", "#c586c0", "#54a0ff", "#00d2d3", "#ff9ff3", "#a29bfe",
]


def _parse_adm_time(ts: str) -> float:
    """Parse ADM timestamp 'HH:MM:SS.sssss' (or 'HH:MM:SS.sssssS48000') into seconds."""
    if not ts:
        return 0.0
    s = ts.split("S", 1)[0].strip()
    parts = s.split(":")
    try:
        if len(parts) == 3:
            return int(parts[0]) * 3600.0 + int(parts[1]) * 60.0 + float(parts[2])
        return float(s)
    except ValueError:
        return 0.0


def _read_bw64_axml(wav_path: Path) -> bytes | None:
    """Read the `axml` XML chunk from a standard RIFF or BW64/RF64 ADM WAV file."""
    try:
        with wav_path.open("rb") as f:
            hdr = f.read(12)
            if len(hdr) < 12 or hdr[:4] not in (b"RIFF", b"RF64", b"BW64"):
                return None
            file_size = wav_path.stat().st_size
            ds64_sizes: dict[bytes, int] = {}
            data_size_64 = 0
            pos = 12
            while pos + 8 <= file_size:
                f.seek(pos)
                ch_hdr = f.read(8)
                if len(ch_hdr) < 8:
                    break
                cid = ch_hdr[:4]
                csize = struct.unpack("<I", ch_hdr[4:8])[0]
                if cid == b"ds64" and csize >= 28:
                    ds_body = f.read(min(csize, 4096))
                    if len(ds_body) >= 28:
                        _, data_size_64, _, tbl_cnt = struct.unpack("<QQQI", ds_body[:28])
                        off = 28
                        for _ in range(tbl_cnt):
                            if off + 12 <= len(ds_body):
                                tid = ds_body[off:off + 4]
                                tsz = struct.unpack("<Q", ds_body[off + 4:off + 12])[0]
                                ds64_sizes[tid] = tsz
                                off += 12
                if csize == 0xFFFFFFFF:
                    if cid == b"data" and data_size_64 > 0:
                        csize = data_size_64
                    elif cid in ds64_sizes:
                        csize = ds64_sizes[cid]
                if cid == b"axml":
                    if 0 < csize <= 64 * 1024 * 1024:
                        return f.read(csize)
                    return None
                step = csize + (csize & 1)
                if step <= 0:
                    break
                pos += 8 + step
    except Exception:
        return None
    return None


def extract_adm_objects_timeline(adm_wav: Path, out_json: Path) -> Path | None:
    """
    Extract real 3D Atmos object trajectories (t, x, z, y) from an ADM BWF file's `axml` chunk
    into a compact JSON timeline for live visualization in AntSonic's 3D Sound Monitor.
    """
    axml_bytes = _read_bw64_axml(adm_wav)
    if not axml_bytes:
        return None
    try:
        root = ET.fromstring(axml_bytes.rstrip(b"\x00"))
    except Exception as e:
        print(f"[warn] Could not parse ADM axml: {e}")
        return None

    objects_out = []
    for elem in root.iter():
        tag = elem.tag.split("}", 1)[-1]
        if tag != "audioChannelFormat":
            continue
        type_lbl = elem.attrib.get("typeLabel", "")
        type_def = elem.attrib.get("typeDefinition", "").lower()
        if type_lbl != "0003" and "object" not in type_def:
            continue

        obj_id = elem.attrib.get("audioChannelFormatID", f"OBJ_{len(objects_out)+1}")
        obj_name = elem.attrib.get("audioChannelFormatName") or f"Obj {len(objects_out)+1}"
        frames: list[list[float]] = []
        last_pt = None

        for blk in elem:
            if blk.tag.split("}", 1)[-1] != "audioBlockFormat":
                continue
            t = _parse_adm_time(blk.attrib.get("rtime", "0"))
            coords: dict[str, float] = {}
            for child in blk:
                ctag = child.tag.split("}", 1)[-1]
                if ctag == "position" and child.text:
                    cname = child.attrib.get("coordinate", "").lower()
                    try:
                        coords[cname] = float(child.text.strip())
                    except ValueError:
                        pass
            if "x" in coords or "y" in coords or "z" in coords:
                nx = max(-1.0, min(1.0, coords.get("x", 0.0)))
                # ADM Y: +1 = front, -1 = back -> our top-view nz: -1 = front, +1 = back
                nz = max(-1.0, min(1.0, -coords.get("y", 0.0)))
                ny = max(0.0, min(1.0, coords.get("z", 0.0)))
            elif "azimuth" in coords or "elevation" in coords:
                az = math.radians(coords.get("azimuth", 0.0))
                el = math.radians(coords.get("elevation", 0.0))
                dist = max(0.0, min(1.0, coords.get("distance", 1.0)))
                # ADM azimuth: +left, -right
                nx = max(-1.0, min(1.0, -math.sin(az) * math.cos(el) * dist))
                nz = max(-1.0, min(1.0, -math.cos(az) * math.cos(el) * dist))
                ny = max(0.0, min(1.0, math.sin(el) * dist))
            else:
                continue

            pt = [round(t, 2), round(nx, 3), round(nz, 3), round(ny, 3)]
            if last_pt is None or (t - last_pt[0] >= 0.25) or (
                abs(nx - last_pt[1]) + abs(nz - last_pt[2]) + abs(ny - last_pt[3]) >= 0.04
            ):
                frames.append(pt)
                last_pt = pt

        if frames:
            # Cap extremely dense object streams evenly to keep JSON super lightweight
            if len(frames) > 2000:
                stride = max(1, len(frames) // 2000)
                frames = frames[::stride]
            objects_out.append({
                "id": obj_id,
                "name": obj_name[:20],
                "color": _ADM_OBJ_COLORS[len(objects_out) % len(_ADM_OBJ_COLORS)],
                "frames": frames,
            })

    if not objects_out:
        return None

    payload = {
        "format": "adm-3d-objects",
        "count": len(objects_out),
        "objects": objects_out,
    }
    out_json.write_text(json.dumps(payload, separators=(",", ":"), ensure_ascii=False), encoding="utf-8")
    print(f"[info] Extracted {len(objects_out)} real 3D ADM Atmos objects -> {out_json.name}")
    return out_json


def decode_with_oadec_ebu_adm(
    input_path: Path,
    audio_idx: int,
    codec_name: str,
    tmp_dir: Path,
    oadec_path: Path,
    ear_exe: Path,
    addons_py_dir: Path | None,
) -> tuple[Path | None, Path | None]:
    """
    Two-stage reference 3D Atmos pipeline when EBU ADM 3D add-on is active:
      1. blast1see/oadec extracts true 3D objects to ADM BWF (.wav with axml/chna)
      2. Extracts real 3D object trajectories (objects_3d.json) for live 3D Sound Monitor
      3. EBU ADM Renderer (ITU-R BS.2127, system 2+5+0 = 5.1.2) renders objects to 8ch WAV
         (exact order: FL, FR, C, LFE, SL, SR, TopL, TopR).
    """
    ext = "thd" if codec_name == "truehd" else "ec3"
    raw_track = tmp_dir / f"track.{ext}"
    adm_base = tmp_dir / "oadec_adm_objects"
    adm_wav = tmp_dir / "oadec_adm_objects.wav"
    wav_out = tmp_dir / "ebu_adm_rendered_512.wav"
    obj_json_out: Path | None = None
    try:
        run([
            "ffmpeg", "-y", "-i", str(input_path),
            "-map", f"0:{audio_idx}", "-c:a", "copy", str(raw_track),
        ])
        run([
            str(oadec_path),
            "decode",
            "--format", "adm",
            "--output", str(adm_base),
            str(raw_track),
        ])
        if not adm_wav.is_file() or adm_wav.stat().st_size <= 44:
            return None, None

        # Extract real 3D ADM object coordinates before rendering / cleanup
        obj_json_out = extract_adm_objects_timeline(adm_wav, tmp_dir / "objects_3d.json")

        env = os.environ.copy()
        if addons_py_dir is not None:
            prev = env.get("PYTHONPATH", "")
            env["PYTHONPATH"] = f"{addons_py_dir}{os.pathsep}{prev}" if prev else str(addons_py_dir)

        proc = subprocess.run(
            [
                str(ear_exe),
                "-s", "2+5+0",
                "--enable-block-duration-fix",
                str(adm_wav),
                str(wav_out),
            ],
            env=env,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            encoding="utf-8",
            errors="replace",
            creationflags=0x08000000 if os.name == "nt" else 0,
        )
        if proc.returncode == 0 and wav_out.is_file() and wav_out.stat().st_size > 44:
            return wav_out, obj_json_out
        print(f"[warn] EBU ADM Renderer fallback ({proc.returncode}): {(proc.stderr or proc.stdout)[:260]}")
    except subprocess.CalledProcessError as e:
        msg = (e.stderr or e.stdout or "")
        print(f"[warn] oadec ADM export skipped (stream may be channel-based without 3D objects): {msg[:220]}")
        if "no joc payload" in msg.lower() or "carries none" in msg.lower():
            return None, Path("__NO_OBJECTS__")
    finally:
        raw_track.unlink(missing_ok=True)
        adm_wav.unlink(missing_ok=True)
    return None, obj_json_out


def decode_and_encode_oadec_pipe(
    input_path: Path,
    audio_idx: int,
    codec_name: str,
    tmp_dir: Path,
    oadec_path: Path,
    layout: str = "5.1.2",
) -> dict[str, Path] | None:
    """
    Zero-temp-WAV streaming pipeline:
      1. Extract compact elementary stream (.thd / .ec3 / .ac3)
      2. Stream `oadec decode --render 5.1.2 --format wav --output -` directly via stdout pipe
         into FFmpeg encoding all 4 stereo AAC stems (saves 4-8 GB disk I/O & speeds up 2-3x!).
    """
    ext = "thd" if codec_name == "truehd" else ("ec3" if codec_name == "eac3" else "ac3")
    raw_track = tmp_dir / f"track.{ext}"
    stems = {
        "front": tmp_dir / "stem_front.m4a",
        "center_lfe": tmp_dir / "stem_center_lfe.m4a",
        "surround": tmp_dir / "stem_surround.m4a",
        "height": tmp_dir / "stem_height.m4a",
    }
    filter_complex = (
        "[0:a]pan=stereo|c0=c0|c1=c1[front];"
        "[0:a]pan=stereo|c0=c2|c1=c3[clfe];"
        "[0:a]pan=stereo|c0=c4|c1=c5[surr];"
        "[0:a]pan=stereo|c0=c6|c1=c7[height]"
    )
    oadec_proc = None
    ff_proc = None
    try:
        run([
            "ffmpeg", "-y", "-i", str(input_path),
            "-map", f"0:{audio_idx}", "-c:a", "copy", str(raw_track),
        ])
        ff_bin = _resolve_ffmpeg_bin("ffmpeg")
        oadec_cmd = [
            str(oadec_path),
            "decode",
            "--render", layout,
            "--format", "wav",
            "--output", "-",
            str(raw_track),
        ]
        ff_cmd = [
            ff_bin, "-y", "-loglevel", "error", "-threads", "0",
            "-i", "pipe:0",
            "-filter_complex", filter_complex,
            "-map", "[front]", "-c:a", "aac", "-b:a", "192k", "-ar", "48000", str(stems["front"]),
            "-map", "[clfe]", "-c:a", "aac", "-b:a", "160k", "-ar", "48000", str(stems["center_lfe"]),
            "-map", "[surr]", "-c:a", "aac", "-b:a", "192k", "-ar", "48000", str(stems["surround"]),
            "-map", "[height]", "-c:a", "aac", "-b:a", "192k", "-ar", "48000", str(stems["height"]),
        ]
        oadec_proc = subprocess.Popen(
            oadec_cmd,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            creationflags=CREATE_NO_WINDOW,
        )
        ff_proc = subprocess.Popen(
            ff_cmd,
            stdin=oadec_proc.stdout,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            creationflags=CREATE_NO_WINDOW,
        )
        assert oadec_proc.stdout is not None
        oadec_proc.stdout.close()
        _, ff_err = ff_proc.communicate()
        _, oadec_err = oadec_proc.communicate()
        if oadec_proc.returncode == 0 and ff_proc.returncode == 0 and all(
            p.is_file() and p.stat().st_size > 1024 for p in stems.values()
        ):
            print("[info] oadec -> FFmpeg streaming pipe completed (0 GB temp WAV)!")
            return stems
        err_msg = (oadec_err or ff_err or b"").decode("utf-8", errors="replace")[:260]
        print(f"[warn] oadec pipe fallback: {err_msg}")
    except Exception as e:
        print(f"[warn] oadec pipe failed: {e}")
    finally:
        for p in (ff_proc, oadec_proc):
            if p is not None and p.poll() is None:
                try:
                    p.kill()
                except Exception:
                    pass
        raw_track.unlink(missing_ok=True)
    return None


_NVENC_CACHE: bool | None = None


def has_nvenc_gpu() -> bool:
    """Fast cached check whether NVIDIA NVENC hardware video encoding is available."""
    global _NVENC_CACHE
    if _NVENC_CACHE is not None:
        return _NVENC_CACHE
    try:
        ff_bin = _resolve_ffmpeg_bin("ffmpeg")
        res = subprocess.run(
            [
                ff_bin, "-v", "error",
                "-f", "lavfi", "-i", "color=c=black:s=128x128:d=0.1",
                "-c:v", "h264_nvenc", "-f", "null", "-",
            ],
            capture_output=True,
            timeout=5,
            creationflags=CREATE_NO_WINDOW,
        )
        _NVENC_CACHE = (res.returncode == 0)
    except Exception:
        _NVENC_CACHE = False
    return _NVENC_CACHE


def decode_with_oadec(
    input_path: Path,
    audio_idx: int,
    codec_name: str,
    tmp_dir: Path,
    oadec_path: Path,
    layout: str = "5.1.2",
) -> Path | None:
    """
    Extract TrueHD Atmos (.thd) or E-AC-3 JOC (.ec3) / AC-3 (.ac3) elementary stream
    and decode true 3D Atmos objects directly to 5.1.2 WAV via blast1see/oadec.
    """
    ext = "thd" if codec_name == "truehd" else ("ec3" if codec_name == "eac3" else "ac3")
    raw_track = tmp_dir / f"track.{ext}"
    wav_out = tmp_dir / "oadec_decoded_512.wav"
    try:
        run([
            "ffmpeg", "-y", "-i", str(input_path),
            "-map", f"0:{audio_idx}", "-c:a", "copy", str(raw_track),
        ])
        run([
            str(oadec_path),
            "decode",
            "--render", layout,
            "--format", "wav",
            "--output", str(wav_out),
            str(raw_track),
        ])
        if wav_out.is_file() and wav_out.stat().st_size > 44:
            return wav_out
    except subprocess.CalledProcessError as e:
        print(f"[warn] oadec failed, falling back: {(e.stderr or e.stdout)[:300]}")
    finally:
        raw_track.unlink(missing_ok=True)
    return None


def probe_media(input_path: Path) -> dict:
    cmd = [
        "ffprobe",
        "-v", "error",
        "-print_format", "json",
        "-show_format",
        "-show_streams",
        str(input_path),
    ]
    res = run(cmd)
    return json.loads(res.stdout)


def detect_streams(info: dict) -> tuple[dict | None, dict | None]:
    video_stream = None
    audio_stream = None
    for s in info.get("streams", []):
        if s.get("codec_type") == "video" and video_stream is None:
            # Skip attached cover art
            if s.get("disposition", {}).get("attached_pic", 0) == 0:
                video_stream = s
        elif s.get("codec_type") == "audio" and audio_stream is None:
            audio_stream = s
    # Prefer Polish/English Atmos (TrueHD / E-AC-3) if multiple tracks exist
    audio_streams = [s for s in info.get("streams", []) if s.get("codec_type") == "audio"]
    def _audio_score(s: dict) -> tuple[int, int, int]:
        codec = (s.get("codec_name") or "").lower()
        profile = (s.get("profile") or "").lower()
        lang = ((s.get("tags") or {}).get("language") or "").lower()
        is_atmos = 1 if ("atmos" in profile or codec in ("eac3", "truehd")) else 0
        lang_pref = 2 if lang in ("pol", "pl") else (1 if lang in ("eng", "en", "") else 0)
        ch = int(s.get("channels") or 0)
        return (is_atmos, lang_pref, ch)
    if audio_streams:
        audio_stream = max(audio_streams, key=_audio_score)
    return video_stream, audio_stream


def decode_with_cavern(input_path: Path, audio_idx: int, tmp_dir: Path, cavern_path: Path) -> Path | None:
    """
    Extract E-AC-3 JOC stream and decode to 8-channel (5.1.2) WAV via CavernizeGUI.exe.
    Returns path to 8-channel WAV or None if Cavern fails.
    """
    raw_eac3 = tmp_dir / "track.eac3"
    wav_512 = tmp_dir / "decoded_512.wav"
    try:
        run([
            "ffmpeg", "-y", "-i", str(input_path),
            "-map", f"0:{audio_idx}", "-c:a", "copy", str(raw_eac3),
        ])
        env = os.environ.copy()
        env["DOTNET_ROLL_FORWARD"] = "Major"
        # CavernizeGUI CLI: decode E-AC-3 JOC to 5.1.2 (8 channels: L R C LFE SL SR TopL TopR)
        run([
            str(cavern_path),
            "-i", str(raw_eac3),
            "-f", "PCM_LE",
            "-t", "5.1.2",
            "-o", str(wav_512),
        ], env=env)
        if wav_512.is_file() and wav_512.stat().st_size > 44:
            return wav_512
    except subprocess.CalledProcessError as e:
        print(f"[warn] Cavernize failed, falling back to FFmpeg: {(e.stderr or e.stdout)[:300]}")
    return None


def encode_stems_from_8ch_wav(wav_512: Path, tmp_dir: Path) -> dict[str, Path]:
    """
    Split an 8-channel 5.1.2 WAV (c0=FL, c1=FR, c2=C, c3=LFE, c4=SL, c5=SR, c6=TopL, c7=TopR)
    into 4 synchronized stereo AAC (.m4a) stems.
    """
    stems = {
        "front": tmp_dir / "stem_front.m4a",
        "center_lfe": tmp_dir / "stem_center_lfe.m4a",
        "surround": tmp_dir / "stem_surround.m4a",
        "height": tmp_dir / "stem_height.m4a",
    }
    filter_complex = (
        "[0:a]pan=stereo|c0=c0|c1=c1[front];"
        "[0:a]pan=stereo|c0=c2|c1=c3[clfe];"
        "[0:a]pan=stereo|c0=c4|c1=c5[surr];"
        "[0:a]pan=stereo|c0=c6|c1=c7[height]"
    )
    run([
        "ffmpeg", "-y", "-i", str(wav_512),
        "-filter_complex", filter_complex,
        "-map", "[front]", "-c:a", "aac", "-b:a", "192k", "-ar", "48000", str(stems["front"]),
        "-map", "[clfe]", "-c:a", "aac", "-b:a", "160k", "-ar", "48000", str(stems["center_lfe"]),
        "-map", "[surr]", "-c:a", "aac", "-b:a", "192k", "-ar", "48000", str(stems["surround"]),
        "-map", "[height]", "-c:a", "aac", "-b:a", "192k", "-ar", "48000", str(stems["height"]),
    ])
    return stems


def encode_stems_ffmpeg_fallback(input_path: Path, audio_idx: int, channels: int, tmp_dir: Path) -> dict[str, Path]:
    """
    Fallback when CavernPipe is not installed:
    Decodes 5.1 / 7.1 via FFmpeg into FL/FR, C/LFE, SL/SR, and extracts an ambient/high-frequency
    overhead stem (TopL/TopR) from front+surround spatial ambience so 5.1.2 playback works immediately.
    """
    stems = {
        "front": tmp_dir / "stem_front.m4a",
        "center_lfe": tmp_dir / "stem_center_lfe.m4a",
        "surround": tmp_dir / "stem_surround.m4a",
        "height": tmp_dir / "stem_height.m4a",
    }
    if channels >= 6:
        # Standard 5.1/7.1 layout in FFmpeg: FL, FR, FC, LFE, BL/SL, BR/SR
        filter_complex = (
            f"[0:{audio_idx}]aformat=channel_layouts=5.1[a51];"
            "[a51]asplit=4[s1][s2][s3][s4];"
            "[s1]pan=stereo|c0=FL|c1=FR[front];"
            "[s2]pan=stereo|c0=FC|c1=LFE[clfe];"
            "[s3]pan=stereo|c0=BL|c1=BR[surr];"
            "[s4]pan=stereo|c0=0.45*FL+0.45*BL-0.2*FR|c1=0.45*FR+0.45*BR-0.2*FL,"
            "highpass=f=600,lowpass=f=12000,volume=0.75[height]"
        )
    else:
        # Stereo source fallback: keep full-bandwidth Center (c0) and lowpass ONLY LFE (c1)!
        filter_complex = (
            f"[0:{audio_idx}]asplit=5[s1][s2c][s2l][s3][s4];"
            "[s1]pan=stereo|c0=c0|c1=c1[front];"
            "[s2c]pan=mono|c0=0.5*c0+0.5*c1[c_only];"
            "[s2l]pan=mono|c0=0.5*c0+0.5*c1,lowpass=f=150[lfe_only];"
            "[c_only][lfe_only]amerge=inputs=2[clfe];"
            "[s3]pan=stereo|c0=0.6*c0-0.4*c1|c1=0.6*c1-0.4*c0[surr];"
            "[s4]pan=stereo|c0=0.4*c0-0.3*c1|c1=0.4*c1-0.3*c0,highpass=f=800[height]"
        )
    run([
        "ffmpeg", "-y", "-i", str(input_path),
        "-filter_complex", filter_complex,
        "-map", "[front]", "-c:a", "aac", "-b:a", "192k", "-ar", "48000", str(stems["front"]),
        "-map", "[clfe]", "-c:a", "aac", "-b:a", "160k", "-ar", "48000", str(stems["center_lfe"]),
        "-map", "[surr]", "-c:a", "aac", "-b:a", "192k", "-ar", "48000", str(stems["surround"]),
        "-map", "[height]", "-c:a", "aac", "-b:a", "192k", "-ar", "48000", str(stems["height"]),
    ])
    return stems


VIDEO_MODES: dict[str, dict] = {
    "copy": {
        "label": "Oryginał 1:1 (bez rekompresji)",
        "description": "Bezstratne kopiowanie strumienia wideo (najszybsze)",
    },
    "h264_hq": {
        "label": "NVENC H.264 HQ (CQ 23 • ~2× mniejszy)",
        "description": "Sprzętowy koder NVIDIA NVENC H.264, wysoka jakość kinowa",
    },
    "h264_compact": {
        "label": "NVENC H.264 Kompakt (CQ 27 • ~3–4× mniejszy)",
        "description": "Sprzętowy koder NVIDIA NVENC H.264 max 1080p, duża oszczędność miejsca",
    },
    "h264_mobile": {
        "label": "NVENC H.264 Mobilny 720p (~5× mniejszy)",
        "description": "Sprzętowy koder NVIDIA NVENC H.264 720p, idealny na telefon / APK",
    },
    "hevc_compact": {
        "label": "NVENC HEVC / H.265 (CQ 27 • max kompresja)",
        "description": "Sprzętowy koder NVIDIA NVENC HEVC 1080p (hvc1)",
    },
}


def normalize_video_mode(video_mode: str | None, reencode_video: bool = False) -> str:
    mode = (video_mode or "").strip().lower()
    if mode in VIDEO_MODES:
        if mode == "copy" and reencode_video:
            return "h264_hq"
        return mode
    return "h264_hq" if reencode_video else "copy"


def encode_video_track(
    input_path: Path,
    video_index: int,
    source_codec: str,
    out_video: Path,
    video_mode: str = "copy",
) -> str:
    """
    Encode or remux video track into MP4 (+faststart, no audio/subtitles).
    Uses NVIDIA RTX NVENC hardware encoder for compressed modes with automatic CPU fallback.
    Returns actual encoder identifier string written to manifest.json.
    """
    mode = normalize_video_mode(video_mode)
    codec = (source_codec or "").lower()

    if mode == "copy" and codec in ("h264", "hevc"):
        copy_cmd = [
            "ffmpeg", "-y", "-i", str(input_path),
            "-map", f"0:{video_index}",
            "-an", "-sn", "-c:v", "copy",
        ]
        if codec == "hevc":
            copy_cmd.extend(["-tag:v", "hvc1"])
        copy_cmd.extend(["-movflags", "+faststart", str(out_video)])
        try:
            run(copy_cmd)
            return f"copy-{codec}"
        except subprocess.CalledProcessError:
            print("[info] Stream copy failed, falling back to NVENC H.264 HQ...")
            mode = "h264_hq"
    elif mode == "copy":
        mode = "h264_hq"

    base_in = [
        "ffmpeg", "-y", "-i", str(input_path),
        "-map", f"0:{video_index}",
        "-an", "-sn",
    ]

    if mode == "h264_hq":
        nvenc_args = [
            "-c:v", "h264_nvenc", "-preset", "p5", "-rc", "vbr", "-cq", "23",
            "-b:v", "0", "-maxrate", "12M", "-bufsize", "24M", "-spatial-aq", "1",
        ]
        cpu_args = ["-c:v", "libx264", "-preset", "veryfast", "-crf", "22"]
        vf_args: list[str] = []
        enc_tag = "h264_nvenc_cq23"
        cpu_tag = "libx264_crf22"
    elif mode == "h264_compact":
        nvenc_args = [
            "-c:v", "h264_nvenc", "-preset", "p5", "-rc", "vbr", "-cq", "27",
            "-b:v", "0", "-maxrate", "5500k", "-bufsize", "11M", "-spatial-aq", "1",
        ]
        cpu_args = ["-c:v", "libx264", "-preset", "veryfast", "-crf", "26"]
        vf_args = ["-vf", "scale='min(1920,iw)':-2"]
        enc_tag = "h264_nvenc_cq27"
        cpu_tag = "libx264_crf26"
    elif mode == "h264_mobile":
        nvenc_args = [
            "-c:v", "h264_nvenc", "-preset", "p5", "-rc", "vbr", "-cq", "28",
            "-b:v", "0", "-maxrate", "3200k", "-bufsize", "6400k", "-spatial-aq", "1",
        ]
        cpu_args = ["-c:v", "libx264", "-preset", "veryfast", "-crf", "27"]
        vf_args = ["-vf", "scale='min(1280,iw)':-2"]
        enc_tag = "h264_nvenc_720p_cq28"
        cpu_tag = "libx264_720p_crf27"
    else:  # hevc_compact
        nvenc_args = [
            "-c:v", "hevc_nvenc", "-preset", "p5", "-rc", "vbr", "-cq", "27",
            "-b:v", "0", "-maxrate", "4800k", "-bufsize", "9600k", "-spatial-aq", "1",
            "-tag:v", "hvc1",
        ]
        cpu_args = ["-c:v", "libx265", "-preset", "veryfast", "-crf", "27", "-tag:v", "hvc1"]
        vf_args = ["-vf", "scale='min(1920,iw)':-2"]
        enc_tag = "hevc_nvenc_cq27"
        cpu_tag = "libx265_crf27"

    tail = ["-pix_fmt", "yuv420p", "-movflags", "+faststart", str(out_video)]

    try:
        run([*base_in, *vf_args, *nvenc_args, *tail])
        return enc_tag
    except subprocess.CalledProcessError as e:
        print(f"[warn] NVENC unavailable ({(e.stderr or '')[:160]}), using CPU fallback...")
        run([*base_in, *vf_args, *cpu_args, *tail])
        return cpu_tag


def prepare_video(
    input_path: Path,
    video_stream: dict,
    tmp_dir: Path,
    reencode_video: bool = False,
    video_mode: str = "copy",
) -> tuple[Path, str]:
    out_video = tmp_dir / "video.mp4"
    mode = normalize_video_mode(video_mode, reencode_video=reencode_video)
    codec = (video_stream.get("codec_name") or "").lower()
    enc_used = encode_video_track(
        input_path=input_path,
        video_index=int(video_stream["index"]),
        source_codec=codec,
        out_video=out_video,
        video_mode=mode,
    )
    return out_video, enc_used


def convert_file(
    input_path: Path,
    output_path: Path,
    reencode_video: bool = False,
    video_mode: str = "copy",
    progress_cb=None,
) -> Path:
    def _report(pct: int, msg: str):
        if callable(progress_cb):
            try:
                progress_cb(max(0, min(100, int(pct))), str(msg))
            except Exception:
                pass

    mode = normalize_video_mode(video_mode, reencode_video=reencode_video)
    _report(5, "Analiza pliku i ścieżek audio (FFprobe)...")
    info = probe_media(input_path)
    video_stream, audio_stream = detect_streams(info)
    if audio_stream is None:
        raise RuntimeError("No audio stream found in input file.")

    duration = float(info.get("format", {}).get("duration", 0.0))
    codec_name = (audio_stream.get("codec_name") or "").lower()
    profile = (audio_stream.get("profile") or "")
    channels = int(audio_stream.get("channels", 2))
    audio_idx = int(audio_stream["index"])

    print(f"[info] Source: {input_path.name}")
    print(f"[info] Audio track #{audio_idx}: codec={codec_name}, profile='{profile}', channels={channels}")

    output_path.parent.mkdir(parents=True, exist_ok=True)
    # Place temp folder on the SAME drive as output_path (avoids filling small D:\temp on 30+ GB 4K movies!)
    tmp_base = str(output_path.parent)
    with tempfile.TemporaryDirectory(prefix=".myatmos_tmp_", dir=tmp_base) as tmp:
        tmp_dir = Path(tmp)
        oadec = find_oadec_decoder()
        ear_exe, ear_py_dir = find_ebu_adm_renderer()
        cavern = find_cavern_decoder()
        decoder_used = "ffmpeg-fallback"
        stems = None
        objects_json_path: Path | None = None

        # Priority 0: oadec (ADM BWF objects) -> EBU ADM Renderer (ITU-R BS.2127 2+5+0) when EBU ADM 3D add-on is enabled!
        stream_has_no_objects = False
        if codec_name in ("truehd", "eac3") and oadec is not None and ear_exe is not None:
            _report(15, f"Dekodowanie obiektów 3D Atmos ({codec_name.upper()}) przez oadec + EBU ADM...")
            print(f"[info] EBU ADM 3D active -> oadec ADM BWF -> ear-render (ITU-R BS.2127 2+5+0)...")
            wav_512, obj_res = decode_with_oadec_ebu_adm(input_path, audio_idx, codec_name, tmp_dir, oadec, ear_exe, ear_py_dir)
            if obj_res == Path("__NO_OBJECTS__"):
                stream_has_no_objects = True
                objects_json_path = None
            else:
                objects_json_path = obj_res
            if wav_512 is not None:
                stems = encode_stems_from_8ch_wav(wav_512, tmp_dir)
                decoder_used = f"oadec+ebu-adm-{codec_name}-5.1.2"

        # Priority 1: Built-in blast1see/oadec streaming pipe (TRUE Dolby TrueHD Atmos & E-AC-3 JOC, 0 GB temp WAV!)
        if stems is None and not stream_has_no_objects and codec_name in ("truehd", "eac3", "ac3") and oadec is not None:
            _report(18, f"Dekodowanie Dolby Atmos 5.1.2 ({codec_name.upper()}) w locie (oadec → FFmpeg)...")
            print(f"[info] Using built-in oadec pipe ({oadec}) -> decoding TRUE {codec_name.upper()} 3D Atmos (5.1.2)...")
            stems = decode_and_encode_oadec_pipe(input_path, audio_idx, codec_name, tmp_dir, oadec, layout="5.1.2")
            if stems is not None:
                decoder_used = f"oadec-pipe-{codec_name}-atmos-5.1.2"
            else:
                wav_512 = decode_with_oadec(input_path, audio_idx, codec_name, tmp_dir, oadec, layout="5.1.2")
                if wav_512 is not None:
                    stems = encode_stems_from_8ch_wav(wav_512, tmp_dir)
                    decoder_used = f"oadec-{codec_name}-atmos-5.1.2"

        # Priority 2: Legacy Cavernize fallback
        if stems is None and codec_name == "eac3" and cavern is not None:
            print(f"[info] Fallback to Cavern at {cavern} -> decoding E-AC-3 JOC (5.1.2)!")
            wav_512 = decode_with_cavern(input_path, audio_idx, tmp_dir, cavern)
            if wav_512 is not None:
                stems = encode_stems_from_8ch_wav(wav_512, tmp_dir)
                decoder_used = "cavern-eac3-joc-5.1.2"

        if stems is None:
            _report(25, f"Kodowanie 8 kanałów 5.1.2 przez FFmpeg ({codec_name.upper()}, {channels}ch)...")
            if codec_name in ("eac3", "truehd") and oadec is None and cavern is None:
                print(
                    "[note] oadec.exe not found in tools/oadec/. "
                    "Using FFmpeg 5.1 + spatial height extraction fallback."
                )
            stems = encode_stems_ffmpeg_fallback(input_path, audio_idx, channels, tmp_dir)

        video_file = None
        video_encoder = "none"
        if video_stream is not None:
            v_lbl = "Kopiowanie obrazu wideo 1:1 (bez rekompresji)..." if mode == "copy" else f"Kompresja wideo ({VIDEO_MODES.get(mode, {}).get('label', mode)})..."
            _report(58, v_lbl)
            print(f"[info] Preparing video track #{video_stream['index']} ({video_stream.get('codec_name')}, mode={mode})...")
            video_file, video_encoder = prepare_video(
                input_path,
                video_stream,
                tmp_dir,
                reencode_video=reencode_video,
                video_mode=mode,
            )

        manifest = {
            "format": "myatmos",
            "version": 1,
            "title": input_path.stem,
            "layout": "5.1.2",
            "duration": round(duration, 3),
            "hasVideo": video_file is not None,
            "has3dObjects": objects_json_path is not None and objects_json_path.is_file(),
            "objectsFile": "objects_3d.json" if (objects_json_path is not None and objects_json_path.is_file()) else None,
            "videoMode": mode,
            "videoEncoder": video_encoder,
            "decoder": decoder_used,
            "sourceAudio": {
                "codec": codec_name,
                "profile": profile,
                "channels": channels,
            },
            "stems": {
                "front": "stem_front.m4a",
                "center_lfe": "stem_center_lfe.m4a",
                "surround": "stem_surround.m4a",
                "height": "stem_height.m4a",
            },
        }

        _report(84, "Pakowanie obrazu i 8 kanałów 5.1.2 do pliku .myatmos...")
        output_path.parent.mkdir(parents=True, exist_ok=True)
        tmp_pkg = output_path.with_name(f".{output_path.name}.tmp")
        try:
            with zipfile.ZipFile(tmp_pkg, "w", compression=zipfile.ZIP_STORED, allowZip64=True) as zf:
                zf.writestr("manifest.json", json.dumps(manifest, indent=2, ensure_ascii=False))
                if video_file is not None:
                    zf.write(video_file, "video.mp4")
                for key, stem_path in stems.items():
                    zf.write(stem_path, manifest["stems"][key])
                if objects_json_path is not None and objects_json_path.is_file():
                    zf.write(objects_json_path, "objects_3d.json")
            os.replace(tmp_pkg, output_path)
        finally:
            tmp_pkg.unlink(missing_ok=True)

    size_mb = output_path.stat().st_size / (1024 * 1024)
    print(f"[done] Created {output_path} ({size_mb:.2f} MB) using {decoder_used} [{video_encoder}]")
    return output_path


def compress_myatmos_package(
    myatmos_path: Path,
    video_mode: str = "h264_compact",
    output_path: Path | None = None,
) -> dict:
    """
    Re-compress ONLY `video.mp4` inside an existing `.myatmos` package on NVIDIA GPU (NVENC)
    while preserving 100% bit-exact 8-channel 5.1.2 audio stems and `ZIP_STORED` layout.
    Uses atomic `os.replace` so an existing library file can never be corrupted on error.
    """
    src_pkg = Path(myatmos_path).resolve()
    if not src_pkg.is_file():
        raise FileNotFoundError(f"Nie znaleziono pliku .myatmos: {src_pkg}")

    mode = normalize_video_mode(video_mode)
    if mode == "copy":
        mode = "h264_compact"

    target_pkg = Path(output_path).resolve() if output_path is not None else src_pkg
    before_bytes = src_pkg.stat().st_size

    with tempfile.TemporaryDirectory(prefix="myatmos_recomp_") as tmp:
        tmp_dir = Path(tmp)
        raw_video = tmp_dir / "orig_video.mp4"
        new_video = tmp_dir / "video.mp4"
        stem_bytes: dict[str, bytes] = {}

        with zipfile.ZipFile(src_pkg, "r") as zf_in:
            names = set(zf_in.namelist())
            if "manifest.json" not in names:
                raise ValueError("Brak manifest.json w pliku .myatmos.")
            if "video.mp4" not in names:
                raise ValueError("Ten plik .myatmos zawiera tylko dźwięk (brak video.mp4 do kompresji).")

            manifest = json.loads(zf_in.read("manifest.json").decode("utf-8"))
            stems_map = manifest.get("stems") or {}
            for k, fn in stems_map.items():
                if not isinstance(fn, str) or Path(fn).name != fn or ".." in fn or "/" in fn or "\\" in fn or ":" in fn:
                    raise ValueError(f"Nieprawidłowa ścieżka audio w manifest.json: {fn!r}")
                if fn not in names:
                    raise ValueError(f"Brak ścieżki audio {fn} w archiwum.")
                stem_bytes[fn] = zf_in.read(fn)

            with zf_in.open("video.mp4") as vf_src, open(raw_video, "wb") as vf_dst:
                shutil.copyfileobj(vf_src, vf_dst, length=1024 * 1024 * 4)

        v_info = probe_media(raw_video)
        v_stream, _ = detect_streams(v_info)
        if v_stream is None:
            raise RuntimeError("Nie wykryto strumienia obrazu w video.mp4.")

        enc_used = encode_video_track(
            input_path=raw_video,
            video_index=int(v_stream["index"]),
            source_codec=(v_stream.get("codec_name") or "h264"),
            out_video=new_video,
            video_mode=mode,
        )

        # Keep whichever video is smaller if compressing in-place and source was already tiny
        final_video = new_video if new_video.stat().st_size < raw_video.stat().st_size else raw_video
        manifest["videoMode"] = mode
        manifest["videoEncoder"] = enc_used if final_video == new_video else "kept-original-smaller"

        target_pkg.parent.mkdir(parents=True, exist_ok=True)
        tmp_pkg = target_pkg.with_name(f".{target_pkg.name}.tmp")
        try:
            with zipfile.ZipFile(tmp_pkg, "w", compression=zipfile.ZIP_STORED) as zf_out:
                zf_out.writestr("manifest.json", json.dumps(manifest, indent=2, ensure_ascii=False))
                zf_out.write(final_video, "video.mp4")
                for fn, data in stem_bytes.items():
                    zf_out.writestr(fn, data)
            os.replace(tmp_pkg, target_pkg)
        finally:
            tmp_pkg.unlink(missing_ok=True)

    after_bytes = target_pkg.stat().st_size
    before_mb = round(before_bytes / (1024 * 1024), 2)
    after_mb = round(after_bytes / (1024 * 1024), 2)
    saved_mb = round(max(0.0, (before_bytes - after_bytes) / (1024 * 1024)), 2)
    ratio = round(before_bytes / max(1, after_bytes), 2)
    return {
        "filename": target_pkg.name,
        "videoMode": mode,
        "videoEncoder": manifest["videoEncoder"],
        "beforeMB": before_mb,
        "afterMB": after_mb,
        "savedMB": saved_mb,
        "ratio": ratio,
    }


def export_myatmos_downmix(
    zip_path: Path,
    output_dir: Path,
    layout: str = "5.1",
) -> dict:
    """
    Convert an existing `.myatmos` (5.1.2) package into a standard 5.1 (Dolby Digital AC-3)
    or Stereo 2.0 (AAC) MP4 (or audio-only AC3/M4A if the package has no video).
    Video is copied losslessly (`-c:v copy`) for maximum speed.
    """
    norm_layout = "stereo" if str(layout or "").strip().lower() in ("stereo", "2.0", "2") else "5.1"
    zip_path = Path(zip_path).resolve()
    if not zip_path.is_file():
        raise FileNotFoundError(f"Brak pliku: {zip_path}")

    output_dir = Path(output_dir)
    output_dir.mkdir(parents=True, exist_ok=True)
    suffix_label = "5.1" if norm_layout == "5.1" else "Stereo"

    with tempfile.TemporaryDirectory(prefix="myatmos_export_") as tmp:
        tmp_dir = Path(tmp)
        with zipfile.ZipFile(zip_path, "r") as zf:
            names = set(zf.namelist())
            required = ("stem_front.m4a", "stem_center_lfe.m4a", "stem_surround.m4a")
            for req in required:
                if req not in names:
                    raise ValueError(f"Brak wymaganego kanału {req} w pliku .myatmos.")
            has_height = "stem_height.m4a" in names
            has_video = "video.mp4" in names

            to_extract = list(required)
            if has_height:
                to_extract.append("stem_height.m4a")
            if has_video:
                to_extract.append("video.mp4")

            for member in to_extract:
                dst = tmp_dir / member
                with zf.open(member) as src, open(dst, "wb") as out_f:
                    shutil.copyfileobj(src, out_f, length=1024 * 1024 * 4)

        cmd = [
            "ffmpeg", "-y",
            "-i", str(tmp_dir / "stem_front.m4a"),
            "-i", str(tmp_dir / "stem_center_lfe.m4a"),
            "-i", str(tmp_dir / "stem_surround.m4a"),
        ]
        if has_height:
            cmd.extend(["-i", str(tmp_dir / "stem_height.m4a")])
            v_idx = 4
        else:
            v_idx = 3

        if has_video:
            cmd.extend(["-i", str(tmp_dir / "video.mp4")])

        if norm_layout == "5.1":
            if has_height:
                fc = (
                    "[0:a][1:a][2:a][3:a]amerge=inputs=4,"
                    "pan=5.1|FL=c0+0.35*c6|FR=c1+0.35*c7|FC=c2|LFE=c3|BL=c4+0.25*c6|BR=c5+0.25*c7[aout]"
                )
            else:
                fc = (
                    "[0:a][1:a][2:a]amerge=inputs=3,"
                    "pan=5.1|FL=c0|FR=c1|FC=c2|LFE=c3|BL=c4|BR=c5[aout]"
                )
            ext = ".mp4" if has_video else ".ac3"
            audio_args = ["-c:a", "ac3", "-b:a", "448k", "-ar", "48000"]
        else:
            if has_height:
                fc = (
                    "[0:a][1:a][2:a][3:a]amerge=inputs=4,"
                    "pan=stereo|FL=0.68*c0+0.48*c2+0.42*c4+0.20*c3+0.28*c6|"
                    "FR=0.68*c1+0.48*c2+0.42*c5+0.20*c3+0.28*c7,"
                    "alimiter=limit=0.95[aout]"
                )
            else:
                fc = (
                    "[0:a][1:a][2:a]amerge=inputs=3,"
                    "pan=stereo|FL=0.70*c0+0.50*c2+0.45*c4+0.20*c3|"
                    "FR=0.70*c1+0.50*c2+0.45*c5+0.20*c3,"
                    "alimiter=limit=0.95[aout]"
                )
            ext = ".mp4" if has_video else ".m4a"
            audio_args = ["-c:a", "aac", "-b:a", "256k", "-ar", "48000"]

        out_path = output_dir / f"{zip_path.stem} ({suffix_label}){ext}"
        cmd.extend(["-filter_complex", fc])
        if has_video:
            cmd.extend(["-map", f"{v_idx}:v:0", "-map", "[aout]", "-c:v", "copy"])
            cmd.extend(audio_args)
            cmd.extend(["-movflags", "+faststart", "-shortest", str(out_path)])
        else:
            cmd.extend(["-map", "[aout]"])
            cmd.extend(audio_args)
            cmd.append(str(out_path))

        run(cmd)

    size_mb = round(out_path.stat().st_size / (1024 * 1024), 2)
    return {
        "outputPath": str(out_path),
        "filename": out_path.name,
        "layout": norm_layout,
        "sizeMB": size_mb,
        "hasVideo": has_video,
    }


def generate_demo_package(output_path: Path) -> Path:
    """
    Generate a 12-second 5.1.2 `.myatmos` demo package with distinct sounds on all 8 channels
    (including an unmistakable overhead sweep on TopL + TopR) + simple visual test video.
    """
    sr = 48000
    dur = 12.0
    n_samples = int(sr * dur)

    # 8 channels: FL, FR, C, LFE, SL, SR, TopL, TopR
    ch = [[0.0] * n_samples for _ in range(8)]

    def add_tone(c_idx: int, t0: float, t1: float, f0: float, f1: float, amp: float = 0.55):
        i0, i1 = int(t0 * sr), min(n_samples, int(t1 * sr))
        length = max(1, i1 - i0)
        phase = 0.0
        for i in range(i0, i1):
            u = (i - i0) / length
            freq = f0 + (f1 - f0) * u
            env = math.sin(math.pi * u) ** 0.5
            phase += 2.0 * math.pi * freq / sr
            ch[c_idx][i] += amp * env * math.sin(phase)

    # 0-8s: Walk around all 8 speakers (1s each)
    speaker_tones = [
        (0, 0.0, 1.0, 330, 330),   # FL
        (2, 1.0, 2.0, 440, 440),   # C
        (1, 2.0, 3.0, 523, 523),   # FR
        (5, 3.0, 4.0, 392, 392),   # SR
        (4, 4.0, 5.0, 349, 349),   # SL
        (3, 5.0, 6.0, 65, 50),     # LFE (subwoofer rumble)
        (6, 6.0, 7.0, 660, 880),   # TopL (overhead left)
        (7, 7.0, 8.0, 740, 988),   # TopR (overhead right)
    ]
    for c_idx, t0, t1, f0, f1 in speaker_tones:
        add_tone(c_idx, t0, t1, f0, f1, amp=0.6 if c_idx != 3 else 0.75)

    # 8-12s: Overhead flyover (SL+SR -> TopL+TopR -> FL+FR) with pulsed rotor harmonics
    i0, i1 = int(8.0 * sr), n_samples
    for i in range(i0, i1):
        t = (i - i0) / sr
        u = t / 4.0  # 0..1
        rotor = (0.5 + 0.5 * math.sin(2.0 * math.pi * 11.0 * t))
        sig = rotor * (
            0.35 * math.sin(2.0 * math.pi * (140 + 40 * math.sin(math.pi * u)) * t)
            + 0.20 * math.sin(2.0 * math.pi * 420 * t)
            + 0.12 * math.sin(2.0 * math.pi * 1150 * t)
        )
        # Pan from back (u=0) -> overhead (u=0.5) -> front (u=1)
        w_back = max(0.0, 1.0 - 2.0 * u)
        w_top = math.sin(math.pi * u) ** 1.5
        w_front = max(0.0, 2.0 * u - 1.0)
        pan_lr = 0.5 + 0.35 * math.sin(2.0 * math.pi * u)
        ch[4][i] += sig * w_back * (1.0 - pan_lr)
        ch[5][i] += sig * w_back * pan_lr
        ch[6][i] += sig * w_top * (1.0 - pan_lr)
        ch[7][i] += sig * w_top * pan_lr
        ch[0][i] += sig * w_front * (1.0 - pan_lr)
        ch[1][i] += sig * w_front * pan_lr
        ch[3][i] += 0.25 * math.sin(2.0 * math.pi * 55 * t) * math.sin(math.pi * u)

    with tempfile.TemporaryDirectory(prefix="myatmos_demo_") as tmp:
        tmp_dir = Path(tmp)
        wav_path = tmp_dir / "demo_512.wav"
        with wave.open(str(wav_path), "wb") as wf:
            wf.setnchannels(8)
            wf.setsampwidth(2)
            wf.setframerate(sr)
            frames = bytearray()
            for i in range(n_samples):
                for c in range(8):
                    val = max(-1.0, min(1.0, ch[c][i]))
                    frames.extend(struct.pack("<h", int(val * 32767)))
            wf.writeframes(frames)

        stems = encode_stems_from_8ch_wav(wav_path, tmp_dir)

        # Generate a clean 12s test video with timer
        video_path = tmp_dir / "video.mp4"
        run([
            "ffmpeg", "-y",
            "-f", "lavfi", "-i", "color=c=#0b1020:s=1280x720:d=12:r=30",
            "-vf", "drawbox=x=40:y=40:w=1200:h=640:color=#1e293b@0.8:t=4",
            "-c:v", "libx264", "-preset", "veryfast", "-pix_fmt", "yuv420p",
            "-movflags", "+faststart",
            str(video_path),
        ])

        manifest = {
            "format": "myatmos",
            "version": 1,
            "title": "Demo 5.1.2 (Test 8 kanałów + przelot nad głową)",
            "layout": "5.1.2",
            "duration": dur,
            "hasVideo": True,
            "decoder": "synthetic-5.1.2-demo",
            "stems": {
                "front": "stem_front.m4a",
                "center_lfe": "stem_center_lfe.m4a",
                "surround": "stem_surround.m4a",
                "height": "stem_height.m4a",
            },
        }

        _report(84, "Pakowanie obrazu i 8 kanałów 5.1.2 do pliku .myatmos...")
        output_path.parent.mkdir(parents=True, exist_ok=True)
        with zipfile.ZipFile(output_path, "w", compression=zipfile.ZIP_STORED) as zf:
            zf.writestr("manifest.json", json.dumps(manifest, indent=2, ensure_ascii=False))
            zf.write(video_path, "video.mp4")
            for key, stem_path in stems.items():
                zf.write(stem_path, manifest["stems"][key])

    print(f"[done] Demo created: {output_path}")
    return output_path


def encode_chunk_stems(
    input_path: Path,
    audio_idx: int,
    channels: int,
    start_sec: float,
    chunk_dur: float,
    out_dir: Path,
) -> dict[str, Path]:
    """Fast chunked 5.1.2 stem encoder (10s window) for YouTube-style progressive live MP4/MKV playback."""
    out_dir.mkdir(parents=True, exist_ok=True)
    stems = {
        "front": out_dir / "stem_front.m4a",
        "center_lfe": out_dir / "stem_center_lfe.m4a",
        "surround": out_dir / "stem_surround.m4a",
        "height": out_dir / "stem_height.m4a",
    }
    if channels >= 6:
        flt = (
            f"[0:{audio_idx}]aformat=channel_layouts=5.1[a51];"
            "[a51]asplit=4[s1][s2][s3][s4];"
            "[s1]pan=stereo|c0=FL|c1=FR[front];"
            "[s2]pan=stereo|c0=FC|c1=LFE[clfe];"
            "[s3]pan=stereo|c0=BL|c1=BR[surr];"
            "[s4]pan=stereo|c0=0.45*FL+0.55*BL|c1=0.45*FR+0.55*BR,"
            "highpass=f=650,aecho=0.8:0.7:18:0.25[height]"
        )
    else:
        flt = (
            f"[0:{audio_idx}]aformat=channel_layouts=stereo[st];"
            "[st]asplit=4[s1][s2][s3][s4];"
            "[s1]acopy[front];"
            "[s2]pan=stereo|c0=0.5*FL+0.5*FR|c1=0.5*FL+0.5*FR,"
            "channelsplit=channel_layout=stereo[c_raw][lfe_raw];"
            "[c_raw]bandpass=f=1200:width_type=h:w=2200[c_flt];"
            "[lfe_raw]lowpass=f=120[lfe_flt];"
            "[c_flt][lfe_flt]join=inputs=2:channel_layout=stereo[clfe];"
            "[s3]pan=stereo|c0=0.6*FL-0.4*FR|c1=0.6*FR-0.4*FL,adelay=12|12[surr];"
            "[s4]pan=stereo|c0=0.5*FL-0.3*FR|c1=0.5*FR-0.3*FL,highpass=f=700,adelay=20|24[height]"
        )
    cmd = [
        _resolve_ffmpeg_bin("ffmpeg"), "-v", "error", "-y",
        "-ss", f"{start_sec:.3f}",
        "-t", f"{chunk_dur:.3f}",
        "-i", str(input_path),
        "-filter_complex", flt,
        "-map", "[front]", "-c:a", "aac", "-b:a", "160k", "-ar", "48000", str(stems["front"]),
        "-map", "[clfe]", "-c:a", "aac", "-b:a", "128k", "-ar", "48000", str(stems["center_lfe"]),
        "-map", "[surr]", "-c:a", "aac", "-b:a", "160k", "-ar", "48000", str(stems["surround"]),
        "-map", "[height]", "-c:a", "aac", "-b:a", "160k", "-ar", "48000", str(stems["height"]),
    ]
    subprocess.run(cmd, check=True, capture_output=True, creationflags=CREATE_NO_WINDOW)
    return stems


def analyze_8ch_activity(myatmos_path: Path, max_points: int = 120) -> dict:
    """
    Fast 8-channel (FL, FR, C, LFE, SL, SR, TopL, TopR) activity timeline analyzer for a .myatmos package.
    Uses 4 kHz float32 PCM downsampling via FFmpeg so even a 2-hour movie analyzes in < 1 second.
    """
    import numpy as np

    stem_map = [
        ("stem_front.m4a", "FL", "FR"),
        ("stem_center_lfe.m4a", "C", "LFE"),
        ("stem_surround.m4a", "SL", "SR"),
        ("stem_height.m4a", "TopL", "TopR"),
    ]
    channels_series: dict[str, list[float]] = {}
    metrics: dict[str, dict] = {}
    duration = 0.0
    title = myatmos_path.stem
    decoder = ""

    with tempfile.TemporaryDirectory(prefix="myatmos_ana_") as tmp:
        tmp_dir = Path(tmp)
        with zipfile.ZipFile(myatmos_path, "r") as zf:
            try:
                manifest = json.loads(zf.read("manifest.json").decode("utf-8"))
                duration = float(manifest.get("duration", 0.0) or 0.0)
                title = manifest.get("title", title)
                decoder = manifest.get("decoder", "")
            except Exception:
                manifest = {}

            for stem_fn, ch_l, ch_r in stem_map:
                if stem_fn not in zf.namelist():
                    channels_series[ch_l] = []
                    channels_series[ch_r] = []
                    metrics[ch_l] = {"activePct": 0.0, "avgLevel": 0.0, "peakLevel": 0.0}
                    metrics[ch_r] = {"activePct": 0.0, "avgLevel": 0.0, "peakLevel": 0.0}
                    continue
                extracted = tmp_dir / stem_fn
                extracted.write_bytes(zf.read(stem_fn))
                proc = subprocess.run(
                    [
                        _resolve_ffmpeg_bin("ffmpeg"), "-v", "error", "-i", str(extracted),
                        "-ac", "2", "-ar", "4000", "-f", "f32le", "-",
                    ],
                    capture_output=True,
                    check=True,
                    creationflags=CREATE_NO_WINDOW,
                )
                pcm = np.frombuffer(proc.stdout, dtype=np.float32)
                if pcm.size < 4:
                    channels_series[ch_l] = [0.0]
                    channels_series[ch_r] = [0.0]
                    metrics[ch_l] = {"activePct": 0.0, "avgLevel": 0.0, "peakLevel": 0.0}
                    metrics[ch_r] = {"activePct": 0.0, "avgLevel": 0.0, "peakLevel": 0.0}
                    continue
                pcm = pcm[: (pcm.size // 2) * 2].reshape(-1, 2)
                if duration <= 0.0:
                    duration = pcm.shape[0] / 4000.0
                n_bins = max(12, min(max_points, pcm.shape[0] // 80 or 12))
                edges = np.linspace(0, pcm.shape[0], n_bins + 1, dtype=int)
                for ci, ch_name in ((0, ch_l), (1, ch_r)):
                    vals = []
                    col = pcm[:, ci]
                    for bi in range(n_bins):
                        seg = col[edges[bi]:edges[bi + 1]]
                        if seg.size == 0:
                            vals.append(0.0)
                        else:
                            rms = float(np.sqrt(np.mean(seg * seg)))
                            # Perceptual scaling (0..1) so typical film levels (-24..-6 dBFS) read clearly
                            scaled = min(1.0, rms * 3.2)
                            vals.append(round(scaled, 3))
                    arr = np.array(vals, dtype=np.float32)
                    channels_series[ch_name] = vals
                    metrics[ch_name] = {
                        "activePct": round(float(np.mean(arr > 0.08) * 100.0), 1),
                        "avgLevel": round(float(np.mean(arr)), 3),
                        "peakLevel": round(float(np.max(arr)), 3),
                    }

    n_pts = max((len(v) for v in channels_series.values()), default=1)
    times = [round(duration * i / max(1, n_pts - 1), 2) for i in range(n_pts)]
    bed_keys = ("FL", "FR", "C", "LFE", "SL", "SR")
    top_keys = ("TopL", "TopR")
    bed_avg = round(sum(metrics.get(k, {}).get("activePct", 0.0) for k in bed_keys) / 6.0, 1)
    top_avg = round(sum(metrics.get(k, {}).get("activePct", 0.0) for k in top_keys) / 2.0, 1)

    return {
        "ok": True,
        "filename": myatmos_path.name,
        "title": title,
        "duration": round(duration, 2),
        "decoder": decoder,
        "times": times,
        "channels": channels_series,
        "metrics": metrics,
        "summary": {
            "bedActivePct": bed_avg,
            "heightActivePct": top_avg,
        },
    }


def main():
    parser = argparse.ArgumentParser(description="Convert Dolby Atmos / 5.1 movies to .myatmos format")
    parser.add_argument("input", nargs="?", help="Input video/audio file (.mkv, .mp4, .eac3) or existing .myatmos with --compress-existing")
    parser.add_argument("-o", "--output", help="Output .myatmos file path (defaults to library/<name>.myatmos)")
    parser.add_argument("--reencode-video", action="store_true", help="Force H.264 HQ NVENC re-encode")
    parser.add_argument(
        "--video-mode",
        choices=list(VIDEO_MODES.keys()),
        default="copy",
        help="GPU NVENC video compression mode (copy, h264_hq, h264_compact, h264_mobile, hevc_compact)",
    )
    parser.add_argument(
        "--compress-existing",
        action="store_true",
        help="Compress video.mp4 inside an existing .myatmos package without touching 8ch 5.1.2 audio stems",
    )
    parser.add_argument("--demo", action="store_true", help="Generate a 12s 5.1.2 test .myatmos file in library/")
    args = parser.parse_args()

    LIBRARY_DIR.mkdir(parents=True, exist_ok=True)
    TOOLS_DIR.mkdir(parents=True, exist_ok=True)

    if args.demo:
        out = Path(args.output) if args.output else LIBRARY_DIR / "demo_512.myatmos"
        generate_demo_package(out)
        return

    if not args.input:
        parser.print_help()
        sys.exit(1)

    in_path = Path(args.input).expanduser().resolve()
    if not in_path.is_file():
        print(f"[error] File not found: {in_path}")
        sys.exit(1)

    if args.compress_existing:
        out_p = Path(args.output).expanduser().resolve() if args.output else None
        stats = compress_myatmos_package(in_path, video_mode=args.video_mode, output_path=out_p)
        print(
            f"[done] Compressed {stats['filename']}: {stats['beforeMB']} MB -> {stats['afterMB']} MB "
            f"(saved {stats['savedMB']} MB, {stats['ratio']}x, {stats['videoEncoder']})"
        )
        return

    out_path = Path(args.output).expanduser().resolve() if args.output else (LIBRARY_DIR / f"{in_path.stem}.myatmos")
    convert_file(in_path, out_path, reencode_video=args.reencode_video, video_mode=args.video_mode)


if __name__ == "__main__":
    main()
