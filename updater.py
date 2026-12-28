#!/usr/bin/env python3
"""
AntSonic 3D — Automatic Background Updater (Google Drive primary + GitHub Release fallback).

How it works:
1. On startup (or manual check), fetches `update.json` from Google Drive (or falls back to
   GitHub Releases API if no Google Drive manifest URL is configured).
2. Compares semantic versions (e.g. 2.1.0 vs 2.2.0).
3. If a newer version is available and auto-download is enabled, automatically downloads
   the update package (`.exe` installer or `.zip` patch) from Google Drive in the background
   into `%LOCALAPPDATA%\\AntForge Technology\\MyAtmosOS\\updates\\`.
4. Exposes live progress & ready state to the UI so the top Fluent 2 banner displays:
   "Dostępna aktualizacja vX.Y.Z — uruchom ponownie, aby zaktualizować".
5. When the user clicks "Uruchom ponownie" (or restarts the app), cleanly applies the update
   (launches the downloaded `.exe` installer or extracts the `.zip` patch via a detached helper)
   and exits the running app so files can be replaced without locks.
"""

from __future__ import annotations

import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from http.cookiejar import CookieJar
from pathlib import Path
from typing import Any

APP_VERSION = "2.1.1"

# Default public Google Drive update folder (can be overridden in Settings -> Chmura)
DEFAULT_GDRIVE_UPDATE_URL = os.environ.get(
    "ANTSONIC_UPDATE_MANIFEST_URL",
    "https://drive.google.com/drive/folders/1KMQWEw9lJiFqHhvuVKSdLL7qGH5SnyPE",
).strip()
GITHUB_LATEST_RELEASE_API = "https://api.github.com/repos/elosigma/AntSonic/releases/latest"

USER_AGENT = f"AntSonic3D/{APP_VERSION} (Windows)"
CREATE_NO_WINDOW = 0x08000000 if os.name == "nt" else 0

_LOCK = threading.RLock()
_CHECK_THREAD: threading.Thread | None = None
_DOWNLOAD_THREAD: threading.Thread | None = None

_STATE: dict[str, Any] = {
    "currentVersion": APP_VERSION,
    "latestVersion": APP_VERSION,
    "updateAvailable": False,
    "state": "idle",  # idle | checking | available | downloading | ready | applying | error
    "progress": 0,
    "downloadedMB": 0.0,
    "totalMB": 0.0,
    "source": "",  # gdrive | github
    "downloadUrl": "",
    "stagedFile": "",
    "notes": "",
    "error": "",
    "lastChecked": 0,
}


def get_user_data_dir() -> Path:
    base = Path(os.environ.get("LOCALAPPDATA") or tempfile.gettempdir())
    d = base / "AntForge Technology" / "MyAtmosOS"
    d.mkdir(parents=True, exist_ok=True)
    return d


def get_updates_dir() -> Path:
    d = get_user_data_dir() / "updates"
    d.mkdir(parents=True, exist_ok=True)
    return d


def _config_path() -> Path:
    return get_user_data_dir() / "update_config.json"


def load_update_config() -> dict[str, Any]:
    default = {
        "autoUpdateEnabled": True,
        "gdriveUpdateUrl": DEFAULT_GDRIVE_UPDATE_URL,
        "allowGithubFallback": True,
    }
    p = _config_path()
    try:
        if p.is_file():
            raw = json.loads(p.read_text(encoding="utf-8"))
            if isinstance(raw, dict):
                default.update(raw)
    except Exception:
        pass
    return default


def save_update_config(cfg: dict[str, Any]) -> dict[str, Any]:
    cur = load_update_config()
    if "autoUpdateEnabled" in cfg:
        cur["autoUpdateEnabled"] = bool(cfg["autoUpdateEnabled"])
    if "allowGithubFallback" in cfg:
        cur["allowGithubFallback"] = bool(cfg["allowGithubFallback"])
    if "gdriveUpdateUrl" in cfg:
        url = str(cfg.get("gdriveUpdateUrl") or "").strip()[:512]
        if url and not url.startswith(("https://", "http://")):
            raise ValueError("Link aktualizacji Google Drive musi zaczynać się od https://")
        cur["gdriveUpdateUrl"] = url
    _config_path().write_text(json.dumps(cur, indent=2, ensure_ascii=False), encoding="utf-8")
    return cur


def parse_version(v: str) -> tuple[int, ...]:
    """Parse version strings like 'v2.1.0', '2.2.1-beta' into comparable integer tuples."""
    nums = re.findall(r"\d+", str(v or ""))
    if not nums:
        return (0,)
    return tuple(int(n) for n in nums[:4])


def is_newer_version(remote: str, local: str = APP_VERSION) -> bool:
    r = parse_version(remote)
    l = parse_version(local)
    max_len = max(len(r), len(l))
    r_pad = r + (0,) * (max_len - len(r))
    l_pad = l + (0,) * (max_len - len(l))
    return r_pad > l_pad


def extract_gdrive_file_id(url: str) -> str | None:
    """Extract Google Drive file ID from common share/view/download URLs."""
    if not url:
        return None
    patterns = [
        r"drive\.google\.com/file/d/([a-zA-Z0-9_-]+)",
        r"drive\.google\.com/open\?id=([a-zA-Z0-9_-]+)",
        r"drive\.google\.com/uc\?(?:[^#]*&)?id=([a-zA-Z0-9_-]+)",
        r"drive\.usercontent\.google\.com/download\?(?:[^#]*&)?id=([a-zA-Z0-9_-]+)",
    ]
    for pat in patterns:
        m = re.search(pat, url)
        if m:
            return m.group(1)
    return None


def to_direct_download_url(url: str) -> str:
    """Convert a Google Drive share URL into a direct download URL."""
    fid = extract_gdrive_file_id(url)
    if fid:
        return f"https://drive.usercontent.google.com/download?id={fid}&export=download&confirm=t"
    return url


def _build_opener() -> urllib.request.OpenerDirector:
    cj = CookieJar()
    opener = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(cj))
    opener.addheaders = [("User-Agent", USER_AGENT)]
    return opener


def _fetch_json(url: str, timeout: float = 12.0) -> dict[str, Any]:
    direct = to_direct_download_url(url)
    opener = _build_opener()
    req = urllib.request.Request(direct, headers={"User-Agent": USER_AGENT, "Accept": "application/json, */*"})
    with opener.open(req, timeout=timeout) as resp:
        data = resp.read(2 * 1024 * 1024)
    text = data.decode("utf-8", errors="replace").strip()
    if text.startswith("<!DOCTYPE") or text.startswith("<html"):
        raise ValueError("Dysk Google zwrócił stronę HTML zamiast pliku JSON (sprawdź, czy plik ma udostępnianie 'Każdy mający link').")
    parsed = json.loads(text)
    if not isinstance(parsed, dict):
        raise ValueError("Nieprawidłowy format update.json")
    return parsed


def extract_gdrive_folder_id(url: str) -> str | None:
    """Extract Google Drive folder ID from folder share URLs."""
    if not url:
        return None
    patterns = [
        r"drive\.google\.com/drive/(?:u/\d+/)?folders/([a-zA-Z0-9_-]+)",
        r"drive\.google\.com/embeddedfolderview\?id=([a-zA-Z0-9_-]+)",
    ]
    for pat in patterns:
        m = re.search(pat, url)
        if m:
            return m.group(1)
    return None


def _list_public_gdrive_folder(folder_id: str, timeout: float = 12.0) -> list[dict[str, str]]:
    """List files in a public Google Drive folder via embeddedfolderview (no API key needed)."""
    url = f"https://drive.google.com/embeddedfolderview?id={folder_id}#list"
    opener = _build_opener()
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    with opener.open(req, timeout=timeout) as resp:
        html = resp.read(2 * 1024 * 1024).decode("utf-8", errors="replace")
    items: list[dict[str, str]] = []
    for m in re.finditer(
        r'href="https://drive\.google\.com/file/d/([a-zA-Z0-9_-]+)/view[^"]*"[^>]*>.*?class="flip-entry-title">([^<]+)<',
        html,
        re.S,
    ):
        fid = m.group(1).strip()
        name = m.group(2).strip()
        if fid and name:
            items.append({
                "id": fid,
                "name": name,
                "url": f"https://drive.google.com/file/d/{fid}/view",
            })
    return items


def _check_gdrive_folder(folder_id: str) -> dict[str, Any] | None:
    """
    Check a public Google Drive folder for updates:
    1) If `update.json` exists in the folder, read version + downloadUrl (or auto-pick installer in same folder).
    2) Otherwise, look for versioned `.exe` / `.zip` files (e.g. `AntSonic_Installer_2.2.0.exe` or `AntSonic_v2.2.0.zip`).
    """
    items = _list_public_gdrive_folder(folder_id)
    if not items:
        return None

    # 1. Look for update.json inside the folder
    manifest_item = next((it for it in items if it["name"].lower() == "update.json"), None)
    pkg_items = [it for it in items if it["name"].lower().endswith((".exe", ".zip"))]

    if manifest_item:
        data = _fetch_json(manifest_item["url"])
        remote_ver = str(data.get("version") or "").strip().lstrip("vV")
        dl_url = str(data.get("downloadUrl") or data.get("url") or "").strip()
        if not dl_url and pkg_items:
            dl_url = pkg_items[0]["url"]
        if remote_ver and dl_url:
            return {
                "version": remote_ver,
                "downloadUrl": dl_url,
                "notes": str(data.get("notes") or data.get("changelog") or "").strip(),
                "source": "gdrive",
            }

    # 2. No update.json -> detect highest version from filename (e.g. AntSonic_Installer_2.2.0.exe)
    best: dict[str, Any] | None = None
    for it in pkg_items:
        m = re.search(r"(\d+\.\d+(?:\.\d+)?)", it["name"])
        if not m:
            continue
        ver = m.group(1)
        if best is None or is_newer_version(ver, best["version"]):
            best = {
                "version": ver,
                "downloadUrl": it["url"],
                "notes": f"Plik z Dysku Google: {it['name']}",
                "source": "gdrive",
            }
    return best


def _check_gdrive_manifest(manifest_url: str) -> dict[str, Any] | None:
    folder_id = extract_gdrive_folder_id(manifest_url)
    if folder_id:
        return _check_gdrive_folder(folder_id)
    data = _fetch_json(manifest_url)
    remote_ver = str(data.get("version") or "").strip().lstrip("vV")
    dl_url = str(data.get("downloadUrl") or data.get("url") or "").strip()
    notes = str(data.get("notes") or data.get("changelog") or "").strip()
    if not remote_ver or not dl_url:
        raise ValueError("Plik update.json musi zawierać pola 'version' oraz 'downloadUrl'.")
    return {
        "version": remote_ver,
        "downloadUrl": dl_url,
        "notes": notes,
        "source": "gdrive",
    }


def _check_github_release() -> dict[str, Any] | None:
    data = _fetch_json(GITHUB_LATEST_RELEASE_API)
    tag = str(data.get("tag_name") or "").strip().lstrip("vV")
    if not tag:
        return None
    dl_url = ""
    for asset in data.get("assets") or []:
        name = str(asset.get("name") or "").lower()
        if name.endswith(".exe") or name.endswith(".zip"):
            dl_url = str(asset.get("browser_download_url") or "")
            if "installer" in name or "antsonic" in name:
                break
    if not dl_url:
        return None
    return {
        "version": tag,
        "downloadUrl": dl_url,
        "notes": str(data.get("body") or "").strip()[:300],
        "source": "github",
    }


def _resolve_gdrive_confirm_url(html_text: str, fallback_url: str) -> str | None:
    """If Google Drive serves a virus-scan interstitial form, extract the confirmed download URL."""
    action_m = re.search(r'<form[^>]+id="download-form"[^>]+action="([^"]+)"', html_text)
    if not action_m:
        return None
    action = action_m.group(1).replace("&amp;", "&")
    params = {}
    for inp in re.finditer(r'<input[^>]+type="hidden"[^>]+name="([^"]+)"[^>]+value="([^"]*)"', html_text):
        params[inp.group(1)] = inp.group(2)
    if not params:
        return fallback_url
    return f"{action}?{urllib.parse.urlencode(params)}"


def _infer_filename(url: str, headers: Any, version: str) -> str:
    cd = ""
    if headers is not None:
        cd = headers.get("Content-Disposition") or ""
    m = re.search(r'filename\*?=(?:UTF-8\'\')?"?([^";\r\n]+)"?', cd, flags=re.IGNORECASE)
    if m:
        name = os.path.basename(urllib.parse.unquote(m.group(1).strip()))
        if name.lower().endswith((".exe", ".zip")):
            return name
    path_name = os.path.basename(urllib.parse.urlparse(url).path)
    if path_name.lower().endswith((".exe", ".zip")):
        return path_name
    safe_ver = re.sub(r"[^0-9A-Za-z._-]", "_", version)
    return f"AntSonic_Update_{safe_ver}.exe"


def _download_worker(version: str, download_url: str, source: str):
    direct_url = to_direct_download_url(download_url)
    opener = _build_opener()
    updates_dir = get_updates_dir()
    tmp_path = updates_dir / f".download_{int(time.time())}.part"

    try:
        with _LOCK:
            _STATE.update({
                "state": "downloading",
                "progress": 1,
                "downloadedMB": 0.0,
                "totalMB": 0.0,
                "error": "",
            })

        req = urllib.request.Request(direct_url, headers={"User-Agent": USER_AGENT})
        resp = opener.open(req, timeout=30.0)

        content_type = (resp.headers.get("Content-Type") or "").lower()
        if "text/html" in content_type and extract_gdrive_file_id(download_url):
            html_body = resp.read(512 * 1024).decode("utf-8", errors="replace")
            resp.close()
            confirmed = _resolve_gdrive_confirm_url(html_body, direct_url)
            if not confirmed:
                raise ValueError("Nie udało się pobrać pliku z Dysku Google (sprawdź uprawnienia udostępniania).")
            req2 = urllib.request.Request(confirmed, headers={"User-Agent": USER_AGENT})
            resp = opener.open(req2, timeout=30.0)

        total_bytes = int(resp.headers.get("Content-Length") or 0)
        filename = _infer_filename(download_url, resp.headers, version)
        final_path = updates_dir / filename

        downloaded = 0
        chunk_size = 256 * 1024
        with open(tmp_path, "wb") as out_f:
            while True:
                chunk = resp.read(chunk_size)
                if not chunk:
                    break
                out_f.write(chunk)
                downloaded += len(chunk)
                pct = int(min(99, (downloaded * 100) / total_bytes)) if total_bytes > 0 else 50
                with _LOCK:
                    _STATE["progress"] = pct
                    _STATE["downloadedMB"] = round(downloaded / (1024 * 1024), 1)
                    _STATE["totalMB"] = round(total_bytes / (1024 * 1024), 1) if total_bytes > 0 else 0.0
        resp.close()

        if downloaded < 1024:
            raise ValueError("Pobrany plik aktualizacji jest pusty lub uszkodzony.")

        # Validate magic header (MZ for .exe, PK for .zip)
        with open(tmp_path, "rb") as check_f:
            magic = check_f.read(4)
        if final_path.suffix.lower() == ".exe" and not magic.startswith(b"MZ"):
            if magic.startswith(b"PK"):
                final_path = final_path.with_suffix(".zip")
            else:
                raise ValueError("Pobrany plik nie jest poprawnym instalatorem (.exe) ani archiwum (.zip).")
        elif final_path.suffix.lower() == ".zip" and not magic.startswith(b"PK"):
            if magic.startswith(b"MZ"):
                final_path = final_path.with_suffix(".exe")
            else:
                raise ValueError("Pobrany plik nie jest poprawnym archiwum aktualizacji (.zip).")

        if final_path.exists():
            try:
                final_path.unlink()
            except OSError:
                pass
        shutil.move(str(tmp_path), str(final_path))

        # Write ready marker so restart-on-next-launch can also detect it
        marker = updates_dir / "pending_update.json"
        marker.write_text(
            json.dumps({
                "version": version,
                "stagedFile": str(final_path),
                "source": source,
                "downloadedAt": int(time.time()),
            }, indent=2, ensure_ascii=False),
            encoding="utf-8",
        )

        with _LOCK:
            _STATE.update({
                "state": "ready",
                "progress": 100,
                "stagedFile": str(final_path),
                "error": "",
            })
        print(f"[updater] Gotowa aktualizacja v{version}: {final_path}")

    except Exception as exc:
        try:
            if tmp_path.exists():
                tmp_path.unlink()
        except OSError:
            pass
        with _LOCK:
            _STATE.update({
                "state": "error",
                "error": str(exc),
            })
        print(f"[updater] Błąd pobierania aktualizacji: {exc}")


def _check_worker(auto_download: bool = True):
    cfg = load_update_config()
    with _LOCK:
        if _STATE["state"] in ("downloading", "applying"):
            return
        _STATE["state"] = "checking"
        _STATE["error"] = ""

    # Check if an already-downloaded update is staged and newer than current version
    marker = get_updates_dir() / "pending_update.json"
    if marker.is_file():
        try:
            mdata = json.loads(marker.read_text(encoding="utf-8"))
            staged = Path(mdata.get("stagedFile") or "")
            mver = str(mdata.get("version") or "")
            if staged.is_file() and is_newer_version(mver, APP_VERSION):
                with _LOCK:
                    _STATE.update({
                        "latestVersion": mver,
                        "updateAvailable": True,
                        "state": "ready",
                        "progress": 100,
                        "stagedFile": str(staged),
                        "source": str(mdata.get("source") or "gdrive"),
                        "lastChecked": int(time.time()),
                    })
                return
            elif not is_newer_version(mver, APP_VERSION):
                # Already updated to this version — clean up old staged file
                try:
                    marker.unlink()
                except OSError:
                    pass
                try:
                    if staged.is_file():
                        staged.unlink()
                except OSError:
                    pass
        except Exception:
            pass

    info = None
    last_err = ""

    gdrive_url = str(cfg.get("gdriveUpdateUrl") or "").strip()
    if gdrive_url:
        try:
            info = _check_gdrive_manifest(gdrive_url)
        except Exception as exc:
            last_err = f"Dysk Google: {exc}"

    if info is None and cfg.get("allowGithubFallback", True):
        try:
            info = _check_github_release()
        except Exception as exc:
            if not last_err:
                last_err = f"GitHub: {exc}"

    if info is None:
        with _LOCK:
            _STATE.update({
                "state": "error" if last_err else "idle",
                "error": last_err,
                "lastChecked": int(time.time()),
            })
        return

    remote_ver = info["version"]
    newer = is_newer_version(remote_ver, APP_VERSION)
    with _LOCK:
        _STATE.update({
            "latestVersion": remote_ver,
            "updateAvailable": newer,
            "source": info["source"],
            "downloadUrl": info["downloadUrl"],
            "notes": info.get("notes", ""),
            "lastChecked": int(time.time()),
            "error": "",
            "state": "available" if newer else "idle",
        })

    if newer and auto_download and cfg.get("autoUpdateEnabled", True):
        start_download()


def check_for_updates_async(delay_sec: float = 0.0, auto_download: bool = True) -> dict[str, Any]:
    global _CHECK_THREAD
    with _LOCK:
        if _CHECK_THREAD is not None and _CHECK_THREAD.is_alive():
            return get_update_status()

        def _runner():
            if delay_sec > 0:
                time.sleep(delay_sec)
            _check_worker(auto_download=auto_download)

        _CHECK_THREAD = threading.Thread(target=_runner, daemon=True, name="AntSonicUpdaterCheck")
        _CHECK_THREAD.start()
        return get_update_status()


def start_download() -> dict[str, Any]:
    global _DOWNLOAD_THREAD
    with _LOCK:
        if _STATE["state"] in ("downloading", "ready", "applying"):
            return get_update_status()
        dl_url = _STATE.get("downloadUrl") or ""
        ver = _STATE.get("latestVersion") or ""
        src = _STATE.get("source") or "gdrive"
        if not dl_url or not ver:
            return get_update_status()
        _DOWNLOAD_THREAD = threading.Thread(
            target=_download_worker,
            args=(ver, dl_url, src),
            daemon=True,
            name="AntSonicUpdaterDownload",
        )
        _DOWNLOAD_THREAD.start()
        return get_update_status()


def get_update_status() -> dict[str, Any]:
    with _LOCK:
        out = dict(_STATE)
    out["config"] = load_update_config()
    return out


def apply_staged_update(app_dir: Path | None = None) -> dict[str, Any]:
    """
    Launch the downloaded update (`.exe` installer or `.zip` patch) detached from the current process,
    so the app can exit immediately and let the update replace files cleanly.
    """
    with _LOCK:
        staged_str = _STATE.get("stagedFile") or ""
        if not staged_str:
            marker = get_updates_dir() / "pending_update.json"
            if marker.is_file():
                try:
                    staged_str = str(json.loads(marker.read_text(encoding="utf-8")).get("stagedFile") or "")
                except Exception:
                    staged_str = ""
        staged = Path(staged_str) if staged_str else None
        if not staged or not staged.is_file():
            return {"ok": False, "error": "Brak pobranego pliku aktualizacji."}
        _STATE["state"] = "applying"

    target_dir = app_dir or Path(__file__).resolve().parent
    updates_dir = get_updates_dir()

    if staged.suffix.lower() == ".exe":
        # Detached PowerShell waits 1.2s for AntSonic/server.py to close, then starts the installer
        ps_script = updates_dir / "run_update.ps1"
        ps_script.write_text(
            f"Start-Sleep -Milliseconds 1200\n"
            f"Start-Process -FilePath '{str(staged)}' -WorkingDirectory '{str(staged.parent)}'\n",
            encoding="utf-8",
        )
        subprocess.Popen(
            ["powershell.exe", "-NoProfile", "-ExecutionPolicy", "Bypass", "-WindowStyle", "Hidden", "-File", str(ps_script)],
            creationflags=CREATE_NO_WINDOW | subprocess.DETACHED_PROCESS,
            close_fds=True,
        )
        return {"ok": True, "mode": "exe", "stagedFile": str(staged), "message": "Uruchamianie instalatora aktualizacji..."}

    if staged.suffix.lower() == ".zip":
        # Detached PowerShell waits 1.5s, extracts .zip over app_dir (preserving library/ and configs), and relaunches MyAtmos3D.exe
        relaunch_exe = target_dir / "MyAtmos3D.exe"
        relaunch_cmd = (
            f"Start-Process -FilePath '{str(relaunch_exe)}' -WorkingDirectory '{str(target_dir)}'"
            if relaunch_exe.is_file()
            else f"Start-Process -FilePath 'pythonw.exe' -ArgumentList 'desktop_app.py' -WorkingDirectory '{str(target_dir)}'"
        )
        ps_script = updates_dir / "apply_zip_update.ps1"
        ps_script.write_text(
            f"Start-Sleep -Milliseconds 1500\n"
            f"Expand-Archive -Path '{str(staged)}' -DestinationPath '{str(target_dir)}' -Force\n"
            f"Remove-Item -Path '{str(updates_dir / 'pending_update.json')}' -Force -ErrorAction SilentlyContinue\n"
            f"{relaunch_cmd}\n",
            encoding="utf-8",
        )
        subprocess.Popen(
            ["powershell.exe", "-NoProfile", "-ExecutionPolicy", "Bypass", "-WindowStyle", "Hidden", "-File", str(ps_script)],
            creationflags=CREATE_NO_WINDOW | subprocess.DETACHED_PROCESS,
            close_fds=True,
        )
        return {"ok": True, "mode": "zip", "stagedFile": str(staged), "message": "Instalowanie aktualizacji i ponowne uruchamianie..."}

    return {"ok": False, "error": f"Nieobsługiwany format aktualizacji: {staged.suffix}"}
