from __future__ import annotations

import threading
from pathlib import Path
from typing import Callable

from lektor_studio.schemas import Segment
from lektor_studio.vram import clear_vram

WHISPER_MODEL_ID = "large-v3-turbo"


def _split_words_into_utterances(words: list, max_pause_s: float = 0.80, sentence_pause_s: float = 0.35) -> list[tuple[float, float, str]]:
    """Split Whisper word-level timestamps on real pauses so separate actors/scenes never merge."""
    if not words:
        return []
    utterances: list[tuple[float, float, str]] = []
    buf_words = [words[0]]
    for w in words[1:]:
        prev = buf_words[-1]
        gap = float(w.start) - float(prev.end)
        prev_txt = (prev.word or "").strip()
        ends_sentence = bool(prev_txt) and prev_txt[-1] in ".!?"
        if gap >= max_pause_s or (ends_sentence and gap >= sentence_pause_s):
            txt = "".join(x.word for x in buf_words).strip()
            if txt:
                utterances.append((float(buf_words[0].start), float(buf_words[-1].end), txt))
            buf_words = [w]
        else:
            buf_words.append(w)
    if buf_words:
        txt = "".join(x.word for x in buf_words).strip()
        if txt:
            utterances.append((float(buf_words[0].start), float(buf_words[-1].end), txt))
    return utterances


def transcribe_audio(
    wav_path: Path,
    language: str = "auto",
    on_progress: Callable[[float, str], None] | None = None,
    cancel_event: threading.Event | None = None,
) -> list[Segment]:
    """Run faster-whisper large-v3-turbo on CUDA and release VRAM immediately after."""
    import torch  # Ensures torch's bundled cublas64_12.dll is on the DLL search path
    from faster_whisper import WhisperModel

    _ = torch.cuda.is_available()

    if on_progress:
        on_progress(0.02, "Ładowanie modelu Faster-Whisper (GPU)...")

    model = WhisperModel(WHISPER_MODEL_ID, device="cuda", compute_type="int8_float16")
    segments_out: list[Segment] = []
    try:
        lang_arg = None if not language or language == "auto" else language
        raw_segments, info = model.transcribe(
            str(wav_path),
            language=lang_arg,
            beam_size=5,
            word_timestamps=True,
            vad_filter=True,
            vad_parameters={"min_silence_duration_ms": 350, "speech_pad_ms": 50},
        )
        total_dur = max(1.0, float(getattr(info, "duration", 1.0) or 1.0))

        for seg in raw_segments:
            if cancel_event and cancel_event.is_set():
                raise InterruptedError("Anulowano podczas transkrypcji")
            if float(getattr(seg, "no_speech_prob", 0.0) or 0.0) > 0.72:
                continue
            words = getattr(seg, "words", None) or []
            if words:
                pieces = _split_words_into_utterances(words)
            else:
                text = (seg.text or "").strip()
                pieces = [(float(seg.start), float(seg.end), text)] if text else []

            for seg_start, seg_end, text in pieces:
                segments_out.append(
                    Segment(
                        index=len(segments_out),
                        start=round(seg_start, 3),
                        end=round(max(seg_end, seg_start + 0.15), 3),
                        text=text,
                    )
                )
                if on_progress:
                    pct = min(0.99, seg_end / total_dur)
                    on_progress(pct, text)
    finally:
        del model
        clear_vram()

    return segments_out
