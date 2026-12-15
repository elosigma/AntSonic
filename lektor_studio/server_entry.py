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
