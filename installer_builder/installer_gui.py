#!/usr/bin/env python3
"""
MyAtmos OS 3D — Kreator Instalacji (AntForge Technology)
Czarno-biały kreator PL/EN z wbudowanym instalatorem Pythona 3.11.9,
4 trybami instalacji, bezpieczną ścieżką Program Files i rejestracją Wydawcy.
"""

import ctypes
import os
import shutil
import subprocess
import sys
import tempfile
import threading
import tkinter as tk
from tkinter import filedialog, messagebox, ttk
import urllib.request
import winreg
import zipfile
from pathlib import Path

CREATE_NO_WINDOW = 0x08000000 if os.name == "nt" else 0
PYTHON_INSTALLER_URL = "https://www.python.org/ftp/python/3.11.9/python-3.11.9-amd64.exe"
PUBLISHER_NAME = "AntForge Technology"
APP_DISPLAY_NAME = "AntSonic 3D"
APP_VERSION = "2.0.0"

CORE_PACKAGES = [
    "numpy",
    "sounddevice",
    "pyaudiowpatch",
    "pywebview",
    "imageio-ffmpeg",
]

# Monochrome black & white palette
BG_MAIN = "#0e0e0e"
BG_CARD = "#171717"
BG_INPUT = "#111111"
BORDER = "#2e2e2e"
FG_TEXT = "#ffffff"
FG_MUTED = "#a3a3a3"
BTN_PRI_BG = "#ffffff"
BTN_PRI_FG = "#0e0e0e"
BTN_SEC_BG = "#222222"
BTN_SEC_FG = "#ffffff"

I18N = {
    "pl": {
        "win_title": "Kreator instalacji — AntSonic 3D (AntForge Technology)",
        "subtitle": "Wydawca: AntForge Technology  •  AntSonic 5.1.2  •  Lektor AI  •  Dubbing PL",
        "lang_label": "Język:",
        "sys_header": "WYKRYTO W SYSTEMIE",
        "py_found": "Python 3.11+: Wykryto",
        "py_missing": "Python 3.11+: Brak (zostanie zainstalowany z wbudowanego pakietu)",
        "inst_found": "Istniejąca instalacja AntSonic: Wykryto",
        "inst_missing": "Istniejąca instalacja AntSonic: Brak (czysta instalacja)",
        "mode_header": "1. WYBIERZ TRYB INSTALACJI",
        "mode_update": "Aktualizuj program (zachowuje filmy i kalibrację)",
        "mode_fresh": "Zainstaluj od nowa (AntSonic 3D — 100% offline)",
        "mode_with_py": "Zainstaluj z Pythonem (wbudowany Python 3.11.9 + AntSonic — 100% offline)",
        "mode_ai": "Zainstaluj z Dubbingiem PL i Lektorem AI (pełny pakiet GPU — online)",
        "dir_header": "2. WYBIERZ FOLDER INSTALACYJNY",
        "browse": "Zmień...",
        "shortcut_cb": "Utwórz skrót na Pulpicie",
        "continue_btn": "Kontynuuj →",
        "back_btn": "← Wstecz",
        "launch_btn": "Uruchom AntSonic 3D",
        "close_btn": "Zakończ",
        "prog_header": "POSTĘP INSTALACJI",
        "done_title": "AntSonic 3D — Gotowe",
        "done_msg": "Instalacja zakończona pomyślnie!",
        "err_title": "Błąd instalacji",
        "bad_path_title": "Niebezpieczna ścieżka",
        "bad_path_msg": "Wybrany folder jest zablokowany ze względów bezpieczeństwa. Wybierz inny folder.",
    },
    "en": {
        "win_title": "Setup Wizard — AntSonic 3D (AntForge Technology)",
        "subtitle": "Publisher: AntForge Technology  •  AntSonic 5.1.2  •  AI Voiceover  •  AI Dubbing",
        "lang_label": "Language:",
        "sys_header": "DETECTED ON THIS SYSTEM",
        "py_found": "Python 3.11+: Detected",
        "py_missing": "Python 3.11+: Not found (will install bundled Python 3.11.9)",
        "inst_found": "Existing AntSonic install: Detected",
        "inst_missing": "Existing AntSonic install: None (clean install)",
        "mode_header": "1. CHOOSE INSTALLATION MODE",
        "mode_update": "Update application (keeps your movies and calibration)",
        "mode_fresh": "Fresh install (AntSonic 3D — 100% offline)",
        "mode_with_py": "Install with Python (bundled Python 3.11.9 + AntSonic — 100% offline)",
        "mode_ai": "Install with AI Dubbing & AI Voiceover (full GPU suite — online)",
        "dir_header": "2. CHOOSE INSTALLATION FOLDER",
        "browse": "Browse...",
        "shortcut_cb": "Create Desktop shortcut",
        "continue_btn": "Continue →",
        "back_btn": "← Back",
        "launch_btn": "Launch AntSonic 3D",
        "close_btn": "Finish",
        "prog_header": "INSTALLATION PROGRESS",
        "done_title": "AntSonic 3D — Complete",
        "done_msg": "Installation completed successfully!",
        "err_title": "Installation error",
        "bad_path_title": "Unsafe path",
        "bad_path_msg": "Selected folder is blocked for safety. Please pick another folder.",
    },
    "de": {
        "win_title": "Installationsassistent — AntSonic 3D (AntForge Technology)",
        "subtitle": "Herausgeber: AntForge Technology  •  AntSonic 5.1.2  •  KI-Sprecher  •  KI-Dubbing",
        "lang_label": "Sprache:",
        "sys_header": "IM SYSTEM ERKANNT",
        "py_found": "Python 3.11+: Gefunden",
        "py_missing": "Python 3.11+: Nicht gefunden (wird aus dem Paket installiert)",
        "inst_found": "Bestehende AntSonic-Installation: Gefunden",
        "inst_missing": "Bestehende AntSonic-Installation: Keine (Neuinstallation)",
        "mode_header": "1. INSTALLATIONSMODUS WÄHLEN",
        "mode_update": "Programm aktualisieren (behält Filme und Kalibrierung)",
        "mode_fresh": "Neu installieren (AntSonic 3D — 100% offline)",
        "mode_with_py": "Mit Python installieren (Python 3.11.9 + AntSonic — 100% offline)",
        "mode_ai": "Mit KI-Dubbing & KI-Sprecher installieren (GPU-Paket — online)",
        "dir_header": "2. INSTALLATIONSORDNER WÄHLEN",
        "browse": "Ändern...",
        "shortcut_cb": "Desktop-Verknüpfung erstellen",
        "continue_btn": "Weiter →",
        "back_btn": "← Zurück",
        "launch_btn": "AntSonic 3D starten",
        "close_btn": "Fertigstellen",
        "prog_header": "INSTALLATIONSFORTSCHRITT",
        "done_title": "AntSonic 3D — Fertig",
        "done_msg": "Installation erfolgreich abgeschlossen!",
        "err_title": "Installationsfehler",
        "bad_path_title": "Unsicherer Pfad",
        "bad_path_msg": "Der gewählte Ordner ist aus Sicherheitsgründen gesperrt. Bitte wähle einen anderen.",
    },
}


def is_admin() -> bool:
    try:
        return bool(ctypes.windll.shell32.IsUserAnAdmin())
    except Exception:
        return False


def get_bundled_payload() -> Path:
    base = Path(getattr(sys, "_MEIPASS", Path(__file__).resolve().parent))
    return base / "payload.zip"


def default_safe_install_dir() -> Path:
    if is_admin():
        pf = os.environ.get("ProgramFiles", r"C:\Program Files")
        return (Path(pf) / PUBLISHER_NAME / "MyAtmosOS").resolve()
    local = os.environ.get("LOCALAPPDATA") or os.path.expandvars(r"%LOCALAPPDATA%")
    return (Path(local) / PUBLISHER_NAME / "MyAtmosOS").resolve()


def _forbidden_roots() -> set[Path]:
    raw = [
        os.environ.get("SystemRoot", r"C:\Windows"),
        os.environ.get("ProgramFiles", r"C:\Program Files"),
        os.environ.get("ProgramFiles(x86)", r"C:\Program Files (x86)"),
        os.environ.get("ProgramData", r"C:\ProgramData"),
        os.environ.get("USERPROFILE", ""),
        os.environ.get("APPDATA", ""),
        os.environ.get("LOCALAPPDATA", ""),
        os.path.expandvars(r"%USERPROFILE%\Desktop"),
        os.path.expandvars(r"%USERPROFILE%\Documents"),
        os.path.expandvars(r"%USERPROFILE%\Downloads"),
        r"C:\Users",
    ]
    out: set[Path] = set()
    for r in raw:
        if r and "%" not in r:
            try:
                out.add(Path(r).resolve())
            except Exception:
                pass
    return out


def validate_safe_install_dir(raw_path: str) -> tuple[bool, Path, str]:
    text = (raw_path or "").strip()
    if not text:
        safe = default_safe_install_dir()
        return True, safe, f"Domyślny folder: {safe}"

    try:
        p = Path(os.path.expandvars(text)).expanduser().resolve()
    except Exception as exc:
        return False, default_safe_install_dir(), f"Nieprawidłowa ścieżka: {exc}"

    win_root = Path(os.environ.get("SystemRoot", r"C:\Windows")).resolve()
    try:
        if p == win_root or p.is_relative_to(win_root):
            return False, default_safe_install_dir(), "Zablokowano instalację w folderze systemowym Windows!"
    except Exception:
        pass

    is_drive_root = (p.parent == p)
    forbidden = _forbidden_roots()
    if is_drive_root or p in forbidden:
        if is_drive_root and p.drive.upper() == "C:":
            safe = default_safe_install_dir()
            return True, safe, f"Przekierowano z C:\\ do bezpiecznego folderu: {safe}"
        safe = p / "MyAtmosOS"
        return True, safe, f"Dodano bezpieczny podfolder: {safe}"

    if p.is_dir():
        is_existing_myatmos = (p / "server.py").is_file() and (p / "web").is_dir()
        try:
            has_any = any(p.iterdir())
        except Exception:
            has_any = False
        if has_any and not is_existing_myatmos and p.name.lower() != "myatmosos":
            safe = p / "MyAtmosOS"
            return True, safe, f"Izolacja w bezpiecznym podfolderze: {safe}"

    return True, p, f"Folder docelowy: {p}"


def detect_existing_installation() -> Path | None:
    pf = os.environ.get("ProgramFiles", r"C:\Program Files")
    local = os.environ.get("LOCALAPPDATA") or os.path.expandvars(r"%LOCALAPPDATA%")
    candidates: list[Path] = [
        Path(pf) / PUBLISHER_NAME / "MyAtmosOS",
        Path(local) / PUBLISHER_NAME / "MyAtmosOS",
        Path(pf) / "MyAtmosOS",
        Path(local) / "MyAtmosOS",
    ]
    for c in candidates:
        if (c / "server.py").is_file() and (c / "web").is_dir():
            return c.resolve()
    return None


def find_system_python() -> str | None:
    candidates = [
        shutil.which("python"),
        shutil.which("py"),
        os.path.expandvars(r"%LOCALAPPDATA%\Programs\Python\Python311\python.exe"),
        os.path.expandvars(r"%LOCALAPPDATA%\Programs\Python\Python312\python.exe"),
        r"C:\Program Files\Python311\python.exe",
        r"C:\Program Files\Python312\python.exe",
    ]
    for c in candidates:
        if not c or not os.path.isfile(c):
            continue
        try:
            r = subprocess.run(
                [c, "-c", "import sys; print(sys.version_info[:2])"],
                capture_output=True, text=True, timeout=5, creationflags=CREATE_NO_WINDOW,
            )
            if r.returncode == 0 and "(3, 1" in r.stdout:
                return c
        except Exception:
            continue
    return None


def register_in_windows_apps(target_dir: Path, exe_path: Path):
    subkey = r"SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\MyAtmosOS"
    root = winreg.HKEY_LOCAL_MACHINE if is_admin() else winreg.HKEY_CURRENT_USER
    uninstall_ps = (
        f'powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "'
        f'Stop-Process -Name MyAtmos3D -Force -ErrorAction SilentlyContinue; '
        f'Remove-Item -LiteralPath \'{target_dir}\' -Recurse -Force -ErrorAction SilentlyContinue; '
        f'Remove-Item -LiteralPath \'$env:USERPROFILE\\Desktop\\MyAtmos 3D.lnk\' -Force -ErrorAction SilentlyContinue; '
        f'Remove-Item -LiteralPath \'$env:APPDATA\\Microsoft\\Windows\\Start Menu\\Programs\\MyAtmos 3D.lnk\' -Force -ErrorAction SilentlyContinue; '
        f'Remove-Item -Path \'HKLM:\\{subkey}\' -Force -ErrorAction SilentlyContinue; '
        f'Remove-Item -Path \'HKCU:\\{subkey}\' -Force -ErrorAction SilentlyContinue"'
    )
    with winreg.CreateKey(root, subkey) as key:
        winreg.SetValueEx(key, "DisplayName", 0, winreg.REG_SZ, APP_DISPLAY_NAME)
        winreg.SetValueEx(key, "Publisher", 0, winreg.REG_SZ, PUBLISHER_NAME)
        winreg.SetValueEx(key, "DisplayVersion", 0, winreg.REG_SZ, APP_VERSION)
        winreg.SetValueEx(key, "InstallLocation", 0, winreg.REG_SZ, str(target_dir))
        winreg.SetValueEx(key, "DisplayIcon", 0, winreg.REG_SZ, f"{exe_path},0")
        winreg.SetValueEx(key, "UninstallString", 0, winreg.REG_SZ, uninstall_ps)
        winreg.SetValueEx(key, "NoModify", 0, winreg.REG_DWORD, 1)
        winreg.SetValueEx(key, "NoRepair", 0, winreg.REG_DWORD, 1)


def create_shortcut(lnk_path: Path, target_exe: Path, work_dir: Path):
    ps = (
        f'$ws = New-Object -ComObject WScript.Shell; '
        f'$s = $ws.CreateShortcut("{lnk_path}"); '
        f'$s.TargetPath = "{target_exe}"; '
        f'$s.WorkingDirectory = "{work_dir}"; '
        f'$s.Description = "MyAtmos OS 3D — AntForge Technology"; '
        f'$s.IconLocation = "shell32.dll,168"; '
        f'$s.Save()'
    )
    subprocess.run(["powershell", "-NoProfile", "-Command", ps], check=True, creationflags=CREATE_NO_WINDOW)


def stop_running_myatmos():
    subprocess.run(["taskkill", "/F", "/IM", "MyAtmos3D.exe"], capture_output=True, creationflags=CREATE_NO_WINDOW)
    subprocess.run(
        [
            "powershell", "-NoProfile", "-Command",
            "Get-NetTCPConnection -LocalPort 8800 -State Listen -ErrorAction SilentlyContinue | "
            "ForEach-Object { Stop-Process -Id $_.OwningProcess -Force -ErrorAction SilentlyContinue }",
        ],
        capture_output=True,
        creationflags=CREATE_NO_WINDOW,
    )


class InstallerApp(tk.Tk):
    def __init__(self):
        super().__init__()
        self.geometry("680x580")
        self.resizable(False, False)
        self.configure(bg=BG_MAIN)

        self.lang = "pl"
        self.detected_py = find_system_python()
        self.existing_dir = detect_existing_installation()

        default_dir = str(self.existing_dir) if self.existing_dir else str(default_safe_install_dir())
        default_mode = "update" if self.existing_dir else ("fresh" if self.detected_py else "with_python")

        self.mode_var = tk.StringVar(value=default_mode)  # update | fresh | with_python | full_ai
        self.install_dir_var = tk.StringVar(value=default_dir)
        self.desktop_shortcut_var = tk.BooleanVar(value=True)
        self.installed_exe: Path | None = None

        self._configure_ttk()
        self._build_ui()
        self._apply_language()
        self._refresh_path_guard()

    def _t(self, key: str) -> str:
        return I18N.get(self.lang, I18N["pl"]).get(key, key)

    def _configure_ttk(self):
        style = ttk.Style(self)
        style.theme_use("clam")
        style.configure(
            "Mono.Horizontal.TProgressbar",
            troughcolor="#1f1f1f",
            background="#ffffff",
            bordercolor="#2e2e2e",
            lightcolor="#ffffff",
            darkcolor="#ffffff",
            thickness=8,
        )

    def _build_ui(self):
        # Top bar: Title + Language toggle (PL / EN)
        hdr = tk.Frame(self, bg=BG_MAIN)
        hdr.pack(fill="x", padx=24, pady=(18, 8))

        hdr_left = tk.Frame(hdr, bg=BG_MAIN)
        hdr_left.pack(side="left", fill="x", expand=True)
        tk.Label(
            hdr_left, text="MYATMOS OS 3D", font=("Segoe UI", 17, "bold"),
            bg=BG_MAIN, fg=FG_TEXT, anchor="w",
        ).pack(fill="x")
        self.lbl_subtitle = tk.Label(
            hdr_left, text="", font=("Segoe UI", 10), bg=BG_MAIN, fg=FG_MUTED, anchor="w",
        )
        self.lbl_subtitle.pack(fill="x", pady=(2, 0))

        lang_box = tk.Frame(hdr, bg=BG_MAIN)
        lang_box.pack(side="right", anchor="n")
        self.lbl_lang = tk.Label(lang_box, text="", font=("Segoe UI", 9), bg=BG_MAIN, fg=FG_MUTED)
        self.lbl_lang.pack(side="left", padx=(0, 6))
        self.btn_pl = tk.Button(
            lang_box, text="PL", command=lambda: self._set_lang("pl"),
            font=("Segoe UI", 9, "bold"), relief="flat", padx=10, pady=4, cursor="hand2",
        )
        self.btn_pl.pack(side="left", padx=(0, 4))
        self.btn_en = tk.Button(
            lang_box, text="EN", command=lambda: self._set_lang("en"),
            font=("Segoe UI", 9, "bold"), relief="flat", padx=10, pady=4, cursor="hand2",
        )
        self.btn_en.pack(side="left", padx=(0, 4))
        self.btn_de = tk.Button(
            lang_box, text="DE", command=lambda: self._set_lang("de"),
            font=("Segoe UI", 9, "bold"), relief="flat", padx=10, pady=4, cursor="hand2",
        )
        self.btn_de.pack(side="left")

        # Detection banner
        det_card = tk.Frame(self, bg=BG_CARD, highlightbackground=BORDER, highlightthickness=1)
        det_card.pack(fill="x", padx=24, pady=6)
        self.lbl_sys_header = tk.Label(
            det_card, text="", font=("Segoe UI", 9, "bold"), bg=BG_CARD, fg=FG_MUTED, anchor="w",
        )
        self.lbl_sys_header.pack(fill="x", padx=14, pady=(8, 2))
        self.lbl_py_status = tk.Label(
            det_card, text="", font=("Consolas", 9), bg=BG_CARD, fg=FG_TEXT, anchor="w",
        )
        self.lbl_py_status.pack(fill="x", padx=14)
        self.lbl_inst_status = tk.Label(
            det_card, text="", font=("Consolas", 9), bg=BG_CARD, fg=FG_MUTED, anchor="w",
        )
        self.lbl_inst_status.pack(fill="x", padx=14, pady=(0, 8))

        # Container for Wizard pages (Page 1 = Setup options, Page 2 = Installing)
        self.page_setup = tk.Frame(self, bg=BG_MAIN)
        self.page_setup.pack(fill="both", expand=True)

        # Step 1: 4 Installation Modes
        mode_card = tk.Frame(self.page_setup, bg=BG_CARD, highlightbackground=BORDER, highlightthickness=1)
        mode_card.pack(fill="x", padx=24, pady=6)
        self.lbl_mode_header = tk.Label(
            mode_card, text="", font=("Segoe UI", 9, "bold"), bg=BG_CARD, fg=FG_MUTED, anchor="w",
        )
        self.lbl_mode_header.pack(fill="x", padx=14, pady=(10, 4))

        rb_kw = dict(
            bg=BG_CARD, fg=FG_TEXT, selectcolor=BG_INPUT,
            activebackground=BG_CARD, activeforeground=FG_TEXT,
            font=("Segoe UI", 10), anchor="w", padx=4, pady=3, cursor="hand2",
        )
        self.rb_update = tk.Radiobutton(mode_card, variable=self.mode_var, value="update", **rb_kw)
        self.rb_update.pack(fill="x", padx=14)
        self.rb_fresh = tk.Radiobutton(mode_card, variable=self.mode_var, value="fresh", **rb_kw)
        self.rb_fresh.pack(fill="x", padx=14)
        self.rb_with_py = tk.Radiobutton(mode_card, variable=self.mode_var, value="with_python", **rb_kw)
        self.rb_with_py.pack(fill="x", padx=14)
        self.rb_ai = tk.Radiobutton(mode_card, variable=self.mode_var, value="full_ai", **rb_kw)
        self.rb_ai.pack(fill="x", padx=14, pady=(0, 10))

        # Step 2: Folder & Desktop Shortcut
        dir_card = tk.Frame(self.page_setup, bg=BG_CARD, highlightbackground=BORDER, highlightthickness=1)
        dir_card.pack(fill="x", padx=24, pady=6)
        self.lbl_dir_header = tk.Label(
            dir_card, text="", font=("Segoe UI", 9, "bold"), bg=BG_CARD, fg=FG_MUTED, anchor="w",
        )
        self.lbl_dir_header.pack(fill="x", padx=14, pady=(10, 4))

        dir_in = tk.Frame(dir_card, bg=BG_CARD)
        dir_in.pack(fill="x", padx=14)
        e_dir = tk.Entry(
            dir_in, textvariable=self.install_dir_var, bg=BG_INPUT, fg=FG_TEXT,
            insertbackground=FG_TEXT, relief="flat", highlightbackground=BORDER, highlightthickness=1,
            font=("Consolas", 10),
        )
        e_dir.pack(side="left", fill="x", expand=True, ipady=4)
        e_dir.bind("<KeyRelease>", lambda _e: self._refresh_path_guard())
        self.btn_browse = tk.Button(
            dir_in, text="", command=self._browse_dir,
            bg=BTN_SEC_BG, fg=BTN_SEC_FG, relief="flat", padx=12, pady=4, cursor="hand2", font=("Segoe UI", 9),
        )
        self.btn_browse.pack(side="left", padx=(6, 0))

        self.path_guard_lbl = tk.Label(
            dir_card, text="", font=("Segoe UI", 9), bg=BG_CARD, fg=FG_MUTED, anchor="w",
        )
        self.path_guard_lbl.pack(fill="x", padx=14, pady=(4, 4))

        self.cb_shortcut = tk.Checkbutton(
            dir_card, variable=self.desktop_shortcut_var,
            bg=BG_CARD, fg=FG_TEXT, selectcolor=BG_INPUT,
            activebackground=BG_CARD, activeforeground=FG_TEXT,
            font=("Segoe UI", 10), anchor="w", cursor="hand2",
        )
        self.cb_shortcut.pack(fill="x", padx=14, pady=(0, 10))

        # Setup bottom bar
        setup_act = tk.Frame(self.page_setup, bg=BG_MAIN)
        setup_act.pack(fill="x", side="bottom", padx=24, pady=(8, 18))
        self.btn_continue = tk.Button(
            setup_act, text="", command=self._start_wizard_install,
            bg=BTN_PRI_BG, fg=BTN_PRI_FG, font=("Segoe UI", 10, "bold"),
            relief="flat", padx=24, pady=9, cursor="hand2",
        )
        self.btn_continue.pack(side="right")

        # Page 2: Progress & Log
        self.page_progress = tk.Frame(self, bg=BG_MAIN)
        prog_card = tk.Frame(self.page_progress, bg=BG_CARD, highlightbackground=BORDER, highlightthickness=1)
        prog_card.pack(fill="both", expand=True, padx=24, pady=6)
        self.lbl_prog_header = tk.Label(
            prog_card, text="", font=("Segoe UI", 9, "bold"), bg=BG_CARD, fg=FG_MUTED, anchor="w",
        )
        self.lbl_prog_header.pack(fill="x", padx=14, pady=(10, 6))

        self.progress = ttk.Progressbar(prog_card, mode="determinate", maximum=100, style="Mono.Horizontal.TProgressbar")
        self.progress.pack(fill="x", padx=14, pady=(0, 8))

        self.log_text = tk.Text(
            prog_card, height=13, bg=BG_INPUT, fg="#e5e5e5", relief="flat",
            highlightbackground=BORDER, highlightthickness=1,
            font=("Consolas", 9), state="disabled", wrap="word",
        )
        self.log_text.pack(fill="both", expand=True, padx=14, pady=(0, 12))

        prog_act = tk.Frame(self.page_progress, bg=BG_MAIN)
        prog_act.pack(fill="x", padx=24, pady=(6, 18))
        self.btn_back = tk.Button(
            prog_act, text="", command=self._show_setup_page,
            bg=BTN_SEC_BG, fg=BTN_SEC_FG, font=("Segoe UI", 10),
            relief="flat", padx=14, pady=8, state="disabled", cursor="hand2",
        )
        self.btn_back.pack(side="left")

        self.btn_close = tk.Button(
            prog_act, text="", command=self.destroy,
            bg=BTN_SEC_BG, fg=BTN_SEC_FG, font=("Segoe UI", 10),
            relief="flat", padx=16, pady=8, state="disabled", cursor="hand2",
        )
        self.btn_close.pack(side="right")

        self.btn_launch = tk.Button(
            prog_act, text="", command=self._launch_app,
            bg=BTN_SEC_BG, fg=FG_MUTED, font=("Segoe UI", 10, "bold"),
            relief="flat", padx=18, pady=8, state="disabled", cursor="hand2",
        )
        self.btn_launch.pack(side="right", padx=(0, 8))

    def _set_lang(self, lang: str):
        self.lang = lang
        self._apply_language()

    def _apply_language(self):
        self.title(self._t("win_title"))
        self.lbl_subtitle.configure(text=self._t("subtitle"))
        self.lbl_lang.configure(text=self._t("lang_label"))
        self.btn_pl.configure(
            bg=BTN_PRI_BG if self.lang == "pl" else BTN_SEC_BG,
            fg=BTN_PRI_FG if self.lang == "pl" else FG_MUTED,
        )
        self.btn_en.configure(
            bg=BTN_PRI_BG if self.lang == "en" else BTN_SEC_BG,
            fg=BTN_PRI_FG if self.lang == "en" else FG_MUTED,
        )
        self.btn_de.configure(
            bg=BTN_PRI_BG if self.lang == "de" else BTN_SEC_BG,
            fg=BTN_PRI_FG if self.lang == "de" else FG_MUTED,
        )
        self.lbl_sys_header.configure(text=self._t("sys_header"))
        py_txt = f"{self._t('py_found')} ({self.detected_py})" if self.detected_py else self._t("py_missing")
        inst_txt = f"{self._t('inst_found')} ({self.existing_dir})" if self.existing_dir else self._t("inst_missing")
        self.lbl_py_status.configure(text=py_txt)
        self.lbl_inst_status.configure(text=inst_txt)

        self.lbl_mode_header.configure(text=self._t("mode_header"))
        self.rb_update.configure(text=self._t("mode_update"))
        self.rb_fresh.configure(text=self._t("mode_fresh"))
        self.rb_with_py.configure(text=self._t("mode_with_py"))
        self.rb_ai.configure(text=self._t("mode_ai"))

        self.lbl_dir_header.configure(text=self._t("dir_header"))
        self.btn_browse.configure(text=self._t("browse"))
        self.cb_shortcut.configure(text=self._t("shortcut_cb"))
        self.btn_continue.configure(text=self._t("continue_btn"))
        self.lbl_prog_header.configure(text=self._t("prog_header"))
        self.btn_back.configure(text=self._t("back_btn"))
        self.btn_launch.configure(text=self._t("launch_btn"))
        self.btn_close.configure(text=self._t("close_btn"))

    def _show_setup_page(self):
        self.page_progress.pack_forget()
        self.page_setup.pack(fill="both", expand=True)

    def _show_progress_page(self):
        self.page_setup.pack_forget()
        self.page_progress.pack(fill="both", expand=True)

    def _refresh_path_guard(self):
        ok, safe_path, msg = validate_safe_install_dir(self.install_dir_var.get())
        self.path_guard_lbl.configure(text=msg, fg=FG_TEXT if ok else "#d4d4d4")
        return ok, safe_path

    def _browse_dir(self):
        chosen = filedialog.askdirectory(initialdir=self.install_dir_var.get())
        if chosen:
            ok, safe, _ = validate_safe_install_dir(chosen)
            self.install_dir_var.set(str(safe))
            self._refresh_path_guard()

    def log(self, msg: str, pct: int | None = None):
        def _upd():
            self.log_text.configure(state="normal")
            self.log_text.insert("end", msg + "\n")
            self.log_text.see("end")
            self.log_text.configure(state="disabled")
            if pct is not None:
                self.progress["value"] = pct
        self.after(0, _upd)

    def _start_wizard_install(self):
        ok, safe_dir = self._refresh_path_guard()
        if not ok:
            messagebox.showerror(self._t("bad_path_title"), self._t("bad_path_msg"))
            return
        self.install_dir_var.set(str(safe_dir))
        self._show_progress_page()
        self.btn_back.configure(state="disabled")
        self.btn_close.configure(state="disabled")
        self.btn_launch.configure(state="disabled", bg=BTN_SEC_BG, fg=FG_MUTED)
        threading.Thread(
            target=self._run_job,
            args=(self.mode_var.get(), safe_dir, self.desktop_shortcut_var.get()),
            daemon=True,
        ).start()

    def _install_python_bundled_or_online(self, payload: Path) -> str:
        with tempfile.TemporaryDirectory(prefix="myatmos_py_") as td:
            py_setup = Path(td) / "python-3.11.9-amd64.exe"
            bundled_name = "_offline_python/python-3.11.9-amd64.exe"
            extracted = False
            with zipfile.ZipFile(payload, "r") as zf:
                if bundled_name in zf.namelist():
                    self.log("[Python] Rozpakowuję wbudowany instalator Python 3.11.9 (offline)...", 18)
                    py_setup.write_bytes(zf.read(bundled_name))
                    extracted = True
            if not extracted:
                self.log("[Python] Pobieram Python 3.11.9 z python.org...", 18)
                urllib.request.urlretrieve(PYTHON_INSTALLER_URL, py_setup)
            self.log("[Python] Instaluję Python 3.11.9 w tle (tryb cichy)...", 24)
            install_all = "InstallAllUsers=1" if is_admin() else "InstallAllUsers=0"
            subprocess.run(
                [str(py_setup), "/quiet", install_all, "PrependPath=1", "Include_test=0"],
                check=True, creationflags=CREATE_NO_WINDOW,
            )
        py_exe = find_system_python()
        if not py_exe:
            raise RuntimeError("Nie udało się wykryć Pythona po instalacji.")
        return py_exe

    def _run_job(self, mode: str, target_dir: Path, make_desktop_shortcut: bool):
        try:
            update_only = (mode == "update")
            force_python = (mode == "with_python")
            install_ai = (mode == "full_ai")

            self.log(f"=== MyAtmos OS 3D ({PUBLISHER_NAME}) | Tryb: {mode} ===", 5)
            self.log(f"Folder: {target_dir}", 8)
            stop_running_myatmos()
            target_dir.mkdir(parents=True, exist_ok=True)

            payload = get_bundled_payload()
            if not payload.is_file():
                raise FileNotFoundError(f"Brak paczki payload.zip ({payload})")

            # 1. Python
            self.log("[1/5] Sprawdzanie Pythona 3.11+...", 12)
            py_exe = find_system_python()
            if force_python or not py_exe:
                py_exe = self._install_python_bundled_or_online(payload)
            self.log(f"[OK] Python: {py_exe}", 30)

            # 2. Extract files
            self.log("[2/5] Rozpakowywanie plików (MyAtmos 5.1.2, Cavern, Lektor AI, Dubbing PL, EXE)...", 44)
            wheels_dir = target_dir / "_offline_wheels"
            if wheels_dir.exists():
                shutil.rmtree(wheels_dir, ignore_errors=True)

            with zipfile.ZipFile(payload, "r") as zf:
                for member in zf.namelist():
                    if ".." in member or member.startswith("/") or member.startswith("\\"):
                        continue
                    if member.startswith("_offline_python/"):
                        continue
                    if update_only:
                        if member.startswith("library/") and (target_dir / member).is_file():
                            continue
                        if member in ("calibration.json", "lektor_data/settings.json") and (target_dir / member).is_file():
                            continue
                    zf.extract(member, target_dir)
            self.log("[OK] Pliki programu rozpakowane.", 58)

            # 3. Core isolated venv from bundled offline wheels
            self.log("[3/5] Konfiguracja środowiska rdzenia (.venv_core — offline)...", 68)
            core_venv = target_dir / ".venv_core"
            core_py = core_venv / "Scripts" / "python.exe"
            if not core_py.is_file():
                subprocess.run([py_exe, "-m", "venv", str(core_venv)], check=True, creationflags=CREATE_NO_WINDOW)

            if wheels_dir.is_dir() and any(wheels_dir.glob("*.whl")):
                subprocess.run(
                    [
                        str(core_py), "-m", "pip", "install",
                        "--no-index", "--find-links", str(wheels_dir),
                        "--quiet", "--disable-pip-version-check",
                        *CORE_PACKAGES,
                    ],
                    check=True, creationflags=CREATE_NO_WINDOW,
                )
            else:
                subprocess.run(
                    [str(core_py), "-m", "pip", "install", "--quiet", "--disable-pip-version-check", *CORE_PACKAGES],
                    check=True, creationflags=CREATE_NO_WINDOW,
                )
            shutil.rmtree(wheels_dir, ignore_errors=True)
            self.log("[OK] Rdzeń MyAtmos OS 3D gotowy!", 78)

            # 4. Optional AI GPU suite (Lektor AI + AutoDub PL)
            if install_ai:
                self.log("[4/5] Pobieranie środowiska GPU dla Lektor AI (.venv_lektor)...", 83)
                lk_venv = target_dir / ".venv_lektor"
                lk_py = lk_venv / "Scripts" / "python.exe"
                if not lk_py.is_file():
                    subprocess.run([py_exe, "-m", "venv", str(lk_venv)], check=True, creationflags=CREATE_NO_WINDOW)
                subprocess.run(
                    [
                        str(lk_py), "-m", "pip", "install", "--quiet", "--disable-pip-version-check",
                        "torch", "torchaudio", "--index-url", "https://download.pytorch.org/whl/cu124",
                    ],
                    check=True, creationflags=CREATE_NO_WINDOW,
                )
                subprocess.run(
                    [
                        str(lk_py), "-m", "pip", "install", "--quiet", "--disable-pip-version-check",
                        "faster-whisper", "coqui-tts", "six", "transformers>=4.46.0,<5.0.0",
                        "fastapi", "uvicorn", "httpx", "python-multipart", "pydantic>=2.0",
                    ],
                    check=True, creationflags=CREATE_NO_WINDOW,
                )
                self.log("[OK] Lektor AI gotowy!", 89)

                if (target_dir / "dubbing" / "app.py").is_file():
                    self.log("[4/5] Pobieranie środowiska GPU dla Dubbing PL (dubbing/.venv)...", 91)
                    ad_venv = target_dir / "dubbing" / ".venv"
                    ad_py = ad_venv / "Scripts" / "python.exe"
                    if not ad_py.is_file():
                        subprocess.run([py_exe, "-m", "venv", str(ad_venv)], check=True, creationflags=CREATE_NO_WINDOW)
                    subprocess.run(
                        [
                            str(ad_py), "-m", "pip", "install", "--quiet", "--disable-pip-version-check",
                            "torch", "torchaudio", "--index-url", "https://download.pytorch.org/whl/cu124",
                        ],
                        check=True, creationflags=CREATE_NO_WINDOW,
                    )
                    subprocess.run(
                        [
                            str(ad_py), "-m", "pip", "install", "--quiet", "--disable-pip-version-check",
                            "demucs", "fastapi", "uvicorn", "scipy", "soundfile", "python-multipart",
                        ],
                        check=True, creationflags=CREATE_NO_WINDOW,
                    )
                    self.log("[OK] Dubbing PL gotowy!", 94)
            else:
                self.log("[4/5] Tryb offline — zakończono konfigurację bez pobierania PyTorch.", 92)

            # 5. Register in Windows Programs & Features + Shortcuts
            self.log(f"[5/5] Rejestracja w Programy i funkcje (Wydawca: {PUBLISHER_NAME})...", 96)
            exe_path = target_dir / "MyAtmos3D.exe"
            if exe_path.is_file():
                try:
                    register_in_windows_apps(target_dir, exe_path)
                except Exception as reg_exc:
                    self.log(f"[WARN] Rejestr Programy i funkcje: {reg_exc}")
                shortcuts = [
                    Path(os.path.expandvars(r"%APPDATA%\Microsoft\Windows\Start Menu\Programs\MyAtmos 3D.lnk")),
                ]
                if make_desktop_shortcut:
                    shortcuts.append(Path(os.path.expandvars(r"%USERPROFILE%\Desktop\MyAtmos 3D.lnk")))
                for lnk in shortcuts:
                    try:
                        create_shortcut(lnk, exe_path, target_dir)
                    except Exception:
                        pass
            self.installed_exe = exe_path if exe_path.is_file() else None
            self.log(f"[GOTOWE] Zainstalowano w: {target_dir}", 100)
            self.after(0, self._on_done)
        except Exception as exc:
            self.log(f"[BŁĄD] {exc}")
            self.after(0, lambda: self._on_error(str(exc)))

    def _on_done(self):
        self.btn_close.configure(state="normal")
        if self.installed_exe:
            self.btn_launch.configure(state="normal", bg=BTN_PRI_BG, fg=BTN_PRI_FG)
        messagebox.showinfo(self._t("done_title"), self._t("done_msg"))

    def _on_error(self, msg: str):
        self.btn_back.configure(state="normal")
        self.btn_close.configure(state="normal")
        messagebox.showerror(self._t("err_title"), msg)

    def _launch_app(self):
        if self.installed_exe and self.installed_exe.is_file():
            clean_env = os.environ.copy()
            for k in ("TCL_LIBRARY", "TK_LIBRARY", "TIX_LIBRARY", "PYTHONHOME", "_MEIPASS", "_MEIPASS2"):
                clean_env.pop(k, None)
            subprocess.Popen(
                [str(self.installed_exe)],
                cwd=str(self.installed_exe.parent),
                env=clean_env,
                creationflags=CREATE_NO_WINDOW,
            )
            self.destroy()


if __name__ == "__main__":
    app = InstallerApp()
    app.mainloop()
