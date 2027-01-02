#!/usr/bin/env python3
"""
Lektor Studio Local FastAPI Worker Entrypoint (127.0.0.1:8860) for MyAtmos OS 3D.
Launched silently by MyAtmos `server.py` using the pre-configured CUDA 12.4 `.venv`
(`torch 2.6+cu124`, `faster-whisper`, `coqui-tts`, `transformers < 5.0`).
"""

from __future__ import annotations

import os
import uvicorn

from lektor_studio.api import create_app


def _pick_native_dialog(kind: str) -> str | None:
    if os.name == "nt":
        import subprocess
        create_no_win = 0x08000000
        if kind == "folder":
            ps = (
                "[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; "
                "Add-Type -AssemblyName System.Windows.Forms; "
                "$f = New-Object System.Windows.Forms.Form; $f.TopMost = $true; $f.ShowInTaskbar = $false; $f.Opacity = 0; $f.Show(); $f.Activate(); "
                "$d = New-Object System.Windows.Forms.FolderBrowserDialog; "
                "$d.Description = 'Wybierz folder zapisu filmu z lektorem'; "
                "if ($d.ShowDialog($f) -eq 'OK') { [Console]::Out.Write($d.SelectedPath) }; "
                "$f.Close(); $f.Dispose()"
            )
        else:
            if kind == "video":
                title = "Wybierz film do wygenerowania polskiego lektora AI"
                flt = "Pliki wideo|*.mkv;*.mp4;*.avi;*.mov;*.m4v;*.webm|Wszystkie pliki|*.*"
            elif kind == "subtitle":
                title = "Wybierz gotowe napisy (.srt / .vtt / .ass)"
                flt = "Pliki napisów|*.srt;*.vtt;*.ass;*.ssa|Wszystkie pliki|*.*"
            else:
                title = "Wybierz próbkę audio głosu lektora"
                flt = "Pliki audio|*.wav;*.mp3;*.flac;*.m4a;*.ogg;*.webm|Wszystkie pliki|*.*"
            ps = (
                "[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; "
                "Add-Type -AssemblyName System.Windows.Forms; "
                "$f = New-Object System.Windows.Forms.Form; $f.TopMost = $true; $f.ShowInTaskbar = $false; $f.Opacity = 0; $f.Show(); $f.Activate(); "
                "$d = New-Object System.Windows.Forms.OpenFileDialog; "
                f"$d.Title = '{title}'; $d.Filter = '{flt}'; "
                "if ($d.ShowDialog($f) -eq 'OK') { [Console]::Out.Write($d.FileName) }; "
                "$f.Close(); $f.Dispose()"
            )
        try:
            res = subprocess.run(
                ["powershell", "-NoProfile", "-STA", "-Command", ps],
                capture_output=True, text=True, encoding="utf-8", errors="replace",
                creationflags=create_no_win,
            )
            chosen = (res.stdout or "").strip()
            return chosen or None
        except Exception:
            pass

    import tkinter as tk
    from tkinter import filedialog

    root = tk.Tk()
    root.withdraw()
    root.attributes("-topmost", True)
    try:
        if kind == "folder":
            chosen = filedialog.askdirectory(title="Wybierz folder zapisu filmu z lektorem")
        elif kind == "video":
            chosen = filedialog.askopenfilename(
                title="Wybierz film do wygenerowania polskiego lektora AI",
                filetypes=[
                    ("Pliki wideo", "*.mkv *.mp4 *.avi *.mov *.m4v *.webm"),
                    ("Wszystkie pliki", "*.*"),
                ],
            )
        elif kind == "subtitle":
            chosen = filedialog.askopenfilename(
                title="Wybierz gotowe napisy (.srt / .vtt / .ass)",
                filetypes=[
                    ("Pliki napisów", "*.srt *.vtt *.ass *.ssa"),
                    ("Wszystkie pliki", "*.*"),
                ],
            )
        else:
            chosen = filedialog.askopenfilename(
                title="Wybierz próbkę audio głosu lektora",
                filetypes=[
                    ("Pliki audio", "*.wav *.mp3 *.flac *.m4a *.ogg *.webm"),
                    ("Wszystkie pliki", "*.*"),
                ],
            )
        return chosen or None
    finally:
        root.destroy()


def main() -> None:
    port = int(os.environ.get("LEKTOR_PORT", "8860"))
    app = create_app(file_dialog_fn=_pick_native_dialog)
    print(f"[lektor] Lektor Studio API listening on http://127.0.0.1:{port}", flush=True)
    uvicorn.run(app, host="127.0.0.1", port=port, log_level="warning")


if __name__ == "__main__":
    main()
