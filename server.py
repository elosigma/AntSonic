#!/usr/bin/env python3
"""
MyAtmos Local Wi-Fi Server (v1.0)
Serves the mobile Web Player (PWA), streams `.myatmos` packages with full HTTP Range support,
and provides a 1-click PC movie picker & converter right from the browser.
"""

import http.client
import json
import math
import mimetypes
import os
import re
import shutil
import socket
import struct
import subprocess
import sys
import tempfile
import threading
import time
import urllib.parse
import urllib.request
import uuid
import zipfile
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import addons_manager
import convert as converter
import updater
from cinema_engine import (
    Cinema512Engine,
    analyze_calibration_recording,
    list_input_devices,
    list_output_devices,
    save_calibration,
)
from live_capture import LiveCapture512Engine, get_default_loopback_index, list_loopback_devices

BASE_DIR = Path(__file__).resolve().parent
WEB_DIR = BASE_DIR / "web"
LIBRARY_DIR = BASE_DIR / "library"
def _detect_gdrive_root() -> Path:
    env_dir = os.environ.get("ANTSONIC_GDRIVE_DIR", "").strip()
    if env_dir:
        return Path(env_dir)
    for cand in (
        r"G:\Mój dysk\MyAtmos",
        r"H:\Mój dysk\MyAtmos",
        r"I:\Mój dysk\MyAtmos",
        r"G:\My Drive\MyAtmos",
        r"H:\My Drive\MyAtmos",
    ):
        p = Path(cand)
        if p.is_dir():
            return p
    return Path(r"G:\Mój dysk\MyAtmos")


GDRIVE_ROOT = _detect_gdrive_root()
GDRIVE_MOVIES_DIR = GDRIVE_ROOT / "Filmy"
CLOUD_CONFIG_PATH = BASE_DIR / "cloud_config.json"
DEFAULT_GDRIVE_FOLDER_URL = os.environ.get("ANTSONIC_GDRIVE_URL", "")


def _get_user_data_dir() -> Path:
    base = Path(os.environ.get("LOCALAPPDATA") or tempfile.gettempdir())
    d = base / "AntForge Technology" / "MyAtmosOS"
    d.mkdir(parents=True, exist_ok=True)
    return d


def _load_cloud_config() -> dict:
    default = {"gdriveFolderUrl": DEFAULT_GDRIVE_FOLDER_URL, "autoSyncGdrive": True}
    candidates = [
        _get_user_data_dir() / "cloud_config.json",
        CLOUD_CONFIG_PATH,
        Path(os.path.expandvars(r"%LOCALAPPDATA%\MyAtmosOS\cloud_config.json")),
    ]
    for cfg_path in candidates:
        try:
            if cfg_path.is_file():
                data = json.loads(cfg_path.read_text(encoding="utf-8"))
                if isinstance(data, dict):
                    default.update(data)
                    break
        except Exception:
            continue
    return default


def _save_cloud_config(cfg: dict) -> dict:
    clean = {
        "gdriveFolderUrl": str(cfg.get("gdriveFolderUrl") or "").strip()[:512],
        "autoSyncGdrive": bool(cfg.get("autoSyncGdrive", True)),
    }
    if clean["gdriveFolderUrl"] and not clean["gdriveFolderUrl"].startswith(("https://", "http://")):
        raise ValueError("Link do Dysku Google musi zaczynać się od https://")
    try:
        CLOUD_CONFIG_PATH.write_text(json.dumps(clean, indent=2, ensure_ascii=False), encoding="utf-8")
    except OSError:
        fallback = _get_user_data_dir() / "cloud_config.json"
        fallback.write_text(json.dumps(clean, indent=2, ensure_ascii=False), encoding="utf-8")
    return clean


def _update_gdrive_catalog():
    if not GDRIVE_MOVIES_DIR.is_dir():
        return
    try:
        entries = []
        for p in sorted(GDRIVE_MOVIES_DIR.glob("*.myatmos"), key=lambda x: x.stat().st_mtime, reverse=True):
            entries.append({
                "filename": p.name,
                "title": p.stem,
                "sizeMB": round(p.stat().st_size / (1024 * 1024), 2),
                "updatedAt": int(p.stat().st_mtime),
            })
        (GDRIVE_MOVIES_DIR / "catalog.json").write_text(
            json.dumps({"movies": entries}, indent=2, ensure_ascii=False),
            encoding="utf-8",
        )
    except Exception:
        pass


def sync_file_to_gdrive(src_path: Path, subfolder: str = "") -> Path | None:
    """Copy a converted/dubbed/lektor file into H:\\Mój dysk\\MyAtmos\\Filmy if Google Drive is mounted."""
    if not src_path.is_file() or not GDRIVE_ROOT.is_dir():
        return None
    try:
        dest_dir = GDRIVE_MOVIES_DIR / subfolder if subfolder else GDRIVE_MOVIES_DIR
        dest_dir.mkdir(parents=True, exist_ok=True)
        dest = dest_dir / src_path.name
        if dest.resolve() == src_path.resolve():
            return dest
        if not dest.is_file() or dest.stat().st_size != src_path.stat().st_size:
            shutil.copy2(src_path, dest)
        _update_gdrive_catalog()
        return dest
    except Exception as exc:
        print(f"[gdrive] Błąd synchronizacji {src_path.name}: {exc}")
        return None


def sync_all_library_to_gdrive() -> dict:
    if not GDRIVE_ROOT.is_dir():
        return {"ok": False, "error": f"Nie wykryto Dysku Google ({GDRIVE_ROOT})."}
    copied = []
    skipped = 0
    for lib_dir in _get_library_dirs():
        if not lib_dir.is_dir() or lib_dir.resolve() == GDRIVE_MOVIES_DIR.resolve():
            continue
        for p in lib_dir.glob("*.myatmos"):
            dest = GDRIVE_MOVIES_DIR / p.name
            GDRIVE_MOVIES_DIR.mkdir(parents=True, exist_ok=True)
            if dest.is_file() and dest.stat().st_size == p.stat().st_size:
                skipped += 1
                continue
            try:
                shutil.copy2(p, dest)
                copied.append(p.name)
            except Exception:
                pass
    _update_gdrive_catalog()
    return {
        "ok": True,
        "copied": copied,
        "skipped": skipped,
        "dir": str(GDRIVE_MOVIES_DIR),
    }


def _get_library_dirs() -> list[Path]:
    """Return all active library folders (local install + user's Desktop/MyAtmos/library + Google Drive Filmy)."""
    dirs: list[Path] = [LIBRARY_DIR.resolve()]
    shared_candidates = [
        Path(os.path.expandvars(r"%USERPROFILE%\Desktop\MyAtmos\library")),
        Path(os.path.expandvars(r"%USERPROFILE%\Videos\MyAtmos")),
        GDRIVE_MOVIES_DIR,
    ]
    for d in shared_candidates:
        try:
            rd = d.resolve()
            if rd.is_dir() and rd not in dirs:
                dirs.append(rd)
        except Exception:
            pass
    return dirs


def _get_writable_library_dir() -> Path:
    """Pick a writable library folder so conversions work even when installed in Program Files without admin."""
    for d in _get_library_dirs():
        try:
            d.mkdir(parents=True, exist_ok=True)
            probe = d / ".write_check"
            probe.write_text("ok", encoding="utf-8")
            probe.unlink(missing_ok=True)
            return d
        except OSError:
            continue
    fallback = Path(os.path.expandvars(r"%USERPROFILE%\Videos\MyAtmos"))
    fallback.mkdir(parents=True, exist_ok=True)
    return fallback


def _resolve_library_file(filename: str) -> Path | None:
    """Strictly resolve a `.myatmos` filename inside allowed library directories, blocking traversal and drive-relative paths."""
    if not isinstance(filename, str) or not filename:
        return None
    if any(ch in filename for ch in ("/", "\\", ":", "\x00")) or ".." in filename:
        return None
    if Path(filename).name != filename or not filename.lower().endswith(".myatmos"):
        return None
    for lib_root in _get_library_dirs():
        candidate = (lib_root / filename).resolve()
        if candidate.parent == lib_root and candidate.is_file():
            return candidate
    return None

# AutoDub Studio 5.1.2 (dedicated CUDA .venv subprocess on 127.0.0.1:8850)
def _find_autodub_dir() -> Path:
    candidates = (BASE_DIR / "dubbing", Path.home() / "Desktop" / "dubbing")
    for c in candidates:
        if (c / "app.py").is_file() and (c / ".venv" / "Scripts" / "python.exe").is_file():
            return c
    for c in candidates:
        if (c / "app.py").is_file():
            return c
    return Path.home() / "Desktop" / "dubbing"


AUTODUB_DIR = _find_autodub_dir()
AUTODUB_PYTHON = AUTODUB_DIR / ".venv" / "Scripts" / "python.exe"
AUTODUB_APP = AUTODUB_DIR / "app.py"
AUTODUB_HOST = "127.0.0.1"
AUTODUB_PORT = 8850
AUTODUB_URL = f"http://{AUTODUB_HOST}:{AUTODUB_PORT}"
CREATE_NO_WINDOW = 0x08000000 if os.name == "nt" else 0

AUTODUB_LOCK = threading.Lock()
AUTODUB_PROC: subprocess.Popen | None = None
AUTODUB_LOG_HANDLE = None


def is_autodub_listening() -> bool:
    try:
        with socket.create_connection((AUTODUB_HOST, AUTODUB_PORT), timeout=0.35):
            return True
    except OSError:
        return False


_LOCAL_HTTP_OPENER = urllib.request.build_opener(urllib.request.ProxyHandler({}))


def query_autodub_system_info(timeout: float = 1.5) -> dict | None:
    try:
        with _LOCAL_HTTP_OPENER.open(f"{AUTODUB_URL}/api/system-info", timeout=timeout) as r:
            if r.status == 200:
                return json.loads(r.read().decode("utf-8"))
    except Exception:
        return None
    return None


def ensure_autodub_running(wait_sec: float = 10.0) -> dict:
    """Start AutoDub Studio (.venv) silently in the background if port 8850 is not listening."""
    global AUTODUB_PROC, AUTODUB_LOG_HANDLE

    info = query_autodub_system_info(timeout=1.0)
    if info is not None:
        return {"ok": True, "url": AUTODUB_URL, "systemInfo": info}

    with AUTODUB_LOCK:
        if not is_autodub_listening():
            if not AUTODUB_PYTHON.is_file() or not AUTODUB_APP.is_file():
                return {
                    "ok": False,
                    "url": AUTODUB_URL,
                    "error": f"Nie znaleziono AutoDub Studio w {AUTODUB_DIR}",
                }
            if AUTODUB_PROC is None or AUTODUB_PROC.poll() is not None:
                try:
                    log_path = _get_user_data_dir() / "autodub.log"
                    AUTODUB_LOG_HANDLE = open(log_path, "ab")
                    log_target = AUTODUB_LOG_HANDLE
                except OSError:
                    AUTODUB_LOG_HANDLE = None
                    log_target = subprocess.DEVNULL
                AUTODUB_PROC = subprocess.Popen(
                    [str(AUTODUB_PYTHON), str(AUTODUB_APP)],
                    cwd=str(AUTODUB_DIR),
                    stdout=log_target,
                    stderr=log_target,
                    creationflags=CREATE_NO_WINDOW,
                )

    deadline = time.time() + wait_sec
    while time.time() < deadline:
        info = query_autodub_system_info(timeout=0.8)
        if info is not None:
            return {"ok": True, "url": AUTODUB_URL, "systemInfo": info}
        time.sleep(0.25)

    return {
        "ok": False,
        "url": AUTODUB_URL,
        "starting": True,
        "error": "Silnik AutoDub Studio uruchamia się (ładowanie PyTorch/CUDA)... Spróbuj za chwilę.",
    }


def stop_autodub():
    global AUTODUB_PROC, AUTODUB_LOG_HANDLE
    with AUTODUB_LOCK:
        if AUTODUB_PROC is not None and AUTODUB_PROC.poll() is None:
            try:
                AUTODUB_PROC.terminate()
                AUTODUB_PROC.wait(timeout=3.0)
            except Exception:
                try:
                    AUTODUB_PROC.kill()
                except Exception:
                    pass
        AUTODUB_PROC = None
        if AUTODUB_LOG_HANDLE is not None:
            try:
                AUTODUB_LOG_HANDLE.close()
            except Exception:
                pass
            AUTODUB_LOG_HANDLE = None


# Lektor Studio (offline GPU Polish voice-over subprocess on 127.0.0.1:8860)
LEKTOR_HOST = "127.0.0.1"
LEKTOR_PORT = 8860
LEKTOR_URL = f"http://{LEKTOR_HOST}:{LEKTOR_PORT}"
LEKTOR_LOCK = threading.Lock()
LEKTOR_PROC: subprocess.Popen | None = None
LEKTOR_LOG_HANDLE = None

_LEKTOR_ALLOWED_EXACT = {
    "system",
    "probe",
    "jobs",
    "jobs/cancel",
    "events",
    "voices",
    "voices/import",
    "voices/preview",
    "settings",
    "models/status",
    "models/download",
    "dialog/pick-video",
    "dialog/pick-audio",
    "dialog/pick-folder",
    "dialog/pick-subtitle",
}
_LEKTOR_ALLOWED_PATTERNS = (
    re.compile(r"^jobs/[A-Za-z0-9_-]{1,64}$"),
    re.compile(r"^jobs/[A-Za-z0-9_-]{1,64}/(resume|open-folder|play)$"),
    re.compile(r"^voices/[A-Za-z0-9_-]{1,64}$"),
)


def _find_lektor_python() -> Path | None:
    candidates = [
        BASE_DIR / ".venv_lektor" / "Scripts" / "python.exe",
        Path.home() / "Desktop" / "lektor-studio" / ".venv" / "Scripts" / "python.exe",
        BASE_DIR / ".venv" / "Scripts" / "python.exe",
    ]
    for p in candidates:
        if p.is_file():
            return p
    return None


def is_lektor_listening() -> bool:
    try:
        with socket.create_connection((LEKTOR_HOST, LEKTOR_PORT), timeout=0.35):
            return True
    except OSError:
        return False


def query_lektor_system(timeout: float = 1.5) -> dict | None:
    try:
        with _LOCAL_HTTP_OPENER.open(f"{LEKTOR_URL}/api/system", timeout=timeout) as r:
            if r.status == 200:
                return json.loads(r.read().decode("utf-8"))
    except Exception:
        return None
    return None


def query_autodub_busy() -> bool:
    if not is_autodub_listening():
        return False
    try:
        with _LOCAL_HTTP_OPENER.open(f"{AUTODUB_URL}/api/status", timeout=1.2) as r:
            if r.status == 200:
                data = json.loads(r.read().decode("utf-8"))
                return bool(data.get("busy"))
    except Exception:
        return False
    return False


def query_lektor_busy() -> bool:
    if not is_lektor_listening():
        return False
    try:
        with _LOCAL_HTTP_OPENER.open(f"{LEKTOR_URL}/api/system", timeout=1.5) as r:
            if r.status == 200:
                data = json.loads(r.read().decode("utf-8"))
                return bool(data.get("running") or data.get("active_job_id"))
    except Exception:
        return False
    return False


def ensure_lektor_running(wait_sec: float = 25.0) -> dict:
    """Start Lektor Studio (CUDA .venv) silently in the background if port 8860 is not listening."""
    global LEKTOR_PROC, LEKTOR_LOG_HANDLE

    info = query_lektor_system(timeout=2.5)
    if info is not None:
        return {"ok": True, "url": LEKTOR_URL, "system": info}

    with LEKTOR_LOCK:
        if not is_lektor_listening():
            py_exe = _find_lektor_python()
            if py_exe is None:
                return {
                    "ok": False,
                    "url": LEKTOR_URL,
                    "error": "Nie znaleziono środowiska Python GPU dla Lektor Studio (.venv).",
                }
            if not (BASE_DIR / "lektor_studio" / "server_entry.py").is_file():
                return {
                    "ok": False,
                    "url": LEKTOR_URL,
                    "error": "Brak pakietu lektor_studio w folderze MyAtmos.",
                }
            if LEKTOR_PROC is None or LEKTOR_PROC.poll() is not None:
                try:
                    log_path = _get_user_data_dir() / "lektor.log"
                    LEKTOR_LOG_HANDLE = open(log_path, "ab")
                    log_target = LEKTOR_LOG_HANDLE
                except OSError:
                    LEKTOR_LOG_HANDLE = None
                    log_target = subprocess.DEVNULL
                env = os.environ.copy()
                env["PYTHONPATH"] = str(BASE_DIR) + (os.pathsep + env["PYTHONPATH"] if env.get("PYTHONPATH") else "")
                env["PYTHONUTF8"] = "1"
                LEKTOR_PROC = subprocess.Popen(
                    [str(py_exe), "-m", "lektor_studio.server_entry"],
                    cwd=str(BASE_DIR),
                    env=env,
                    stdout=log_target,
                    stderr=log_target,
                    creationflags=CREATE_NO_WINDOW,
                )

    deadline = time.time() + wait_sec
    while time.time() < deadline:
        if is_lektor_listening():
            info = query_lektor_system(timeout=4.0)
            if info is not None:
                return {"ok": True, "url": LEKTOR_URL, "system": info}
        time.sleep(0.3)

    return {
        "ok": False,
        "url": LEKTOR_URL,
        "starting": True,
        "error": "Silnik Lektor AI uruchamia się (ładowanie środowiska CUDA)... Spróbuj za chwilę.",
    }


def stop_lektor():
    global LEKTOR_PROC, LEKTOR_LOG_HANDLE
    with LEKTOR_LOCK:
        if LEKTOR_PROC is not None and LEKTOR_PROC.poll() is None:
            try:
                LEKTOR_PROC.terminate()
                LEKTOR_PROC.wait(timeout=3.0)
            except Exception:
                try:
                    LEKTOR_PROC.kill()
                except Exception:
                    pass
        LEKTOR_PROC = None
        if LEKTOR_LOG_HANDLE is not None:
            try:
                LEKTOR_LOG_HANDLE.close()
            except Exception:
                pass
            LEKTOR_LOG_HANDLE = None

CINEMA_ENGINE = Cinema512Engine()
LIVE_ENGINE = LiveCapture512Engine(CINEMA_ENGINE)

SCREEN_LOCK = threading.Lock()
SCREEN_STATE = {
    "version": 1,
    "mode": "idle",        # "idle" | "myatmos"
    "filename": "",
    "title": "",
    "playing": False,
    "seekSec": 0.0,
}

CONVERT_LOCK = threading.Lock()
CONVERT_STATE = {
    "busy": False,
    "filename": "",
    "stage": "",
    "error": "",
    "lastOutput": "",
    "channelActivity": None,
}


# YouTube-style progressive live MP4/MKV -> 5.1.2 chunked streaming session
STREAM_LOCK = threading.Lock()
ACTIVE_STREAM = None


class LiveStreamSession:
    """Progressive chunked 5.1.2 transcoder for ordinary MP4/MKV files (YouTube-style buffer bar)."""

    def __init__(self, input_path: Path, chunk_sec: float = 10.0):
        self.id = uuid.uuid4().hex[:12]
        self.input_path = input_path.resolve()
        self.title = input_path.stem
        self.chunk_sec = float(chunk_sec)
        self.tmp_dir = Path(tempfile.mkdtemp(prefix=f"myatmos_stream_{self.id}_"))
        self.stop_event = threading.Event()
        self.lock = threading.Lock()

        info = converter.probe_media(self.input_path)
        video_stream, audio_stream = converter.detect_streams(info)
        if audio_stream is None:
            self.cleanup()
            raise RuntimeError("Wybrany plik nie zawiera ścieżki audio.")

        self.duration = max(0.5, float(info.get("format", {}).get("duration", 0.0) or 0.0))
        self.audio_idx = int(audio_stream["index"])
        self.channels = int(audio_stream.get("channels", 2) or 2)
        self.audio_codec = (audio_stream.get("codec_name") or "").lower()
        self.video_stream = video_stream
        self.has_video = video_stream is not None
        self.total_chunks = max(1, int(math.ceil(self.duration / self.chunk_sec)))
        self.ready_chunks: set[int] = set()
        self.buffered_sec = 0.0
        self.done = False
        self.error = ""

        # Direct video streaming for MP4/M4V/MOV, or fast remux to MP4 for MKV
        ext = self.input_path.suffix.lower()
        self.video_path: Path | None = None
        self.video_ready = False
        if self.has_video:
            if ext in (".mp4", ".m4v", ".mov"):
                self.video_path = self.input_path
                self.video_ready = True
            else:
                self.video_path = self.tmp_dir / "video.mp4"
                threading.Thread(target=self._remux_video_worker, daemon=True).start()

        self.worker = threading.Thread(target=self._chunk_worker, daemon=True)
        self.worker.start()

    def _remux_video_worker(self):
        try:
            assert self.video_path is not None and self.video_stream is not None
            v_idx = int(self.video_stream["index"])
            v_codec = (self.video_stream.get("codec_name") or "").lower()
            cmd = [converter._resolve_ffmpeg_bin("ffmpeg"), "-v", "error", "-y", "-i", str(self.input_path), "-map", f"0:{v_idx}", "-an", "-sn"]
            if v_codec in ("h264", "avc1", "hevc", "h265"):
                cmd += ["-c:v", "copy"]
                if v_codec in ("hevc", "h265"):
                    cmd += ["-tag:v", "hvc1"]
            else:
                cmd += ["-c:v", "libx264", "-preset", "veryfast", "-crf", "23", "-pix_fmt", "yuv420p"]
            cmd += ["-movflags", "+faststart", str(self.video_path)]
            subprocess.run(cmd, check=True, capture_output=True, creationflags=CREATE_NO_WINDOW)
            with self.lock:
                self.video_ready = True
        except Exception as exc:
            with self.lock:
                self.error = f"Błąd przygotowania wideo: {exc}"

    def _chunk_worker(self):
        try:
            for idx in range(self.total_chunks):
                if self.stop_event.is_set():
                    return
                start_sec = idx * self.chunk_sec
                dur = min(self.chunk_sec, max(0.25, self.duration - start_sec))
                c_dir = self.tmp_dir / f"chunk_{idx:04d}"
                converter.encode_chunk_stems(
                    self.input_path,
                    self.audio_idx,
                    self.channels,
                    start_sec,
                    dur,
                    c_dir,
                )
                with self.lock:
                    self.ready_chunks.add(idx)
                    # Contiguous buffered seconds from 0
                    contig = 0
                    while contig in self.ready_chunks:
                        contig += 1
                    self.buffered_sec = min(self.duration, contig * self.chunk_sec)
            with self.lock:
                self.buffered_sec = self.duration
                self.done = True
        except Exception as exc:
            with self.lock:
                self.error = str(exc)

    def get_chunk_file(self, idx: int, stem_key: str) -> Path | None:
        stem_names = {
            "front": "stem_front.m4a",
            "center_lfe": "stem_center_lfe.m4a",
            "surround": "stem_surround.m4a",
            "height": "stem_height.m4a",
        }
        fn = stem_names.get(stem_key)
        if fn is None or idx < 0 or idx >= self.total_chunks:
            return None
        with self.lock:
            if idx not in self.ready_chunks:
                return None
        p = self.tmp_dir / f"chunk_{idx:04d}" / fn
        return p if p.is_file() else None

    def snapshot(self) -> dict:
        with self.lock:
            pct = round(min(100.0, (self.buffered_sec / self.duration) * 100.0), 1) if self.duration > 0 else 0.0
            return {
                "ok": True,
                "sessionId": self.id,
                "title": self.title,
                "filename": self.input_path.name,
                "duration": round(self.duration, 3),
                "chunkSec": self.chunk_sec,
                "totalChunks": self.total_chunks,
                "readyChunks": len(self.ready_chunks),
                "bufferedSec": round(self.buffered_sec, 2),
                "bufferedPct": pct,
                "hasVideo": self.has_video,
                "videoReady": self.video_ready,
                "audioCodec": self.audio_codec,
                "channels": self.channels,
                "done": self.done,
                "error": self.error,
            }

    def cleanup(self):
        self.stop_event.set()
        try:
            if self.tmp_dir.exists():
                shutil.rmtree(self.tmp_dir, ignore_errors=True)
        except Exception:
            pass


def stop_active_stream():
    global ACTIVE_STREAM
    with STREAM_LOCK:
        if ACTIVE_STREAM is not None:
            ACTIVE_STREAM.cleanup()
            ACTIVE_STREAM = None


def get_lan_ip() -> str:
    try:
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
            s.connect(("8.8.8.8", 80))
            return s.getsockname()[0]
    except Exception:
        return "127.0.0.1"


def pick_movie_dialog() -> str:
    """Open a native Windows file picker dialog on the PC (immune to PyInstaller TCL_LIBRARY leaks)."""
    for k in ("TCL_LIBRARY", "TK_LIBRARY", "TIX_LIBRARY"):
        val = os.environ.get(k, "")
        if val and ("_MEI" in val or not os.path.isdir(val)):
            os.environ.pop(k, None)
    if os.name == "nt":
        ps = (
            "[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; "
            "Add-Type -AssemblyName System.Windows.Forms; "
            "$f = New-Object System.Windows.Forms.Form; $f.TopMost = $true; $f.StartPosition = 'CenterScreen'; "
            "$f.ShowInTaskbar = $false; $f.Opacity = 0; $f.Show(); $f.Activate(); "
            "$d = New-Object System.Windows.Forms.OpenFileDialog; "
            "$d.Title = 'Wybierz film (MKV / MP4 / Dolby Atmos)'; "
            "$d.Filter = 'Filmy i audio|*.mkv;*.mp4;*.mov;*.m4v;*.eac3;*.ec3;*.ac3;*.thd;*.m4a;*.wav;*.flac|Wszystkie pliki|*.*'; "
            "if ($d.ShowDialog($f) -eq 'OK') { [Console]::Out.Write($d.FileName) }; "
            "$f.Close(); $f.Dispose()"
        )
        res = subprocess.run(
            ["powershell", "-NoProfile", "-STA", "-Command", ps],
            capture_output=True, text=True, encoding="utf-8", errors="replace",
            creationflags=CREATE_NO_WINDOW,
        )
        return (res.stdout or "").strip()

    try:
        import tkinter as tk
        from tkinter import filedialog

        root = tk.Tk()
        root.withdraw()
        root.attributes("-topmost", True)
        path = filedialog.askopenfilename(
            title="Wybierz film z Dolby Atmos / 5.1 do przerobienia",
            filetypes=[
                ("Filmy i audio", "*.mkv *.mp4 *.mov *.m4v *.eac3 *.ec3 *.ac3 *.m4a *.wav *.flac"),
                ("Wszystkie pliki", "*.*"),
            ],
        )
        root.destroy()
        return path or ""
    except Exception:
        return ""


def run_conversion_job(in_path: Path, video_mode: str = "copy"):
    out_path = _get_writable_library_dir() / f"{in_path.stem}.myatmos"
    mode = converter.normalize_video_mode(video_mode)
    mode_lbl = converter.VIDEO_MODES.get(mode, {}).get("label", mode)

    def _on_progress(pct: int, msg: str):
        with CONVERT_LOCK:
            CONVERT_STATE["progress"] = max(0, min(99, int(pct)))
            CONVERT_STATE["stage"] = msg

    try:
        with CONVERT_LOCK:
            CONVERT_STATE.update({
                "busy": True,
                "filename": in_path.name,
                "progress": 3,
                "stage": f"Uruchamianie konwersji 5.1.2 [{mode_lbl}]...",
                "error": "",
            })
        converter.convert_file(in_path, out_path, video_mode=mode, progress_cb=_on_progress)
        with CONVERT_LOCK:
            CONVERT_STATE["progress"] = 94
            CONVERT_STATE["stage"] = "Analizowanie aktywności 8 kanałów (5.1.2)..."
        activity = None
        try:
            activity = converter.analyze_8ch_activity(out_path)
        except Exception:
            activity = None
        size_mb = round(out_path.stat().st_size / (1024 * 1024), 2)
        if _load_cloud_config().get("autoSyncGdrive", True):
            threading.Thread(target=sync_file_to_gdrive, args=(out_path,), daemon=True).start()
        with CONVERT_LOCK:
            CONVERT_STATE.update({
                "busy": False,
                "progress": 100,
                "stage": f"Gotowe! Utworzono {out_path.name} ({size_mb} MB) + synchronizacja Google Drive",
                "lastOutput": out_path.name,
                "channelActivity": activity,
            })
    except Exception as e:
        with CONVERT_LOCK:
            CONVERT_STATE.update({
                "busy": False,
                "progress": 0,
                "stage": "",
                "error": str(e),
            })


# YouTube audio stream URL cache (video_id -> (expires_at, direct_url, content_type, title))
YT_STREAM_CACHE: dict[str, tuple[float, str, str, str]] = {}
YT_STREAM_LOCK = threading.Lock()


def _yt_search_tracks(query: str, limit: int = 8) -> list[dict]:
    try:
        import yt_dlp
    except ImportError:
        raise RuntimeError("Brak pakietu yt-dlp — użyj okna przeglądarki YouTube / Spotify powyżej.")
    opts = {
        "quiet": True,
        "no_warnings": True,
        "extract_flat": True,
        "skip_download": True,
    }
    with yt_dlp.YoutubeDL(opts) as ydl:
        info = ydl.extract_info(f"ytsearch{limit}:{query}", download=False)
    entries = (info or {}).get("entries") or []
    results = []
    for e in entries:
        if not e:
            continue
        vid = str(e.get("id") or "").strip()
        if not vid:
            continue
        thumbs = e.get("thumbnails") or []
        thumb = thumbs[-1].get("url", "") if thumbs else f"https://i.ytimg.com/vi/{vid}/hqdefault.jpg"
        results.append({
            "id": vid,
            "title": str(e.get("title") or "Bez tytułu"),
            "channel": str(e.get("channel") or e.get("uploader") or ""),
            "duration": int(e.get("duration") or 0),
            "thumbnail": thumb,
            "url": f"https://www.youtube.com/watch?v={vid}",
        })
    return results


def _yt_resolve_audio_url(video_id: str) -> tuple[str, str, str]:
    now = time.time()
    with YT_STREAM_LOCK:
        cached = YT_STREAM_CACHE.get(video_id)
        if cached and cached[0] > now:
            return cached[1], cached[2], cached[3]
    try:
        import yt_dlp
    except ImportError:
        raise RuntimeError("Brak pakietu yt-dlp.")
    opts = {
        "quiet": True,
        "no_warnings": True,
        "format": "bestaudio[ext=m4a]/bestaudio[ext=webm]/bestaudio/best",
        "noplaylist": True,
    }
    with yt_dlp.YoutubeDL(opts) as ydl:
        info = ydl.extract_info(f"https://www.youtube.com/watch?v={video_id}", download=False)
    direct_url = str((info or {}).get("url") or "")
    if not direct_url:
        raise RuntimeError("Nie udało się pobrać strumienia audio z YouTube.")
    ext = str((info or {}).get("ext") or "m4a").lower()
    ctype = "audio/mp4" if ext in ("m4a", "mp4") else ("audio/webm" if ext == "webm" else "audio/mpeg")
    title = str((info or {}).get("title") or video_id)
    with YT_STREAM_LOCK:
        YT_STREAM_CACHE[video_id] = (now + 1200.0, direct_url, ctype, title)
    return direct_url, ctype, title


def _open_embedded_browser_window(url: str, title: str = "") -> None:
    clean_url = str(url or "").strip()
    if not clean_url:
        clean_url = "https://www.youtube.com"
    if not clean_url.startswith(("https://", "http://")):
        clean_url = "https://" + clean_url
    script = BASE_DIR / "browser_window.py"
    if not script.is_file():
        raise FileNotFoundError(f"Brak pliku {script.name}")
    py_exe = Path(sys.executable)
    pyw = py_exe.with_name("pythonw.exe")
    launcher = str(pyw if pyw.is_file() else py_exe)
    env = os.environ.copy()
    for k in ("TCL_LIBRARY", "TK_LIBRARY", "TIX_LIBRARY", "PYTHONHOME", "_MEIPASS", "_MEIPASS2"):
        env.pop(k, None)
    win_title = title or "MyAtmos Przeglądarka — YouTube / Spotify (5.1.2)"
    subprocess.Popen(
        [launcher, str(script), clean_url, win_title],
        cwd=str(BASE_DIR),
        env=env,
        creationflags=CREATE_NO_WINDOW,
    )


EXPORT_DIR = Path.home() / "Videos" / "MyAtmos_Export"


def run_export_downmix_job(zip_path: Path, layout: str = "5.1"):
    norm_layout = "stereo" if str(layout or "").strip().lower() in ("stereo", "2.0", "2") else "5.1"
    label = "5.1 (Dolby Digital AC-3)" if norm_layout == "5.1" else "Stereo 2.0 (AAC)"
    try:
        with CONVERT_LOCK:
            CONVERT_STATE.update({
                "busy": True,
                "filename": zip_path.name,
                "stage": f"Konwertowanie {zip_path.name} → {label}...",
                "error": "",
                "exportPath": "",
            })
        res = converter.export_myatmos_downmix(zip_path, EXPORT_DIR, layout=norm_layout)
        with CONVERT_LOCK:
            CONVERT_STATE.update({
                "busy": False,
                "stage": f"Gotowe! Zapisano {res['filename']} ({res['sizeMB']} MB) w {EXPORT_DIR}",
                "lastOutput": res["filename"],
                "exportPath": res["outputPath"],
            })
    except Exception as e:
        with CONVERT_LOCK:
            CONVERT_STATE.update({
                "busy": False,
                "stage": "",
                "error": str(e),
            })


def run_compress_existing_job(zip_path: Path, video_mode: str = "h264_compact"):
    mode = converter.normalize_video_mode(video_mode)
    if mode == "copy":
        mode = "h264_compact"
    mode_lbl = converter.VIDEO_MODES.get(mode, {}).get("label", mode)
    try:
        with CONVERT_LOCK:
            CONVERT_STATE.update({
                "busy": True,
                "filename": zip_path.name,
                "stage": f"Kompresja GPU NVENC [{mode_lbl}] (audio 5.1.2 nietknięte)...",
                "error": "",
            })
        stats = converter.compress_myatmos_package(zip_path, video_mode=mode)
        if _load_cloud_config().get("autoSyncGdrive", True):
            threading.Thread(target=sync_file_to_gdrive, args=(zip_path,), daemon=True).start()
        with CONVERT_LOCK:
            CONVERT_STATE.update({
                "busy": False,
                "stage": (
                    f"Skompresowano {stats['filename']}: {stats['beforeMB']} MB → {stats['afterMB']} MB "
                    f"(oszczędzono {stats['savedMB']} MB, {stats['ratio']}×)"
                ),
                "lastOutput": stats["filename"],
            })
    except Exception as e:
        with CONVERT_LOCK:
            CONVERT_STATE.update({
                "busy": False,
                "stage": "",
                "error": str(e),
            })


def list_windows_displays() -> list[dict]:
    """Enumerate all connected Windows monitors/TVs with pixel coordinates and primary flag."""
    displays: list[dict] = []
    if os.name != "nt":
        return [{"index": 0, "name": "Ekran 1 (Główny)", "x": 0, "y": 0, "width": 1920, "height": 1080, "primary": True}]
    try:
        import ctypes
        from ctypes import wintypes

        class RECT(ctypes.Structure):
            _fields_ = [("left", wintypes.LONG), ("top", wintypes.LONG), ("right", wintypes.LONG), ("bottom", wintypes.LONG)]

        class MONITORINFOEXW(ctypes.Structure):
            _fields_ = [
                ("cbSize", wintypes.DWORD),
                ("rcMonitor", RECT),
                ("rcWork", RECT),
                ("dwFlags", wintypes.DWORD),
                ("szDevice", wintypes.WCHAR * 32),
            ]

        MONITORENUMPROC = ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HMONITOR, wintypes.HDC, ctypes.POINTER(RECT), wintypes.LPARAM)
        user32 = ctypes.windll.user32

        def _cb(hmon, _hdc, _lprect, _lparam):
            mi = MONITORINFOEXW()
            mi.cbSize = ctypes.sizeof(MONITORINFOEXW)
            if user32.GetMonitorInfoW(hmon, ctypes.byref(mi)):
                r = mi.rcMonitor
                w = int(r.right - r.left)
                h = int(r.bottom - r.top)
                is_primary = bool(mi.dwFlags & 1)
                idx = len(displays)
                dev = mi.szDevice.replace("\\\\.\\", "") or f"DISPLAY{idx + 1}"
                tag = "Główny" if is_primary else "Zewnętrzny / TV"
                displays.append({
                    "index": idx,
                    "device": dev,
                    "name": f"Ekran {idx + 1} — {tag} ({w}x{h})",
                    "x": int(r.left),
                    "y": int(r.top),
                    "width": w,
                    "height": h,
                    "primary": is_primary,
                })
            return True

        user32.EnumDisplayMonitors(0, 0, MONITORENUMPROC(_cb), 0)
    except Exception:
        pass
    if not displays:
        displays.append({"index": 0, "device": "DISPLAY1", "name": "Ekran 1 — Główny", "x": 0, "y": 0, "width": 1920, "height": 1080, "primary": True})
    return displays


def open_screen_on_display(display_index: int, port: int) -> dict:
    """Open MyAtmos /screen cinema window directly on the chosen Windows monitor/TV."""
    displays = list_windows_displays()
    chosen = next((d for d in displays if d["index"] == display_index), displays[-1])
    url = f"http://127.0.0.1:{port}/screen"
    browser_candidates = [
        Path(r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe"),
        Path(r"C:\Program Files\Microsoft\Edge\Application\msedge.exe"),
        Path(r"C:\Program Files\Google\Chrome\Application\chrome.exe"),
        Path(r"C:\Program Files (x86)\Google\Chrome\Application\chrome.exe"),
    ]
    browser = next((p for p in browser_candidates if p.is_file()), None)
    if browser:
        profile_dir = BASE_DIR / ".screen_profile"
        profile_dir.mkdir(parents=True, exist_ok=True)
        args = [
            str(browser),
            f"--user-data-dir={profile_dir}",
            f"--app={url}",
            f"--window-position={chosen['x']},{chosen['y']}",
            f"--window-size={chosen['width']},{chosen['height']}",
            "--start-fullscreen",
        ]
        subprocess.Popen(args, creationflags=CREATE_NO_WINDOW)
        return {"ok": True, "display": chosen, "url": url}
    import webbrowser
    webbrowser.open(url)
    return {"ok": True, "display": chosen, "url": url}


def get_stored_zip_member_span(zip_path: Path, member_name: str) -> tuple[int, int] | None:
    """Return (data_offset, data_size) inside a ZIP_STORED archive for zero-copy streaming."""
    with zipfile.ZipFile(zip_path, "r") as zf:
        try:
            info = zf.getinfo(member_name)
        except KeyError:
            return None
        if info.compress_type != zipfile.ZIP_STORED:
            return None
        with open(zip_path, "rb") as f:
            f.seek(info.header_offset + 26)
            name_len, extra_len = struct.unpack("<HH", f.read(4))
            data_offset = info.header_offset + 30 + name_len + extra_len
            return data_offset, info.file_size


class MyAtmosHandler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, format, *args):
        print(f"[http] {self.address_string()} - {format % args}")

    def send_security_headers(self):
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("X-Frame-Options", "SAMEORIGIN")
        self.send_header("Referrer-Policy", "no-referrer")

    def is_localhost_client(self) -> bool:
        host = self.client_address[0] if self.client_address else ""
        return host in ("127.0.0.1", "::1", "localhost")

    def send_json(self, obj, status=HTTPStatus.OK):
        data = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store, no-cache, must-revalidate, max-age=0")
        self.send_security_headers()
        self.end_headers()
        self.wfile.write(data)

    def read_json_body(self, max_bytes: int = 1024 * 1024) -> dict:
        raw_len = self.headers.get("Content-Length", "0")
        try:
            length = int(raw_len)
        except ValueError as exc:
            raise ValueError("Nieprawidłowy nagłówek Content-Length.") from exc
        if length <= 0:
            return {}
        if length > max_bytes:
            raise ValueError(f"Żądanie JSON za duże (limit {max_bytes} bajtów).")
        raw = self.rfile.read(length)
        data = json.loads(raw.decode("utf-8"))
        if not isinstance(data, dict):
            raise ValueError("Oczekiwano obiektu JSON.")
        return data

    def proxy_autodub(self, method: str, subpath: str, query: str = ""):
        """Transparent localhost proxy from MyAtmos (:8800) to AutoDub Studio (:8850) for native UI embedding."""
        if not self.is_localhost_client():
            return self.send_json({"ok": False, "detail": "Operacja AutoDub dozwolona tylko lokalnie."}, HTTPStatus.FORBIDDEN)
        allowed = {"system-info", "status", "pick-file", "inspect-path", "upload-temp", "start", "open-output-folder", "auto-analyze"}
        clean_sub = subpath.strip("/")
        if clean_sub not in allowed:
            return self.send_json({"ok": False, "detail": "Nieznany endpoint AutoDub."}, HTTPStatus.NOT_FOUND)

        if clean_sub == "start" and method == "POST" and query_lektor_busy():
            return self.send_json(
                {"ok": False, "detail": "Trwa zadanie Lektor AI na GPU (8 GB VRAM). Zakończ lub anuluj lektora przed startem AutoDub."},
                HTTPStatus.CONFLICT,
            )

        health = ensure_autodub_running(wait_sec=10.0)
        if not health.get("ok"):
            return self.send_json({"ok": False, "detail": health.get("error", "AutoDub niedostępny.")}, HTTPStatus.SERVICE_UNAVAILABLE)

        target_url = f"{AUTODUB_URL}/api/{clean_sub}" + (f"?{query}" if query else "")
        body_bytes = None
        headers = {}
        if method == "POST":
            max_len = 1600 * 1024 * 1024 if clean_sub == "upload-temp" else 2 * 1024 * 1024
            try:
                length = int(self.headers.get("Content-Length", "0"))
            except ValueError:
                return self.send_json({"ok": False, "detail": "Nieprawidłowy Content-Length."}, HTTPStatus.BAD_REQUEST)
            if length > max_len:
                return self.send_json({"ok": False, "detail": "Przekroczono maksymalny rozmiar żądania."}, HTTPStatus.REQUEST_ENTITY_TOO_LARGE)
            if length > 0:
                body_bytes = self.rfile.read(length)
            ctype = self.headers.get("Content-Type")
            if ctype:
                headers["Content-Type"] = ctype

        req = urllib.request.Request(target_url, data=body_bytes, headers=headers, method=method)
        if clean_sub in ("pick-file", "upload-temp", "auto-analyze"):
            timeout_sec = 600.0
        elif clean_sub in ("inspect-path", "start"):
            timeout_sec = 120.0
        else:
            timeout_sec = 30.0
        try:
            with _LOCAL_HTTP_OPENER.open(req, timeout=timeout_sec) as resp:
                resp_data = resp.read()
                resp_ctype = resp.headers.get("Content-Type", "application/json; charset=utf-8")
                self.send_response(resp.status)
                self.send_header("Content-Type", resp_ctype)
                self.send_header("Content-Length", str(len(resp_data)))
                self.send_header("Cache-Control", "no-store, no-cache, must-revalidate, max-age=0")
                self.send_security_headers()
                self.end_headers()
                self.wfile.write(resp_data)
        except urllib.error.HTTPError as he:
            err_data = he.read() or json.dumps({"detail": str(he)}).encode("utf-8")
            self.send_response(he.code)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(err_data)))
            self.send_security_headers()
            self.end_headers()
            self.wfile.write(err_data)
        except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
            return
        except Exception as exc:
            self.send_json({"ok": False, "detail": f"Błąd komunikacji z AutoDub (:8850): {exc}"}, HTTPStatus.BAD_GATEWAY)

    def _is_lektor_subpath_allowed(self, clean_sub: str) -> bool:
        if not clean_sub or ".." in clean_sub or "\\" in clean_sub or "\x00" in clean_sub:
            return False
        if clean_sub in _LEKTOR_ALLOWED_EXACT:
            return True
        return any(pat.match(clean_sub) for pat in _LEKTOR_ALLOWED_PATTERNS)

    def _proxy_lektor_sse(self, query: str = ""):
        target_path = "/api/events" + (f"?{query}" if query else "")
        conn = http.client.HTTPConnection(LEKTOR_HOST, LEKTOR_PORT, timeout=30.0)
        try:
            conn.request("GET", target_path, headers={"Accept": "text/event-stream", "Cache-Control": "no-cache"})
            resp = conn.getresponse()
            if resp.status != 200:
                err = resp.read() or b'{"detail":"SSE error"}'
                self.send_response(resp.status)
                self.send_header("Content-Type", "application/json; charset=utf-8")
                self.send_header("Content-Length", str(len(err)))
                self.send_security_headers()
                self.end_headers()
                self.wfile.write(err)
                return
            self.send_response(HTTPStatus.OK)
            self.send_header("Content-Type", "text/event-stream; charset=utf-8")
            self.send_header("Cache-Control", "no-store, no-cache, must-revalidate, max-age=0")
            self.send_header("Connection", "keep-alive")
            self.send_header("X-Accel-Buffering", "no")
            self.send_security_headers()
            self.end_headers()
            while True:
                line = resp.fp.readline()
                if not line:
                    break
                self.wfile.write(line)
                self.wfile.flush()
        except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError, TimeoutError, OSError):
            pass
        finally:
            try:
                conn.close()
            except Exception:
                pass

    def proxy_lektor(self, method: str, subpath: str, query: str = ""):
        """Transparent localhost proxy from MyAtmos (:8800) to Lektor Studio (:8860)."""
        if not self.is_localhost_client():
            return self.send_json({"ok": False, "detail": "Operacja Lektor AI dozwolona tylko lokalnie."}, HTTPStatus.FORBIDDEN)

        clean_sub = subpath.strip("/")
        if not self._is_lektor_subpath_allowed(clean_sub):
            return self.send_json({"ok": False, "detail": "Nieznany lub niedozwolony endpoint Lektor AI."}, HTTPStatus.NOT_FOUND)

        if method == "POST" and (clean_sub == "jobs" or clean_sub.endswith("/resume")):
            if query_autodub_busy():
                return self.send_json(
                    {"ok": False, "detail": "Trwa zadanie AutoDub 5.1.2 na GPU (8 GB VRAM). Poczekaj na zakończenie dubbingu przed startem Lektora AI."},
                    HTTPStatus.CONFLICT,
                )

        health = ensure_lektor_running(wait_sec=25.0)
        if not health.get("ok"):
            return self.send_json({"ok": False, "detail": health.get("error", "Lektor AI niedostępny.")}, HTTPStatus.SERVICE_UNAVAILABLE)

        if method == "GET" and clean_sub == "events":
            return self._proxy_lektor_sse(query)

        target_url = f"{LEKTOR_URL}/api/{clean_sub}" + (f"?{query}" if query else "")
        body_bytes = None
        headers = {}
        if method in ("POST", "PUT", "PATCH"):
            max_len = 55 * 1024 * 1024 if clean_sub == "voices/import" else 4 * 1024 * 1024
            try:
                length = int(self.headers.get("Content-Length", "0"))
            except ValueError:
                return self.send_json({"ok": False, "detail": "Nieprawidłowy Content-Length."}, HTTPStatus.BAD_REQUEST)
            if length > max_len:
                return self.send_json({"ok": False, "detail": "Przekroczono maksymalny rozmiar żądania."}, HTTPStatus.REQUEST_ENTITY_TOO_LARGE)
            if length > 0:
                body_bytes = self.rfile.read(length)
            ctype = self.headers.get("Content-Type")
            if ctype:
                headers["Content-Type"] = ctype

        req = urllib.request.Request(target_url, data=body_bytes, headers=headers, method=method)
        if clean_sub.startswith("dialog/"):
            timeout_sec = 300.0
        elif clean_sub == "voices/preview":
            timeout_sec = 180.0
        elif clean_sub in ("voices/import", "models/download"):
            timeout_sec = 120.0
        else:
            timeout_sec = 30.0

        try:
            with _LOCAL_HTTP_OPENER.open(req, timeout=timeout_sec) as resp:
                resp_data = resp.read()
                resp_ctype = resp.headers.get("Content-Type", "application/json; charset=utf-8")
                self.send_response(resp.status)
                self.send_header("Content-Type", resp_ctype)
                self.send_header("Content-Length", str(len(resp_data)))
                self.send_header("Cache-Control", "no-store, no-cache, must-revalidate, max-age=0")
                self.send_security_headers()
                self.end_headers()
                self.wfile.write(resp_data)
        except urllib.error.HTTPError as he:
            err_data = he.read() or json.dumps({"detail": str(he)}).encode("utf-8")
            self.send_response(he.code)
            self.send_header("Content-Type", he.headers.get("Content-Type", "application/json; charset=utf-8"))
            self.send_header("Content-Length", str(len(err_data)))
            self.send_security_headers()
            self.end_headers()
            self.wfile.write(err_data)
        except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
            return
        except Exception as exc:
            self.send_json({"ok": False, "detail": f"Błąd komunikacji z Lektor AI (:8860): {exc}"}, HTTPStatus.BAD_GATEWAY)

    def do_PUT(self):
        parsed = urllib.parse.urlparse(self.path)
        path = urllib.parse.unquote(parsed.path)
        if path.startswith("/api/lektor/"):
            return self.proxy_lektor("PUT", path[len("/api/lektor/"):], parsed.query)
        self.send_error(HTTPStatus.NOT_FOUND)

    def do_PATCH(self):
        parsed = urllib.parse.urlparse(self.path)
        path = urllib.parse.unquote(parsed.path)
        if path.startswith("/api/lektor/"):
            return self.proxy_lektor("PATCH", path[len("/api/lektor/"):], parsed.query)
        self.send_error(HTTPStatus.NOT_FOUND)

    def do_DELETE(self):
        parsed = urllib.parse.urlparse(self.path)
        path = urllib.parse.unquote(parsed.path)
        if path.startswith("/api/lektor/"):
            return self.proxy_lektor("DELETE", path[len("/api/lektor/"):], parsed.query)
        self.send_error(HTTPStatus.NOT_FOUND)

    def do_POST(self):
        parsed = urllib.parse.urlparse(self.path)
        path = urllib.parse.unquote(parsed.path)

        if path.startswith("/api/autodub/proxy/"):
            return self.proxy_autodub("POST", path[len("/api/autodub/proxy/"):], parsed.query)

        if path.startswith("/api/lektor/"):
            return self.proxy_lektor("POST", path[len("/api/lektor/"):], parsed.query)

        if path == "/api/displays/open":
            if not self.is_localhost_client():
                return self.send_json({"ok": False, "error": "Otwieranie ekranu dozwolone tylko lokalnie."}, HTTPStatus.FORBIDDEN)
            try:
                body = self.read_json_body()
                idx = int(body.get("displayIndex", 0))
                port = self.server.server_address[1]
                return self.send_json(open_screen_on_display(idx, port))
            except Exception as e:
                return self.send_json({"ok": False, "error": str(e)}, HTTPStatus.BAD_REQUEST)

        if path == "/api/stream/open":
            if not self.is_localhost_client():
                return self.send_json({"ok": False, "error": "Strumieniowanie lokalnych plików dozwolone tylko z localhost."}, HTTPStatus.FORBIDDEN)
            try:
                body = self.read_json_body()
            except Exception as e:
                return self.send_json({"ok": False, "error": str(e)}, HTTPStatus.BAD_REQUEST)
            chosen = (body.get("path") or "").strip()
            if not chosen:
                chosen = pick_movie_dialog()
                if not chosen:
                    return self.send_json({"ok": False, "cancelled": True})
            in_path = Path(chosen).expanduser().resolve()
            if not in_path.is_file():
                return self.send_json({"ok": False, "error": "Nie znaleziono wybranego pliku."}, HTTPStatus.BAD_REQUEST)
            stop_active_stream()
            try:
                sess = LiveStreamSession(in_path, chunk_sec=float(body.get("chunkSec", 10.0) or 10.0))
                with STREAM_LOCK:
                    global ACTIVE_STREAM
                    ACTIVE_STREAM = sess
                return self.send_json(sess.snapshot())
            except Exception as e:
                return self.send_json({"ok": False, "error": str(e)}, HTTPStatus.BAD_REQUEST)

        if path == "/api/stream/stop":
            if not self.is_localhost_client():
                return self.send_json({"ok": False, "error": "Dozwolone tylko lokalnie."}, HTTPStatus.FORBIDDEN)
            stop_active_stream()
            return self.send_json({"ok": True})

        if path == "/api/gdrive/config":
            if not self.is_localhost_client():
                return self.send_json({"ok": False, "error": "Konfiguracja chmury dozwolona tylko lokalnie."}, HTTPStatus.FORBIDDEN)
            try:
                body = self.read_json_body()
                saved = _save_cloud_config(body)
                return self.send_json({"ok": True, **saved})
            except Exception as e:
                return self.send_json({"ok": False, "error": str(e)}, HTTPStatus.BAD_REQUEST)

        if path == "/api/gdrive/sync":
            if not self.is_localhost_client():
                return self.send_json({"ok": False, "error": "Synchronizacja z Dyskiem Google dozwolona tylko lokalnie."}, HTTPStatus.FORBIDDEN)
            return self.send_json(sync_all_library_to_gdrive())

        if path == "/api/update/check":
            if not self.is_localhost_client():
                return self.send_json({"ok": False, "error": "Sprawdzanie aktualizacji dozwolone tylko lokalnie."}, HTTPStatus.FORBIDDEN)
            st = updater.check_for_updates_async(delay_sec=0.0, auto_download=True)
            return self.send_json({"ok": True, **st})

        if path == "/api/update/config":
            if not self.is_localhost_client():
                return self.send_json({"ok": False, "error": "Konfiguracja aktualizacji dozwolona tylko lokalnie."}, HTTPStatus.FORBIDDEN)
            try:
                body = self.read_json_body()
                saved = updater.save_update_config(body)
                if body.get("checkNow", True):
                    updater.check_for_updates_async(delay_sec=0.0, auto_download=True)
                return self.send_json({"ok": True, "config": saved, **updater.get_update_status()})
            except Exception as e:
                return self.send_json({"ok": False, "error": str(e)}, HTTPStatus.BAD_REQUEST)

        if path == "/api/update/apply":
            if not self.is_localhost_client():
                return self.send_json({"ok": False, "error": "Instalacja aktualizacji dozwolona tylko lokalnie."}, HTTPStatus.FORBIDDEN)
            res = updater.apply_staged_update(BASE_DIR)
            if res.get("ok"):
                # Shut down server cleanly after response flushes so files aren't locked
                threading.Timer(0.6, lambda: os._exit(0)).start()
                return self.send_json(res)
            return self.send_json(res, HTTPStatus.BAD_REQUEST)

        if path == "/api/pick-and-convert":
            if not self.is_localhost_client():
                return self.send_json({"ok": False, "error": "Wybieranie plików na dysku PC jest dozwolone tylko z localhost."}, HTTPStatus.FORBIDDEN)
            try:
                body = self.read_json_body()
            except Exception as e:
                return self.send_json({"ok": False, "error": str(e)}, HTTPStatus.BAD_REQUEST)
            video_mode = converter.normalize_video_mode(body.get("videoMode", "copy"))
            with CONVERT_LOCK:
                if CONVERT_STATE["busy"]:
                    return self.send_json({"ok": False, "error": "Konwersja lub kompresja już trwa!"}, HTTPStatus.CONFLICT)
            chosen = pick_movie_dialog()
            if not chosen:
                return self.send_json({"ok": False, "cancelled": True})
            in_path = Path(chosen)
            if not in_path.is_file():
                return self.send_json({"ok": False, "error": "Nie znaleziono wybranego pliku."}, HTTPStatus.BAD_REQUEST)
            with CONVERT_LOCK:
                if CONVERT_STATE["busy"]:
                    return self.send_json({"ok": False, "error": "Konwersja lub kompresja już trwa!"}, HTTPStatus.CONFLICT)
                CONVERT_STATE.update({"busy": True, "filename": in_path.name, "stage": "Uruchamianie konwersji...", "error": ""})
            t = threading.Thread(target=run_conversion_job, args=(in_path, video_mode), daemon=True)
            t.start()
            return self.send_json({"ok": True, "filename": in_path.name, "videoMode": video_mode})

        if path == "/api/convert-path":
            if not self.is_localhost_client():
                return self.send_json({"ok": False, "error": "Konwersja lokalna jest dozwolona tylko z localhost."}, HTTPStatus.FORBIDDEN)
            try:
                body = self.read_json_body()
            except Exception as e:
                return self.send_json({"ok": False, "error": str(e)}, HTTPStatus.BAD_REQUEST)
            chosen = str(body.get("path") or "").strip()
            video_mode = converter.normalize_video_mode(body.get("videoMode", "copy"))
            with CONVERT_LOCK:
                if CONVERT_STATE["busy"]:
                    return self.send_json({"ok": False, "error": "Konwersja lub kompresja już trwa!"}, HTTPStatus.CONFLICT)
            if not chosen:
                return self.send_json({"ok": False, "cancelled": True})
            in_path = Path(chosen)
            if not in_path.is_file():
                return self.send_json({"ok": False, "error": f"Nie znaleziono pliku: {chosen}"}, HTTPStatus.BAD_REQUEST)
            with CONVERT_LOCK:
                if CONVERT_STATE["busy"]:
                    return self.send_json({"ok": False, "error": "Konwersja lub kompresja już trwa!"}, HTTPStatus.CONFLICT)
                CONVERT_STATE.update({"busy": True, "filename": in_path.name, "stage": "Uruchamianie konwersji...", "error": ""})
            t = threading.Thread(target=run_conversion_job, args=(in_path, video_mode), daemon=True)
            t.start()
            return self.send_json({"ok": True, "filename": in_path.name, "videoMode": video_mode})

        if path == "/api/library/compress":
            if not self.is_localhost_client():
                return self.send_json({"ok": False, "error": "Kompresja biblioteki PC jest dozwolona tylko lokalnie."}, HTTPStatus.FORBIDDEN)
            try:
                body = self.read_json_body()
            except Exception as e:
                return self.send_json({"ok": False, "error": str(e)}, HTTPStatus.BAD_REQUEST)
            filename = body.get("filename", "")
            zip_path = _resolve_library_file(filename)
            if zip_path is None:
                return self.send_json({"ok": False, "error": "Nieprawidłowy lub nieistniejący plik .myatmos."}, HTTPStatus.BAD_REQUEST)
            video_mode = converter.normalize_video_mode(body.get("videoMode", "h264_compact"))
            if video_mode == "copy":
                video_mode = "h264_compact"
            with CONVERT_LOCK:
                if CONVERT_STATE["busy"]:
                    return self.send_json({"ok": False, "error": "Inna operacja wideo już trwa!"}, HTTPStatus.CONFLICT)
                CONVERT_STATE.update({"busy": True, "filename": zip_path.name, "stage": "Uruchamianie kompresji GPU...", "error": ""})
            t = threading.Thread(target=run_compress_existing_job, args=(zip_path, video_mode), daemon=True)
            t.start()
            return self.send_json({"ok": True, "filename": zip_path.name, "videoMode": video_mode})

        if path == "/api/addons/toggle":
            if not self.is_localhost_client():
                return self.send_json({"ok": False, "error": "Zmiana dodatków dozwolona tylko lokalnie."}, HTTPStatus.FORBIDDEN)
            try:
                body = self.read_json_body()
                res = addons_manager.toggle_addon(str(body.get("id") or ""), bool(body.get("enabled", True)))
                return self.send_json(res)
            except Exception as e:
                return self.send_json({"ok": False, "error": str(e)}, HTTPStatus.BAD_REQUEST)

        if path == "/api/addons/install":
            if not self.is_localhost_client():
                return self.send_json({"ok": False, "error": "Instalacja dodatków dozwolona tylko lokalnie."}, HTTPStatus.FORBIDDEN)
            try:
                body = self.read_json_body()
                res = addons_manager.start_install_addon(str(body.get("id") or ""))
                return self.send_json(res)
            except Exception as e:
                return self.send_json({"ok": False, "error": str(e)}, HTTPStatus.BAD_REQUEST)

        if path == "/api/addons/shazam":
            try:
                body = self.read_json_body()
                fn = str(body.get("filename") or "")
                ts = float(body.get("timestampSec") or 0.0)
                zip_path = _resolve_library_file(fn)
                if zip_path is None:
                    return self.send_json({"ok": False, "error": "Najpierw załaduj film z biblioteki."}, HTTPStatus.BAD_REQUEST)
                port = int(self.server.server_address[1])
                res = addons_manager.recognize_song_from_movie(zip_path.name, ts, port=port)
                return self.send_json(res)
            except Exception as e:
                return self.send_json({"ok": False, "error": str(e)}, HTTPStatus.INTERNAL_SERVER_ERROR)

        if path == "/api/library/export":
            if not self.is_localhost_client():
                return self.send_json({"ok": False, "error": "Eksport z .myatmos dozwolony tylko lokalnie."}, HTTPStatus.FORBIDDEN)
            try:
                body = self.read_json_body()
            except Exception as e:
                return self.send_json({"ok": False, "error": str(e)}, HTTPStatus.BAD_REQUEST)
            filename = body.get("filename", "")
            zip_path = _resolve_library_file(filename)
            if zip_path is None:
                return self.send_json({"ok": False, "error": "Nieprawidłowy lub nieistniejący plik .myatmos."}, HTTPStatus.BAD_REQUEST)
            layout = "stereo" if str(body.get("layout", "5.1")).strip().lower() in ("stereo", "2.0", "2") else "5.1"
            with CONVERT_LOCK:
                if CONVERT_STATE["busy"]:
                    return self.send_json({"ok": False, "error": "Inna operacja konwersji już trwa!"}, HTTPStatus.CONFLICT)
            t = threading.Thread(target=run_export_downmix_job, args=(zip_path, layout), daemon=True)
            t.start()
            return self.send_json({"ok": True, "filename": zip_path.name, "layout": layout, "exportDir": str(EXPORT_DIR)})

        if path == "/api/open-export-folder":
            if not self.is_localhost_client():
                return self.send_json({"ok": False, "error": "Dozwolone tylko lokalnie."}, HTTPStatus.FORBIDDEN)
            EXPORT_DIR.mkdir(parents=True, exist_ok=True)
            with CONVERT_LOCK:
                exp_path = CONVERT_STATE.get("exportPath") or ""
            try:
                if exp_path and Path(exp_path).is_file():
                    subprocess.Popen(["explorer", "/select,", str(Path(exp_path).resolve())])
                else:
                    subprocess.Popen(["explorer", str(EXPORT_DIR.resolve())])
                return self.send_json({"ok": True, "path": exp_path or str(EXPORT_DIR)})
            except Exception as e:
                return self.send_json({"ok": False, "error": str(e)}, HTTPStatus.INTERNAL_SERVER_ERROR)

        if path == "/api/cinema/config":
            if not self.is_localhost_client():
                return self.send_json({"ok": False, "error": "Zmiana kart audio WASAPI dozwolona tylko lokalnie."}, HTTPStatus.FORBIDDEN)
            try:
                body = self.read_json_body()
                cfg = CINEMA_ENGINE.configure(
                    optical_id=body.get("opticalDeviceId"),
                    height_id=body.get("heightDeviceId"),
                    height_delay_ms=body.get("heightDelayMs"),
                    height_gain_db=body.get("heightGainDb"),
                )
                return self.send_json({"ok": True, "config": cfg})
            except Exception as e:
                return self.send_json({"ok": False, "error": str(e)}, HTTPStatus.BAD_REQUEST)

        if path == "/api/cinema/load":
            try:
                body = self.read_json_body()
                filename = body.get("filename", "")
                zip_path = _resolve_library_file(filename)
                if zip_path is None:
                    return self.send_json({"ok": False, "error": "Nieprawidłowa nazwa pliku lub plik nie istnieje."}, HTTPStatus.BAD_REQUEST)
                CINEMA_ENGINE.load_myatmos(zip_path)
                return self.send_json({"ok": True, "status": CINEMA_ENGINE.status_text, "duration": CINEMA_ENGINE.duration})
            except Exception as e:
                return self.send_json({"ok": False, "error": str(e)}, HTTPStatus.INTERNAL_SERVER_ERROR)

        if path == "/api/cinema/play":
            try:
                body = self.read_json_body()
                start_sec = float(body.get("startSec", 0.0))
                CINEMA_ENGINE.start_playback(start_sec=start_sec)
                return self.send_json({"ok": True, "status": CINEMA_ENGINE.status_text})
            except Exception as e:
                return self.send_json({"ok": False, "error": str(e)}, HTTPStatus.BAD_REQUEST)

        if path == "/api/cinema/stop":
            CINEMA_ENGINE.stop_playback()
            return self.send_json({"ok": True, "status": "Zatrzymano odtwarzanie 5.1.2"})

        if path == "/api/cinema/test-speaker":
            try:
                body = self.read_json_body()
                CINEMA_ENGINE.test_speaker(body.get("speaker", "FL"))
                return self.send_json({"ok": True, "status": CINEMA_ENGINE.status_text})
            except Exception as e:
                return self.send_json({"ok": False, "error": str(e)}, HTTPStatus.BAD_REQUEST)

        if path == "/api/cinema/calibrate-play":
            try:
                CINEMA_ENGINE.play_calibration_sequence()
                return self.send_json({"ok": True, "status": CINEMA_ENGINE.status_text})
            except Exception as e:
                return self.send_json({"ok": False, "error": str(e)}, HTTPStatus.BAD_REQUEST)

        if path == "/api/cinema/calibrate-upload":
            import tempfile
            try:
                length = int(self.headers.get("Content-Length", "0"))
                if length <= 0 or length > 50 * 1024 * 1024:
                    return self.send_json({"ok": False, "error": "Plik nagrania jest pusty lub za duży (max 50 MB)."}, HTTPStatus.BAD_REQUEST)
                raw = self.rfile.read(length)
                orig_name = urllib.parse.unquote(self.headers.get("X-Filename", "rec.m4a"))
                suffix = Path(orig_name).suffix or ".m4a"
                with tempfile.NamedTemporaryFile(delete=False, suffix=suffix) as tf:
                    tf.write(raw)
                    temp_path = Path(tf.name)
                try:
                    result = analyze_calibration_recording(temp_path)
                finally:
                    temp_path.unlink(missing_ok=True)
                cfg = CINEMA_ENGINE.configure(
                    height_delay_ms=result["recommendedDelayMs"],
                    height_gain_db=result["recommendedGainDb"],
                )
                cfg["calibrated"] = True
                cfg["lastMeasureInfo"] = result["info"]
                save_calibration(cfg)
                return self.send_json({"ok": True, "result": result, "config": cfg})
            except Exception as e:
                return self.send_json({"ok": False, "error": str(e)}, HTTPStatus.BAD_REQUEST)

        if path == "/api/live/start":
            if not self.is_localhost_client():
                return self.send_json({"ok": False, "error": "Przechwytywanie WASAPI Loopback dozwolone tylko lokalnie."}, HTTPStatus.FORBIDDEN)
            try:
                body = self.read_json_body()
                raw_idx = body.get("loopbackIndex")
                if raw_idx is None or str(raw_idx) in ("", "default", "auto"):
                    dev_idx = get_default_loopback_index()
                    if dev_idx is None:
                        return self.send_json({"ok": False, "error": "Nie znaleziono urządzenia WASAPI Loopback."}, HTTPStatus.BAD_REQUEST)
                else:
                    dev_idx = int(raw_idx)
                upmix_mode = str(body.get("upmixMode") or "all_channel")
                output_target = str(body.get("outputTarget") or "cinema")
                raw_hp = body.get("headphoneDeviceId")
                hp_dev_id = None if raw_hp in (None, "", "default") else int(raw_hp)
                LIVE_ENGINE.start(
                    dev_idx,
                    upmix_mode=upmix_mode,
                    output_target=output_target,
                    headphone_device_id=hp_dev_id,
                )
                return self.send_json({
                    "ok": True,
                    "status": LIVE_ENGINE.status_text,
                    "upmixMode": LIVE_ENGINE.upmix_mode,
                    "outputTarget": getattr(LIVE_ENGINE, "output_target", "cinema"),
                })
            except Exception as e:
                return self.send_json({"ok": False, "error": str(e)}, HTTPStatus.BAD_REQUEST)

        if path == "/api/browser/open":
            if not self.is_localhost_client():
                return self.send_json({"ok": False, "error": "Okno przeglądarki dostępne tylko lokalnie."}, HTTPStatus.FORBIDDEN)
            try:
                body = self.read_json_body()
                url = str(body.get("url") or "https://www.youtube.com").strip()
                title = str(body.get("title") or "MyAtmos Przeglądarka — YouTube / Spotify (5.1.2)").strip()
                auto_all = bool(body.get("autoAllChannel", True))
                _open_embedded_browser_window(url, title=title)
                live_started = False
                live_msg = LIVE_ENGINE.status_text
                if auto_all and not LIVE_ENGINE.running:
                    def_idx = get_default_loopback_index()
                    if def_idx is not None:
                        try:
                            LIVE_ENGINE.start(def_idx, upmix_mode="all_channel")
                            live_started = True
                            live_msg = LIVE_ENGINE.status_text
                        except Exception as le:
                            live_msg = f"Przeglądarka otwarta (kino 5.1.2 nieaktywne: {le})"
                return self.send_json({
                    "ok": True,
                    "url": url,
                    "liveStarted": live_started,
                    "liveRunning": LIVE_ENGINE.running,
                    "liveStatus": live_msg,
                })
            except Exception as e:
                return self.send_json({"ok": False, "error": str(e)}, HTTPStatus.BAD_REQUEST)

        if path == "/api/live/stop":
            if not self.is_localhost_client():
                return self.send_json({"ok": False, "error": "Zatrzymywanie WASAPI Loopback dozwolone tylko lokalnie."}, HTTPStatus.FORBIDDEN)
            LIVE_ENGINE.stop()
            return self.send_json({"ok": True, "status": LIVE_ENGINE.status_text})

        if path == "/api/cinema/calibrate-pc-mic":
            if not self.is_localhost_client():
                return self.send_json({"ok": False, "error": "Kalibracja mikrofonem PC jest dozwolona tylko z localhost."}, HTTPStatus.FORBIDDEN)
            try:
                body = self.read_json_body()
                mic_id = int(body["micDeviceId"])
                out = CINEMA_ENGINE.calibrate_with_pc_mic(mic_id)
                return self.send_json({"ok": True, **out})
            except Exception as e:
                return self.send_json({"ok": False, "error": str(e)}, HTTPStatus.BAD_REQUEST)

        if path == "/api/cinema/play-live-file":
            if not self.is_localhost_client():
                return self.send_json({"ok": False, "error": "Uruchamianie lokalnych plików PC jest dozwolone tylko z localhost."}, HTTPStatus.FORBIDDEN)
            import subprocess
            import sys
            chosen = pick_movie_dialog()
            if not chosen:
                return self.send_json({"ok": False, "cancelled": True})
            in_path = Path(chosen)
            if not in_path.is_file():
                return self.send_json({"ok": False, "error": "Nie znaleziono pliku."}, HTTPStatus.BAD_REQUEST)
            LIVE_ENGINE.stop()
            CINEMA_ENGINE.shutdown()
            subprocess.Popen(
                [sys.executable, str(BASE_DIR / "play_atmos_live.py"), str(in_path)],
                cwd=str(BASE_DIR),
            )
            return self.send_json({"ok": True, "filename": in_path.name})

        if path == "/api/screen/command":
            try:
                body = self.read_json_body()
                action = body.get("action", "")
                with SCREEN_LOCK:
                    SCREEN_STATE["version"] += 1
                    if action == "play_myatmos":
                        filename = body.get("filename", "")
                        zip_path = _resolve_library_file(filename)
                        if zip_path is None:
                            return self.send_json({"ok": False, "error": "Nieprawidłowa nazwa pliku lub plik nie istnieje."}, HTTPStatus.BAD_REQUEST)
                        LIVE_ENGINE.stop()
                        if body.get("playOnHardware", True):
                            try:
                                CINEMA_ENGINE.load_myatmos(zip_path)
                                CINEMA_ENGINE.start_playback(start_sec=0.0)
                            except Exception:
                                pass
                        SCREEN_STATE.update({
                            "mode": "myatmos",
                            "filename": zip_path.name,
                            "title": zip_path.stem,
                            "playing": True,
                            "seekSec": 0.0,
                        })
                    elif action == "pause":
                        SCREEN_STATE["playing"] = False
                        CINEMA_ENGINE.stop_playback()
                    elif action == "resume":
                        SCREEN_STATE["playing"] = True
                    elif action == "stop":
                        SCREEN_STATE.update({"mode": "idle", "filename": "", "title": "", "playing": False, "seekSec": 0.0})
                        CINEMA_ENGINE.stop_playback()
                    else:
                        return self.send_json({"ok": False, "error": f"Nieznana akcja: {action}"}, HTTPStatus.BAD_REQUEST)
                    snap = dict(SCREEN_STATE)
                return self.send_json({"ok": True, "screen": snap})
            except Exception as e:
                return self.send_json({"ok": False, "error": str(e)}, HTTPStatus.BAD_REQUEST)

        self.send_error(HTTPStatus.NOT_FOUND)

    def do_GET(self):
        parsed = urllib.parse.urlparse(self.path)
        path = urllib.parse.unquote(parsed.path)

        if path in ("/api/autodub/health", "/api/autodub/ensure"):
            if not self.is_localhost_client():
                return self.send_json({"ok": False, "error": "AutoDub Studio dostępne tylko lokalnie na PC."}, HTTPStatus.FORBIDDEN)
            return self.send_json(ensure_autodub_running(wait_sec=10.0))

        if path.startswith("/api/autodub/proxy/"):
            return self.proxy_autodub("GET", path[len("/api/autodub/proxy/"):], parsed.query)

        if path in ("/api/lektor/health", "/api/lektor/ensure"):
            if not self.is_localhost_client():
                return self.send_json({"ok": False, "error": "Lektor AI dostępny tylko lokalnie na PC."}, HTTPStatus.FORBIDDEN)
            return self.send_json(ensure_lektor_running(wait_sec=15.0))

        if path.startswith("/api/lektor/"):
            return self.proxy_lektor("GET", path[len("/api/lektor/"):], parsed.query)

        if path == "/api/displays":
            return self.send_json({"ok": True, "displays": list_windows_displays()})

        if path == "/api/screen/state":
            with SCREEN_LOCK:
                return self.send_json(dict(SCREEN_STATE))

        if path == "/api/live/status":
            return self.send_json({
                "devices": list_loopback_devices(),
                "running": LIVE_ENGINE.running,
                "status": LIVE_ENGINE.status_text,
                "peak": round(LIVE_ENGINE.peak_level, 3),
                "sourceName": LIVE_ENGINE.source_name,
                "upmixMode": getattr(LIVE_ENGINE, "upmix_mode", "all_channel"),
                "outputTarget": getattr(LIVE_ENGINE, "output_target", "cinema"),
            })

        if path == "/api/music/yt-search":
            qs = urllib.parse.parse_qs(parsed.query)
            q = (qs.get("q") or [""])[0].strip()
            if not q:
                return self.send_json({"ok": False, "error": "Wpisz nazwę utworu lub wykonawcy."}, HTTPStatus.BAD_REQUEST)
            try:
                items = _yt_search_tracks(q, limit=8)
                return self.send_json({"ok": True, "items": items})
            except Exception as e:
                return self.send_json({"ok": False, "error": str(e)}, HTTPStatus.INTERNAL_SERVER_ERROR)

        if path == "/api/music/yt-stream":
            qs = urllib.parse.parse_qs(parsed.query)
            vid = (qs.get("v") or [""])[0].strip()
            if not re.match(r"^[A-Za-z0-9_-]{6,20}$", vid):
                return self.send_json({"ok": False, "error": "Nieprawidłowe ID YouTube."}, HTTPStatus.BAD_REQUEST)
            try:
                direct_url, ctype, _title = _yt_resolve_audio_url(vid)
                req_headers = {"User-Agent": "Mozilla/5.0"}
                rng = self.headers.get("Range")
                if rng:
                    req_headers["Range"] = rng
                req_obj = urllib.request.Request(direct_url, headers=req_headers)
                with urllib.request.urlopen(req_obj, timeout=20) as resp:
                    status = resp.status
                    self.send_response(status)
                    self.send_header("Content-Type", resp.headers.get("Content-Type") or ctype)
                    for h in ("Content-Length", "Content-Range", "Accept-Ranges"):
                        val = resp.headers.get(h)
                        if val:
                            self.send_header(h, val)
                    if not resp.headers.get("Accept-Ranges"):
                        self.send_header("Accept-Ranges", "bytes")
                    self.send_header("Access-Control-Allow-Origin", "*")
                    self.end_headers()
                    while True:
                        chunk = resp.read(65536)
                        if not chunk:
                            break
                        self.wfile.write(chunk)
                return
            except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
                return
            except Exception as e:
                return self.send_json({"ok": False, "error": str(e)}, HTTPStatus.BAD_GATEWAY)

        if path == "/api/cinema/devices":
            return self.send_json({
                "devices": list_output_devices(),
                "mics": list_input_devices(),
                "config": CINEMA_ENGINE.config,
                "status": CINEMA_ENGINE.status_text,
                "playing": CINEMA_ENGINE.playing,
            })

        if path == "/api/info":
            port = self.server.server_address[1]
            ip = get_lan_ip()
            oadec = converter.find_oadec_decoder()
            ear_exe, _ = converter.find_ebu_adm_renderer()
            cavern = converter.find_cavern_decoder()
            ebu_active = ear_exe is not None
            tool_name = (
                "oadec + EBU ADM 3D (ITU-R BS.2127)" if (oadec and ebu_active)
                else ("oadec 5.1.2 (TrueHD + E-AC-3 Atmos)" if oadec else (cavern.name if cavern else "FFmpeg 5.1.2"))
            )
            nvenc_ok = converter.has_nvenc_gpu()
            return self.send_json({
                "lanUrl": f"http://{ip}:{port}",
                "remoteUrl": f"http://{ip}:{port}/remote",
                "port": port,
                "oadecReady": oadec is not None,
                "ebuAdmActive": ebu_active,
                "nvencReady": nvenc_ok,
                "recommendedVideoMode": "h264_compact" if nvenc_ok else "copy",
                "cavernReady": (oadec is not None) or (cavern is not None),
                "cavernTool": tool_name,
                "videoModes": converter.VIDEO_MODES,
            })

        if path == "/api/convert-status":
            with CONVERT_LOCK:
                return self.send_json(dict(CONVERT_STATE))

        if path == "/api/convert/analyze":
            qs = urllib.parse.parse_qs(parsed.query)
            fn = (qs.get("filename") or [""])[0]
            zip_path = _resolve_library_file(fn)
            if zip_path is None:
                return self.send_json({"ok": False, "error": "Nieprawidłowy lub nieistniejący plik .myatmos."}, HTTPStatus.BAD_REQUEST)
            try:
                return self.send_json(converter.analyze_8ch_activity(zip_path))
            except Exception as e:
                return self.send_json({"ok": False, "error": str(e)}, HTTPStatus.INTERNAL_SERVER_ERROR)

        if path.startswith("/api/stream/status/"):
            sid = path[len("/api/stream/status/"):].strip("/")
            with STREAM_LOCK:
                sess = ACTIVE_STREAM
            if sess is None or sess.id != sid:
                return self.send_json({"ok": False, "error": "Sesja nie istnieje."}, HTTPStatus.NOT_FOUND)
            return self.send_json(sess.snapshot())

        if path.startswith("/api/stream/video/"):
            sid = path[len("/api/stream/video/"):].strip("/")
            with STREAM_LOCK:
                sess = ACTIVE_STREAM
            if sess is None or sess.id != sid or not sess.video_ready or sess.video_path is None or not sess.video_path.is_file():
                self.send_error(HTTPStatus.NOT_FOUND)
                return
            return self._serve_file_with_range(sess.video_path, "video/mp4")

        if path.startswith("/api/stream/chunk/"):
            parts = path[len("/api/stream/chunk/"):].strip("/").split("/")
            if len(parts) != 3:
                self.send_error(HTTPStatus.BAD_REQUEST)
                return
            sid, idx_str, stem_key = parts
            with STREAM_LOCK:
                sess = ACTIVE_STREAM
            if sess is None or sess.id != sid:
                self.send_error(HTTPStatus.NOT_FOUND)
                return
            try:
                idx = int(idx_str)
            except ValueError:
                self.send_error(HTTPStatus.BAD_REQUEST)
                return
            chunk_file = sess.get_chunk_file(idx, stem_key)
            if chunk_file is None:
                self.send_error(HTTPStatus.NOT_FOUND)
                return
            return self._serve_file_with_range(chunk_file, "audio/mp4")

        if path == "/api/gdrive/status":
            cfg = _load_cloud_config()
            avail = GDRIVE_ROOT.is_dir()
            count = len(list(GDRIVE_MOVIES_DIR.glob("*.myatmos"))) if (avail and GDRIVE_MOVIES_DIR.is_dir()) else 0
            port = self.server.server_address[1]
            ip = get_lan_ip()
            return self.send_json({
                "ok": True,
                "available": avail,
                "dir": str(GDRIVE_MOVIES_DIR),
                "fileCount": count,
                "gdriveFolderUrl": cfg.get("gdriveFolderUrl", ""),
                "autoSyncGdrive": cfg.get("autoSyncGdrive", True),
                "lanUrl": f"http://{ip}:{port}",
            })

        if path == "/api/addons":
            return self.send_json({"ok": True, "addons": addons_manager.list_addons()})

        if path == "/api/update/status":
            return self.send_json({"ok": True, **updater.get_update_status()})

        if path == "/api/library/thumb":
            qs = urllib.parse.parse_qs(parsed.query)
            fn = (qs.get("filename") or [""])[0]
            zip_path = _resolve_library_file(fn)
            if zip_path is None:
                return self.send_error(HTTPStatus.NOT_FOUND, "Not found")
            port = int(self.server.server_address[1])
            thumb = addons_manager.get_or_create_thumbnail(zip_path, zip_path.name, port=port)
            if thumb is None or not thumb.is_file():
                return self.send_error(HTTPStatus.NOT_FOUND, "No thumbnail")
            data = thumb.read_bytes()
            self.send_response(HTTPStatus.OK)
            self.send_header("Content-Type", "image/jpeg")
            self.send_header("Content-Length", str(len(data)))
            self.send_header("Cache-Control", "public, max-age=86400")
            self.end_headers()
            self.wfile.write(data)
            return

        if path == "/api/library":
            return self.handle_library()

        if path.startswith("/media/"):
            return self.handle_media(path[len("/media/"):])

        return self.handle_static(path)

    def _serve_file_with_range(self, file_path: Path, ctype: str):
        total_size = file_path.stat().st_size
        range_header = self.headers.get("Range")
        start, end = 0, total_size - 1
        status = HTTPStatus.OK

        if range_header and range_header.startswith("bytes="):
            spec = range_header.split("=", 1)[1].split(",")[0].strip()
            s_part, e_part = spec.split("-", 1)
            if s_part:
                start = int(s_part)
                end = int(e_part) if e_part else total_size - 1
            else:
                length = int(e_part)
                start = max(0, total_size - length)
                end = total_size - 1
            if start >= total_size or start > end:
                self.send_response(HTTPStatus.REQUESTED_RANGE_NOT_SATISFIABLE)
                self.send_header("Content-Range", f"bytes */{total_size}")
                self.end_headers()
                return
            end = min(end, total_size - 1)
            status = HTTPStatus.PARTIAL_CONTENT

        length = end - start + 1
        self.send_response(status)
        self.send_header("Content-Type", ctype)
        self.send_header("Accept-Ranges", "bytes")
        self.send_header("Content-Length", str(length))
        if status == HTTPStatus.PARTIAL_CONTENT:
            self.send_header("Content-Range", f"bytes {start}-{end}/{total_size}")
        self.send_header("Cache-Control", "no-store, no-cache, must-revalidate, max-age=0")
        self.send_security_headers()
        self.end_headers()

        try:
            with open(file_path, "rb") as f:
                f.seek(start)
                remaining = length
                while remaining > 0:
                    chunk = f.read(min(65536, remaining))
                    if not chunk:
                        break
                    self.wfile.write(chunk)
                    remaining -= len(chunk)
        except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError, OSError):
            pass

    def handle_library(self):
        all_files: list[Path] = []
        seen_names: set[str] = set()
        for lib_dir in _get_library_dirs():
            if not lib_dir.is_dir():
                continue
            for p in lib_dir.glob("*.myatmos"):
                all_files.append(p)
        all_files.sort(key=lambda x: x.stat().st_mtime, reverse=True)
        items = []
        for p in all_files:
            if p.name.lower() in seen_names:
                continue
            seen_names.add(p.name.lower())
            title = p.stem
            decoder = ""
            video_mode = ""
            has_video = True
            try:
                with zipfile.ZipFile(p, "r") as zf:
                    m = json.loads(zf.read("manifest.json").decode("utf-8"))
                    title = m.get("title", title)
                    decoder = m.get("decoder", "")
                    video_mode = m.get("videoEncoder") or m.get("videoMode", "")
                    has_video = bool(m.get("hasVideo", "video.mp4" in zf.namelist()))
            except Exception:
                pass
            items.append({
                "filename": p.name,
                "title": title,
                "cleanTitle": addons_manager.clean_movie_title(title),
                "thumbUrl": f"/api/library/thumb?filename={urllib.parse.quote(p.name)}" if has_video else "",
                "decoder": decoder,
                "videoMode": video_mode,
                "hasVideo": has_video,
                "sizeMB": round(p.stat().st_size / (1024 * 1024), 2),
            })
        self.send_json(items)

    def handle_media(self, subpath: str):
        parts = subpath.split("/", 1)
        if len(parts) != 2:
            self.send_error(HTTPStatus.BAD_REQUEST)
            return
        filename, member = parts
        if any(ch in member for ch in ("/", "\\", ":", "\x00")) or ".." in member:
            self.send_error(HTTPStatus.FORBIDDEN)
            return
        zip_path = _resolve_library_file(filename)
        if zip_path is None:
            self.send_error(HTTPStatus.NOT_FOUND)
            return

        span = get_stored_zip_member_span(zip_path, member)
        if span is None:
            self.send_error(HTTPStatus.NOT_FOUND)
            return

        data_offset, total_size = span
        ctype = mimetypes.guess_type(member)[0] or "application/octet-stream"
        if member.endswith(".m4a"):
            ctype = "audio/mp4"
        elif member.endswith(".mp4"):
            ctype = "video/mp4"
        elif member.endswith(".json"):
            ctype = "application/json; charset=utf-8"

        range_header = self.headers.get("Range")
        start = 0
        end = total_size - 1
        status = HTTPStatus.OK

        if range_header:
            m = re.match(r"bytes=(\d*)-(\d*)", range_header)
            if m:
                if m.group(1):
                    start = int(m.group(1))
                if m.group(2):
                    end = min(total_size - 1, int(m.group(2)))
                if start >= total_size or start > end:
                    self.send_response(HTTPStatus.REQUESTED_RANGE_NOT_SATISFIABLE)
                    self.send_header("Content-Range", f"bytes */{total_size}")
                    self.send_header("Content-Length", "0")
                    self.send_security_headers()
                    self.end_headers()
                    return
                status = HTTPStatus.PARTIAL_CONTENT

        length = end - start + 1
        self.send_response(status)
        self.send_header("Content-Type", ctype)
        self.send_header("Accept-Ranges", "bytes")
        self.send_header("Content-Length", str(length))
        if status == HTTPStatus.PARTIAL_CONTENT:
            self.send_header("Content-Range", f"bytes {start}-{end}/{total_size}")
        self.send_security_headers()
        self.end_headers()

        with open(zip_path, "rb") as f:
            f.seek(data_offset + start)
            remaining = length
            while remaining > 0:
                chunk = f.read(min(65536, remaining))
                if not chunk:
                    break
                try:
                    self.wfile.write(chunk)
                except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError, OSError):
                    break
                remaining -= len(chunk)

    def handle_static(self, path: str):
        if path == "/" or path == "":
            path = "/index.html"
        elif path == "/remote" or path == "/remote/":
            path = "/remote.html"
        elif path == "/screen" or path == "/screen/":
            path = "/screen.html"
        file_path = (WEB_DIR / path.lstrip("/")).resolve()
        if not file_path.is_file() or not file_path.is_relative_to(WEB_DIR.resolve()):
            self.send_error(HTTPStatus.NOT_FOUND)
            return
        data = file_path.read_bytes()
        ctype = mimetypes.guess_type(file_path.name)[0] or "application/octet-stream"
        if file_path.suffix == ".js":
            ctype = "application/javascript; charset=utf-8"
        elif file_path.suffix == ".css":
            ctype = "text/css; charset=utf-8"
        elif file_path.suffix == ".html":
            ctype = "text/html; charset=utf-8"
        self.send_response(HTTPStatus.OK)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store, no-cache, must-revalidate, max-age=0")
        self.send_security_headers()
        self.end_headers()
        self.wfile.write(data)


def main():
    port = int(os.environ.get("PORT", "8800"))
    LIBRARY_DIR.mkdir(parents=True, exist_ok=True)
    ip = get_lan_ip()
    cavern = converter.find_cavern_decoder()
    server = ThreadingHTTPServer(("0.0.0.0", port), MyAtmosHandler)
    print("=" * 64)
    print("  MyAtmos OS 3D Server działa na niestandardowym porcie!")
    print(f"  Na komputerze     : http://localhost:{port}")
    print(f"  Na telefonie      : http://{ip}:{port}  (to samo Wi-Fi)")
    print(f"  Pilot na telefon  : http://{ip}:{port}/remote")
    print(f"  Dekoder Atmos     : {cavern.name if cavern else 'FFmpeg fallback (brak Cavern)'}")
    print(f"  AutoDub Studio    : {AUTODUB_URL} (uruchamianie w tle...)")
    print("=" * 64)
    # Start AutoDub Studio, Google Drive auto-sync & background auto-updater asynchronously so port 8800 is ready immediately
    threading.Thread(target=ensure_autodub_running, kwargs={"wait_sec": 15.0}, daemon=True).start()
    if _load_cloud_config().get("autoSyncGdrive", True):
        threading.Thread(target=sync_all_library_to_gdrive, daemon=True).start()
    updater.check_for_updates_async(delay_sec=3.0, auto_download=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nZatrzymano serwer.")
    finally:
        LIVE_ENGINE.stop()
        CINEMA_ENGINE.shutdown()
        stop_active_stream()
        stop_autodub()
        stop_lektor()


if __name__ == "__main__":
    main()
