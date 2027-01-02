from __future__ import annotations

import json
import re
import shutil
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from lektor_studio.config import atomic_write_json
from lektor_studio.schemas import JobRecord, Segment

_SAFE_ID_RE = re.compile(r"^[a-zA-Z0-9_-]{1,64}$")


def _utc_now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


class JobStore:
    def __init__(self, base_dir: Path) -> None:
        self.base_dir = Path(base_dir).resolve()
        self.base_dir.mkdir(parents=True, exist_ok=True)

    def job_dir(self, job_id: str) -> Path:
        if not _SAFE_ID_RE.match(job_id):
            raise ValueError(f"Invalid job_id: {job_id!r}")
        target = (self.base_dir / job_id).resolve()
        if not target.is_relative_to(self.base_dir):
            raise ValueError(f"Path traversal blocked for job_id: {job_id!r}")
        return target

    def _job_file(self, job_id: str) -> Path:
        return self.job_dir(job_id) / "job.json"

    def create_job(
        self,
        video_path: str,
        audio_stream_index: int = 0,
        source_lang: str = "auto",
        voice_id: str = "lektor_kino_1",
        subtitle_path: str | None = None,
        subtitle_is_polish: bool = True,
    ) -> JobRecord:
        job_id = uuid.uuid4().hex[:12]
        now = _utc_now_iso()
        record = JobRecord(
            id=job_id,
            video_path=video_path,
            audio_stream_index=audio_stream_index,
            source_lang=source_lang,
            voice_id=voice_id,
            subtitle_path=subtitle_path,
            subtitle_is_polish=subtitle_is_polish,
            status="queued",
            stage="queued",
            progress=0.0,
            message="Zadanie utworzone",
            created_at=now,
            updated_at=now,
        )
        self.job_dir(job_id).mkdir(parents=True, exist_ok=True)
        atomic_write_json(self._job_file(job_id), record.model_dump())
        return record

    def get_job(self, job_id: str) -> JobRecord | None:
        path = self._job_file(job_id)
        if not path.exists():
            return None
        raw = json.loads(path.read_text(encoding="utf-8"))
        return JobRecord.model_validate(raw)

    def list_jobs(self) -> list[JobRecord]:
        records: list[JobRecord] = []
        if not self.base_dir.exists():
            return records
        for child in self.base_dir.iterdir():
            job_file = child / "job.json"
            if child.is_dir() and job_file.exists():
                try:
                    raw = json.loads(job_file.read_text(encoding="utf-8"))
                    records.append(JobRecord.model_validate(raw))
                except Exception:
                    continue
        records.sort(key=lambda r: r.created_at, reverse=True)
        return records

    def update_job(self, job_id: str, **fields: Any) -> JobRecord:
        record = self.get_job(job_id)
        if record is None:
            raise KeyError(f"Job not found: {job_id}")
        data = record.model_dump()
        data.update(fields)
        data["updated_at"] = _utc_now_iso()
        updated = JobRecord.model_validate(data)
        atomic_write_json(self._job_file(job_id), updated.model_dump())
        return updated

    def save_segments(self, job_id: str, filename: str, segments: list[Segment]) -> Path:
        path = self.job_dir(job_id) / filename
        atomic_write_json(path, [s.model_dump() for s in segments])
        return path

    def load_segments(self, job_id: str, filename: str) -> list[Segment] | None:
        path = self.job_dir(job_id) / filename
        if not path.exists():
            return None
        raw = json.loads(path.read_text(encoding="utf-8"))
        return [Segment.model_validate(item) for item in raw]

    def delete_job(self, job_id: str) -> bool:
        jdir = self.job_dir(job_id)
        if not jdir.exists():
            return False
        shutil.rmtree(jdir, ignore_errors=True)
        return True
