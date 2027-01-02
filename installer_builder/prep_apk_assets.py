#!/usr/bin/env python3
"""
Prepare clean UTF-8 web assets for Android APK:
  - Copies all web/ files (.html, .js, .css, .json, .png) into android-apk/app/src/main/assets/web/
  - Rewrites ALL root-relative href="/..." and src="/..." paths (including ?v=... cache-busters) to ./
  - Verifies pure UTF-8 Polish strings and required music/spatial scripts
"""

import re
import shutil
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SRC_WEB = ROOT / "web"
DST_WEB = ROOT / "android-apk" / "app" / "src" / "main" / "assets" / "web"

if DST_WEB.exists():
    shutil.rmtree(DST_WEB)
DST_WEB.mkdir(parents=True, exist_ok=True)

ALLOWED_EXTS = {".html", ".js", ".css", ".json", ".png", ".svg", ".ico"}
copied = 0
for p in SRC_WEB.iterdir():
    if p.is_file() and p.suffix.lower() in ALLOWED_EXTS:
        shutil.copy2(p, DST_WEB / p.name)
        copied += 1

# Rewrite ALL root-relative href="/..." and src="/..." to relative "./..." in index.html
idx_path = DST_WEB / "index.html"
html = idx_path.read_text(encoding="utf-8")
html = re.sub(r'(href|src)="/([^/][^"]*)"', r'\1="./\2"', html)
idx_path.write_text(html, encoding="utf-8")

assert "Odtwarzacz" in html and "Górne kanały" in html and "Słuchawki" in html and "dźwięku" in html
assert 'src="./music.js' in html and 'src="./app.js' in html and 'href="./style.css' in html
print(f"[OK] Synced {copied} web assets into {DST_WEB} with pure UTF-8 and relative paths!")
