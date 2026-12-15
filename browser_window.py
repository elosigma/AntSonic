#!/usr/bin/env python3
"""
MyAtmos OS 3D — Embedded WebView2 Browser Window (YouTube / Spotify / Web)
Opens a clean standalone Edge WebView2 window with persistent cookies/storage
so the user stays signed in to YouTube & Spotify while audio routes to all 8 channels (5.1.2).
"""

import os
import sys
import tempfile
from pathlib import Path

import webview


def get_profile_dir() -> str:
    base = Path(os.environ.get("LOCALAPPDATA") or tempfile.gettempdir())
    prof = base / "AntForge Technology" / "MyAtmosOS" / "browser_profile"
    prof.mkdir(parents=True, exist_ok=True)
    return str(prof)


def main():
    url = sys.argv[1] if len(sys.argv) > 1 else "https://www.youtube.com"
    title = sys.argv[2] if len(sys.argv) > 2 else "AntSonic Browser — YouTube / Spotify (5.1.2)"
    if not url.startswith(("https://", "http://")):
        url = "https://" + url

    webview.create_window(
        title=title,
        url=url,
        width=1240,
        height=820,
        min_size=(820, 560),
        background_color="#141414",
    )
    webview.start(gui="edgechromium", private_mode=False, storage_path=get_profile_dir())


if __name__ == "__main__":
    main()
