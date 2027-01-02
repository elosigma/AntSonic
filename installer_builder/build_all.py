#!/usr/bin/env python3
"""
Unified Build & Sync Pipeline for MyAtmos OS 3D:
  1. Prepares UTF-8 offline APK assets + unpacked demos (`prep_apk_assets.py`)
  2. Compiles `MyAtmos-Offline.apk` via external toolchain (`~/.myatmos-sdk` or `./tools`)
  3. Cleans temporary Gradle caches & unpacked demo copies inside `android-apk/` so `MyAtmos` stays ~20 MB
  4. Builds `MyAtmos3D.exe` + `Desktop/MyAtmos_Installer.exe` (`build_installer.py`)
  5. Syncs `MyAtmos-Offline.apk` and `MyAtmos_Installer.exe` to Desktop and Google Drive (`H:\\Mój dysk\\MyAtmos\\`)
"""

from __future__ import annotations

import os
import shutil
import subprocess
import sys
from pathlib import Path

BUILDER_DIR = Path(__file__).resolve().parent
ROOT = BUILDER_DIR.parent
DESKTOP = Path.home() / "Desktop"
GDRIVE_DIR = next(
    (p for p in (Path(r"H:\Mój dysk\MyAtmos"), Path(r"G:\Mój dysk\MyAtmos")) if p.parent.is_dir()),
    Path(r"G:\Mój dysk\MyAtmos"),
)
EXTERNAL_SDK_ROOT = Path.home() / ".myatmos-sdk"
JDK17_CANDIDATES = (
    EXTERNAL_SDK_ROOT / "jdk-17",
    Path(r"C:\Program Files\Microsoft\jdk-17.0.20.101-hotspot"),
)


def find_sdk_and_gradle() -> tuple[Path, Path]:
    sdk_candidates = [
        EXTERNAL_SDK_ROOT / "android-sdk",
        ROOT / "tools" / "android-sdk",
    ]
    gradle_candidates = [
        EXTERNAL_SDK_ROOT / "gradle" / "gradle-8.7" / "bin" / "gradle.bat",
        ROOT / "tools" / "gradle" / "gradle-8.7" / "bin" / "gradle.bat",
    ]
    sdk = next((p.resolve() for p in sdk_candidates if p.is_dir()), None)
    gradle = next((p.resolve() for p in gradle_candidates if p.is_file()), None)
    if sdk is None:
        raise FileNotFoundError(f"Android SDK not found in {sdk_candidates}")
    if gradle is None:
        raise FileNotFoundError(f"Gradle 8.7 not found in {gradle_candidates}")
    return sdk, gradle


def clean_apk_temp_dirs() -> None:
    for rel in (
        Path("android-apk/app/build"),
        Path("android-apk/build"),
        Path("android-apk/.gradle"),
        Path("android-apk/app/src/main/assets/web"),
    ):
        target = ROOT / rel
        if target.exists():
            shutil.rmtree(target, ignore_errors=True)


def main() -> None:
    sdk_dir, gradle_bat = find_sdk_and_gradle()

    # Ensure local.properties points to active SDK path
    escaped_sdk = str(sdk_dir).replace("\\", "\\\\").replace(":", "\\:")
    (ROOT / "android-apk" / "local.properties").write_text(f"sdk.dir={escaped_sdk}\n", encoding="utf-8")

    print("[1/4] Preparing UTF-8 web assets & offline demos for APK...")
    subprocess.run([sys.executable, str(BUILDER_DIR / "prep_apk_assets.py")], cwd=str(ROOT), check=True)

    env = os.environ.copy()
    jdk17 = next((p for p in JDK17_CANDIDATES if p.is_dir()), None)
    if jdk17 is not None:
        env["JAVA_HOME"] = str(jdk17)
    env["ANDROID_HOME"] = str(sdk_dir)
    env["ANDROID_SDK_ROOT"] = str(sdk_dir)

    apk_out = ROOT / "android-apk" / "app" / "build" / "outputs" / "apk" / "debug" / "app-debug.apk"
    desktop_apk = DESKTOP / "MyAtmos-Offline.apk"
    try:
        print(f"[2/4] Building Android APK with SDK={sdk_dir} ...")
        subprocess.run(
            [str(gradle_bat), "assembleDebug", "--no-daemon"],
            cwd=str(ROOT / "android-apk"),
            env=env,
            check=True,
        )
        if not apk_out.is_file():
            raise FileNotFoundError(f"APK build output missing: {apk_out}")
        shutil.copy2(apk_out, desktop_apk)
        print(f"[OK] Built APK -> {desktop_apk} ({desktop_apk.stat().st_size / (1024 * 1024):.2f} MB)")
    finally:
        print("[clean] Removing temporary Gradle build cache & unpacked APK demo copies...")
        clean_apk_temp_dirs()

    print("[3/4] Building MyAtmos3D.exe & Desktop/MyAtmos_Installer.exe...")
    subprocess.run([sys.executable, str(BUILDER_DIR / "build_installer.py")], cwd=str(ROOT), check=True)
    desktop_inst = DESKTOP / "MyAtmos_Installer.exe"

    print("[4/4] Syncing artifacts to Google Drive...")
    if GDRIVE_DIR.parent.is_dir():
        GDRIVE_DIR.mkdir(parents=True, exist_ok=True)
        shutil.copy2(desktop_apk, GDRIVE_DIR / "MyAtmos-Offline.apk")
        shutil.copy2(desktop_inst, GDRIVE_DIR / "MyAtmos_Installer.exe")
        print(f"[OK] Synced MyAtmos-Offline.apk & MyAtmos_Installer.exe -> {GDRIVE_DIR}")
    else:
        print(f"[warn] Google Drive path not mounted: {GDRIVE_DIR}")

    print("[ALL DONE] Build, slim cleanup, and sync completed!")


if __name__ == "__main__":
    main()
