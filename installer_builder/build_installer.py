#!/usr/bin/env python3
"""
Builds:
  1. MyAtmos/MyAtmos3D.exe (native pywebview desktop window app)
  2. Desktop/MyAtmos_Installer.exe (single-file Offline/Online monochrome installer
     with prebuilt MyAtmos3D.exe, offline wheels, Cavernize, Lektor AI, AutoDub code & demos)
"""

import os
import shutil
import subprocess
import sys
import tempfile
import urllib.request
import zipfile
from pathlib import Path

BUILDER_DIR = Path(__file__).resolve().parent
APP_DIR = BUILDER_DIR.parent
DESKTOP = Path.home() / "Desktop"
AUTODUB_SRC = DESKTOP / "dubbing"
WHEELS_CACHE = Path.home() / ".myatmos-sdk" / "offline-wheels"
PYTHON_EXE_CACHE = Path.home() / ".myatmos-sdk" / "python-3.11.9-amd64.exe"
PYTHON_INSTALLER_URL = "https://www.python.org/ftp/python/3.11.9/python-3.11.9-amd64.exe"

PY_FILES = [
    "server.py",
    "convert.py",
    "cinema_engine.py",
    "live_capture.py",
    "play_atmos_live.py",
    "kompresor_dolby_digital_51.py",
    "desktop_app.py",
    "browser_window.py",
    "addons_manager.py",
    "updater.py",
]

CORE_WHEELS_PKGS = [
    "numpy",
    "sounddevice",
    "pyaudiowpatch",
    "pywebview",
    "imageio-ffmpeg",
]

WEB_EXTS = {".html", ".js", ".css", ".json"}
DEMO_MOVIES = ["demo_512.myatmos", "EAC3-JOC ATMOS.myatmos"]


def ensure_offline_wheels() -> Path:
    WHEELS_CACHE.mkdir(parents=True, exist_ok=True)
    existing = list(WHEELS_CACHE.glob("*.whl"))
    if len(existing) < len(CORE_WHEELS_PKGS):
        print(f"[wheels] Caching offline core wheels into {WHEELS_CACHE}...")
        subprocess.run(
            [
                sys.executable, "-m", "pip", "download",
                "--only-binary=:all:",
                "--dest", str(WHEELS_CACHE),
                *CORE_WHEELS_PKGS,
            ],
            check=True,
        )
    else:
        print(f"[wheels] Using cached offline wheels ({len(existing)} files) from {WHEELS_CACHE}")
    return WHEELS_CACHE


def ensure_bundled_python_installer() -> Path:
    PYTHON_EXE_CACHE.parent.mkdir(parents=True, exist_ok=True)
    if not PYTHON_EXE_CACHE.is_file() or PYTHON_EXE_CACHE.stat().st_size < 10_000_000:
        print(f"[python] Downloading official Python 3.11.9 installer into {PYTHON_EXE_CACHE}...")
        urllib.request.urlretrieve(PYTHON_INSTALLER_URL, PYTHON_EXE_CACHE)
    else:
        print(f"[python] Using cached Python 3.11.9 installer ({PYTHON_EXE_CACHE.stat().st_size / (1024 * 1024):.2f} MB)")
    return PYTHON_EXE_CACHE


def build_payload_zip(out_zip: Path, built_exe: Path, wheels_dir: Path, py_installer: Path):
    print(f"[1/3] Building {out_zip.name}...")
    with zipfile.ZipFile(out_zip, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=6) as zf:
        # 1. Core Python scripts + prebuilt MyAtmos3D.exe
        for fn in PY_FILES:
            p = APP_DIR / fn
            if p.is_file():
                zf.write(p, fn)
        if built_exe.is_file():
            zf.write(built_exe, "MyAtmos3D.exe")

        # 2. Web UI
        for p in (APP_DIR / "web").iterdir():
            if p.is_file() and p.suffix.lower() in WEB_EXTS:
                zf.write(p, f"web/{p.name}")

        # 3. Lektor AI package + voices + default settings
        lektor_pkg = APP_DIR / "lektor_studio"
        if lektor_pkg.is_dir():
            for p in lektor_pkg.rglob("*.py"):
                if "__pycache__" not in p.parts:
                    zf.write(p, p.relative_to(APP_DIR).as_posix())
        voices_dir = APP_DIR / "voices"
        if voices_dir.is_dir():
            for p in voices_dir.rglob("*"):
                if p.is_file():
                    zf.write(p, p.relative_to(APP_DIR).as_posix())
        lektor_cfg = APP_DIR / "lektor_data" / "settings.json"
        if lektor_cfg.is_file():
            zf.write(lektor_cfg, "lektor_data/settings.json")

        # 4. AutoDub Studio 5.1.2 clean source code (no .venv / temp uploads)
        if AUTODUB_SRC.is_dir():
            for fn in ("app.py", "cli.py", "pyproject.toml"):
                p = AUTODUB_SRC / fn
                if p.is_file():
                    zf.write(p, f"dubbing/{fn}")
            for sub in ("dubbing_engine", "web"):
                sub_dir = AUTODUB_SRC / sub
                if sub_dir.is_dir():
                    for p in sub_dir.rglob("*"):
                        if p.is_file() and "__pycache__" not in p.parts and p.suffix.lower() != ".pyc":
                            zf.write(p, f"dubbing/{p.relative_to(AUTODUB_SRC).as_posix()}")

        # 5. Built-in oadec (blast1see/oadec) TrueHD Atmos + E-AC-3 JOC 3D object decoder
        oadec_dir = APP_DIR / "tools" / "oadec"
        if oadec_dir.is_dir():
            for p in oadec_dir.rglob("*"):
                if p.is_file():
                    zf.write(p, p.relative_to(APP_DIR).as_posix())

        # 6. Offline core wheels + bundled Python 3.11.9 installer
        if wheels_dir.is_dir():
            for whl in wheels_dir.glob("*.whl"):
                zf.write(whl, f"_offline_wheels/{whl.name}", compress_type=zipfile.ZIP_STORED)
        if py_installer.is_file():
            zf.write(py_installer, "_offline_python/python-3.11.9-amd64.exe", compress_type=zipfile.ZIP_STORED)

        # 7. Demo .myatmos movies
        for fn in DEMO_MOVIES:
            p = APP_DIR / "library" / fn
            if p.is_file():
                zf.write(p, f"library/{fn}", compress_type=zipfile.ZIP_STORED)

    print(f"[OK] payload.zip ready: {out_zip.stat().st_size / (1024 * 1024):.2f} MB")


def write_version_info(out_file: Path, description: str, original_name: str):
    content = f"""# UTF-8
VSVersionInfo(
  ffi=FixedFileInfo(
    filevers=(2, 0, 0, 0),
    prodvers=(2, 0, 0, 0),
    mask=0x3f,
    flags=0x0,
    OS=0x40004,
    fileType=0x1,
    subtype=0x0,
    date=(0, 0)
  ),
  kids=[
    StringFileInfo([
      StringTable(
        '040904B0',
        [
          StringStruct('CompanyName', 'AntForge Technology'),
          StringStruct('FileDescription', '{description}'),
          StringStruct('FileVersion', '2.0.0.0'),
          StringStruct('InternalName', '{original_name}'),
          StringStruct('LegalCopyright', 'Copyright (c) 2026 AntForge Technology'),
          StringStruct('OriginalFilename', '{original_name}'),
          StringStruct('ProductName', 'AntSonic 3D'),
          StringStruct('ProductVersion', '2.0.0.0')
        ]
      )
    ]),
    VarFileInfo([VarStruct('Translation', [1033, 1200])])
  ]
)
"""
    out_file.write_text(content, encoding="utf-8")


def main():
    wheels_dir = ensure_offline_wheels()
    py_installer = ensure_bundled_python_installer()

    with tempfile.TemporaryDirectory(prefix="myatmos_build_") as td:
        td_path = Path(td)
        ver_app = td_path / "ver_app.txt"
        ver_inst = td_path / "ver_inst.txt"
        write_version_info(ver_app, "AntSonic 3D - 5.1.2 Spatial Studio", "MyAtmos3D.exe")
        write_version_info(ver_inst, "AntSonic 3D Installer (AntForge Technology)", "AntSonic_Installer.exe")

        # 1. Build native desktop app MyAtmos3D.exe
        print("[2/3] Compiling MyAtmos3D.exe (native pywebview window)...")
        exe_out = td_path / "dist_app"
        subprocess.run(
            [
                sys.executable, "-m", "PyInstaller",
                "--noconsole", "--onefile",
                "--name", "MyAtmos3D",
                "--version-file", str(ver_app),
                "--distpath", str(exe_out),
                "--workpath", str(td_path / "work_app"),
                "--specpath", str(td_path),
                str(APP_DIR / "desktop_app.py"),
            ],
            cwd=str(APP_DIR),
            check=True,
        )
        built_exe = exe_out / "MyAtmos3D.exe"

        # 2. Build payload.zip
        payload_zip = td_path / "payload.zip"
        build_payload_zip(payload_zip, built_exe, wheels_dir, py_installer)

        # 3. Build single-file AntSonic_Installer.exe with payload.zip embedded + UAC for Program Files
        print("[3/3] Compiling AntSonic_Installer.exe (PL/EN/DE installer, AntForge Technology)...")
        subprocess.run(
            [
                sys.executable, "-m", "PyInstaller",
                "--noconsole", "--onefile",
                "--uac-admin",
                "--name", "AntSonic_Installer",
                "--version-file", str(ver_inst),
                "--add-data", f"{payload_zip};.",
                "--distpath", str(DESKTOP),
                "--workpath", str(td_path / "work_inst"),
                "--specpath", str(td_path),
                str(BUILDER_DIR / "installer_gui.py"),
            ],
            cwd=str(BUILDER_DIR),
            check=True,
        )

    print("[DONE] Both MyAtmos3D.exe and Desktop/AntSonic_Installer.exe built successfully!")


if __name__ == "__main__":
    main()
