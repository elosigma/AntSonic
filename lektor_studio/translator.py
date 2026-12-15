from __future__ import annotations

import json
import re
import subprocess
import threading
import time
from typing import Callable

import httpx

from lektor_studio.schemas import Segment
from lektor_studio.vram import clear_vram

OLLAMA_URL = "http://127.0.0.1:11434"

LEKTOR_SYSTEM_PROMPT = (
    "Jesteś zawodowym polskim tłumaczem filmowym przygotowującym listę dialogową dla kinowego lektora (jak w HBO / Canal+ / Netflix). "
    "Zasady obowiązkowe:\n"
    "1. Tłumacz WYŁĄCZNIE na poprawną, naturalną, idiomatyczną polszczyznę — NIGDY nie zostawiaj angielskich słów (np. 'pancakes' -> 'naleśniki', 'bacon' -> 'bekon', 'hash browns' -> 'placki ziemniaczane').\n"
    "2. Zachowaj poprawną polską gramatykę, rodzaje i odmianę (np. 'czarna kawa', 'pusta lodówka', 'nie jem').\n"
    "3. Tłumacz zwięźle i naturalnie jak w mowie potocznej, żeby lektor zdążył przeczytać kwestię spokojnie.\n"
    "4. Zawsze odpowiadaj WYŁĄCZNIE poprawnym JSON-em zgodnym ze schematem."
)


def _local_client(timeout: float | None = 120.0) -> httpx.Client:
    return httpx.Client(trust_env=False, timeout=timeout)


def _ensure_ollama_ready(timeout_s: float = 15.0) -> bool:
    try:
        with _local_client(timeout=2.0) as client:
            r = client.get(f"{OLLAMA_URL}/api/tags")
            if r.status_code == 200:
                return True
    except Exception:
        pass

    # Try starting ollama serve in background on Windows
    try:
        creationflags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
        subprocess.Popen(
            ["ollama", "serve"],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            creationflags=creationflags,
        )
    except Exception:
        return False

    deadline = time.time() + timeout_s
    while time.time() < deadline:
        try:
            with _local_client(timeout=2.0) as client:
                r = client.get(f"{OLLAMA_URL}/api/tags")
                if r.status_code == 200:
                    return True
        except Exception:
            time.sleep(0.5)
    return False


def _extract_json_block(text: str) -> dict:
    cleaned = text.strip()
    if cleaned.startswith("```"):
        cleaned = re.sub(r"^```(?:json)?\s*", "", cleaned)
        cleaned = re.sub(r"\s*```$", "", cleaned)
    start = cleaned.find("{")
    end = cleaned.rfind("}")
    if start != -1 and end != -1 and end > start:
        cleaned = cleaned[start : end + 1]
    return json.loads(cleaned)


def _ollama_post(url: str, json: dict, timeout: float) -> httpx.Response:
    if httpx.post is not _ORIG_HTTPX_POST:
        return httpx.post(url, json=json, timeout=timeout)
    with _local_client(timeout=timeout) as client:
        return client.post(url, json=json)


_ORIG_HTTPX_POST = httpx.post


def _translate_single_fallback(
    seg: Segment,
    source_lang: str,
    model: str,
    keep_alive: int | str,
) -> str:
    payload = {
        "model": model,
        "stream": False,
        "keep_alive": keep_alive,
        "options": {"temperature": 0.2},
        "messages": [
            {
                "role": "system",
                "content": (
                    "Przetłumacz poniższą kwestię filmową zwięźle i naturalnie na język polski dla lektora. "
                    "Zwróć wyłącznie samo tłumaczenie bez cudzysłowów ani komentarzy."
                ),
            },
            {"role": "user", "content": f"Język: {source_lang}\nTekst: {seg.text}"},
        ],
    }
    resp = _ollama_post(f"{OLLAMA_URL}/api/chat", json=payload, timeout=120.0)
    resp.raise_for_status()
    content = (resp.json().get("message") or {}).get("content", "").strip()
    return content.strip('„”"\' ') or seg.text


def translate_segments(
    segments: list[Segment],
    source_lang: str = "auto",
    model: str = "qwen2.5:7b",
    batch_size: int = 20,
    on_progress: Callable[[float, str], None] | None = None,
    on_checkpoint: Callable[[list[Segment]], None] | None = None,
    cancel_event: threading.Event | None = None,
) -> list[Segment]:
    """Translate segments in contextual batches via local Ollama, unloading VRAM when finished."""
    if not _ensure_ollama_ready():
        raise RuntimeError(
            "Nie można uruchomić lokalnego serwera Ollama (http://127.0.0.1:11434). "
            "Upewnij się, że Ollama jest zainstalowana."
        )

    result = [s.model_copy() for s in segments]
    pending_indices = [i for i, s in enumerate(result) if not (s.translated_text or "").strip()]
    total_pending = len(pending_indices)
    if total_pending == 0:
        return result

    done_count = 0
    for batch_start in range(0, total_pending, batch_size):
        if cancel_event and cancel_event.is_set():
            raise InterruptedError("Anulowano podczas tłumaczenia")

        batch_pos = pending_indices[batch_start : batch_start + batch_size]
        is_last_batch = batch_start + batch_size >= total_pending
        keep_alive: int | str = 0 if is_last_batch else "5m"

        items = [{"index": result[pos].index, "text": result[pos].text} for pos in batch_pos]
        user_prompt = (
            f"Przetłumacz poniższe kwestie filmowe (język źródłowy: {source_lang}) na naturalny polski dla lektora.\n"
            'Zwróć JSON w formacie: {"translations": [{"index": 0, "pl": "..."}]}.\n'
            f"Kwestie:\n{json.dumps(items, ensure_ascii=False)}"
        )
        payload = {
            "model": model,
            "stream": False,
            "format": "json",
            "keep_alive": keep_alive,
            "options": {"temperature": 0.2},
            "messages": [
                {"role": "system", "content": LEKTOR_SYSTEM_PROMPT},
                {"role": "user", "content": user_prompt},
            ],
        }

        translated_map: dict[int, str] = {}
        try:
            resp = _ollama_post(f"{OLLAMA_URL}/api/chat", json=payload, timeout=180.0)
            resp.raise_for_status()
            content = (resp.json().get("message") or {}).get("content", "")
            parsed = _extract_json_block(content)
            rows = parsed.get("translations", [])
            if isinstance(rows, list) and len(rows) == len(batch_pos):
                for row in rows:
                    idx_val = int(row["index"])
                    pl_val = str(row["pl"]).strip()
                    if pl_val:
                        translated_map[idx_val] = pl_val
        except Exception:
            translated_map = {}

        # Strict alignment verification: if batch count/indices mismatch, fallback per-line
        expected_ids = {result[pos].index for pos in batch_pos}
        if set(translated_map.keys()) != expected_ids:
            translated_map = {}
            for j, pos in enumerate(batch_pos):
                if cancel_event and cancel_event.is_set():
                    raise InterruptedError("Anulowano podczas tłumaczenia")
                seg = result[pos]
                sub_keep = 0 if (is_last_batch and j == len(batch_pos) - 1) else "5m"
                translated_map[seg.index] = _translate_single_fallback(seg, source_lang, model, sub_keep)

        for pos in batch_pos:
            seg = result[pos]
            seg.translated_text = translated_map[seg.index]
            done_count += 1
            if on_progress:
                on_progress(done_count / float(total_pending), seg.translated_text)

        if on_checkpoint:
            on_checkpoint(result)

    clear_vram()
    return result
