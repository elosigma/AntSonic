from __future__ import annotations

from pathlib import Path
from typing import Literal

from pydantic import BaseModel, Field


def default_output_dir() -> str:
    return str((Path(__file__).resolve().parent.parent / "lektor_data" / "output").resolve())


class AppSettings(BaseModel):
    ducking_db: float = Field(default=-7.0, ge=-30.0, le=0.0)
    lektor_volume_db: float = Field(default=0.0, ge=-12.0, le=12.0)
    output_format: Literal["mkv", "mp4"] = "mkv"
    keep_original_track: bool = True
    ollama_model: str = "SpeakLeash/bielik-11b-v3.0-instruct:Q4_K_M"
    output_dir: str = Field(default_factory=default_output_dir)
    default_voice_id: str = "lektor_kino_1"


class Segment(BaseModel):
    index: int
    start: float
    end: float
    text: str
    translated_text: str | None = None


class JobRecord(BaseModel):
    id: str
    video_path: str
    audio_stream_index: int = 0
    source_lang: str = "auto"
    voice_id: str = "lektor_kino_1"
    subtitle_path: str | None = None
    subtitle_is_polish: bool = True
    status: Literal["queued", "running", "completed", "failed", "cancelled"] = "queued"
    stage: str = "queued"
    progress: float = 0.0
    message: str = "Oczekiwanie na start"
    output_path: str | None = None
    created_at: str
    updated_at: str
    error: str | None = None


class AudioStreamInfo(BaseModel):
    index: int
    codec: str
    channels: int
    language: str = "und"
    title: str = ""


class MediaInfo(BaseModel):
    path: str
    duration: float
    video_codec: str
    audio_streams: list[AudioStreamInfo]
    has_subtitles: bool = False


class VoiceProfile(BaseModel):
    id: str
    name: str
    description: str = ""
    clip_paths: list[str]
    is_builtin: bool = False
    speed: float = 1.0
    temperature: float = 0.65
