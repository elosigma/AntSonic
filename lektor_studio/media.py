from __future__ import annotations

import json
import subprocess
import tempfile
import wave
from pathlib import Path
from typing import Literal

from lektor_studio.scheduler import ScheduledCue
from lektor_studio.schemas import AudioStreamInfo, MediaInfo

LEKTOR_SAMPLE_RATE = 24000
LEKTOR_CHANNELS = 1
LEKTOR_SAMPLE_WIDTH = 2  # 16-bit PCM


def _run(cmd: list[str], timeout: float | None = None) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        cmd,
        check=True,
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        timeout=timeout,
    )


def get_wav_duration(wav_path: Path) -> float:
    with wave.open(str(wav_path), "rb") as wf:
        frames = wf.getnframes()
        rate = wf.getframerate()
        return frames / float(rate) if rate else 0.0


def probe_media(video_path: Path) -> MediaInfo:
    proc = _run(
        [
            "ffprobe",
            "-v",
            "error",
            "-show_format",
            "-show_streams",
            "-of",
            "json",
            str(video_path),
        ],
        timeout=30.0,
    )
    data = json.loads(proc.stdout)
    streams = data.get("streams", [])
    fmt = data.get("format", {})

    duration = float(fmt.get("duration") or 0.0)
    video_codec = "unknown"
    audio_streams: list[AudioStreamInfo] = []
    has_subtitles = False
    audio_idx = 0

    for st in streams:
        codec_type = st.get("codec_type")
        if codec_type == "video" and video_codec == "unknown":
            video_codec = st.get("codec_name", "unknown")
        elif codec_type == "audio":
            tags = st.get("tags") or {}
            audio_streams.append(
                AudioStreamInfo(
                    index=audio_idx,
                    codec=st.get("codec_name", "unknown"),
                    channels=int(st.get("channels") or 2),
                    language=tags.get("language", "und"),
                    title=tags.get("title", ""),
                )
            )
            audio_idx += 1
        elif codec_type == "subtitle":
            has_subtitles = True

    return MediaInfo(
        path=str(video_path),
        duration=duration,
        video_codec=video_codec,
        audio_streams=audio_streams,
        has_subtitles=has_subtitles,
    )


def extract_audio_16k(video_path: Path, audio_stream_index: int, out_wav: Path) -> Path:
    out_wav.parent.mkdir(parents=True, exist_ok=True)
    _run(
        [
            "ffmpeg",
            "-y",
            "-i",
            str(video_path),
            "-map",
            f"0:a:{audio_stream_index}",
            "-ac",
            "1",
            "-ar",
            "16000",
            "-c:a",
            "pcm_s16le",
            str(out_wav),
        ]
    )
    return out_wav


def _trim_pcm_silence(pcm: bytes, threshold: int = 350, pad_frames: int = 480) -> bytes:
    """Trim leading/trailing near-silence from 24kHz mono 16-bit PCM so cues start tightly."""
    if len(pcm) < 4:
        return pcm
    try:
        import numpy as np

        arr = np.frombuffer(pcm, dtype=np.int16)
        active = np.flatnonzero(np.abs(arr) > threshold)
        if active.size == 0:
            return pcm
        start = max(0, int(active[0]) - pad_frames)
        end = min(arr.size, int(active[-1]) + pad_frames)
        return arr[start:end].tobytes()
    except Exception:
        return pcm


def _read_normalized_pcm(wav_path: Path, atempo: float) -> bytes:
    """Read cue WAV as 24kHz mono 16-bit PCM, trimmed of dead silence and speed-adjusted if needed."""
    needs_ffmpeg = atempo > 1.01
    if not needs_ffmpeg:
        try:
            with wave.open(str(wav_path), "rb") as wf:
                if (
                    wf.getframerate() == LEKTOR_SAMPLE_RATE
                    and wf.getnchannels() == LEKTOR_CHANNELS
                    and wf.getsampwidth() == LEKTOR_SAMPLE_WIDTH
                ):
                    return _trim_pcm_silence(wf.readframes(wf.getnframes()))
        except Exception:
            pass

    with tempfile.NamedTemporaryFile(suffix=".wav", delete=False) as tmp:
        tmp_path = Path(tmp.name)
    try:
        cmd = ["ffmpeg", "-y", "-i", str(wav_path)]
        if atempo > 1.01:
            cmd += ["-af", f"atempo={atempo:.4f}"]
        cmd += [
            "-ac",
            str(LEKTOR_CHANNELS),
            "-ar",
            str(LEKTOR_SAMPLE_RATE),
            "-c:a",
            "pcm_s16le",
            str(tmp_path),
        ]
        _run(cmd)
        with wave.open(str(tmp_path), "rb") as wf:
            return _trim_pcm_silence(wf.readframes(wf.getnframes()))
    finally:
        tmp_path.unlink(missing_ok=True)


def build_lektor_track(
    cues: list[ScheduledCue],
    total_duration: float,
    out_wav: Path,
) -> Path:
    """Stream-assemble a full-length 24kHz mono WAV track from scheduled cues.

    Uses O(1) memory regardless of movie length (handles 3+ hour films cleanly).
    """
    out_wav.parent.mkdir(parents=True, exist_ok=True)
    bytes_per_frame = LEKTOR_CHANNELS * LEKTOR_SAMPLE_WIDTH
    silence_chunk = b"\x00" * (LEKTOR_SAMPLE_RATE * bytes_per_frame)

    def write_silence(wf: wave.Wave_write, num_frames: int) -> None:
        remaining = num_frames
        while remaining > 0:
            take = min(remaining, LEKTOR_SAMPLE_RATE)
            wf.writeframesraw(silence_chunk[: take * bytes_per_frame])
            remaining -= take

    written_frames = 0
    with wave.open(str(out_wav), "wb") as wf:
        wf.setnchannels(LEKTOR_CHANNELS)
        wf.setsampwidth(LEKTOR_SAMPLE_WIDTH)
        wf.setframerate(LEKTOR_SAMPLE_RATE)

        for cue in cues:
            target_frame = max(written_frames, int(round(cue.start * LEKTOR_SAMPLE_RATE)))
            gap_frames = target_frame - written_frames
            if gap_frames > 0:
                write_silence(wf, gap_frames)
                written_frames += gap_frames

            pcm = _read_normalized_pcm(cue.wav_path, cue.atempo)
            wf.writeframesraw(pcm)
            written_frames += len(pcm) // bytes_per_frame

        total_frames = int(round(total_duration * LEKTOR_SAMPLE_RATE))
        if total_frames > written_frames:
            write_silence(wf, total_frames - written_frames)

    return out_wav


def mix_final_video(
    video_path: Path,
    lektor_wav: Path,
    audio_stream_index: int,
    out_path: Path,
    ducking_db: float = -7.0,
    lektor_volume_db: float = 0.0,
    output_format: Literal["mkv", "mp4"] = "mkv",
    keep_original_track: bool = True,
) -> Path:
    """Mix Polish lektor with smooth, cinema-style sidechain ducking over original movie audio.

    Boosts quiet 5.1/Atmos downmixes so actors remain clearly audible underneath
    the narrator, while copying the video stream losslessly (-c:v copy).
    """
    out_path.parent.mkdir(parents=True, exist_ok=True)
    # Gentle cinema ducking ratio: -7 dB -> ratio ~2.8 (actors stay audible, never muted)
    abs_duck = max(1.0, abs(ducking_db))
    ratio = min(8.0, max(1.5, abs_duck / 2.5))
    # Trim XTTS loudness slightly (-2.5 dB) and lift cinema downmix (+5 dB with soft limiter)
    lektor_gain_db = lektor_volume_db - 2.5

    filter_complex = (
        f"[0:a:{audio_stream_index}]aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo,"
        f"volume=5dB,alimiter=limit=0.92:attack=5:release=50[orig];"
        f"[1:a]aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo,"
        f"volume={lektor_gain_db:.1f}dB,asplit=2[sc][lek];"
        f"[orig][sc]sidechaincompress=threshold=0.05:ratio={ratio:.2f}:attack=60:release=320:knee=4:makeup=1[ducked];"
        f"[ducked][lek]amix=inputs=2:duration=first:dropout_transition=0:normalize=0,alimiter=limit=0.95[mixed]"
    )

    cmd = [
        "ffmpeg",
        "-y",
        "-i",
        str(video_path),
        "-i",
        str(lektor_wav),
        "-filter_complex",
        filter_complex,
        "-map",
        "0:v:0",
        "-map",
        "[mixed]",
    ]

    if output_format == "mkv" and keep_original_track:
        cmd += ["-map", f"0:a:{audio_stream_index}"]
    if output_format == "mkv":
        cmd += ["-map", "0:s?"]

    cmd += [
        "-c:v",
        "copy",
        "-c:a:0",
        "aac",
        "-b:a:0",
        "256k",
        "-metadata:s:a:0",
        "language=pol",
        "-metadata:s:a:0",
        "title=Polski Lektor (Lektor Studio)",
    ]

    if output_format == "mkv" and keep_original_track:
        cmd += ["-c:a:1", "copy"]
    if output_format == "mkv":
        # Keep subtitles available in MKV, but mark none as forced/default so foreign subs don't pop up
        cmd += ["-c:s", "copy", "-disposition:s", "0"]
    else:
        cmd += ["-movflags", "+faststart"]

    cmd.append(str(out_path))
    _run(cmd)
    return out_path
