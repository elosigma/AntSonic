from __future__ import annotations

import shutil
import threading
import time
from pathlib import Path
from typing import Any, Callable

from lektor_studio.jobs import JobStore
from lektor_studio.media import (
    build_lektor_track,
    extract_audio_16k,
    get_wav_duration,
    mix_final_video,
    probe_media,
)
from lektor_studio.scheduler import schedule_cues, snap_segments_to_speech_onset
from lektor_studio.schemas import AppSettings
from lektor_studio.subtitles import parse_subtitle_file
from lektor_studio.transcriber import transcribe_audio
from lektor_studio.translator import translate_segments
from lektor_studio.tts import TTSProvider, XTTSProvider
from lektor_studio.voices import VoiceManager
from lektor_studio.vram import clear_vram

STAGES = [
    ("extract", "Ekstrakcja ścieżki audio", 0.0, 0.05),
    ("transcribe", "Rozpoznawanie mowy (Whisper GPU)", 0.05, 0.25),
    ("translate", "Tłumaczenie lektorskie (Ollama)", 0.25, 0.45),
    ("synthesize", "Generowanie głosu lektora (XTTS v2)", 0.45, 0.92),
    ("mix", "Miksowanie i eksport wideo (FFmpeg)", 0.92, 1.0),
]


class PipelineRunner:
    def __init__(
        self,
        job_store: JobStore,
        voice_manager: VoiceManager,
        settings_loader: Callable[[], AppSettings],
        transcribe_fn=transcribe_audio,
        translate_fn=translate_segments,
        tts_provider: TTSProvider | None = None,
    ) -> None:
        self.job_store = job_store
        self.voice_manager = voice_manager
        self.settings_loader = settings_loader
        self.transcribe_fn = transcribe_fn
        self.translate_fn = translate_fn
        self.tts_provider = tts_provider or XTTSProvider()

        self._lock = threading.Lock()
        self._cancel_event = threading.Event()
        self._worker: threading.Thread | None = None
        self._active_job_id: str | None = None

    def is_running(self) -> bool:
        with self._lock:
            return self._worker is not None and self._worker.is_alive()

    def active_job_id(self) -> str | None:
        with self._lock:
            return self._active_job_id if (self._worker and self._worker.is_alive()) else None

    def cancel_current_job(self) -> None:
        self._cancel_event.set()

    def start_job(
        self,
        job_id: str,
        on_event: Callable[[dict[str, Any]], None] | None = None,
    ) -> None:
        with self._lock:
            if self._worker is not None and self._worker.is_alive():
                raise RuntimeError("Inny film jest już przetwarzany. Poczekaj lub anuluj bieżące zadanie.")
            self._cancel_event.clear()
            self._active_job_id = job_id
            self._worker = threading.Thread(
                target=self.run_job_sync,
                args=(job_id, on_event),
                daemon=True,
            )
            self._worker.start()

    def run_job_sync(
        self,
        job_id: str,
        on_event: Callable[[dict[str, Any]], None] | None = None,
    ) -> None:
        start_time = time.time()
        last_persist = {"t": 0.0, "stage": "", "status": ""}
        self._cancel_event.clear()

        def emit(stage: str, stage_idx: int, overall: float, message: str, current_line: str = "", status: str = "running", output_path: str | None = None, error: str | None = None) -> None:
            overall_clamped = max(0.0, min(1.0, overall))
            now = time.time()
            elapsed = now - start_time
            eta_seconds = int(elapsed * (1.0 - overall_clamped) / overall_clamped) if overall_clamped > 0.03 and status == "running" else None

            should_persist = (
                status != last_persist["status"]
                or stage != last_persist["stage"]
                or output_path is not None
                or error is not None
                or (now - last_persist["t"]) >= 1.5
            )
            if should_persist:
                fields: dict[str, Any] = {
                    "status": status,
                    "stage": stage,
                    "progress": round(overall_clamped, 4),
                    "message": message,
                    "error": error,
                }
                if output_path is not None:
                    fields["output_path"] = output_path
                self.job_store.update_job(job_id, **fields)
                last_persist["t"] = now
                last_persist["stage"] = stage
                last_persist["status"] = status

            if on_event:
                on_event(
                    {
                        "type": "job_progress",
                        "job_id": job_id,
                        "status": status,
                        "stage": stage,
                        "stage_index": stage_idx,
                        "progress": round(overall_clamped, 4),
                        "eta_seconds": eta_seconds,
                        "message": message,
                        "current_line": current_line,
                        "output_path": output_path,
                        "error": error,
                    }
                )

        try:
            # Release any cached preview TTS model before loading Whisper/Ollama on 8 GB VRAM
            if hasattr(self.tts_provider, "unload"):
                self.tts_provider.unload()

            job = self.job_store.get_job(job_id)
            if job is None:
                raise KeyError(f"Nie znaleziono zadania: {job_id}")
            video_path = Path(job.video_path)
            if not video_path.exists():
                raise FileNotFoundError(f"Plik wideo nie istnieje: {video_path}")

            settings = self.settings_loader()
            voice = self.voice_manager.get_voice(job.voice_id)
            if voice is None:
                voices = self.voice_manager.list_voices()
                if not voices:
                    raise RuntimeError("Brak skonfigurowanego głosu lektora.")
                voice = voices[0]

            jdir = self.job_store.job_dir(job_id)
            info = probe_media(video_path)

            # Stage 1 & 2: Ready Subtitles (.srt/.vtt/.ass) OR Extract + Faster-Whisper
            transcript = self.job_store.load_segments(job_id, "transcript.json")
            if job.subtitle_path and transcript is None:
                sub_p = Path(job.subtitle_path)
                emit("extract", 0, 0.05, f"Wczytywanie gotowych napisów: {sub_p.name}...")
                transcript = parse_subtitle_file(sub_p, already_polish=job.subtitle_is_polish)
                self.job_store.save_segments(job_id, "transcript.json", transcript)
                if job.subtitle_is_polish:
                    self.job_store.save_segments(job_id, "translated.json", transcript)
                    emit("translate", 2, 0.45, f"Wczytano {len(transcript)} polskich kwestii z napisów (pominięto Whisper i tłumaczenie).")
                else:
                    emit("transcribe", 1, 0.25, f"Wczytano {len(transcript)} kwestii z napisów ({sub_p.name}).")
            else:
                # Stage 1: Extract audio 16kHz
                emit("extract", 0, 0.01, "Ekstrakcja ścieżki audio z filmu...")
                wav_16k = jdir / "audio_16k.wav"
                if not (wav_16k.exists() and wav_16k.stat().st_size > 1000):
                    extract_audio_16k(video_path, job.audio_stream_index, wav_16k)
                emit("extract", 0, 0.05, "Ścieżka audio gotowa.")

                if self._cancel_event.is_set():
                    raise InterruptedError("Anulowano przez użytkownika")

                # Stage 2: Transcribe
                if transcript is None:
                    emit("transcribe", 1, 0.06, "Rozpoznawanie mowy (Faster-Whisper GPU)...")
                    transcript = self.transcribe_fn(
                        wav_16k,
                        language=job.source_lang,
                        on_progress=lambda p, line: emit("transcribe", 1, 0.05 + 0.20 * p, "Rozpoznawanie mowy...", current_line=line),
                        cancel_event=self._cancel_event,
                    )
                    self.job_store.save_segments(job_id, "transcript.json", transcript)
                emit("transcribe", 1, 0.25, f"Rozpoznano {len(transcript)} kwestii dialogowych.")

            if self._cancel_event.is_set():
                raise InterruptedError("Anulowano przez użytkownika")

            # Stage 3: Translate
            translated = self.job_store.load_segments(job_id, "translated.json")
            if translated is None:
                translated = transcript
            needs_translation = any(not (s.translated_text or "").strip() for s in translated)
            if needs_translation:
                emit("translate", 2, 0.26, f"Tłumaczenie lektorskie ({settings.ollama_model})...")
                translated = self.translate_fn(
                    translated,
                    source_lang=job.source_lang,
                    model=settings.ollama_model,
                    batch_size=20,
                    on_progress=lambda p, line: emit("translate", 2, 0.25 + 0.20 * p, "Tłumaczenie dialogów na polski...", current_line=line),
                    on_checkpoint=lambda partial: self.job_store.save_segments(job_id, "translated.json", partial),
                    cancel_event=self._cancel_event,
                )
                self.job_store.save_segments(job_id, "translated.json", translated)
            emit("translate", 2, 0.45, "Tłumaczenie lektorskie zakończone.")

            if self._cancel_event.is_set():
                raise InterruptedError("Anulowano przez użytkownika")

            # Stage 4: Synthesize Polish lektor (XTTS v2)
            emit("synthesize", 3, 0.46, f"Generowanie głosu lektora ({voice.name})...")
            tts_dir = jdir / "tts_segments"
            wav_paths = self.tts_provider.synthesize_batch(
                translated,
                voice=voice,
                out_dir=tts_dir,
                on_progress=lambda p, line: emit("synthesize", 3, 0.45 + 0.47 * p, f"Czytanie kwestii ({int(p * 100)}%)...", current_line=line),
                cancel_event=self._cancel_event,
            )
            emit("synthesize", 3, 0.92, "Wygenerowano wszystkie kwestie lektora.")

            if self._cancel_event.is_set():
                raise InterruptedError("Anulowano przez użytkownika")

            # Stage 5: Schedule tightly to word-level timestamps (+0.15s classic Polish lektor lead-in)
            emit("mix", 4, 0.93, "Dopasowywanie czasowe do kwestii aktorów i składanie ścieżki lektora...")
            wav_durations = {idx: get_wav_duration(p) for idx, p in wav_paths.items()}
            cues = schedule_cues(translated, wav_durations, wav_paths, max_atempo=1.20, max_drift=0.6, lektor_lead_in_s=0.15)
            lektor_wav = jdir / "lektor_full.wav"
            build_lektor_track(cues, info.duration, lektor_wav)

            emit("mix", 4, 0.96, "Miksowanie z oryginalnym dźwiękiem (ducking) i zapis filmu...")
            out_dir = Path(settings.output_dir)
            out_dir.mkdir(parents=True, exist_ok=True)
            ext = settings.output_format
            out_path = out_dir / f"{video_path.stem}_lektor.{ext}"
            mix_final_video(
                video_path=video_path,
                lektor_wav=lektor_wav,
                audio_stream_index=job.audio_stream_index,
                out_path=out_path,
                ducking_db=settings.ducking_db,
                lektor_volume_db=settings.lektor_volume_db,
                output_format=ext,
                keep_original_track=settings.keep_original_track,
            )

            # Auto-copy completed voiceover movie to Google Drive (H:\Mój dysk\MyAtmos\Filmy\Lektor) if mounted
            gdrive_root = Path(r"H:\Mój dysk\MyAtmos")
            if gdrive_root.is_dir() and out_path.is_file():
                def _sync_lektor_gdrive(src: Path) -> None:
                    try:
                        dst_dir = gdrive_root / "Filmy" / "Lektor"
                        dst_dir.mkdir(parents=True, exist_ok=True)
                        shutil.copy2(src, dst_dir / src.name)
                    except Exception:
                        pass
                threading.Thread(target=_sync_lektor_gdrive, args=(out_path,), daemon=True).start()

            emit(
                "completed",
                5,
                1.0,
                f"Gotowe! Zapisano: {out_path.name}",
                status="completed",
                output_path=str(out_path),
            )
        except InterruptedError as exc:
            clear_vram()
            emit("cancelled", 0, self.job_store.get_job(job_id).progress if self.job_store.get_job(job_id) else 0.0, "Zadanie zatrzymane — możesz je wznowić w dowolnym momencie.", status="cancelled", error=str(exc))
        except Exception as exc:
            clear_vram()
            emit("failed", 0, self.job_store.get_job(job_id).progress if self.job_store.get_job(job_id) else 0.0, f"Błąd: {exc}", status="failed", error=str(exc))
        finally:
            with self._lock:
                self._active_job_id = None
