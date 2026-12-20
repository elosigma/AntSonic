#!/usr/bin/env python3
"""
MyAtmos Cinema 5.1.2 Engine & Auto-Calibration
- Routes 5.1 channels [FL, FR, C, LFE, SL, SR] via DolbyDigital51Encoder (AC-3 IEC 61937 Optical S/PDIF)
- Routes 2 overhead channels [TopL, TopR] simultaneously to a second Windows audio output (stereo amp)
- Supports millisecond time-alignment delay + dB gain + automatic acoustic calibration from a phone recording
"""

import json
import math
import os
import queue
import subprocess
import tempfile
import threading
import time
import zipfile
from pathlib import Path
from typing import Optional

import numpy as np
import sounddevice as sd

from kompresor_dolby_digital_51 import (
    AC3_FRAME_SAMPLES,
    CREATE_NO_WINDOW,
    TARGET_FS,
    DolbyDigital51Encoder,
    dopasuj_urzadzenie_spdif,
    znajdz_ffmpeg,
)

BASE_DIR = Path(__file__).resolve().parent


def _get_calibration_file() -> Path:
    base = Path(os.environ.get("LOCALAPPDATA") or tempfile.gettempdir())
    d = base / "AntForge Technology" / "MyAtmosOS"
    d.mkdir(parents=True, exist_ok=True)
    return d / "calibration.json"


CALIBRATION_FILE = _get_calibration_file()
LEGACY_CALIBRATION_FILE = BASE_DIR / "calibration.json"


def list_input_devices() -> list[dict]:
    """Return Windows audio input devices (microphones like Genesis Radium 600)."""
    devs = sd.query_devices()
    apis = sd.query_hostapis()
    wasapi_idx = next((i for i, a in enumerate(apis) if "WASAPI" in a["name"].upper()), None)
    default_in = -1
    try:
        default_in = int(sd.default.device[0])
    except Exception:
        pass

    items = []
    for idx, d in enumerate(devs):
        if d.get("max_input_channels", 0) <= 0:
            continue
        api_name = apis[d["hostapi"]]["name"] if d["hostapi"] < len(apis) else ""
        if wasapi_idx is not None and d["hostapi"] != wasapi_idx:
            continue
        items.append({
            "id": idx,
            "name": d["name"],
            "api": api_name,
            "channels": int(d["max_input_channels"]),
            "isDefault": idx == default_in,
        })
    if not items:
        for idx, d in enumerate(devs):
            if d.get("max_input_channels", 0) > 0:
                items.append({
                    "id": idx,
                    "name": d["name"],
                    "api": apis[d["hostapi"]]["name"] if d["hostapi"] < len(apis) else "",
                    "channels": int(d["max_input_channels"]),
                    "isDefault": idx == default_in,
                })
    return items


def list_output_devices() -> list[dict]:
    """Return Windows audio output devices (prioritizing WASAPI)."""
    devs = sd.query_devices()
    apis = sd.query_hostapis()
    wasapi_idx = next((i for i, a in enumerate(apis) if "WASAPI" in a["name"].upper()), None)
    spdif_default = dopasuj_urzadzenie_spdif("")

    items = []
    for idx, d in enumerate(devs):
        if d.get("max_output_channels", 0) <= 0:
            continue
        api_name = apis[d["hostapi"]]["name"] if d["hostapi"] < len(apis) else ""
        is_wasapi = (d["hostapi"] == wasapi_idx)
        # Show WASAPI devices first (best for bit-perfect Optical + low-latency stereo)
        if wasapi_idx is not None and not is_wasapi:
            continue
        items.append({
            "id": idx,
            "name": d["name"],
            "api": api_name,
            "channels": int(d["max_output_channels"]),
            "isDefaultSpdif": idx == spdif_default,
        })

    if not items:
        for idx, d in enumerate(devs):
            if d.get("max_output_channels", 0) > 0:
                items.append({
                    "id": idx,
                    "name": d["name"],
                    "api": apis[d["hostapi"]]["name"] if d["hostapi"] < len(apis) else "",
                    "channels": int(d["max_output_channels"]),
                    "isDefaultSpdif": idx == spdif_default,
                })
    return items


def _match_device_id_by_name(name: str) -> Optional[int]:
    if not name:
        return None
    low = name.strip().lower()
    try:
        for d in list_output_devices():
            if d["name"].strip().lower() == low:
                return int(d["id"])
        for d in list_output_devices():
            if low in d["name"].strip().lower() or d["name"].strip().lower() in low:
                return int(d["id"])
    except Exception:
        pass
    return None


def _get_device_name(dev_id: Optional[int]) -> str:
    if dev_id is None:
        return ""
    try:
        for d in list_output_devices():
            if int(d["id"]) == int(dev_id):
                return str(d["name"])
    except Exception:
        pass
    return ""


def load_saved_calibration() -> dict:
    default = {
        "opticalDeviceId": dopasuj_urzadzenie_spdif(""),
        "opticalDeviceName": "",
        "heightDeviceId": None,
        "heightDeviceName": "",
        "heightDelayMs": 35.0,
        "heightGainDb": 0.0,
        "calibrated": False,
        "lastMeasureInfo": "",
    }
    for cand in (_get_calibration_file(), LEGACY_CALIBRATION_FILE):
        if cand.is_file():
            try:
                saved = json.loads(cand.read_text(encoding="utf-8"))
                if isinstance(saved, dict):
                    default.update(saved)
                    break
            except Exception:
                continue

    # Re-resolve device IDs by saved name in case Windows shifted WASAPI indices after reboot
    if default.get("opticalDeviceName"):
        matched = _match_device_id_by_name(default["opticalDeviceName"])
        if matched is not None:
            default["opticalDeviceId"] = matched
    if default.get("heightDeviceName"):
        matched_h = _match_device_id_by_name(default["heightDeviceName"])
        if matched_h is not None:
            default["heightDeviceId"] = matched_h
    return default


def save_calibration(data: dict):
    out = _get_calibration_file()
    out.write_text(json.dumps(data, indent=2, ensure_ascii=False), encoding="utf-8")


def generate_calibration_chirp(duration_sec: float = 0.09, f0: float = 700.0, f1: float = 3400.0) -> np.ndarray:
    """Generate a sharp broadband linear chirp for sub-millisecond cross-correlation."""
    n = int(TARGET_FS * duration_sec)
    t = np.arange(n, dtype=np.float64) / TARGET_FS
    phase = 2.0 * np.pi * (f0 * t + 0.5 * (f1 - f0) * (t ** 2) / duration_sec)
    window = np.hanning(n)
    chirp = (0.75 * np.sin(phase) * window).astype(np.float32)
    return chirp


def generate_up_chirp() -> np.ndarray:
    """Optical 5.1 signature: UP-chirp (700 Hz -> 3400 Hz)."""
    return generate_calibration_chirp(duration_sec=0.09, f0=700.0, f1=3400.0)


def generate_down_chirp() -> np.ndarray:
    """Overhead 2.0 signature: DOWN-chirp (3400 Hz -> 700 Hz)."""
    return generate_calibration_chirp(duration_sec=0.09, f0=3400.0, f1=700.0)


def decode_stem_to_stereo_f32(ffmpeg_exe: str, stem_path: Path) -> np.ndarray:
    """Decode an .m4a stereo stem to 48 kHz float32 numpy array of shape (N, 2)."""
    cmd = [
        ffmpeg_exe, "-loglevel", "error", "-y",
        "-i", str(stem_path),
        "-f", "f32le", "-ac", "2", "-ar", str(TARGET_FS), "-",
    ]
    res = subprocess.run(cmd, capture_output=True, check=True, creationflags=CREATE_NO_WINDOW)
    arr = np.frombuffer(res.stdout, dtype=np.float32)
    n = len(arr) // 2
    return arr[: n * 2].reshape(n, 2).copy()


def decode_any_audio_to_mono_f32(ffmpeg_exe: str, audio_path: Path) -> np.ndarray:
    """Decode any phone voice recording (.m4a, .mp3, .wav, .ogg, .3gp) to 48 kHz mono float32."""
    cmd = [
        ffmpeg_exe, "-loglevel", "error", "-y",
        "-i", str(audio_path),
        "-f", "f32le", "-ac", "1", "-ar", str(TARGET_FS), "-",
    ]
    res = subprocess.run(cmd, capture_output=True, check=True, creationflags=CREATE_NO_WINDOW)
    return np.frombuffer(res.stdout, dtype=np.float32).copy()


def analyze_calibration_array(rec: np.ndarray, expected_gap_ms: float = 1000.0) -> dict:
    """
    Core FFT dual matched-filter calibration on a 48 kHz mono float32 numpy array.
    Finds UP-chirp (Optical 5.1) + DOWN-chirp (Overhead 2.0) and computes delay (ms) & volume (dB).
    """
    if len(rec) < int(TARGET_FS * 1.5):
        raise ValueError("Nagranie jest za krótkie (minimum 1.5 sekundy).")

    rec = rec - np.mean(rec)
    up_tpl = generate_up_chirp()
    down_tpl = generate_down_chirp()

    n_fft = 1 << (len(rec) + len(up_tpl) - 1).bit_length()
    rec_fft = np.fft.rfft(rec, n_fft)

    corr_up = np.abs(np.fft.irfft(rec_fft * np.conj(np.fft.rfft(up_tpl, n_fft)), n_fft))[: len(rec)]
    corr_down = np.abs(np.fft.irfft(rec_fft * np.conj(np.fft.rfft(down_tpl, n_fft)), n_fft))[: len(rec)]

    env_win = int(TARGET_FS * 0.003)
    if env_win > 1:
        kernel = np.ones(env_win, dtype=np.float32) / env_win
        env_up = np.convolve(corr_up, kernel, mode="same")
        env_down = np.convolve(corr_down, kernel, mode="same")
    else:
        env_up, env_down = corr_up, corr_down

    min_gap = int((expected_gap_ms - 300.0) * TARGET_FS / 1000.0)
    max_gap = int((expected_gap_ms + 300.0) * TARGET_FS / 1000.0)

    cand_up = []
    tmp_up = env_up.copy()
    mask_r = int(TARGET_FS * 0.20)
    for _ in range(8):
        idx = int(np.argmax(tmp_up))
        val = float(tmp_up[idx])
        if val <= 0:
            break
        cand_up.append((idx, val))
        tmp_up[max(0, idx - mask_r): min(len(tmp_up), idx + mask_r)] = 0.0

    best_score = -1.0
    best_pair = None
    for idx_u, val_u in cand_up:
        s0 = idx_u + min_gap
        s1 = min(len(env_down), idx_u + max_gap)
        if s0 >= s1:
            continue
        local_idx = int(np.argmax(env_down[s0:s1]))
        idx_d = s0 + local_idx
        val_d = float(env_down[idx_d])
        score = val_u * val_d
        if score > best_score:
            best_score = score
            best_pair = (idx_u, idx_d, val_u, val_d)

    if best_pair is None or best_score <= 0:
        raise ValueError("Nie wykryto pary sygnałów kalibracyjnych (5.1 + Góra). Upewnij się, że grają oba zestawy.")

    idx_51, idx_top, _, _ = best_pair
    measured_gap_ms = (idx_top - idx_51) * 1000.0 / TARGET_FS
    recommended_delay_ms = round(expected_gap_ms - measured_gap_ms, 1)

    r_win = int(TARGET_FS * 0.05)
    seg_51 = rec[max(0, idx_51 - r_win): min(len(rec), idx_51 + r_win)]
    seg_top = rec[max(0, idx_top - r_win): min(len(rec), idx_top + r_win)]
    rms_51 = float(np.sqrt(np.mean(seg_51 ** 2)) + 1e-9)
    rms_top = float(np.sqrt(np.mean(seg_top ** 2)) + 1e-9)
    gain_diff_db = round(float(np.clip(20.0 * math.log10(rms_51 / rms_top), -12.0, 18.0)), 1)

    # Optional LFE check ~0.8s after DOWN-chirp (60 Hz bass pulse)
    lfe_note = ""
    lfe_start = idx_top + int(0.65 * TARGET_FS)
    lfe_end = min(len(rec), idx_top + int(1.15 * TARGET_FS))
    if lfe_end - lfe_start > int(0.2 * TARGET_FS):
        seg_lfe = rec[lfe_start:lfe_end]
        rms_lfe = float(np.sqrt(np.mean(seg_lfe ** 2)) + 1e-9)
        lfe_db = 20.0 * math.log10(rms_lfe / rms_51)
        lfe_note = f", Subwoofer LFE: {lfe_db:+.1f} dB wzgl. 5.1"

    return {
        "measuredGapMs": round(measured_gap_ms, 1),
        "recommendedDelayMs": recommended_delay_ms,
        "recommendedGainDb": gain_diff_db,
        "info": (
            f"Zmierzono odstęp {measured_gap_ms:.1f} ms (oczekiwano {expected_gap_ms:.0f} ms) "
            f"-> opóźnienie góry: {recommended_delay_ms:+.1f} ms, korekta głośności: {gain_diff_db:+.1f} dB{lfe_note}"
        ),
    }


def analyze_calibration_recording(recording_path: Path, expected_gap_ms: float = 1000.0) -> dict:
    """Decode any phone voice recording file and run dual matched-filter calibration."""
    ffmpeg_exe = znajdz_ffmpeg()
    rec = decode_any_audio_to_mono_f32(ffmpeg_exe, recording_path)
    return analyze_calibration_array(rec, expected_gap_ms=expected_gap_ms)


class Cinema512Engine:
    """
    Manages simultaneous hardware playback:
      - Optical 5.1 (Dolby Digital AC-3 640 kbps IEC 61937)
      - Overhead 2.0 (Stereo Amp via sounddevice)
    """

    def __init__(self):
        self.ffmpeg_exe = znajdz_ffmpeg()
        self.lock = threading.Lock()
        self.config = load_saved_calibration()

        self.optical_encoder: Optional[DolbyDigital51Encoder] = None
        self.height_stream: Optional[sd.OutputStream] = None
        self.height_queue: queue.Queue = queue.Queue(maxsize=240)
        self.height_fifo = np.empty((0, 2), dtype=np.float32)

        self.loaded_file: Optional[Path] = None
        self.pcm6: Optional[np.ndarray] = None  # (N, 6) float32
        self.pcm2: Optional[np.ndarray] = None  # (N, 2) float32
        self.duration: float = 0.0

        self.playing = False
        self.play_pos = 0  # sample index
        self.feeder_thread: Optional[threading.Thread] = None
        self.stop_event = threading.Event()
        self.status_text = "Gotowy (wybierz urządzenia 5.1 i Góra)"

    def configure(
        self,
        optical_id: Optional[int] = None,
        height_id: Optional[int] = None,
        height_delay_ms: Optional[float] = None,
        height_gain_db: Optional[float] = None,
    ) -> dict:
        with self.lock:
            changed_dev = False
            if optical_id is not None:
                new_opt = int(optical_id)
                if new_opt != self.config.get("opticalDeviceId"):
                    changed_dev = True
                self.config["opticalDeviceId"] = new_opt
                self.config["opticalDeviceName"] = _get_device_name(new_opt)
            if height_id is not None:
                new_h = int(height_id) if str(height_id) != "" else None
                if new_h != self.config.get("heightDeviceId"):
                    changed_dev = True
                self.config["heightDeviceId"] = new_h
                self.config["heightDeviceName"] = _get_device_name(new_h) if new_h is not None else ""
            if height_delay_ms is not None:
                self.config["heightDelayMs"] = float(height_delay_ms)
            if height_gain_db is not None:
                self.config["heightGainDb"] = float(height_gain_db)
            save_calibration(self.config)
            if changed_dev and self.optical_encoder is not None:
                try:
                    self.optical_encoder.stop()
                except Exception:
                    pass
                self.optical_encoder = None
            return dict(self.config)

    def _height_callback(self, outdata: np.ndarray, frames: int, time_info, status):
        buf = self.height_fifo
        while len(buf) < frames:
            try:
                nxt = self.height_queue.get_nowait()
            except queue.Empty:
                nxt = np.zeros((frames, 2), dtype=np.float32)
                buf = np.vstack([buf, nxt]) if len(buf) > 0 else nxt
                break
            buf = np.vstack([buf, nxt]) if len(buf) > 0 else nxt
        outdata[:] = buf[:frames]
        self.height_fifo = buf[frames:]

    def ensure_streams_open(self):
        opt_id = self.config.get("opticalDeviceId")
        h_id = self.config.get("heightDeviceId")

        # Open / reopen Optical 5.1 encoder
        if self.optical_encoder is None or self.optical_encoder.device_id != opt_id or not self.optical_encoder.running:
            if self.optical_encoder:
                self.optical_encoder.stop()
            self.optical_encoder = DolbyDigital51Encoder(opt_id)
            ok = self.optical_encoder.start()
            if not ok:
                raise RuntimeError(f"Nie udało się otworzyć wyjścia 5.1 Optical (ID={opt_id}): {self.optical_encoder.stream_status_text}")

        # Open / reopen Overhead 2.0 stereo stream (if selected)
        if h_id is not None and h_id != opt_id:
            if self.height_stream is None or getattr(self, "_opened_height_id", None) != h_id:
                self._close_height_stream()
                self.height_stream = sd.OutputStream(
                    device=h_id,
                    channels=2,
                    samplerate=TARGET_FS,
                    dtype="float32",
                    blocksize=AC3_FRAME_SAMPLES,
                    callback=self._height_callback,
                )
                self.height_stream.start()
                self._opened_height_id = h_id
        else:
            self._close_height_stream()

    def _close_height_stream(self):
        if self.height_stream:
            try:
                self.height_stream.stop()
                self.height_stream.close()
            except Exception:
                pass
            self.height_stream = None
            self._opened_height_id = None
        self._clear_height_queue()

    def _clear_height_queue(self):
        self.height_fifo = np.empty((0, 2), dtype=np.float32)
        while not self.height_queue.empty():
            try:
                self.height_queue.get_nowait()
            except queue.Empty:
                break

    def load_myatmos(self, zip_path: Path):
        self.stop_playback()
        self.status_text = f"Dekodowanie ścieżek 5.1.2 z {zip_path.name}..."
        with tempfile.TemporaryDirectory(prefix="myatmos_hw_") as td:
            td_path = Path(td)
            with zipfile.ZipFile(zip_path, "r") as zf:
                manifest = json.loads(zf.read("manifest.json").decode("utf-8"))
                stems = {}
                for k, fn in manifest["stems"].items():
                    # Prevent Zip Slip via crafted manifest.json stem paths
                    if not isinstance(fn, str) or Path(fn).name != fn or ".." in fn or "/" in fn or "\\" in fn:
                        raise ValueError(f"Niebezpieczna nazwa ścieżki w manifest.json: {fn!r}")
                    p = td_path / fn
                    p.write_bytes(zf.read(fn))
                    stems[k] = decode_stem_to_stereo_f32(self.ffmpeg_exe, p)

        min_len = min(len(s) for s in stems.values())
        pcm6 = np.zeros((min_len, 6), dtype=np.float32)
        pcm6[:, 0:2] = stems["front"][:min_len]
        pcm6[:, 2:4] = stems["center_lfe"][:min_len]
        pcm6[:, 4:6] = stems["surround"][:min_len]
        pcm2 = stems["height"][:min_len].copy()

        self.pcm6 = pcm6
        self.pcm2 = pcm2
        self.duration = min_len / TARGET_FS
        self.loaded_file = zip_path
        self.play_pos = 0
        self.status_text = f"Gotowe do gry na sprzęcie 5.1.2: {manifest.get('title', zip_path.name)}"

    def start_playback(self, start_sec: float = 0.0):
        if self.pcm6 is None or self.pcm2 is None:
            raise RuntimeError("Najpierw załaduj film .myatmos!")
        self.stop_playback()
        self.ensure_streams_open()

        self.play_pos = max(0, min(len(self.pcm6) - 1, int(start_sec * TARGET_FS)))
        self.stop_event.clear()
        self.playing = True
        self.feeder_thread = threading.Thread(target=self._feeder_loop, daemon=True)
        self.feeder_thread.start()
        self.status_text = f"Odtwarzanie 5.1.2 (Optical: {self.optical_encoder.stream_status_text})"

    def stop_playback(self):
        self.playing = False
        self.stop_event.set()
        if self.feeder_thread and self.feeder_thread.is_alive():
            self.feeder_thread.join(timeout=1.5)
        self.feeder_thread = None
        self._clear_height_queue()
        if self.optical_encoder:
            while not self.optical_encoder.burst_queue.empty():
                try:
                    self.optical_encoder.burst_queue.get_nowait()
                except queue.Empty:
                    break

    def _feeder_loop(self):
        # Feed 10 AC-3 frames (320 ms) per chunk for smooth encoding & low latency
        chunk_frames = 10
        chunk_samples = AC3_FRAME_SAMPLES * chunk_frames
        n_total = len(self.pcm6)

        while not self.stop_event.is_set() and self.play_pos < n_total:
            # Keep queues at ~2-3 chunks ahead (0.6-1.0s)
            if self.optical_encoder.burst_queue.qsize() > 25:
                time.sleep(0.03)
                continue

            i0 = self.play_pos
            i1 = min(n_total, i0 + chunk_samples)
            block6 = self.pcm6[i0:i1]

            # Apply height delay & gain
            delay_samples = int(self.config.get("heightDelayMs", 0.0) * TARGET_FS / 1000.0)
            gain_lin = 10.0 ** (float(self.config.get("heightGainDb", 0.0)) / 20.0)

            # Positive delay_samples means delay height (shift read pointer backwards)
            h0 = i0 - delay_samples
            h1 = i1 - delay_samples
            block2 = np.zeros((i1 - i0, 2), dtype=np.float32)
            src_start = max(0, h0)
            src_end = min(n_total, h1)
            if src_end > src_start:
                dst_start = src_start - h0
                dst_end = dst_start + (src_end - src_start)
                block2[dst_start:dst_end] = np.clip(self.pcm2[src_start:src_end] * gain_lin, -1.0, 1.0)

            bursts = self.optical_encoder.encode_pcm6_to_bursts(block6)
            if bursts is not None and not self.stop_event.is_set():
                self.optical_encoder.play_bursts(bursts, block_until_queued=True)
                if self.height_stream is not None:
                    # Pad block2 to match exact AC-3 burst length
                    target_len = len(bursts) * AC3_FRAME_SAMPLES
                    if len(block2) < target_len:
                        block2 = np.vstack([block2, np.zeros((target_len - len(block2), 2), dtype=np.float32)])
                    for f in range(len(bursts)):
                        seg = block2[f * AC3_FRAME_SAMPLES: (f + 1) * AC3_FRAME_SAMPLES]
                        self.height_queue.put(seg)

            self.play_pos = i1

        self.playing = False

    def test_speaker(self, spk: str):
        """Play a 1.0s test tone on one physical speaker (5.1 via Optical OR TopL/TopR via Stereo Amp)."""
        self.stop_playback()
        self.ensure_streams_open()

        dur = 1.0
        n = int(TARGET_FS * dur)
        t = np.arange(n, dtype=np.float32) / TARGET_FS
        env = np.sin(np.pi * np.linspace(0, 1, n, dtype=np.float32)) ** 0.5

        map51 = {"FL": 0, "FR": 1, "C": 2, "LFE": 3, "SL": 4, "SR": 5}
        if spk in map51:
            freq = 60.0 if spk == "LFE" else 880.0
            pcm = DolbyDigital51Encoder.generate_single_channel_tone(map51[spk], freq_hz=freq, duration_sec=dur, volume=0.6)
            self.optical_encoder.play_pcm6(pcm)
            self.status_text = f"Test fizycznego głośnika 5.1 Optical: {spk}"
        elif spk in ("TopL", "TopR"):
            if self.height_stream is None:
                raise RuntimeError("Wybierz najpierw osobne urządzenie wyjściowe dla 2 górnych głośników!")
            tone = (0.55 * np.sin(2.0 * np.pi * 1000.0 * t) * env).astype(np.float32)
            stereo = np.zeros((n, 2), dtype=np.float32)
            stereo[:, 0 if spk == "TopL" else 1] = tone
            # Pad to AC3_FRAME_SAMPLES chunks
            rem = len(stereo) % AC3_FRAME_SAMPLES
            if rem:
                stereo = np.vstack([stereo, np.zeros((AC3_FRAME_SAMPLES - rem, 2), dtype=np.float32)])
            for i in range(0, len(stereo), AC3_FRAME_SAMPLES):
                self.height_queue.put(stereo[i: i + AC3_FRAME_SAMPLES])
            self.status_text = f"Test fizycznego głośnika górnego (Wzmacniacz 2.0): {spk}"

    def play_calibration_sequence(self):
        """
        Play a gentle start beep (t=0.2s), then 1.5s pause, then 2 distinctive chirps
        separated by EXACTLY 1000.0 ms:
          - t = 1.7s: Optical 5.1 (FL + FR) -> UP-chirp (700 -> 3400 Hz)
          - t = 2.7s: Overhead Stereo (TopL + TopR) -> DOWN-chirp (3400 -> 700 Hz)
        Safe even if the user starts the phone voice recorder several seconds early!
        """
        self.stop_playback()
        self.ensure_streams_open()
        if self.height_stream is None:
            raise RuntimeError("Wybierz najpierw osobne wyjście audio dla głośników górnych!")

        up_chirp = generate_up_chirp()
        down_chirp = generate_down_chirp()

        # Gentle 400 Hz start cue beep (120 ms) so user hears the test is beginning
        beep_n = int(0.12 * TARGET_FS)
        bt = np.arange(beep_n, dtype=np.float32) / TARGET_FS
        start_beep = (0.35 * np.sin(2.0 * np.pi * 400.0 * bt) * np.hanning(beep_n)).astype(np.float32)

        total_sec = 4.6
        total_frames = math.ceil((total_sec * TARGET_FS) / AC3_FRAME_SAMPLES)
        total_samples = total_frames * AC3_FRAME_SAMPLES

        pcm6 = np.zeros((total_samples, 6), dtype=np.float32)
        pcm2 = np.zeros((total_samples, 2), dtype=np.float32)

        t_beep = int(0.2 * TARGET_FS)
        pcm6[t_beep: t_beep + beep_n, 2] = start_beep  # Center speaker gentle start cue

        t1 = int(1.7 * TARGET_FS)
        t2 = int(2.7 * TARGET_FS)  # Exact 1000.0 ms gap
        pcm6[t1: t1 + len(up_chirp), 0] = up_chirp
        pcm6[t1: t1 + len(up_chirp), 1] = up_chirp
        pcm2[t2: t2 + len(down_chirp), 0] = down_chirp
        pcm2[t2: t2 + len(down_chirp), 1] = down_chirp

        # LFE subwoofer pulse (60 Hz, 350 ms) at t = 3.5s
        lfe_n = int(0.35 * TARGET_FS)
        lt = np.arange(lfe_n, dtype=np.float32) / TARGET_FS
        lfe_pulse = (0.75 * np.sin(2.0 * np.pi * 60.0 * lt) * np.hanning(lfe_n)).astype(np.float32)
        t_lfe = int(3.5 * TARGET_FS)
        pcm6[t_lfe: t_lfe + lfe_n, 3] = lfe_pulse

        bursts = self.optical_encoder.encode_pcm6_to_bursts(pcm6)
        if bursts is None:
            raise RuntimeError("Błąd kodowania sygnału kalibracyjnego AC-3.")

        # Queue both simultaneously so sample 0 aligns
        self.optical_encoder.play_bursts(bursts, block_until_queued=True)
        for f in range(len(bursts)):
            self.height_queue.put(pcm2[f * AC3_FRAME_SAMPLES: (f + 1) * AC3_FRAME_SAMPLES])

        self.status_text = "Puszczono kalibrację: bip -> ćwierk W GÓRĘ (5.1) -> (1.0s) -> ćwierk W DÓŁ (Góra) -> puls LFE (Subwoofer)"

    def calibrate_with_pc_mic(self, mic_device_id: int) -> dict:
        """
        One-click AVR-style calibration using a connected PC microphone (e.g. Genesis Radium 600):
        Records 5.0 seconds at 48 kHz while simultaneously playing the 5.1 + Height + LFE sequence,
        then computes & saves exact delay (ms) and volume (dB)!
        """
        self.stop_playback()
        self.ensure_streams_open()
        if self.height_stream is None:
            raise RuntimeError("Wybierz najpierw osobne wyjście audio dla głośników górnych!")

        rec_sec = 5.0
        rec_samples = int(rec_sec * TARGET_FS)
        recorded = sd.rec(rec_samples, samplerate=TARGET_FS, channels=1, dtype="float32", device=int(mic_device_id))
        time.sleep(0.15)
        self.play_calibration_sequence()
        sd.wait()

        mono = recorded[:, 0].copy()
        result = analyze_calibration_array(mono, expected_gap_ms=1000.0)
        cfg = self.configure(
            height_delay_ms=result["recommendedDelayMs"],
            height_gain_db=result["recommendedGainDb"],
        )
        cfg["calibrated"] = True
        cfg["lastMeasureInfo"] = result["info"]
        save_calibration(cfg)
        return {"result": result, "config": cfg}

    def shutdown(self):
        self.stop_playback()
        if self.optical_encoder:
            self.optical_encoder.stop()
        self._close_height_stream()
