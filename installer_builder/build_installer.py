#!/usr/bin/env python3
"""
Builds:
  1. MyAtmos3D.exe (native pywebview desktop window app with AntSonic 3D icon)
  2. Desktop/AntSonic_Installer.exe using Nullsoft Scriptable Install System (NSIS MUI2, LZMA)
"""

import os
import re
import shutil
import subprocess
import sys
import tempfile
import urllib.request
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

WEB_EXTS = {".html", ".js", ".css", ".json", ".png", ".svg", ".ico"}
DEMO_MOVIES = ["demo_512.myatmos", "EAC3-JOC ATMOS.myatmos"]


def get_app_version() -> str:
    upd = APP_DIR / "updater.py"
    if upd.is_file():
        m = re.search(r'APP_VERSION\s*=\s*"([^"]+)"', upd.read_text(encoding="utf-8"))
        if m:
            return m.group(1)
    return "4.0.0"


def ensure_icon_ico() -> Path:
    ico = BUILDER_DIR / "antsonic.ico"
    png = APP_DIR / "web" / "icon-512.png"
    if png.is_file():
        from PIL import Image
        img = Image.open(png).convert("RGBA")
        img.save(ico, format="ICO", sizes=[(256, 256), (128, 128), (64, 64), (48, 48), (32, 32), (16, 16)])
    return ico


def find_makensis() -> Path:
    candidates = [
        Path.home() / ".myatmos-sdk" / "nsis" / "nsis-3.10" / "makensis.exe",
        Path(r"C:\Program Files (x86)\NSIS\makensis.exe"),
        Path(r"C:\Program Files\NSIS\makensis.exe"),
    ]
    for c in candidates:
        if c.is_file():
            return c
    found = shutil.which("makensis")
    if found:
        return Path(found)
    raise FileNotFoundError("Nie znaleziono makensis.exe (Nullsoft Install System). Zainstaluj NSIS do ~/.myatmos-sdk/nsis/")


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


def stage_files(stage_dir: Path, built_exe: Path, icon_ico: Path, wheels_dir: Path, py_installer: Path):
    print(f"[2/3] Staging installation files into {stage_dir}...")
    stage_dir.mkdir(parents=True, exist_ok=True)

    for fn in PY_FILES:
        p = APP_DIR / fn
        if p.is_file():
            shutil.copy2(p, stage_dir / fn)
    if built_exe.is_file():
        shutil.copy2(built_exe, stage_dir / "MyAtmos3D.exe")
    if icon_ico.is_file():
        shutil.copy2(icon_ico, stage_dir / "antsonic.ico")
    setup_ps1 = BUILDER_DIR / "setup_env.ps1"
    if setup_ps1.is_file():
        shutil.copy2(setup_ps1, stage_dir / "setup_env.ps1")

    # Web UI
    web_dst = stage_dir / "web"
    web_dst.mkdir(exist_ok=True)
    for p in (APP_DIR / "web").iterdir():
        if p.is_file() and p.suffix.lower() in WEB_EXTS:
            shutil.copy2(p, web_dst / p.name)

    # Lektor AI package + voices + default settings
    lektor_pkg = APP_DIR / "lektor_studio"
    if lektor_pkg.is_dir():
        for p in lektor_pkg.rglob("*.py"):
            if "__pycache__" not in p.parts:
                dst = stage_dir / p.relative_to(APP_DIR)
                dst.parent.mkdir(parents=True, exist_ok=True)
                shutil.copy2(p, dst)
    voices_dir = APP_DIR / "voices"
    if voices_dir.is_dir():
        for p in voices_dir.rglob("*"):
            if p.is_file():
                dst = stage_dir / p.relative_to(APP_DIR)
                dst.parent.mkdir(parents=True, exist_ok=True)
                shutil.copy2(p, dst)
    lektor_cfg = APP_DIR / "lektor_data" / "settings.json"
    if lektor_cfg.is_file():
        dst = stage_dir / "lektor_data" / "settings.json"
        dst.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(lektor_cfg, dst)

    # AutoDub Studio clean source code
    if AUTODUB_SRC.is_dir():
        for fn in ("app.py", "cli.py", "pyproject.toml"):
            p = AUTODUB_SRC / fn
            if p.is_file():
                dst = stage_dir / "dubbing" / fn
                dst.parent.mkdir(parents=True, exist_ok=True)
                shutil.copy2(p, dst)
        for sub in ("dubbing_engine", "web"):
            sub_dir = AUTODUB_SRC / sub
            if sub_dir.is_dir():
                for p in sub_dir.rglob("*"):
                    if p.is_file() and "__pycache__" not in p.parts and p.suffix.lower() != ".pyc":
                        dst = stage_dir / "dubbing" / p.relative_to(AUTODUB_SRC)
                        dst.parent.mkdir(parents=True, exist_ok=True)
                        shutil.copy2(p, dst)

    # Built-in oadec (TrueHD Atmos + E-AC-3 JOC 3D object decoder)
    oadec_dir = APP_DIR / "tools" / "oadec"
    if oadec_dir.is_dir():
        for p in oadec_dir.rglob("*"):
            if p.is_file():
                dst = stage_dir / p.relative_to(APP_DIR)
                dst.parent.mkdir(parents=True, exist_ok=True)
                shutil.copy2(p, dst)

    # Offline wheels + bundled Python 3.11.9
    if wheels_dir.is_dir():
        w_dst = stage_dir / "_offline_wheels"
        w_dst.mkdir(exist_ok=True)
        for whl in wheels_dir.glob("*.whl"):
            shutil.copy2(whl, w_dst / whl.name)
    if py_installer.is_file():
        p_dst = stage_dir / "_offline_python"
        p_dst.mkdir(exist_ok=True)
        shutil.copy2(py_installer, p_dst / "python-3.11.9-amd64.exe")

    # Demo .myatmos movies
    lib_dst = stage_dir / "library"
    lib_dst.mkdir(exist_ok=True)
    for fn in DEMO_MOVIES:
        p = APP_DIR / "library" / fn
        if p.is_file():
            shutil.copy2(p, lib_dst / fn)


def write_version_info(out_file: Path, version: str, description: str, original_name: str):
    parts = [int(x) for x in re.findall(r"\d+", version)[:3]]
    while len(parts) < 3:
        parts.append(0)
    vtuple = f"({parts[0]}, {parts[1]}, {parts[2]}, 0)"
    vstr = f"{parts[0]}.{parts[1]}.{parts[2]}.0"
    content = f"""# UTF-8
VSVersionInfo(
  ffi=FixedFileInfo(
    filevers={vtuple},
    prodvers={vtuple},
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
          StringStruct('FileVersion', '{vstr}'),
          StringStruct('InternalName', '{original_name}'),
          StringStruct('LegalCopyright', 'Copyright (c) 2027 AntForge Technology'),
          StringStruct('OriginalFilename', '{original_name}'),
          StringStruct('ProductName', 'AntSonic 3D'),
          StringStruct('ProductVersion', '{vstr}')
        ]
      )
    ]),
    VarFileInfo([VarStruct('Translation', [1033, 1200])])
  ]
)
"""
    out_file.write_text(content, encoding="utf-8")


def main():
    version = get_app_version()
    makensis = find_makensis()
    icon_ico = ensure_icon_ico()
    wheels_dir = ensure_offline_wheels()
    py_installer = ensure_bundled_python_installer()

    with tempfile.TemporaryDirectory(prefix="myatmos_nsis_") as td:
        td_path = Path(td)
        ver_app = td_path / "ver_app.txt"
        write_version_info(ver_app, version, "AntSonic 3D - 7.1.2 / 5.1.2 Spatial Studio", "MyAtmos3D.exe")

        # 1. Build native desktop app MyAtmos3D.exe with AntSonic icon
        print(f"[1/3] Compiling MyAtmos3D.exe v{version} (native pywebview window)...")
        exe_out = td_path / "dist_app"
        cmd = [
            sys.executable, "-m", "PyInstaller",
            "--noconsole", "--onefile",
            "--name", "MyAtmos3D",
            "--version-file", str(ver_app),
            "--distpath", str(exe_out),
            "--workpath", str(td_path / "work_app"),
            "--specpath", str(td_path),
        ]
        if icon_ico.is_file():
            cmd.extend(["--icon", str(icon_ico)])
        cmd.append(str(APP_DIR / "desktop_app.py"))
        subprocess.run(cmd, cwd=str(APP_DIR), check=True)
        built_exe = exe_out / "MyAtmos3D.exe"

        # 2. Stage installation files
        stage_dir = td_path / "stage"
        stage_files(stage_dir, built_exe, icon_ico, wheels_dir, py_installer)

        # 3. Compile Nullsoft Scriptable Install System (NSIS MUI2) Installer
        out_exe = DESKTOP / "AntSonic_Installer.exe"
        print(f"[3/3] Compiling {out_exe.name} with Nullsoft Install System (NSIS MUI2 LZMA)...")
        subprocess.run(
            [
                str(makensis),
                "/V2",
                f"/DAPP_VERSION={version}",
                f"/DSTAGE_DIR={stage_dir}",
                f"/DOUT_FILE={out_exe}",
                f"/DICON_FILE={icon_ico}",
                str(BUILDER_DIR / "AntSonic.nsi"),
            ],
            cwd=str(BUILDER_DIR),
            check=True,
        )

    size_mb = out_exe.stat().st_size / (1024 * 1024)
    print(f"[DONE] NSIS Nullsoft Installer built successfully: {out_exe} ({size_mb:.2f} MB)!")


if __name__ == "__main__":
    main()
