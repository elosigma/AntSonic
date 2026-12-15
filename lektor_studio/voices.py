from __future__ import annotations

import json
import re
import shutil
import subprocess
import uuid
from pathlib import Path

from lektor_studio.config import atomic_write_json
from lektor_studio.media import probe_media
from lektor_studio.schemas import VoiceProfile


_SAFE_VOICE_ID_RE = re.compile(r"^[a-zA-Z0-9_-]{1,64}$")


def _slugify(name: str) -> str:
    slug = re.sub(r"[^a-zA-Z0-9]+", "_", name.lower()).strip("_")
    return slug or f"voice_{uuid.uuid4().hex[:6]}"


def prepare_reference_clips(
    source_audio: Path,
    target_dir: Path,
    clip_seconds: float = 18.0,
    max_clips: int = 3,
) -> list[Path]:
    """Convert any audio file into up to 3 clean 24kHz mono WAV reference clips for XTTS v2."""
    target_dir.mkdir(parents=True, exist_ok=True)
    info = probe_media(source_audio)
    total = max(1.0, info.duration)

    if total <= clip_seconds * 1.4:
        starts = [0.0]
        durations = [min(total, clip_seconds)]
    else:
        count = min(max_clips, max(2, int(total // clip_seconds)))
        usable = max(0.0, total - clip_seconds)
        if count == 1:
            starts = [0.0]
        else:
            step = usable / float(count - 1)
            starts = [round(i * step, 2) for i in range(count)]
        durations = [clip_seconds] * len(starts)

    clips: list[Path] = []
    for idx, (start, dur) in enumerate(zip(starts, durations)):
        out_wav = target_dir / f"ref_{idx + 1}.wav"
        subprocess.run(
            [
                "ffmpeg",
                "-y",
                "-ss",
                f"{start:.2f}",
                "-t",
                f"{dur:.2f}",
                "-i",
                str(source_audio),
                "-af",
                "highpass=f=70,loudnorm=I=-18:TP=-2:LRA=11",
                "-ac",
                "1",
                "-ar",
                "24000",
                "-c:a",
                "pcm_s16le",
                str(out_wav),
            ],
            check=True,
            capture_output=True,
        )
        clips.append(out_wav)
    return clips


class VoiceManager:
    def __init__(self, voices_dir: Path) -> None:
        self.voices_dir = Path(voices_dir).resolve()
        self.voices_dir.mkdir(parents=True, exist_ok=True)
        self._meta_path = self.voices_dir / "voices.json"

    def _safe_voice_dir(self, voice_id: str) -> Path:
        if not _SAFE_VOICE_ID_RE.match(voice_id):
            raise ValueError(f"Invalid voice_id: {voice_id!r}")
        target = (self.voices_dir / voice_id).resolve()
        if not target.is_relative_to(self.voices_dir):
            raise ValueError(f"Path traversal blocked for voice_id: {voice_id!r}")
        return target

    def _load_all(self) -> list[VoiceProfile]:
        if not self._meta_path.exists():
            return []
        raw = json.loads(self._meta_path.read_text(encoding="utf-8"))
        return [VoiceProfile.model_validate(item) for item in raw]

    def _save_all(self, voices: list[VoiceProfile]) -> None:
        atomic_write_json(self._meta_path, [v.model_dump() for v in voices])

    def list_voices(self) -> list[VoiceProfile]:
        return self._load_all()

    def get_voice(self, voice_id: str) -> VoiceProfile | None:
        for v in self._load_all():
            if v.id == voice_id:
                return v
        return None

    def import_voice(
        self,
        name: str,
        source_audio: Path,
        description: str = "",
        voice_id: str | None = None,
        is_builtin: bool = False,
    ) -> VoiceProfile:
        voices = self._load_all()
        vid = voice_id or f"{_slugify(name)}_{uuid.uuid4().hex[:6]}"
        target_dir = self._safe_voice_dir(vid)
        clips = prepare_reference_clips(source_audio, target_dir)
        profile = VoiceProfile(
            id=vid,
            name=name,
            description=description,
            clip_paths=[str(p.resolve()) for p in clips],
            is_builtin=is_builtin,
            speed=1.0,
            temperature=0.65,
        )
        voices = [v for v in voices if v.id != vid]
        voices.append(profile)
        self._save_all(voices)
        return profile

    def update_voice(self, voice_id: str, speed: float | None = None, temperature: float | None = None) -> VoiceProfile | None:
        voices = self._load_all()
        updated: VoiceProfile | None = None
        for idx, v in enumerate(voices):
            if v.id == voice_id:
                data = v.model_dump()
                if speed is not None:
                    data["speed"] = max(0.75, min(1.3, float(speed)))
                if temperature is not None:
                    data["temperature"] = max(0.1, min(1.0, float(temperature)))
                updated = VoiceProfile.model_validate(data)
                voices[idx] = updated
                break
        if updated is not None:
            self._save_all(voices)
        return updated

    def delete_voice(self, voice_id: str) -> bool:
        voices = self._load_all()
        target = next((v for v in voices if v.id == voice_id), None)
        if target is None or target.is_builtin:
            return False
        voices = [v for v in voices if v.id != voice_id]
        self._save_all(voices)
        folder = self._safe_voice_dir(voice_id)
        if folder.exists():
            shutil.rmtree(folder, ignore_errors=True)
        return True
