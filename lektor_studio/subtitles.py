"""Subtitle parser (.srt, .vtt, .ass/.ssa) for Lektor Studio ready-subtitle voiceover mode."""

from __future__ import annotations

import re
from pathlib import Path

from lektor_studio.schemas import Segment

_SRT_TIME_RE = re.compile(
    r"(\d{1,2}):(\d{2}):(\d{2})[,.](\d{1,3})\s*-->\s*(\d{1,2}):(\d{2}):(\d{2})[,.](\d{1,3})"
)
_VTT_SHORT_RE = re.compile(
    r"(\d{2}):(\d{2})\.(\d{1,3})\s*-->\s*(\d{2}):(\d{2})\.(\d{1,3})"
)
_ASS_LINE_RE = re.compile(
    r"^Dialogue:\s*\d+,(\d+):(\d{2}):(\d{2})\.(\d{1,3}),(\d+):(\d{2}):(\d{2})\.(\d{1,3}),[^,]*,[^,]*,\d+,\d+,\d+,[^,]*,(.*)$"
)
_HTML_TAG_RE = re.compile(r"<[^>]+>")
_ASS_TAG_RE = re.compile(r"\{[^}]*\}")


def _read_text_auto(path: Path) -> str:
    raw = path.read_bytes()
    for enc in ("utf-8-sig", "utf-8", "cp1250", "iso-8859-2", "latin-1"):
        try:
            return raw.decode(enc)
        except UnicodeDecodeError:
            continue
    return raw.decode("utf-8", errors="replace")


def _hms_to_sec(h: str, m: str, s: str, ms: str, is_centis: bool = False) -> float:
    frac = int(ms.ljust(2, "0")[:2]) / 100.0 if is_centis else int(ms.ljust(3, "0")[:3]) / 1000.0
    return int(h) * 3600 + int(m) * 60 + int(s) + frac


def _clean_text(text: str) -> str:
    t = text.replace("\\N", " ").replace("\\n", " ").replace("\\h", " ")
    t = _ASS_TAG_RE.sub("", t)
    t = _HTML_TAG_RE.sub("", t)
    lines = [ln.strip() for ln in t.splitlines() if ln.strip()]
    # Remove leading dialog dashes for smoother Polish lektor reading
    joined = " ".join(ln.lstrip("-–— ").strip() for ln in lines)
    joined = re.sub(r"\s+", " ", joined).strip()
    return joined


def parse_subtitle_file(path: Path, already_polish: bool = True) -> list[Segment]:
    """Parse .srt, .vtt, or .ass/.ssa subtitles into Lektor Studio Segment objects."""
    if not path.is_file():
        raise FileNotFoundError(f"Plik napisów nie istnieje: {path}")

    content = _read_text_auto(path).replace("\r\n", "\n").replace("\r", "\n")
    ext = path.suffix.lower()
    raw_items: list[tuple[float, float, str]] = []

    if ext in (".ass", ".ssa"):
        for line in content.splitlines():
            m = _ASS_LINE_RE.match(line.strip())
            if not m:
                continue
            start = _hms_to_sec(m.group(1), m.group(2), m.group(3), m.group(4), is_centis=True)
            end = _hms_to_sec(m.group(5), m.group(6), m.group(7), m.group(8), is_centis=True)
            txt = _clean_text(m.group(9))
            if txt and end > start:
                raw_items.append((start, end, txt))
    else:
        # SRT / WebVTT blocks separated by blank lines
        blocks = re.split(r"\n\s*\n", content)
        for blk in blocks:
            lines = [ln.strip() for ln in blk.splitlines() if ln.strip()]
            if not lines:
                continue
            time_idx = -1
            start = end = 0.0
            for idx, ln in enumerate(lines[:3]):
                m = _SRT_TIME_RE.search(ln)
                if m:
                    start = _hms_to_sec(m.group(1), m.group(2), m.group(3), m.group(4))
                    end = _hms_to_sec(m.group(5), m.group(6), m.group(7), m.group(8))
                    time_idx = idx
                    break
                m2 = _VTT_SHORT_RE.search(ln)
                if m2:
                    start = _hms_to_sec("0", m2.group(1), m2.group(2), m2.group(3))
                    end = _hms_to_sec("0", m2.group(4), m2.group(5), m2.group(6))
                    time_idx = idx
                    break
            if time_idx < 0 or end <= start:
                continue
            txt = _clean_text("\n".join(lines[time_idx + 1:]))
            if txt:
                raw_items.append((start, end, txt))

    if not raw_items:
        raise ValueError("Nie znaleziono żadnych dialogów w pliku napisów (.srt / .vtt / .ass).")

    raw_items.sort(key=lambda x: x[0])
    segments: list[Segment] = []
    for i, (start, end, txt) in enumerate(raw_items):
        segments.append(
            Segment(
                index=i,
                start=round(start, 3),
                end=round(end, 3),
                text=txt,
                translated_text=txt if already_polish else None,
            )
        )
    return segments
