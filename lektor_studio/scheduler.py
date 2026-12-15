from __future__ import annotations

import wave
from dataclasses import dataclass
from pathlib import Path

from lektor_studio.schemas import Segment


@dataclass
class ScheduledCue:
    index: int
    wav_path: Path
    start: float
    duration: float
    atempo: float = 1.0


def snap_segments_to_speech_onset(
    segments: list[Segment],
    audio_16k_wav: Path,
    lektor_delay_s: float = 0.18,
) -> list[Segment]:
    """Align each segment's start to the exact speech-band energy rise in the movie audio.

    Eliminates Whisper's early-start silence offset and adds a subtle Polish cinema
    lektor delay (default +0.18s) so the actor's voice is heard first, then the lektor.
    """
    if not segments or not audio_16k_wav.exists():
        return segments

    try:
        import numpy as np
        from scipy.signal import butter, sosfilt
    except Exception:
        return segments

    with wave.open(str(audio_16k_wav), "rb") as wf:
        sr = wf.getframerate()
        n_frames = wf.getnframes()
        raw = wf.readframes(n_frames)
    if not raw or sr <= 0:
        return segments

    samples = np.frombuffer(raw, dtype=np.int16).astype(np.float32) / 32768.0
    # Speech-band bandpass (300–3400 Hz) ignores bass music/rumbles
    sos = butter(4, [300.0, min(3400.0, sr * 0.45)], btype="bandpass", fs=sr, output="sos")
    speech_band = sosfilt(sos, samples)

    hop = max(1, sr // 100)  # 10 ms frames
    n_hops = len(speech_band) // hop
    if n_hops == 0:
        return segments
    frames = speech_band[: n_hops * hop].reshape(n_hops, hop)
    rms = np.sqrt(np.mean(frames * frames, axis=1) + 1e-12)

    snapped: list[Segment] = []
    for seg in segments:
        copy = seg.model_copy()
        i0 = max(0, int(seg.start * 100))
        i1 = min(n_hops, max(i0 + 1, int(seg.end * 100)))
        window = rms[i0:i1]
        if window.size >= 5:
            peak = float(np.percentile(window, 95))
            floor = float(np.percentile(window, 15))
            thresh = floor + (peak - floor) * 0.25
            above = np.flatnonzero(window >= thresh)
            if above.size > 0:
                onset_s = (i0 + int(above[0])) / 100.0
                # Apply subtle Polish lektor lead-in (+0.18s), never past seg.end - 0.15s
                target = min(max(seg.start, onset_s + lektor_delay_s), max(seg.start, seg.end - 0.15))
                copy.start = round(target, 3)
        snapped.append(copy)
    return snapped


def schedule_cues(
    segments: list[Segment],
    wav_durations: dict[int, float],
    wav_paths: dict[int, Path],
    max_atempo: float = 1.20,
    max_drift: float = 0.6,
    min_gap: float = 0.06,
    lektor_lead_in_s: float = 0.0,
) -> list[ScheduledCue]:
    """Schedule Polish lektor cues without overlap or truncation.

    If a cue exceeds its natural window before the next segment, apply gentle
    speedup up to ``max_atempo``. If it still extends past the next segment's
    original start, shift the next segment later (up to ``max_drift``) and
    naturally recover at the next pause.
    """
    ordered = [s for s in segments if s.index in wav_paths and wav_durations.get(s.index, 0.0) > 0.0]
    cues: list[ScheduledCue] = []
    cursor_end = 0.0

    for idx, seg in enumerate(ordered):
        raw_dur = wav_durations[seg.index]
        desired_start = seg.start + lektor_lead_in_s
        start = max(desired_start, cursor_end)
        # Clamp drift if a previous cue pushed us far; if we still would overlap,
        # keep cursor_end so voices never talk over each other.
        if start > desired_start + max_drift:
            start = max(cursor_end, desired_start + max_drift)

        target_end = max(start + 0.25, seg.end + lektor_lead_in_s + 1.0)
        if idx + 1 < len(ordered):
            next_orig_start = ordered[idx + 1].start + lektor_lead_in_s
            max_end = min(next_orig_start - min_gap, target_end)
            available = max(0.25, max_end - start)
        else:
            available = max(0.25, target_end - start)

        if raw_dur <= available:
            atempo = 1.0
        else:
            needed = raw_dur / available
            atempo = min(max_atempo, max(1.0, needed))

        effective_dur = raw_dur / atempo
        cues.append(
            ScheduledCue(
                index=seg.index,
                wav_path=wav_paths[seg.index],
                start=round(start, 4),
                duration=raw_dur,
                atempo=round(atempo, 4),
            )
        )
        cursor_end = start + effective_dur + min_gap

    return cues
