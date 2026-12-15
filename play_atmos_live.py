#!/usr/bin/env python3
"""
MyAtmos Live True Atmos Player (Option 1 — Zero Video Re-encoding!)
Drag & drop any .mkv/.mp4 with DDP 5.1 Atmos (E-AC-3 JOC) onto PLAY_ATMOS_LIVE.bat
(or double-click to pick a movie).

What it does:
  1. Extracts ONLY the audio track and decodes TRUE 8-channel 5.1.2 Atmos via CavernizeGUI.exe
     (no giant .myatmos zip, no video copying!).
  2. Plays the original video via ffplay (muted) perfectly synced with:
     - Optical S/PDIF Dolby Digital 5.1 (AC-3 640 kbps IEC 61937)
     - Overhead 2.0 Stereo Amp (TopL + TopR) with your saved calibration delay & gain!
"""

import shutil
import subprocess
import sys
import tempfile
import wave
from pathlib import Path

import numpy as np

import convert as converter
from cinema_engine import Cinema512Engine
from kompresor_dolby_digital_51 import TARGET_FS


def pick_file() -> Path | None:
    import tkinter as tk
    from tkinter import filedialog

    root = tk.Tk()
    root.withdraw()
    root.attributes("-topmost", True)
    p = filedialog.askopenfilename(
        title="Wybierz film z Dolby Atmos (MKV / MP4) do szybkiego odtworzenia 5.1.2",
        filetypes=[
            ("Filmy i audio", "*.mkv *.mp4 *.mov *.m4v *.eac3 *.ec3"),
            ("Wszystkie pliki", "*.*"),
        ],
    )
    root.destroy()
    return Path(p) if p else None


def read_8ch_wav(wav_path: Path) -> tuple[np.ndarray, np.ndarray]:
    """Read an 8-channel 16-bit WAV from CavernizeGUI -> (pcm6, pcm2) at 48 kHz float32."""
    with wave.open(str(wav_path), "rb") as wf:
        ch = wf.getnchannels()
        sr = wf.getframerate()
        sw = wf.getsampwidth()
        raw = wf.readframes(wf.getnframes())

    if sw == 2:
        data = np.frombuffer(raw, dtype=np.int16).astype(np.float32) / 32768.0
    elif sw == 4:
        data = np.frombuffer(raw, dtype=np.int32).astype(np.float32) / 2147483648.0
    else:
        raise RuntimeError(f"Nieobsługiwana głębia bitowa WAV: {sw * 8}-bit")

    data = data.reshape(-1, ch)
    if sr != TARGET_FS:
        n_out = int(round(len(data) * TARGET_FS / sr))
        x_old = np.linspace(0, 1, len(data), endpoint=False)
        x_new = np.linspace(0, 1, n_out, endpoint=False)
        data = np.column_stack([np.interp(x_new, x_old, data[:, c]) for c in range(ch)]).astype(np.float32)

    pcm6 = np.zeros((len(data), 6), dtype=np.float32)
    pcm6[:, : min(6, ch)] = data[:, : min(6, ch)]
    pcm2 = data[:, 6:8].copy() if ch >= 8 else np.zeros((len(data), 2), dtype=np.float32)
    return pcm6, pcm2


def main():
    if len(sys.argv) > 1:
        in_path = Path(sys.argv[1]).expanduser().resolve()
    else:
        in_path = pick_file()
        if in_path is None:
            print("Anulowano wybór pliku.")
            return

    if not in_path.is_file():
        print(f"[BŁĄD] Nie znaleziono pliku: {in_path}")
        return

    print("=" * 64)
    print(f"  MyAtmos LIVE 5.1.2: {in_path.name}")
    print("=" * 64)

    info = converter.probe_media(in_path)
    video_stream, audio_stream = converter.detect_streams(info)
    if audio_stream is None:
        print("[BŁĄD] Brak ścieżki audio w tym pliku.")
        return

    audio_idx = int(audio_stream["index"])
    codec = (audio_stream.get("codec_name") or "").lower()
    cavern = converter.find_cavern_decoder()

    with tempfile.TemporaryDirectory(prefix="myatmos_live_") as td:
        td_path = Path(td)
        wav_512 = None

        if codec == "eac3" and cavern is not None:
            print("[1/2] Dekoduję PRAWDZIWY Dolby Atmos (E-AC-3 JOC -> 5.1.2) przez Cavern...")
            wav_512 = converter.decode_with_cavern(in_path, audio_idx, td_path, cavern)

        if wav_512 is not None:
            pcm6, pcm2 = read_8ch_wav(wav_512)
            print("[OK] Rozpakowano prawdziwe 8 kanałów 5.1.2 (Optical 5.1 + Góra Atmos)!")
        else:
            print("[1/2] Plik bez E-AC-3 JOC — dekoduję 5.1 przez FFmpeg...")
            wav_51 = td_path / "fallback_51.wav"
            converter.run([
                "ffmpeg", "-y", "-i", str(in_path),
                "-map", f"0:{audio_idx}", "-ac", "6", "-ar", str(TARGET_FS),
                "-c:a", "pcm_s16le", str(wav_51),
            ])
            pcm6, _ = read_8ch_wav(wav_51)
            pcm2 = np.column_stack([
                0.35 * pcm6[:, 0] + 0.35 * pcm6[:, 4],
                0.35 * pcm6[:, 1] + 0.35 * pcm6[:, 5],
            ]).astype(np.float32)

        engine = Cinema512Engine()
        engine.pcm6 = pcm6
        engine.pcm2 = pcm2
        engine.duration = len(pcm6) / TARGET_FS

        print(f"[2/2] Uruchamiam dźwięk 5.1.2 (Optical ID={engine.config.get('opticalDeviceId')}, Góra ID={engine.config.get('heightDeviceId')}, opóźnienie={engine.config.get('heightDelayMs')} ms)...")
        engine.start_playback(start_sec=0.0)

        ffplay = shutil.which("ffplay")
        try:
            if video_stream is not None and ffplay:
                print("[OK] Otwieram okno wideo (ffplay, wyciszone) — zamknij okno filmu, aby zakończyć!")
                subprocess.run([
                    ffplay, "-an", "-autoexit",
                    "-window_title", f"MyAtmos 5.1.2 LIVE — {in_path.name}",
                    str(in_path),
                ])
            else:
                print("[OK] Odtwarzanie samego dźwięku 5.1.2... Naciśnij Ctrl+C, aby zatrzymać.")
                while engine.playing:
                    import time
                    time.sleep(0.3)
        except KeyboardInterrupt:
            pass
        finally:
            engine.shutdown()
            print("[OK] Zatrzymano MyAtmos LIVE.")


if __name__ == "__main__":
    main()
