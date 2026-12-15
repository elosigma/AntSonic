from __future__ import annotations

import os
import re
import threading
import wave
from pathlib import Path
from typing import Callable, Protocol

from lektor_studio.schemas import Segment, VoiceProfile
from lektor_studio.vram import clear_vram

XTTS_MODEL_NAME = "tts_models/multilingual/multi-dataset/xtts_v2"


def normalize_polish_text(text: str) -> str:
    """Clean punctuation and whitespace so XTTS v2 produces smooth Polish speech."""
    cleaned = text.strip()
    cleaned = cleaned.replace("„", "").replace("”", "").replace('"', "").replace("«", "").replace("»", "")
    cleaned = cleaned.replace("—", ", ").replace("–", ", ")
    cleaned = re.sub(r"\.{2,}", ".", cleaned)
    cleaned = cleaned.replace("…", ".")
    cleaned = re.sub(r"\s+", " ", cleaned).strip()
    cleaned = re.sub(r"\s+([,.!?;:])", r"\1", cleaned)
    if cleaned and cleaned[-1] not in ".!?":
        cleaned += "."
    return cleaned


def split_polish_sentences(text: str, max_chars: int = 200) -> list[str]:
    """Split Polish text into clean chunks <= max_chars without requiring spaCy."""
    paragraphs = [p.strip() for p in re.split(r"\n+", text) if p.strip()]
    raw_sentences: list[str] = []
    for para in paragraphs:
        parts = re.split(r"(?<=[.!?])\s+", normalize_polish_text(para))
        for p in parts:
            p = p.strip()
            if p:
                raw_sentences.append(p)

    chunks: list[str] = []
    buf = ""
    for sent in raw_sentences:
        if len(sent) > max_chars:
            if buf:
                chunks.append(buf)
                buf = ""
            # Split long sentence on commas/spaces
            words = sent.split(" ")
            cur = ""
            for w in words:
                cand = f"{cur} {w}".strip() if cur else w
                if len(cand) <= max_chars:
                    cur = cand
                else:
                    if cur:
                        chunks.append(cur)
                    cur = w
            if cur:
                chunks.append(cur)
        elif not buf:
            buf = sent
        elif len(buf) + 1 + len(sent) <= max_chars:
            buf = f"{buf} {sent}"
        else:
            chunks.append(buf)
            buf = sent
    if buf:
        chunks.append(buf)
    return chunks


class TTSProvider(Protocol):
    def synthesize_batch(
        self,
        segments: list[Segment],
        voice: VoiceProfile,
        out_dir: Path,
        on_progress: Callable[[float, str], None] | None = None,
        cancel_event: threading.Event | None = None,
    ) -> dict[int, Path]: ...

    def synthesize_preview(self, text: str, voice: VoiceProfile, out_wav: Path) -> Path: ...


def _write_float_audio_wav(samples, sample_rate: int, out_wav: Path) -> None:
    import numpy as np

    arr = np.asarray(samples, dtype=np.float32)
    arr = np.clip(arr, -1.0, 1.0)
    pcm16 = (arr * 32767.0).astype(np.int16)
    out_wav.parent.mkdir(parents=True, exist_ok=True)
    with wave.open(str(out_wav), "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(sample_rate)
        wf.writeframes(pcm16.tobytes())


class XTTSProvider:
    """Local offline Coqui XTTS v2 engine with cached speaker conditioning on CUDA."""

    def __init__(self) -> None:
        self._cached_tts = None
        self._cached_latents: dict[str, tuple] = {}

    def unload(self) -> None:
        self._cached_latents.clear()
        if self._cached_tts is not None:
            del self._cached_tts
            self._cached_tts = None
        clear_vram()

    def _load_model(self):
        os.environ["COQUI_TOS_AGREED"] = "1"
        hf_hub = Path(os.environ.get("HF_HOME", Path.home() / ".cache" / "huggingface")) / "hub"
        if hf_hub.exists() and any("xtts" in p.name.lower() for p in hf_hub.iterdir()):
            os.environ["HF_HUB_OFFLINE"] = "1"
        import torch
        from TTS.api import TTS

        device = "cuda" if torch.cuda.is_available() else "cpu"
        tts = TTS(XTTS_MODEL_NAME).to(device)
        return tts

    def _get_latents(self, tts, voice: VoiceProfile):
        xtts_model = tts.synthesizer.tts_model
        clips = [p for p in voice.clip_paths if Path(p).exists()]
        if not clips:
            raise FileNotFoundError(f"Brak plików referencyjnych dla głosu: {voice.name}")
        return xtts_model.get_conditioning_latents(audio_path=clips)

    def _infer_to_wav(self, tts, gpt_cond_latent, speaker_embedding, text: str, voice: VoiceProfile, out_wav: Path) -> None:
        import numpy as np

        xtts_model = tts.synthesizer.tts_model
        chunks = split_polish_sentences(text, max_chars=200)
        if not chunks:
            return
        pause = np.zeros(int(24000 * 0.18), dtype=np.float32)
        wav_parts = []
        for idx, chunk in enumerate(chunks):
            out = xtts_model.inference(
                text=chunk,
                language="pl",
                gpt_cond_latent=gpt_cond_latent,
                speaker_embedding=speaker_embedding,
                temperature=voice.temperature,
                speed=voice.speed,
                repetition_penalty=5.0,
                enable_text_splitting=False,
            )
            wav_parts.append(np.asarray(out["wav"], dtype=np.float32))
            if idx < len(chunks) - 1:
                wav_parts.append(pause)
        full_wav = np.concatenate(wav_parts)
        _write_float_audio_wav(full_wav, 24000, out_wav)

    def synthesize_preview(self, text: str, voice: VoiceProfile, out_wav: Path) -> Path:
        try:
            if self._cached_tts is None:
                self._cached_tts = self._load_model()
            if voice.id not in self._cached_latents:
                self._cached_latents[voice.id] = self._get_latents(self._cached_tts, voice)
            gpt_cond, spk_emb = self._cached_latents[voice.id]
            self._infer_to_wav(self._cached_tts, gpt_cond, spk_emb, text, voice, out_wav)
            return out_wav
        except Exception:
            self.unload()
            raise

    def synthesize_batch(
        self,
        segments: list[Segment],
        voice: VoiceProfile,
        out_dir: Path,
        on_progress: Callable[[float, str], None] | None = None,
        cancel_event: threading.Event | None = None,
    ) -> dict[int, Path]:
        self.unload()
        out_dir.mkdir(parents=True, exist_ok=True)
        paths: dict[int, Path] = {}
        todo: list[Segment] = []

        for seg in segments:
            text = (seg.translated_text or seg.text or "").strip()
            if not text:
                continue
            wav_path = out_dir / f"{seg.index:05d}.wav"
            if wav_path.exists() and wav_path.stat().st_size > 1000:
                paths[seg.index] = wav_path
            else:
                todo.append(seg)

        total = len(paths) + len(todo)
        if not todo:
            return paths

        if on_progress:
            on_progress(len(paths) / max(1, total), "Ładowanie modelu XTTS v2 (GPU)...")

        tts = self._load_model()
        try:
            gpt_cond, spk_emb = self._get_latents(tts, voice)
            done = len(paths)
            for seg in todo:
                if cancel_event and cancel_event.is_set():
                    raise InterruptedError("Anulowano podczas generowania głosu")
                text = (seg.translated_text or seg.text or "").strip()
                wav_path = out_dir / f"{seg.index:05d}.wav"
                self._infer_to_wav(tts, gpt_cond, spk_emb, text, voice, wav_path)
                paths[seg.index] = wav_path
                done += 1
                if on_progress:
                    on_progress(done / max(1, total), text)
        finally:
            del tts
            clear_vram()

        return paths
