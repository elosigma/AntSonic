from __future__ import annotations

import asyncio
import json
import os
import queue
import subprocess
import tempfile
import threading
from pathlib import Path
from typing import Any, Callable

from fastapi import FastAPI, File, Form, HTTPException, Request, UploadFile
from fastapi.responses import FileResponse, HTMLResponse, StreamingResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from lektor_studio import __version__
from lektor_studio.config import (
    DEFAULT_JOBS_DIR,
    DEFAULT_SETTINGS_PATH,
    DEFAULT_VOICES_DIR,
    load_settings,
    save_settings,
)
from lektor_studio.jobs import JobStore
from lektor_studio.media import probe_media
from lektor_studio.models import ModelManager
from lektor_studio.pipeline import PipelineRunner
from lektor_studio.schemas import AppSettings
from lektor_studio.tts import XTTSProvider
from lektor_studio.voices import VoiceManager
from lektor_studio.vram import get_gpu_info

STATIC_DIR = Path(__file__).resolve().parent / "static"


ALLOWED_AUDIO_EXTS = {".wav", ".mp3", ".flac", ".m4a", ".ogg", ".webm"}
ALLOWED_VIDEO_OUT_EXTS = {".mkv", ".mp4"}
MAX_VOICE_UPLOAD_BYTES = 50 * 1024 * 1024  # 50 MB


class ProbeRequest(BaseModel):
    path: str = Field(min_length=1, max_length=1024)


class CreateJobRequest(BaseModel):
    video_path: str = Field(min_length=1, max_length=1024)
    audio_stream_index: int = Field(default=0, ge=0, le=64)
    source_lang: str = Field(default="auto", min_length=2, max_length=16)
    voice_id: str = Field(default="lektor_kino_1", min_length=1, max_length=64)
    output_dir: str | None = Field(default=None, max_length=1024)
    subtitle_path: str | None = Field(default=None, max_length=1024)
    subtitle_is_polish: bool = Field(default=True)


class VoiceUpdateRequest(BaseModel):
    speed: float | None = Field(default=None, ge=0.75, le=1.30)
    temperature: float | None = Field(default=None, ge=0.10, le=1.00)


class VoicePreviewRequest(BaseModel):
    voice_id: str = Field(min_length=1, max_length=64)
    text: str = Field(min_length=1, max_length=5000)


class EventBroker:
    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._subscribers: list[queue.Queue[dict[str, Any]]] = []

    def publish(self, event: dict[str, Any]) -> None:
        with self._lock:
            for q in list(self._subscribers):
                try:
                    q.put_nowait(event)
                except queue.Full:
                    pass

    def subscribe(self) -> queue.Queue[dict[str, Any]]:
        q: queue.Queue[dict[str, Any]] = queue.Queue(maxsize=256)
        with self._lock:
            self._subscribers.append(q)
        return q

    def unsubscribe(self, q: queue.Queue[dict[str, Any]]) -> None:
        with self._lock:
            if q in self._subscribers:
                self._subscribers.remove(q)


def create_app(
    jobs_dir: Path = DEFAULT_JOBS_DIR,
    voices_dir: Path = DEFAULT_VOICES_DIR,
    settings_path: Path = DEFAULT_SETTINGS_PATH,
    file_dialog_fn: Callable[[str], str | None] | None = None,
) -> FastAPI:
    app = FastAPI(title="Lektor Studio", version=__version__)

    @app.middleware("http")
    async def add_security_headers(request: Request, call_next):
        response = await call_next(request)
        response.headers["X-Content-Type-Options"] = "nosniff"
        response.headers["X-Frame-Options"] = "DENY"
        response.headers["Referrer-Policy"] = "no-referrer"
        response.headers["Content-Security-Policy"] = (
            "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; "
            "media-src 'self' blob:; img-src 'self' data:;"
        )
        return response
    job_store = JobStore(jobs_dir)
    voice_manager = VoiceManager(voices_dir)
    model_manager = ModelManager()
    broker = EventBroker()
    tts_provider = XTTSProvider()
    runner = PipelineRunner(
        job_store=job_store,
        voice_manager=voice_manager,
        settings_loader=lambda: load_settings(settings_path),
        tts_provider=tts_provider,
    )
    download_lock = threading.Lock()
    download_state: dict[str, Any] = {"running": False, "progress": 0.0, "message": "", "error": None}
    preview_dir = Path(tempfile.gettempdir()) / "lektor_studio_previews"
    preview_dir.mkdir(parents=True, exist_ok=True)

    if STATIC_DIR.is_dir():
        app.mount("/static", StaticFiles(directory=str(STATIC_DIR)), name="static")

    @app.get("/", response_class=HTMLResponse)
    def index() -> HTMLResponse:
        idx = STATIC_DIR / "index.html"
        if idx.is_file():
            return HTMLResponse(idx.read_text(encoding="utf-8"))
        return HTMLResponse("<!doctype html><title>Lektor Studio API</title><body>Lektor Studio API active.</body>")

    @app.get("/api/system")
    def api_system() -> dict[str, Any]:
        settings = load_settings(settings_path)
        return {
            "version": __version__,
            "gpu": get_gpu_info(),
            "models": model_manager.get_status(settings.ollama_model),
            "ollama_models": model_manager.list_ollama_models(),
            "running": runner.is_running(),
            "active_job_id": runner.active_job_id(),
            "downloading": download_state,
        }

    @app.post("/api/dialog/pick-video")
    def api_pick_video() -> dict[str, str | None]:
        if file_dialog_fn:
            return {"path": file_dialog_fn("video")}
        return {"path": None}

    @app.post("/api/dialog/pick-audio")
    def api_pick_audio() -> dict[str, str | None]:
        if file_dialog_fn:
            return {"path": file_dialog_fn("audio")}
        return {"path": None}

    @app.post("/api/dialog/pick-folder")
    def api_pick_folder() -> dict[str, str | None]:
        if file_dialog_fn:
            return {"path": file_dialog_fn("folder")}
        return {"path": None}

    @app.post("/api/dialog/pick-subtitle")
    def api_pick_subtitle() -> dict[str, str | None]:
        if file_dialog_fn:
            return {"path": file_dialog_fn("subtitle")}
        return {"path": None}

    @app.post("/api/probe")
    def api_probe(req: ProbeRequest) -> dict[str, Any]:
        p = Path(req.path)
        if not p.exists():
            raise HTTPException(status_code=404, detail=f"Plik nie istnieje: {req.path}")
        try:
            return probe_media(p).model_dump()
        except Exception as exc:
            raise HTTPException(status_code=400, detail=f"Nie można odczytać pliku wideo: {exc}")

    @app.get("/api/jobs")
    def api_list_jobs() -> list[dict[str, Any]]:
        return [j.model_dump() for j in job_store.list_jobs()]

    @app.post("/api/jobs")
    def api_create_job(req: CreateJobRequest) -> dict[str, Any]:
        if runner.is_running():
            raise HTTPException(status_code=409, detail="Inny film jest aktualnie przetwarzany.")
        if not Path(req.video_path).exists():
            raise HTTPException(status_code=404, detail="Wybrany plik wideo nie istnieje.")
        if req.output_dir and req.output_dir.strip():
            cfg = load_settings(settings_path)
            cfg.output_dir = req.output_dir.strip()
            save_settings(cfg, settings_path)
        sub_path = (req.subtitle_path or "").strip() or None
        if sub_path and not Path(sub_path).is_file():
            raise HTTPException(status_code=404, detail="Wybrany plik napisów nie istnieje.")
        job = job_store.create_job(
            video_path=req.video_path,
            audio_stream_index=req.audio_stream_index,
            source_lang=req.source_lang,
            voice_id=req.voice_id,
            subtitle_path=sub_path,
            subtitle_is_polish=req.subtitle_is_polish,
        )
        try:
            runner.start_job(job.id, on_event=broker.publish)
        except RuntimeError as exc:
            raise HTTPException(status_code=409, detail=str(exc))
        return job.model_dump()

    @app.post("/api/jobs/{job_id}/resume")
    def api_resume_job(job_id: str) -> dict[str, Any]:
        if runner.is_running():
            raise HTTPException(status_code=409, detail="Inny film jest aktualnie przetwarzany.")
        try:
            job = job_store.get_job(job_id)
        except ValueError:
            raise HTTPException(status_code=400, detail="Nieprawidłowy identyfikator zadania.")
        if job is None:
            raise HTTPException(status_code=404, detail="Nie znaleziono zadania.")
        try:
            runner.start_job(job.id, on_event=broker.publish)
        except RuntimeError as exc:
            raise HTTPException(status_code=409, detail=str(exc))
        return job.model_dump()

    @app.post("/api/jobs/cancel")
    def api_cancel_job() -> dict[str, bool]:
        runner.cancel_current_job()
        return {"ok": True}

    @app.delete("/api/jobs/{job_id}")
    def api_delete_job(job_id: str) -> dict[str, bool]:
        if runner.active_job_id() == job_id:
            raise HTTPException(status_code=409, detail="Nie można usunąć aktualnie przetwarzanego zadania.")
        try:
            ok = job_store.delete_job(job_id)
        except ValueError:
            raise HTTPException(status_code=400, detail="Nieprawidłowy identyfikator zadania.")
        if not ok:
            raise HTTPException(status_code=404, detail="Nie znaleziono zadania.")
        return {"ok": True}

    @app.post("/api/jobs/{job_id}/open-folder")
    def api_open_folder(job_id: str) -> dict[str, bool]:
        try:
            job = job_store.get_job(job_id)
        except ValueError:
            raise HTTPException(status_code=400, detail="Nieprawidłowy identyfikator zadania.")
        if job is None:
            raise HTTPException(status_code=404, detail="Nie znaleziono zadania.")
        target = Path(job.output_path).parent if job.output_path and Path(job.output_path).exists() else job_store.job_dir(job_id)
        if os.name == "nt":
            subprocess.Popen(["explorer", str(target)])
        return {"ok": True}

    @app.post("/api/jobs/{job_id}/play")
    def api_play_job(job_id: str) -> dict[str, bool]:
        try:
            job = job_store.get_job(job_id)
        except ValueError:
            raise HTTPException(status_code=400, detail="Nieprawidłowy identyfikator zadania.")
        if job is None or not job.output_path:
            raise HTTPException(status_code=404, detail="Plik wyjściowy nie istnieje.")
        out_file = Path(job.output_path)
        if not out_file.is_file() or out_file.suffix.lower() not in ALLOWED_VIDEO_OUT_EXTS:
            raise HTTPException(status_code=400, detail="Nieprawidłowy plik wideo.")
        if os.name == "nt":
            os.startfile(str(out_file))  # type: ignore[attr-defined]
        return {"ok": True}

    @app.get("/api/events")
    async def api_events() -> StreamingResponse:
        q = broker.subscribe()

        async def stream():
            try:
                yield f"data: {json.dumps({'type': 'connected'})}\n\n"
                while True:
                    try:
                        event = await asyncio.to_thread(q.get, True, 15.0)
                        yield f"data: {json.dumps(event, ensure_ascii=False)}\n\n"
                    except queue.Empty:
                        yield ": keep-alive\n\n"
            finally:
                broker.unsubscribe(q)

        return StreamingResponse(stream(), media_type="text/event-stream")

    @app.get("/api/voices")
    def api_list_voices() -> list[dict[str, Any]]:
        return [v.model_dump() for v in voice_manager.list_voices()]

    @app.post("/api/voices/import")
    async def api_import_voice(
        name: str = Form(..., min_length=1, max_length=80),
        description: str = Form("", max_length=240),
        file: UploadFile = File(...),
    ) -> dict[str, Any]:
        suffix = (Path(file.filename or "sample.wav").suffix or ".wav").lower()
        if suffix not in ALLOWED_AUDIO_EXTS:
            raise HTTPException(status_code=400, detail=f"Niedozwolony format audio: {suffix}")
        total = 0
        with tempfile.NamedTemporaryFile(suffix=suffix, delete=False) as tmp:
            tmp_path = Path(tmp.name)
            while True:
                chunk = await file.read(1024 * 1024)
                if not chunk:
                    break
                total += len(chunk)
                if total > MAX_VOICE_UPLOAD_BYTES:
                    tmp.close()
                    tmp_path.unlink(missing_ok=True)
                    raise HTTPException(status_code=413, detail="Plik audio przekracza limit 50 MB.")
                tmp.write(chunk)
        try:
            profile = voice_manager.import_voice(name=name.strip(), source_audio=tmp_path, description=description.strip())
            return profile.model_dump()
        finally:
            tmp_path.unlink(missing_ok=True)

    @app.patch("/api/voices/{voice_id}")
    def api_update_voice(voice_id: str, req: VoiceUpdateRequest) -> dict[str, Any]:
        updated = voice_manager.update_voice(voice_id, speed=req.speed, temperature=req.temperature)
        if updated is None:
            raise HTTPException(status_code=404, detail="Nie znaleziono głosu.")
        return updated.model_dump()

    @app.delete("/api/voices/{voice_id}")
    def api_delete_voice(voice_id: str) -> dict[str, bool]:
        try:
            ok = voice_manager.delete_voice(voice_id)
        except ValueError:
            raise HTTPException(status_code=400, detail="Nieprawidłowy identyfikator głosu.")
        if not ok:
            raise HTTPException(status_code=400, detail="Nie można usunąć wbudowanego lub nieistniejącego głosu.")
        return {"ok": True}

    @app.post("/api/voices/preview")
    def api_preview_voice(req: VoicePreviewRequest) -> FileResponse:
        if runner.is_running():
            raise HTTPException(status_code=409, detail="Poczekaj aż zakończy się bieżący film (karta GPU jest zajęta).")
        voice = voice_manager.get_voice(req.voice_id)
        if voice is None:
            raise HTTPException(status_code=404, detail="Nie znaleziono głosu.")
        text = req.text.strip()
        if not text:
            raise HTTPException(status_code=400, detail="Wpisz tekst do przeczytania.")
        out_wav = preview_dir / f"preview_{voice.id}.wav"
        try:
            tts_provider.synthesize_preview(text=text, voice=voice, out_wav=out_wav)
        except Exception as exc:
            raise HTTPException(status_code=500, detail=f"Błąd generowania próbki: {exc}")
        return FileResponse(str(out_wav), media_type="audio/wav", filename=out_wav.name)

    @app.get("/api/settings")
    def api_get_settings() -> dict[str, Any]:
        return load_settings(settings_path).model_dump()

    @app.put("/api/settings")
    def api_put_settings(new_settings: AppSettings) -> dict[str, Any]:
        save_settings(new_settings, settings_path)
        return new_settings.model_dump()

    @app.get("/api/models/status")
    def api_models_status() -> dict[str, Any]:
        settings = load_settings(settings_path)
        return model_manager.get_status(settings.ollama_model)

    @app.post("/api/models/download")
    def api_models_download() -> dict[str, Any]:
        with download_lock:
            if download_state["running"]:
                return {"started": False, "message": "Pobieranie już trwa."}
            download_state.update({"running": True, "progress": 0.0, "message": "Rozpoczynanie pobierania modeli...", "error": None})

        settings = load_settings(settings_path)

        def worker() -> None:
            try:
                def on_prog(stage: str, pct: float, msg: str) -> None:
                    download_state.update({"progress": round(pct, 3), "message": msg})
                    broker.publish({"type": "model_download", "stage": stage, "progress": round(pct, 3), "message": msg})

                model_manager.download_all_models(ollama_model=settings.ollama_model, on_progress=on_prog)
                download_state.update({"running": False, "progress": 1.0, "message": "Wszystkie modele gotowe.", "error": None})
                broker.publish({"type": "model_download", "stage": "done", "progress": 1.0, "message": "Wszystkie modele gotowe."})
            except Exception as exc:
                download_state.update({"running": False, "error": str(exc), "message": f"Błąd: {exc}"})
                broker.publish({"type": "model_download", "stage": "error", "progress": 0.0, "message": f"Błąd pobierania: {exc}"})

        threading.Thread(target=worker, daemon=True).start()
        return {"started": True}

    return app
