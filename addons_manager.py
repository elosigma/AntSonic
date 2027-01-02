#!/usr/bin/env python3
r"""
AntSonic 3D — Modular Add-on Store, Netflix Bright-Frame Thumbnails, Smart Title Cleaner & Shazam Recognition.
All runtime state & cached thumbnails live in %LOCALAPPDATA%\AntForge Technology\MyAtmosOS (never in Program Files).
"""

from __future__ import annotations

import asyncio
import hashlib
import importlib.util
import json
import os
import re
import subprocess
import sys
import tempfile
import threading
import urllib.parse
import webbrowser
from pathlib import Path

CREATE_NO_WINDOW = 0x08000000 if os.name == "nt" else 0

_THUMB_LOCK = threading.Lock()
_INSTALL_LOCK = threading.Lock()
_INSTALL_STATUS: dict[str, dict] = {}


def get_user_data_dir() -> Path:
    base = Path(os.environ.get("LOCALAPPDATA") or tempfile.gettempdir())
    d = base / "AntForge Technology" / "MyAtmosOS"
    d.mkdir(parents=True, exist_ok=True)
    return d


def get_thumbs_dir() -> Path:
    d = get_user_data_dir() / "thumbs"
    d.mkdir(parents=True, exist_ok=True)
    return d


def get_addons_config_path() -> Path:
    return get_user_data_dir() / "addons.json"


def get_addons_py_dir() -> Path:
    """User-writable site-packages folder for downloaded pip add-ons (works even when app is in Program Files)."""
    d = get_user_data_dir() / "addons_py"
    d.mkdir(parents=True, exist_ok=True)
    d_str = str(d)
    if d_str not in sys.path:
        sys.path.insert(0, d_str)
    return d


# Ensure downloaded add-ons are importable immediately on startup
get_addons_py_dir()


# ---- 1. Smart Movie Title Cleaner (Netflix-style cards) ----

_JUNK_TOKENS = re.compile(
    r"(?i)\b("
    r"2160p|1080p|720p|480p|4k|uhd|hdr10\+?|hdr|dv|dolby\.?vision|"
    r"web-?dl|webrip|bluray|bdrip|remux|hdtv|dvdrip|"
    r"x264|x265|h\.?264|h\.?265|hevc|avc|av1|10bit|"
    r"eac3|ddp5\.?1|dd5\.?1|ac3|truehd|dts-?hd|atmos|aac|flac|mp3|"
    r"okko|sofcj|nf|dsnp|amzn|atvp|hmax|rarbg|yts|yify|evo|sparks|framestor|"
    r"multi|dual|internal|proper|repack|3d"
    r")\b"
)


def clean_movie_title(raw: str) -> str:
    """Turn messy release filenames into clean Netflix-style display titles."""
    text = str(raw or "").strip()
    if not text:
        return "Bez tytułu"

    # Preserve meaningful parenthetical tags like (PL Dubbing) or (Lektor PL)
    kept_tags: list[str] = []
    for m in re.finditer(r"\(([^)]{2,36})\)", text):
        inner = m.group(1).strip()
        if any(k in inner.lower() for k in ("dubbing", "lektor", "pl", "pol", "napisy", "5.1", "atmos")):
            kept_tags.append(inner)

    base = re.sub(r"\([^)]*\)", " ", text)
    base = re.sub(r"\[[^\]]*\]", " ", base)
    base = base.replace(".", " ").replace("_", " ")
    base = _JUNK_TOKENS.sub(" ", base)
    base = re.sub(r"[-–—]+$", " ", base)
    base = re.sub(r"\s{2,}", " ", base).strip(" -–—")

    if len(base) < 2:
        base = text.replace(".", " ").replace("_", " ").strip()

    if kept_tags:
        return f"{base} ({kept_tags[0]})"
    return base


# ---- 2. Bright-Frame Thumbnail Extractor (Netflix-style 16:9 covers) ----

def get_or_create_thumbnail(zip_path: Path, filename: str, port: int = 8800) -> Path | None:
    """
    Extract a bright representative 16:9 JPEG frame from video.mp4 inside a .myatmos archive
    via FFmpeg's `thumbnail=24` filter over local Range HTTP (zero full-file extraction!).
    """
    try:
        st = zip_path.stat()
    except OSError:
        return None

    key = hashlib.sha1(f"{zip_path.name}:{st.st_size}:{int(st.st_mtime)}".encode("utf-8")).hexdigest()[:16]
    thumb_path = get_thumbs_dir() / f"{key}.jpg"
    if thumb_path.is_file() and thumb_path.stat().st_size > 1024:
        return thumb_path

    with _THUMB_LOCK:
        if thumb_path.is_file() and thumb_path.stat().st_size > 1024:
            return thumb_path

        video_url = f"http://127.0.0.1:{port}/media/{urllib.parse.quote(filename)}/video.mp4"
        tmp_out = thumb_path.with_suffix(".tmp.jpg")

        for seek_ts in ("00:01:30", "00:00:15", "00:00:02"):
            cmd = [
                "ffmpeg", "-y", "-v", "error",
                "-ss", seek_ts,
                "-i", video_url,
                "-vf", "thumbnail=24,scale=480:270:force_original_aspect_ratio=increase,crop=480:270",
                "-frames:v", "1",
                "-q:v", "4",
                str(tmp_out),
            ]
            try:
                res = subprocess.run(cmd, capture_output=True, timeout=18, creationflags=CREATE_NO_WINDOW)
                if res.returncode == 0 and tmp_out.is_file() and tmp_out.stat().st_size > 1024:
                    os.replace(tmp_out, thumb_path)
                    return thumb_path
            except Exception:
                continue
        tmp_out.unlink(missing_ok=True)
    return None


# ---- 3. Modular Add-on Store ("Dodatki / Moduły") ----

ADDONS_CATALOG: list[dict] = [
    {
        "id": "dubbing",
        "name": "Dubbing PL (AutoDub Studio)",
        "desc": "Zakładka AI Dubbing 5.1.2 (Demucs CUDA + korekcja FPS 23.976/25).",
        "kind": "builtin",
        "defaultEnabled": True,
        "sizeHint": "Wbudowany (GPU opcjonalnie)",
        "category": "ai",
        "repoUrl": "",
    },
    {
        "id": "lektor",
        "name": "Lektor AI (Lektor Studio)",
        "desc": "Zakładka AI Lektor PL — automatyczne tłumaczenie i czytanie filmów.",
        "kind": "builtin",
        "defaultEnabled": True,
        "sizeHint": "Wbudowany (GPU opcjonalnie)",
        "category": "ai",
        "repoUrl": "",
    },
    {
        "id": "karaoke",
        "name": "Tryb Karaoke (Wyciszenie wokalu)",
        "desc": "Przełącznik Karaoke w odtwarzaczu Muzyki i w Wizualizacji 3D (wycisza głos w locie).",
        "kind": "builtin",
        "defaultEnabled": True,
        "sizeHint": "0 MB (Web Audio DSP)",
        "category": "audio",
        "repoUrl": "https://github.com/nomadkaraoke/python-audio-separator",
    },
    {
        "id": "visualizer",
        "name": "Wizualizacja Muzyki 3D",
        "desc": "Pełnoekranowa wizualizacja audio-reaktywna reagująca na bas i kanały górne.",
        "kind": "builtin",
        "defaultEnabled": True,
        "sizeHint": "0 MB (Canvas GPU)",
        "category": "audio",
        "repoUrl": "https://github.com/jberg/butterchurn",
    },
    {
        "id": "autoeq",
        "name": "AutoEQ — Profile Słuchawek",
        "desc": "Gotowe skompresowane profile korektora pod popularne słuchawki (Sony, AirPods, HyperX, Sennheiser, Samsung).",
        "kind": "builtin",
        "defaultEnabled": True,
        "sizeHint": "< 1 MB (skompresowane)",
        "category": "audio",
        "repoUrl": "https://github.com/jaakkopasanen/AutoEq",
    },
    {
        "id": "ebu_adm",
        "name": "EBU ADM Renderer (ITU-R BS.2127)",
        "desc": "Opcjonalny referencyjny renderer obiektów 3D ADM w Pythonie (współpracuje z oadec i Wirtualnym Pokojem 3D). Po instalacji dodaje zakładkę „EBU ADM 3D”.",
        "kind": "pip",
        "packages": ["ear", "setuptools<81"],
        "importCheck": "ear",
        "defaultEnabled": False,
        "recommended": True,
        "sizeHint": "~18 MB",
        "category": "audio",
        "repoUrl": "https://github.com/ebu/ebu_adm_renderer",
    },
    {
        "id": "shazam",
        "name": "„Jaka to piosenka?” (ShazamIO)",
        "desc": "Przycisk w odtwarzaczu rozpoznający piosenkę lecącą w aktualnej scenie filmu.",
        "kind": "pip",
        "packages": ["shazamio"],
        "importCheck": "shazamio",
        "defaultEnabled": False,
        "recommended": True,
        "sizeHint": "~12 MB",
        "category": "tools",
        "repoUrl": "https://github.com/shazamio/ShazamIO",
    },
    {
        "id": "subtitles_ai",
        "name": "Napisy AI + Auto-Synchronizacja (.srt)",
        "desc": "Generowanie napisów AI (faster-whisper) oraz 1-klik dopasowanie rozjechanych napisów (ffsubsync).",
        "kind": "pip",
        "packages": ["faster-whisper", "ffsubsync"],
        "importCheck": "faster_whisper",
        "defaultEnabled": False,
        "recommended": True,
        "sizeHint": "~180 MB",
        "category": "ai",
        "repoUrl": "https://github.com/SYSTRAN/faster-whisper",
    },
    {
        "id": "spotdl",
        "name": "Spotify Playlist Downloader (spotDL)",
        "desc": "Pobieranie playlist Spotify do lokalnej biblioteki offline z okładkami i tagami.",
        "kind": "pip",
        "packages": ["spotdl"],
        "importCheck": "spotdl",
        "defaultEnabled": False,
        "sizeHint": "~25 MB",
        "category": "tools",
        "repoUrl": "https://github.com/spotDL/spotify-downloader",
    },
    {
        "id": "upscaler_4k",
        "name": "AI Upscaling 4K (Real-ESRGAN — lekki)",
        "desc": "Podbijanie jakości starych filmów 720p/1080p do 4K na GPU (pobierane z GitHuba).",
        "kind": "github",
        "defaultEnabled": False,
        "sizeHint": "~65 MB",
        "category": "video",
        "repoUrl": "https://github.com/xinntao/Real-ESRGAN/releases",
    },
    {
        "id": "headtracking",
        "name": "Head-Tracking 3D (opentrack)",
        "desc": "Śledzenie ruchów głowy z kamerki — scena 3D zostaje w miejscu ekranu.",
        "kind": "github",
        "defaultEnabled": False,
        "sizeHint": "~35 MB",
        "category": "audio",
        "repoUrl": "https://github.com/opentrack/opentrack/releases",
    },
    {
        "id": "mpv_backend",
        "name": "Natywny Backend Wideo (mpv)",
        "desc": "Opcjonalny silnik mpv do odtwarzania 4K HDR10+, Dolby Vision i MKV bez konwersji.",
        "kind": "github",
        "defaultEnabled": False,
        "sizeHint": "~45 MB",
        "category": "video",
        "repoUrl": "https://github.com/mpv-player/mpv/releases",
    },
]


def _load_addons_state() -> dict:
    p = get_addons_config_path()
    try:
        if p.is_file():
            data = json.loads(p.read_text(encoding="utf-8"))
            if isinstance(data, dict):
                return data
    except Exception:
        pass
    return {}


def _save_addons_state(state: dict) -> None:
    p = get_addons_config_path()
    p.write_text(json.dumps(state, indent=2, ensure_ascii=False), encoding="utf-8")


def _is_pkg_installed(module_name: str) -> bool:
    if not module_name:
        return False
    get_addons_py_dir()
    importlib.invalidate_caches()
    return importlib.util.find_spec(module_name) is not None


def list_addons() -> list[dict]:
    state = _load_addons_state()
    out = []
    with _INSTALL_LOCK:
        inst_snap = dict(_INSTALL_STATUS)

    for item in ADDONS_CATALOG:
        aid = item["id"]
        saved = state.get(aid) or {}
        if item["kind"] == "builtin":
            installed = True
            enabled = bool(saved.get("enabled", item["defaultEnabled"]))
        elif item["kind"] == "pip":
            installed = _is_pkg_installed(item.get("importCheck", ""))
            enabled = bool(saved.get("enabled", installed))
        else:
            installed = bool(saved.get("installed", False))
            enabled = bool(saved.get("enabled", False))

        st = inst_snap.get(aid, {})
        out.append({
            "id": aid,
            "name": item["name"],
            "desc": item["desc"],
            "kind": item["kind"],
            "category": item["category"],
            "recommended": bool(item.get("recommended", False)),
            "sizeHint": item["sizeHint"],
            "repoUrl": item["repoUrl"],
            "installed": installed,
            "enabled": enabled,
            "busy": bool(st.get("busy", False)),
            "progress": int(st.get("progress", 100 if installed else 0)),
            "statusText": str(st.get("status", "")),
            "error": str(st.get("error", "")),
        })
    return out


def is_addon_active(addon_id: str) -> bool:
    """Return True if an add-on is enabled (and installed for pip/github add-ons)."""
    meta = next((x for x in ADDONS_CATALOG if x["id"] == addon_id), None)
    if meta is None:
        return False
    state = _load_addons_state()
    saved = state.get(addon_id) or {}
    if meta["kind"] == "builtin":
        return bool(saved.get("enabled", meta["defaultEnabled"]))
    if meta["kind"] == "pip":
        installed = _is_pkg_installed(meta.get("importCheck", ""))
        return bool(installed and saved.get("enabled", installed))
    return bool(saved.get("installed", False) and saved.get("enabled", False))


def toggle_addon(addon_id: str, enabled: bool) -> dict:
    meta = next((x for x in ADDONS_CATALOG if x["id"] == addon_id), None)
    if meta is None:
        raise ValueError(f"Nieznany dodatek: {addon_id}")
    state = _load_addons_state()
    cur = state.get(addon_id) or {}
    cur["enabled"] = bool(enabled)
    state[addon_id] = cur
    _save_addons_state(state)
    return {"ok": True, "id": addon_id, "enabled": bool(enabled)}


def start_install_addon(addon_id: str) -> dict:
    meta = next((x for x in ADDONS_CATALOG if x["id"] == addon_id), None)
    if meta is None:
        raise ValueError(f"Nieznany dodatek: {addon_id}")

    if meta["kind"] == "builtin":
        return toggle_addon(addon_id, True)

    if meta["kind"] == "github":
        state = _load_addons_state()
        cur = state.get(addon_id) or {}
        cur["installed"] = True
        cur["enabled"] = True
        state[addon_id] = cur
        _save_addons_state(state)
        try:
            webbrowser.open(meta["repoUrl"])
        except Exception:
            pass
        with _INSTALL_LOCK:
            _INSTALL_STATUS[addon_id] = {
                "busy": False,
                "progress": 100,
                "status": "Otwarto stronę pobierania w przeglądarce i włączono zakładkę!",
                "error": "",
            }
        return {
            "ok": True,
            "id": addon_id,
            "openUrl": meta["repoUrl"],
            "message": f"Otwarto oficjalne wydanie GitHub dla {meta['name']}.",
        }

    # pip install in background thread with live progress parsing into user-writable addons_py
    with _INSTALL_LOCK:
        if _INSTALL_STATUS.get(addon_id, {}).get("busy"):
            return {"ok": False, "error": "Instalacja tego dodatku już trwa."}
        _INSTALL_STATUS[addon_id] = {
            "busy": True,
            "progress": 8,
            "status": f"Łączenie z PyPI ({meta['name']})...",
            "error": "",
        }

    def _worker():
        try:
            pkgs = meta.get("packages") or []
            target_dir = get_addons_py_dir()
            cmd = [
                sys.executable, "-m", "pip", "install",
                "--target", str(target_dir),
                "--upgrade",
                "--no-warn-script-location",
                "--progress-bar", "off",
                *pkgs,
            ]
            proc = subprocess.Popen(
                cmd,
                stdout=subprocess.PIPE,
                stderr=subprocess.STDOUT,
                text=True,
                encoding="utf-8",
                errors="replace",
                creationflags=CREATE_NO_WINDOW,
            )
            tail_lines: list[str] = []
            prog = 10
            assert proc.stdout is not None
            for raw_line in proc.stdout:
                line = raw_line.strip()
                if not line:
                    continue
                tail_lines.append(line)
                if len(tail_lines) > 25:
                    tail_lines.pop(0)

                low = line.lower()
                status_msg = None
                if low.startswith("collecting "):
                    prog = min(55, max(prog + 5, 18))
                    pkg_name = line.split(" ", 1)[1].split(" ")[0][:40]
                    status_msg = f"Wyszukiwanie: {pkg_name}..."
                elif low.startswith("downloading ") or low.startswith("using cached "):
                    prog = min(74, max(prog + 6, 35))
                    status_msg = "Pobieranie plików pakietu..."
                elif "building wheel" in low or "preparing metadata" in low:
                    prog = min(82, max(prog + 4, 65))
                    status_msg = "Przygotowywanie pakietu..."
                elif low.startswith("installing collected packages"):
                    prog = 88
                    status_msg = "Instalowanie pobranych pakietów..."
                elif low.startswith("successfully installed"):
                    prog = 98
                    status_msg = "Finalizowanie..."

                if status_msg:
                    with _INSTALL_LOCK:
                        _INSTALL_STATUS[addon_id] = {
                            "busy": True,
                            "progress": prog,
                            "status": status_msg,
                            "error": "",
                        }

            rc = proc.wait()
            if rc != 0:
                err = " | ".join(tail_lines[-3:])[-280:] or "Błąd pip install"
                with _INSTALL_LOCK:
                    _INSTALL_STATUS[addon_id] = {"busy": False, "progress": 0, "status": "", "error": err}
                return

            importlib.invalidate_caches()
            state = _load_addons_state()
            state[addon_id] = {"installed": True, "enabled": True}
            _save_addons_state(state)
            with _INSTALL_LOCK:
                _INSTALL_STATUS[addon_id] = {
                    "busy": False,
                    "progress": 100,
                    "status": "Zainstalowano i włączono!",
                    "error": "",
                }
        except Exception as e:
            with _INSTALL_LOCK:
                _INSTALL_STATUS[addon_id] = {"busy": False, "progress": 0, "status": "", "error": str(e)}

    threading.Thread(target=_worker, daemon=True).start()
    return {"ok": True, "id": addon_id, "busy": True, "progress": 8}


# ---- 4. Shazam Song Recognition ("Jaka to piosenka?") ----

def recognize_song_from_movie(filename: str, timestamp_sec: float, port: int = 8800) -> dict:
    if not _is_pkg_installed("shazamio"):
        return {
            "ok": False,
            "needsInstall": True,
            "error": "Dodatek „Jaka to piosenka? (ShazamIO)” nie jest jeszcze zainstalowany — włącz go w Ustawienia → Dodatki.",
        }
    from shazamio import Shazam

    ts = max(0.0, float(timestamp_sec or 0.0))
    front_url = f"http://127.0.0.1:{port}/media/{urllib.parse.quote(filename)}/stem_front.m4a"
    with tempfile.TemporaryDirectory(prefix="antsonic_shazam_") as td:
        clip = Path(td) / "clip.mp3"
        cmd = [
            "ffmpeg", "-y", "-v", "error",
            "-ss", f"{ts:.2f}",
            "-t", "6",
            "-i", front_url,
            "-c:a", "libmp3lame", "-b:a", "128k",
            str(clip),
        ]
        res = subprocess.run(cmd, capture_output=True, timeout=15, creationflags=CREATE_NO_WINDOW)
        if res.returncode != 0 or not clip.is_file():
            return {"ok": False, "error": "Nie udało się pobrać fragmentu audio z tej sceny."}

        async def _run():
            shazam = Shazam()
            return await shazam.recognize(str(clip))

        data = asyncio.run(_run())
        track = (data or {}).get("track")
        if not track:
            return {"ok": True, "found": False, "message": "Nie rozpoznano piosenki w tym fragmencie (spróbuj w momencie z muzyką)."}
        return {
            "ok": True,
            "found": True,
            "title": track.get("title", ""),
            "artist": track.get("subtitle", ""),
            "coverUrl": (track.get("images") or {}).get("coverart", ""),
            "shazamUrl": track.get("url", ""),
        }
