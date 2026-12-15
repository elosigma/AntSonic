from __future__ import annotations

import os
from pathlib import Path
from typing import Any, Callable

import httpx

from lektor_studio.transcriber import WHISPER_MODEL_ID
from lektor_studio.translator import OLLAMA_URL, _ensure_ollama_ready
from lektor_studio.tts import XTTS_MODEL_NAME
from lektor_studio.vram import clear_vram


class ModelManager:
    def _has_ollama_model(self, model_name: str) -> bool:
        if not _ensure_ollama_ready(timeout_s=5.0):
            return False
        try:
            with httpx.Client(trust_env=False, timeout=3.0) as client:
                r = client.get(f"{OLLAMA_URL}/api/tags")
            if r.status_code != 200:
                return False
            models = [m.get("name", "") for m in r.json().get("models", [])]
            base = model_name.split(":")[0]
            return any(m == model_name or m.startswith(f"{base}:") for m in models)
        except Exception:
            return False

    def _has_whisper_cache(self) -> bool:
        hf_home = Path(os.environ.get("HF_HOME", Path.home() / ".cache" / "huggingface")) / "hub"
        if not hf_home.exists():
            return False
        return any("whisper" in p.name.lower() and "turbo" in p.name.lower() for p in hf_home.iterdir())

    def _has_xtts_cache(self) -> bool:
        hf_home = Path(os.environ.get("HF_HOME", Path.home() / ".cache" / "huggingface")) / "hub"
        if hf_home.exists() and any("xtts" in p.name.lower() for p in hf_home.iterdir()):
            return True
        candidates = [
            Path(os.environ.get("LOCALAPPDATA", "")) / "tts" / "tts_models--multilingual--multi-dataset--xtts_v2",
            Path.home() / "AppData" / "Local" / "tts" / "tts_models--multilingual--multi-dataset--xtts_v2",
        ]
        return any(p.exists() and any(p.iterdir()) for p in candidates)

    def get_status(self, ollama_model: str = "qwen2.5:7b") -> dict[str, Any]:
        whisper_ok = self._has_whisper_cache()
        ollama_ok = self._has_ollama_model(ollama_model)
        xtts_ok = self._has_xtts_cache()
        return {
            "whisper": {"id": WHISPER_MODEL_ID, "ready": whisper_ok},
            "ollama": {"id": ollama_model, "ready": ollama_ok},
            "xtts": {"id": "XTTS v2 (Polski)", "ready": xtts_ok},
            "all_ready": whisper_ok and ollama_ok and xtts_ok,
        }

    def list_ollama_models(self) -> list[str]:
        if not _ensure_ollama_ready(timeout_s=3.0):
            return []
        try:
            with httpx.Client(trust_env=False, timeout=3.0) as client:
                r = client.get(f"{OLLAMA_URL}/api/tags")
            if r.status_code == 200:
                return [m.get("name", "") for m in r.json().get("models", []) if m.get("name")]
        except Exception:
            pass
        return []

    def download_all_models(
        self,
        ollama_model: str = "qwen2.5:7b",
        on_progress: Callable[[str, float, str], None] | None = None,
    ) -> None:
        # 1. Whisper
        if on_progress:
            on_progress("whisper", 0.05, f"Pobieranie Faster-Whisper ({WHISPER_MODEL_ID})...")
        import torch  # noqa: F401 — Ensures cublas64_12.dll is on DLL search path on Windows
        from faster_whisper import WhisperModel

        wm = WhisperModel(WHISPER_MODEL_ID, device="cpu", compute_type="int8")
        del wm
        clear_vram()
        if on_progress:
            on_progress("whisper", 0.33, "Faster-Whisper gotowy.")

        # 2. Ollama
        if on_progress:
            on_progress("ollama", 0.35, f"Pobieranie modelu tłumaczenia Ollama ({ollama_model})...")
        if not _ensure_ollama_ready(timeout_s=15.0):
            raise RuntimeError("Nie można uruchomić serwera Ollama.")
        with httpx.Client(trust_env=False, timeout=None) as client:
            with client.stream(
                "POST",
                f"{OLLAMA_URL}/api/pull",
                json={"name": ollama_model, "stream": True},
            ) as resp:
                resp.raise_for_status()
                for line in resp.iter_lines():
                    if not line:
                        continue
                    try:
                        data = httpx.Response(200, content=line).json()
                        total = data.get("total") or 0
                        completed = data.get("completed") or 0
                        status_msg = data.get("status", "Pobieranie...")
                        frac = (completed / total) if total else 0.5
                        if on_progress:
                            on_progress("ollama", 0.35 + 0.30 * frac, f"Ollama: {status_msg}")
                    except Exception:
                        continue

        # 3. XTTS v2
        if on_progress:
            on_progress("xtts", 0.68, "Pobieranie modelu lektora XTTS v2 (~1.8 GB)...")
        os.environ["COQUI_TOS_AGREED"] = "1"
        from TTS.api import TTS

        tts = TTS(XTTS_MODEL_NAME)
        del tts
        clear_vram()
        if on_progress:
            on_progress("done", 1.0, "Wszystkie modele lokalne są gotowe do pracy offline.")
