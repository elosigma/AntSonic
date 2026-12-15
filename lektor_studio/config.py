from __future__ import annotations

import json
import os
import threading
import time
from pathlib import Path

from lektor_studio.schemas import AppSettings

PROJECT_ROOT = Path(__file__).resolve().parent.parent
LEKTOR_DATA_DIR = PROJECT_ROOT / "lektor_data"
DEFAULT_SETTINGS_PATH = LEKTOR_DATA_DIR / "settings.json"
DEFAULT_JOBS_DIR = LEKTOR_DATA_DIR / "jobs"
DEFAULT_VOICES_DIR = PROJECT_ROOT / "voices"
DEFAULT_OUTPUT_DIR = LEKTOR_DATA_DIR / "output"

_WRITE_LOCK = threading.Lock()


def atomic_write_json(path: Path, data: object) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    payload = json.dumps(data, ensure_ascii=False, indent=2)
    tmp_path = path.with_suffix(path.suffix + f".{threading.get_ident()}.tmp")
    with _WRITE_LOCK:
        tmp_path.write_text(payload, encoding="utf-8")
        for attempt in range(10):
            try:
                os.replace(tmp_path, path)
                return
            except PermissionError:
                if attempt < 9:
                    time.sleep(0.03 * (attempt + 1))
        # Final fallback if Windows AV/indexer briefly locks rename target
        try:
            path.write_text(payload, encoding="utf-8")
        finally:
            tmp_path.unlink(missing_ok=True)


def load_settings(path: Path = DEFAULT_SETTINGS_PATH) -> AppSettings:
    if not path.exists():
        return AppSettings()
    raw = json.loads(path.read_text(encoding="utf-8"))
    return AppSettings.model_validate(raw)


def save_settings(settings: AppSettings, path: Path = DEFAULT_SETTINGS_PATH) -> None:
    atomic_write_json(path, settings.model_dump())
