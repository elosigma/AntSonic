#!/usr/bin/env python3
"""
MyAtmos OS 3D — Native Windows Desktop Application Window (pywebview / WebView2)
Opens as a real standalone Windows app window (NOT a browser window!),
automatically manages server.py (:8800) + AutoDub Studio (:8850) in the background,
and cleanly shuts them down when the window is closed.
"""

import os
import shutil
import socket
import subprocess
import sys
import tempfile
import time
from pathlib import Path

import webview

PORT = int(os.environ.get("PORT", "8800"))
URL = f"http://127.0.0.1:{PORT}"
CREATE_NO_WINDOW = 0x08000000 if os.name == "nt" else 0


def find_app_dir() -> Path:
    """Locate the MyAtmos directory whether running as .py or frozen PyInstaller .exe."""
    candidates = []
    if getattr(sys, "frozen", False):
        exe_dir = Path(sys.executable).resolve().parent
        candidates.append(exe_dir)
    else:
        candidates.append(Path(__file__).resolve().parent)

    candidates.extend([
        Path(r"C:\Program Files\AntForge Technology\AntSonic"),
        Path(r"C:\Program Files\AntForge Technology\MyAtmosOS"),
        Path(os.environ.get("LOCALAPPDATA", "")) / "AntForge Technology" / "AntSonic",
        Path(os.environ.get("LOCALAPPDATA", "")) / "AntForge Technology" / "MyAtmosOS",
        Path(r"C:\Program Files\MyAtmosOS"),
        Path(os.environ.get("LOCALAPPDATA", "")) / "MyAtmosOS",
        Path.home() / "Desktop" / "AntSonic",
        Path.home() / "Desktop" / "MyAtmos",
    ])
    for c in candidates:
        if (c / "server.py").is_file():
            return c
    return Path(__file__).resolve().parent


def is_port_open(port: int) -> bool:
    try:
        with socket.create_connection(("127.0.0.1", port), timeout=0.35):
            return True
    except OSError:
        return False


def find_python_exe(app_dir: Path | None = None) -> str:
    if app_dir is not None:
        for rel in (
            app_dir / ".venv_core" / "Scripts" / "pythonw.exe",
            app_dir / ".venv_core" / "Scripts" / "python.exe",
            app_dir / "tools" / "python" / "pythonw.exe",
            app_dir / "tools" / "python" / "python.exe",
        ):
            if rel.is_file():
                return str(rel)
    if not getattr(sys, "frozen", False):
        pyw = Path(sys.executable).with_name("pythonw.exe")
        return str(pyw if pyw.is_file() else sys.executable)
    for name in ("pythonw.exe", "python.exe"):
        found = shutil.which(name)
        if found:
            return found
    return "pythonw.exe"


def get_user_data_dir() -> Path:
    base = Path(os.environ.get("LOCALAPPDATA") or tempfile.gettempdir())
    d = base / "AntForge Technology" / "MyAtmosOS"
    d.mkdir(parents=True, exist_ok=True)
    return d


def get_log_path() -> Path:
    """Return a user-writable path for server.log (never inside Program Files)."""
    return get_user_data_dir() / "server.log"


def get_browser_profile_dir() -> Path:
    """Persistent WebView2 profile folder so Spotify / YouTube logins are remembered."""
    prof = get_user_data_dir() / "browser_profile"
    prof.mkdir(parents=True, exist_ok=True)
    return prof


class DesktopBridge:
    """Native WinForms bridge that docks a persistent WebView2 browser (Spotify / YouTube) inside the app window."""

    def __init__(self, app_dir: Path | None = None):
        self._window = None
        self._embedded_wv = None
        self._current_url = ""
        self._last_bounds = None
        self._app_dir = app_dir or find_app_dir()
        self._extra_server_proc = None
        self._extra_log_handle = None

    def ensure_server_running(self) -> dict:
        """Guarantee that server.py is listening on PORT (auto-restarts it if stopped)."""
        if is_port_open(PORT):
            return {"ok": True, "alreadyRunning": True}
        try:
            py_exe = find_python_exe(self._app_dir)
            try:
                self._extra_log_handle = open(get_log_path(), "ab")
                log_f = self._extra_log_handle
            except OSError:
                self._extra_log_handle = None
                log_f = subprocess.DEVNULL
            clean_env = os.environ.copy()
            for k in ("TCL_LIBRARY", "TK_LIBRARY", "TIX_LIBRARY", "PYTHONHOME", "_MEIPASS", "_MEIPASS2"):
                clean_env.pop(k, None)
            self._extra_server_proc = subprocess.Popen(
                [py_exe, str(self._app_dir / "server.py")],
                cwd=str(self._app_dir),
                env=clean_env,
                stdout=log_f,
                stderr=log_f,
                creationflags=CREATE_NO_WINDOW,
            )
            for _ in range(45):
                if is_port_open(PORT):
                    return {"ok": True, "restarted": True}
                time.sleep(0.15)
            return {"ok": False, "error": "Serwer lokalny nie zdążył się uruchomić."}
        except Exception as e:
            return {"ok": False, "error": str(e)}

    def attach(self, window):
        self._window = window

    def _run_ui(self, fn, async_call: bool = False):
        if self._window is None or getattr(self._window, "native", None) is None:
            return False
        form = self._window.native
        from System import Action
        if form.InvokeRequired:
            if async_call:
                form.BeginInvoke(Action(fn))
            else:
                form.Invoke(Action(fn))
        else:
            fn()
        return True

    def _ensure_webview_ui(self):
        if self._embedded_wv is not None:
            return self._embedded_wv
        import webview.platforms.edgechromium as ec
        from System.Drawing import Color

        form = self._window.native
        wv = ec.WebView2()
        props = ec.CoreWebView2CreationProperties()
        props.UserDataFolder = str(get_browser_profile_dir())
        props.set_IsInPrivateModeEnabled(False)
        wv.CreationProperties = props
        wv.DefaultBackgroundColor = Color.FromArgb(20, 20, 20)
        wv.Visible = False
        form.Controls.Add(wv)
        wv.BringToFront()
        self._embedded_wv = wv
        return wv

    def embed_browser_show(self, url: str, x: float, y: float, width: float, height: float, dpr: float = 1.0) -> dict:
        clean_url = str(url or "").strip() or "https://open.spotify.com"
        if not clean_url.startswith(("https://", "http://")):
            clean_url = "https://" + clean_url

        def _do():
            from System import Uri
            from System.Drawing import Point, Size
            wv = self._ensure_webview_ui()
            scale = float(dpr or 1.0)
            px = max(0, int(round(x * scale)))
            py = max(0, int(round(y * scale)))
            pw = max(120, int(round(width * scale)))
            ph = max(120, int(round(height * scale)))
            wv.Location = Point(px, py)
            wv.Size = Size(pw, ph)
            if self._current_url != clean_url:
                self._current_url = clean_url
                try:
                    if wv.CoreWebView2 is not None:
                        wv.CoreWebView2.Navigate(clean_url)
                    else:
                        wv.Source = Uri(clean_url)
                except Exception:
                    wv.Source = Uri(clean_url)
            wv.Visible = True
            wv.BringToFront()

        try:
            ok = self._run_ui(_do)
            return {"ok": bool(ok), "url": clean_url}
        except Exception as e:
            return {"ok": False, "error": str(e)}

    def embed_browser_bounds(self, x: float, y: float, width: float, height: float, dpr: float = 1.0) -> dict:
        scale = float(dpr or 1.0)
        bounds = (
            max(0, int(round(x * scale))),
            max(0, int(round(y * scale))),
            max(120, int(round(width * scale))),
            max(120, int(round(height * scale))),
        )
        if bounds == self._last_bounds:
            return {"ok": True}
        self._last_bounds = bounds

        def _do():
            if self._embedded_wv is None or not self._embedded_wv.Visible:
                return
            from System.Drawing import Point, Size
            px, py, pw, ph = bounds
            self._embedded_wv.Location = Point(px, py)
            self._embedded_wv.Size = Size(pw, ph)

        try:
            self._run_ui(_do, async_call=True)
            return {"ok": True}
        except Exception as e:
            return {"ok": False, "error": str(e)}

    def embed_browser_hide(self) -> dict:
        def _do():
            if self._embedded_wv is not None:
                self._embedded_wv.Visible = False

        try:
            self._run_ui(_do)
            return {"ok": True}
        except Exception as e:
            return {"ok": False, "error": str(e)}

    def embed_browser_nav(self, action: str) -> dict:
        def _do():
            if self._embedded_wv is None or self._embedded_wv.CoreWebView2 is None:
                return
            core = self._embedded_wv.CoreWebView2
            if action == "back" and core.CanGoBack:
                core.GoBack()
            elif action == "forward" and core.CanGoForward:
                core.GoForward()
            elif action == "reload":
                core.Reload()

        try:
            self._run_ui(_do)
            return {"ok": True}
        except Exception as e:
            return {"ok": False, "error": str(e)}


    def _pick_file_winforms_ps(self, title: str, filter_str: str) -> dict:
        """Bulletproof Windows OpenFileDialog fallback (UTF-8 safe, immune to pywebview API changes)."""
        ps = (
            "[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; "
            "Add-Type -AssemblyName System.Windows.Forms; "
            "$f = New-Object System.Windows.Forms.Form; $f.TopMost = $true; $f.StartPosition = 'CenterScreen'; "
            "$f.ShowInTaskbar = $false; $f.Opacity = 0; $f.Show(); $f.Activate(); "
            "$d = New-Object System.Windows.Forms.OpenFileDialog; "
            f"$d.Title = '{title}'; "
            f"$d.Filter = '{filter_str}'; "
            "if ($d.ShowDialog($f) -eq 'OK') { [Console]::Out.Write($d.FileName) }; "
            "$f.Close(); $f.Dispose()"
        )
        res = subprocess.run(
            ["powershell", "-NoProfile", "-STA", "-Command", ps],
            capture_output=True, text=True, encoding="utf-8", errors="replace",
            creationflags=CREATE_NO_WINDOW,
        )
        chosen = (res.stdout or "").strip()
        if not chosen:
            return {"ok": False, "cancelled": True}
        return {"ok": True, "path": chosen}

    def pick_movie_file(self) -> dict:
        """Open a native Windows file picker attached directly to the main AntSonic window (always on top)."""
        self.ensure_server_running()
        file_types = (
            "Filmy i audio (*.mkv;*.mp4;*.mov;*.m4v;*.eac3;*.ec3;*.ac3;*.thd;*.m4a;*.wav;*.flac)",
            "Wszystkie pliki (*.*)",
        )
        if self._window is not None:
            try:
                if hasattr(webview, "FileDialog") and hasattr(webview.FileDialog, "OPEN"):
                    dialog_type = webview.FileDialog.OPEN
                else:
                    dialog_type = getattr(webview, "OPEN_DIALOG", 10)
                res = self._window.create_file_dialog(
                    dialog_type,
                    allow_multiple=False,
                    file_types=file_types,
                )
                if not res:
                    return {"ok": False, "cancelled": True}
                chosen = res[0] if isinstance(res, (list, tuple)) else str(res)
                return {"ok": True, "path": str(chosen)}
            except Exception:
                pass
        try:
            return self._pick_file_winforms_ps(
                "Wybierz film (MKV / MP4 / Dolby Atmos)",
                "Filmy i audio|*.mkv;*.mp4;*.mov;*.m4v;*.eac3;*.ec3;*.ac3;*.thd;*.m4a;*.wav;*.flac|Wszystkie pliki|*.*",
            )
        except Exception as e:
            return {"ok": False, "error": str(e)}

    def pick_subtitle_file(self) -> dict:
        """Open a native Windows file picker for ready subtitle files (.srt, .vtt, .ass)."""
        try:
            return self._pick_file_winforms_ps(
                "Wybierz gotowe napisy (.srt / .vtt / .ass)",
                "Pliki napisów|*.srt;*.vtt;*.ass;*.ssa|Wszystkie pliki|*.*",
            )
        except Exception as e:
            return {"ok": False, "error": str(e)}

    def restart_for_update(self) -> dict:
        """Apply a staged Google Drive / GitHub update and close the app cleanly so files can be updated."""
        try:
            import urllib.request
            import json as _json
            req = urllib.request.Request(f"{URL}/api/update/apply", data=b"{}", headers={"Content-Type": "application/json"}, method="POST")
            with urllib.request.urlopen(req, timeout=8.0) as resp:
                data = _json.loads(resp.read().decode("utf-8", errors="replace"))
            if not data.get("ok"):
                return data
            if self._window is not None:
                import threading
                def _close_win():
                    try:
                        self._window.destroy()
                    except Exception:
                        os._exit(0)
                threading.Timer(0.25, _close_win).start()
            return data
        except Exception as e:
            return {"ok": False, "error": str(e)}

    def dispose(self):
        def _do():
            if self._embedded_wv is not None:
                try:
                    self._embedded_wv.Visible = False
                    self._embedded_wv.Dispose()
                except Exception:
                    pass
                self._embedded_wv = None
        try:
            self._run_ui(_do)
        except Exception:
            pass
        if self._extra_server_proc is not None and self._extra_server_proc.poll() is None:
            try:
                self._extra_server_proc.terminate()
                self._extra_server_proc.wait(timeout=2.0)
            except Exception:
                try:
                    self._extra_server_proc.kill()
                except Exception:
                    pass
            self._extra_server_proc = None
        if self._extra_log_handle is not None:
            try:
                self._extra_log_handle.close()
            except Exception:
                pass
            self._extra_log_handle = None


def main():
    # Enable full 5.1 / 7.1 discrete channel output in Edge WebView2 (PlayReady E-AC-3 5.1!)
    cur_args = os.environ.get("WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS", "")
    if "--try-supported-channel-layouts" not in cur_args:
        os.environ["WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS"] = (cur_args + " --try-supported-channel-layouts").strip()

    app_dir = find_app_dir()
    server_proc = None
    log_handle = None

    if not is_port_open(PORT):
        py_exe = find_python_exe(app_dir)
        try:
            log_handle = open(get_log_path(), "ab")
            log_target = log_handle
        except OSError:
            log_handle = None
            log_target = subprocess.DEVNULL
        clean_env = os.environ.copy()
        for k in ("TCL_LIBRARY", "TK_LIBRARY", "TIX_LIBRARY", "PYTHONHOME", "_MEIPASS", "_MEIPASS2"):
            clean_env.pop(k, None)
        server_proc = subprocess.Popen(
            [py_exe, str(app_dir / "server.py")],
            cwd=str(app_dir),
            env=clean_env,
            stdout=log_target,
            stderr=log_target,
            creationflags=CREATE_NO_WINDOW,
        )
        for _ in range(45):
            if is_port_open(PORT):
                break
            time.sleep(0.15)

    try:
        bridge = DesktopBridge(app_dir)
        win = webview.create_window(
            title="AntSonic 3D — 5.1.2 Spatial Studio",
            url=URL,
            width=1280,
            height=860,
            min_size=(900, 620),
            background_color="#202020",
            js_api=bridge,
        )
        bridge.attach(win)
        win.events.closing += lambda: bridge.dispose()
        webview.start(
            gui="edgechromium",
            private_mode=False,
            storage_path=str(get_user_data_dir() / "app_profile"),
        )
    finally:
        if server_proc is not None and server_proc.poll() is None:
            try:
                server_proc.terminate()
                server_proc.wait(timeout=3.0)
            except Exception:
                try:
                    server_proc.kill()
                except Exception:
                    pass
        if log_handle is not None:
            try:
                log_handle.close()
            except Exception:
                pass


if __name__ == "__main__":
    main()
