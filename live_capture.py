#!/usr/bin/env python3
"""
MyAtmos Live Windows / VLC / Games Audio Capture (WASAPI Loopback)
Captures live audio from any Windows playback device (e.g. where VLC, Chrome, or a game plays)
and routes it in real time to:
  - Optical S/PDIF 5.1 (Dolby Digital AC-3 640 kbps IEC 61937 via DolbyDigital51Encoder)
  - Overhead 2.0 Stereo Amp (TopL + TopR with calibrated delay & gain)
"""

import atexit
import math
import queue
import threading
import time
from typing import Optional

import numpy as np
import pyaudiowpatch as pyaudio
import sounddevice as sd

from kompresor_dolby_digital_51 import (
    AC3_FRAME_SAMPLES,
    TARGET_FS,
    DolbyDigital51Encoder,
)

# PortAudio (C library inside _portaudiowpatch.pyd) is NOT thread-safe for concurrent
# Pa_Initialize() / Pa_Terminate() calls from multiple HTTP threads -> causes 0xc0000005 / 0xc0000374!
# Keep ONE lazy singleton PyAudio instance protected by a lock for the lifetime of the process.
_PA_LOCK = threading.RLock()
_PA_SINGLETON: Optional[pyaudio.PyAudio] = None


def _get_pa() -> pyaudio.PyAudio:
    global _PA_SINGLETON
    with _PA_LOCK:
        if _PA_SINGLETON is None:
            _PA_SINGLETON = pyaudio.PyAudio()
        return _PA_SINGLETON


def _shutdown_pa():
    global _PA_SINGLETON
    with _PA_LOCK:
        if _PA_SINGLETON is not None:
            try:
                _PA_SINGLETON.terminate()
            except Exception:
                pass
            _PA_SINGLETON = None


atexit.register(_shutdown_pa)


def list_loopback_devices() -> list[dict]:
    """Return all Windows WASAPI loopback devices (capturable playback endpoints)."""
    items = []
    with _PA_LOCK:
        p = _get_pa()
        for d in p.get_loopback_device_info_generator():
            items.append({
                "index": int(d["index"]),
                "name": str(d["name"]),
                "channels": int(d["maxInputChannels"]),
                "sampleRate": int(d["defaultSampleRate"]),
            })
    return items


def get_default_loopback_index() -> Optional[int]:
    """Return the WASAPI loopback index corresponding to the default Windows speakers."""
    with _PA_LOCK:
        p = _get_pa()
        try:
            wasapi_info = p.get_host_api_info_by_type(pyaudio.paWASAPI)
            default_out = p.get_device_info_by_index(wasapi_info["defaultOutputDevice"])
            if not default_out.get("isLoopbackDevice"):
                for lb in p.get_loopback_device_info_generator():
                    if default_out["name"] in lb["name"]:
                        return int(lb["index"])
        except Exception:
            pass
        for lb in p.get_loopback_device_info_generator():
            return int(lb["index"])
    return None


class Binaural712Renderer:
    """
    Real-time pure-NumPy 7.1.2 Virtual Surround & 8D Audio 360° Headphone Renderer (48 kHz).
    Supports 2ch (Stereo), 6ch (5.1), and 8ch (7.1 WAVEFORMATEXTENSIBLE) WASAPI Loopback input!
    Applies:
      - Woodworth interaural time difference (ITD) fractional-sample delays
      - Contralateral head-shadow frequency-dependent ILD (near-ear bright, far-ear warm shadow)
      - Rear pinna shadow (~4.0 kHz lowpass for behind-the-head ±142° speakers)
      - Crisp studio early room reflections (externalization without muddying channel punch!)
    """

    def __init__(self, sample_rate: int = TARGET_FS):
        self.sr = int(sample_rate)
        self._orbit_angle = 0.0
        self._max_delay = 64  # ~1.33 ms max ITD buffer
        # Per-channel delay history for click-free ITD across blocks
        self._hist = {
            k: np.zeros(self._max_delay, dtype=np.float32)
            for k in ("FL", "FR", "SL", "SR", "RL", "RR", "O8L", "O8R")
        }
        # 1-pole filter states
        self._lp_state = {k: 0.0 for k in ("FL", "FR", "SL", "SR", "RL", "RR", "REAR_L", "REAR_R", "SUB", "O8_SHADE")}
        # Early studio reflection ring buffer (35 ms stereo)
        self._refl_len = int(self.sr * 0.040)
        self._refl_ring = np.zeros((self._refl_len, 2), dtype=np.float32)
        self._refl_lp = np.zeros(2, dtype=np.float32)
        # Rear 11 ms decorrelation ring buffer for 5.1 -> 7.1.2 split
        self._rear_split_len = int(self.sr * 0.011)
        self._rear_split_ring = np.zeros((self._rear_split_len, 2), dtype=np.float32)

    @staticmethod
    def _one_pole_lp(x: np.ndarray, alpha: float, z0: float) -> tuple[np.ndarray, float]:
        """Fast vectorized-friendly 1-pole lowpass via exponential IIR approximation or chunked scan."""
        n = len(x)
        if n == 0:
            return x, z0
        # Exact IIR recurrence is super fast with small block or scipy; use exact fast Python/NumPy
        # For low CPU on 1536-sample blocks, FFT/FIR-equivalent or simple moving average works at C speed!
        win = max(2, min(96, int(round(1.0 / max(0.01, alpha)))))
        padded = np.empty(n + win - 1, dtype=np.float32)
        padded[: win - 1] = z0
        padded[win - 1 :] = x
        csum = np.empty(len(padded) + 1, dtype=np.float64)
        csum[0] = 0.0
        np.cumsum(padded, out=csum[1:])
        out = ((csum[win:] - csum[:-win]) / win).astype(np.float32)
        return out, float(out[-1])

    def _delay_frac(self, key: str, sig: np.ndarray, delay_samples: float) -> np.ndarray:
        """Click-free fractional-sample delay using persistent history."""
        n = len(sig)
        d = max(0.0, min(float(self._max_delay - 2), float(delay_samples)))
        hist = self._hist[key]
        ext = np.concatenate((hist, sig))
        self._hist[key] = ext[-self._max_delay :].copy()
        if d <= 0.01:
            return sig
        d0 = int(d)
        frac = d - d0
        start = self._max_delay - d0
        a = ext[start : start + n]
        b = ext[start - 1 : start - 1 + n]
        return (a * (1.0 - frac) + b * frac).astype(np.float32)

    def _spatialize_channel(
        self,
        key: str,
        sig: np.ndarray,
        az_deg: float,
        is_rear: bool = False,
        gain: float = 1.0,
    ) -> tuple[np.ndarray, np.ndarray]:
        """Place mono channel at azimuth (-180..+180 deg, + = right) with ITD + head-shadow ILD."""
        s = sig * gain
        if is_rear:
            # Rear pinna shadow (~4.0 kHz warm rolloff)
            s, self._lp_state[f"REAR_{'L' if az_deg < 0 else 'R'}"] = self._one_pole_lp(
                s, 0.22, self._lp_state[f"REAR_{'L' if az_deg < 0 else 'R'}"]
            )
        az_rad = math.radians(az_deg)
        sin_az = math.sin(az_rad)
        abs_sin = abs(sin_az)
        # Woodworth ITD (0.64 ms max -> ~30.7 samples at 48 kHz)
        itd_sec = 0.00064 * (0.5 * abs_sin + 0.5 * abs(math.asin(max(-1.0, min(1.0, sin_az)))) / (math.pi / 2.0))
        itd_samp = itd_sec * self.sr

        # Contralateral head-shadow filter (warm lowpass on far ear)
        far_delayed = self._delay_frac(key, s, itd_samp)
        far_shadow, self._lp_state[key] = self._one_pole_lp(far_delayed, 0.16, self._lp_state[key])
        far_mix = far_delayed * (1.0 - 0.55 * abs_sin) + far_shadow * (0.55 * abs_sin)

        near_gain = 1.0 + 0.22 * abs_sin
        far_gain = 1.0 - 0.52 * abs_sin

        if sin_az >= 0:
            return (far_mix * far_gain).astype(np.float32), (s * near_gain).astype(np.float32)
        return (s * near_gain).astype(np.float32), (far_mix * far_gain).astype(np.float32)

    def _add_early_reflections(self, stereo: np.ndarray, wet: float) -> np.ndarray:
        """Crisp binaural studio early reflections (12ms & 23ms) for 2-3m externalization."""
        n = len(stereo)
        if n == 0 or wet <= 0.001:
            return stereo
        comb = np.vstack((self._refl_ring, stereo))
        self._refl_ring = comb[-self._refl_len :].copy()

        d1 = int(self.sr * 0.012)
        d2 = int(self.sr * 0.023)
        d3 = int(self.sr * 0.034)
        base = self._refl_len
        r1 = comb[base - d1 : base - d1 + n]
        r2 = comb[base - d2 : base - d2 + n]
        r3 = comb[base - d3 : base - d3 + n]

        # Cross-wall decorrelated reflections
        refl_l = 0.45 * r1[:, 0] + 0.35 * r2[:, 1] - 0.25 * r3[:, 0]
        refl_r = 0.45 * r1[:, 1] + 0.35 * r2[:, 0] - 0.25 * r3[:, 1]
        refl_l, self._refl_lp[0] = self._one_pole_lp(refl_l, 0.22, float(self._refl_lp[0]))
        refl_r, self._refl_lp[1] = self._one_pole_lp(refl_r, 0.22, float(self._refl_lp[1]))
        out = stereo.copy()
        out[:, 0] += refl_l * wet
        out[:, 1] += refl_r * wet
        return out

    def process(self, pcm: np.ndarray, mode: str = "headphones_71") -> np.ndarray:
        """Process (N x C) 48 kHz float32 audio into (N x 2) binaural float32 stereo."""
        n, ch = pcm.shape
        if n == 0:
            return np.zeros((0, 2), dtype=np.float32)

        if mode == "headphones_8d":
            # True 8D Audio 360°: centered <120Hz sub-bass + smoothly orbiting full-band stereo + lush hall!
            if ch >= 6:
                L = 0.72 * pcm[:, 0] + 0.45 * pcm[:, 2] + 0.45 * pcm[:, 4]
                R = 0.72 * pcm[:, 1] + 0.45 * pcm[:, 2] + 0.45 * pcm[:, 5]
                if ch >= 8:
                    L += 0.35 * pcm[:, 6]
                    R += 0.35 * pcm[:, 7]
                sub_in = 0.5 * (L + R) + 0.75 * pcm[:, 3]
            else:
                L = pcm[:, 0]
                R = pcm[:, 1] if ch >= 2 else pcm[:, 0]
                sub_in = 0.5 * (L + R)

            sub, self._lp_state["SUB"] = self._one_pole_lp(sub_in, 0.016, self._lp_state["SUB"])
            hi_l = L - sub * 0.85
            hi_r = R - sub * 0.85

            # Advance smooth 12-second 360° orbit
            self._orbit_angle = (self._orbit_angle + (2.0 * math.pi * n / (self.sr * 12.0))) % (2.0 * math.pi)
            az_deg = math.degrees(self._orbit_angle)
            if az_deg > 180.0:
                az_deg -= 360.0
            is_behind = abs(az_deg) > 95.0

            o_ll, o_lr = self._spatialize_channel("O8L", hi_l, max(-175.0, min(175.0, az_deg - 22.0)), is_rear=is_behind, gain=0.66)
            o_rl, o_rr = self._spatialize_channel("O8R", hi_r, max(-175.0, min(175.0, az_deg + 22.0)), is_rear=is_behind, gain=0.66)
            out = np.column_stack([o_ll + o_rl + sub * 0.78, o_lr + o_rr + sub * 0.78]).astype(np.float32)
            out = self._add_early_reflections(out, wet=0.40)
            return (np.tanh(out * 0.90) / 0.90).astype(np.float32)

        # ---- TRUE 7.1.2 VIRTUAL SURROUND (FL ±42°, C 0°, SL/SR ±90°, RL/RR ±142°, LFE) ----
        if ch >= 8:
            # Native Windows 7.1 layout: FL, FR, C, LFE, BL(RL), BR(RR), SL, SR
            fl, fr, c_ch, lfe = pcm[:, 0], pcm[:, 1], pcm[:, 2], pcm[:, 3]
            rl, rr, sl, sr = pcm[:, 4], pcm[:, 5], pcm[:, 6], pcm[:, 7]
        elif ch >= 6:
            # Native Windows 5.1 layout (e.g. Netflix Edge PlayReady 5.1!): FL, FR, C, LFE, SL, SR
            fl, fr, c_ch, lfe = pcm[:, 0], pcm[:, 1], pcm[:, 2], pcm[:, 3]
            sl_in, sr_in = pcm[:, 4], pcm[:, 5]
            sl = sl_in * 0.80
            sr = sr_in * 0.80
            # Split 11ms delayed Rear RL/RR (±142°) for full 7.1 wrap-around!
            comb_r = np.vstack((self._rear_split_ring, np.column_stack([sl_in, sr_in]).astype(np.float32)))
            self._rear_split_ring = comb_r[-self._rear_split_len :].copy()
            rl = comb_r[:n, 0] * 0.72
            rr = comb_r[:n, 1] * 0.72
        else:
            # Clean Stereo (Spotify / YouTube on PC) -> 7.1.2 Virtual Surround (zero comb-filter!)
            L = pcm[:, 0]
            R = pcm[:, 1] if ch >= 2 else pcm[:, 0]
            mid = 0.5 * (L + R)
            side = 0.5 * (L - R)
            sub, self._lp_state["SUB"] = self._one_pole_lp(mid, 0.016, self._lp_state["SUB"])
            fl, fr = L * 0.76, R * 0.76
            c_ch = mid * 0.42
            lfe = sub * 0.60
            sl = side * 0.88
            sr = -side * 0.88
            comb_r = np.vstack((self._rear_split_ring, np.column_stack([side, -side]).astype(np.float32)))
            self._rear_split_ring = comb_r[-self._rear_split_len :].copy()
            rl = comb_r[:n, 0] * 0.74
            rr = comb_r[:n, 1] * 0.74

        out_l = c_ch * 0.66 + lfe * 0.72
        out_r = c_ch * 0.66 + lfe * 0.72

        for key, sig, az, rear, g in (
            ("FL", fl, -42.0, False, 0.82),
            ("FR", fr,  42.0, False, 0.82),
            ("SL", sl, -90.0, False, 0.88),
            ("SR", sr,  90.0, False, 0.88),
            ("RL", rl, -142.0, True, 0.84),
            ("RR", rr,  142.0, True, 0.84),
        ):
            cl, cr = self._spatialize_channel(key, sig, az, is_rear=rear, gain=g)
            out_l = out_l + cl
            out_r = out_r + cr

        stereo = np.column_stack([out_l, out_r]).astype(np.float32)
        stereo = self._add_early_reflections(stereo, wet=0.20)
        return (np.tanh(stereo * 0.88) / 0.88).astype(np.float32)


class LiveCapture512Engine:
    """
    Captures live audio from a Windows WASAPI Loopback device and streams it in real time
    to Optical Dolby Digital 5.1 + Overhead Stereo Amp 2.0 OR Live PC Headphones 7.1.2 / 8D HRTF!
    """

    def __init__(self, cinema_engine):
        self.cinema = cinema_engine
        self.running = False
        self.stop_event = threading.Event()
        self.worker_thread: Optional[threading.Thread] = None
        self.status_text = "Nieaktywne"
        self.source_name = ""
        self.peak_level = 0.0
        self.source_channels = 2
        self.upmix_mode = "all_channel"  # "all_channel" | "matrix"
        self.output_target = "cinema"    # "cinema" | "headphones_71" | "headphones_8d"
        self.headphone_device_id: Optional[int] = None
        self._binaural = Binaural712Renderer(TARGET_FS)
        self._lfe_state = 0.0
        self._hp_prev_in = np.zeros(2, dtype=np.float32)
        self._hp_prev_out = np.zeros(2, dtype=np.float32)
        self._delay_ring = np.zeros((0, 2), dtype=np.float32)

    def _lowpass_lfe(self, mono: np.ndarray) -> np.ndarray:
        """Fast vectorized ~120 Hz lowpass filter for LFE subwoofer extraction (Pentium-friendly)."""
        n = len(mono)
        if n == 0:
            return mono
        # Fast O(N) C-level moving-average lowpass (~120 Hz cutoff at 48 kHz = ~180 samples window)
        win = 180
        if not hasattr(self, "_lfe_tail") or len(self._lfe_tail) != win - 1:
            self._lfe_tail = np.zeros(win - 1, dtype=np.float32)
        padded = np.concatenate((self._lfe_tail, mono.astype(np.float32, copy=False)))
        self._lfe_tail = padded[-(win - 1):].copy()
        csum = np.empty(len(padded) + 1, dtype=np.float64)
        csum[0] = 0.0
        np.cumsum(padded, out=csum[1:])
        return ((csum[win:] - csum[:-win]) / win).astype(np.float32)

    def _highpass_height(self, stereo: np.ndarray) -> np.ndarray:
        """Fast vectorized ~650 Hz highpass filter (original - moving average) for overhead extraction."""
        n = len(stereo)
        if n == 0:
            return stereo
        win = 32  # ~650 Hz cutoff at 48 kHz
        if not hasattr(self, "_hp_tail") or self._hp_tail.shape != (win - 1, 2):
            self._hp_tail = np.zeros((win - 1, 2), dtype=np.float32)
        padded = np.vstack((self._hp_tail, stereo.astype(np.float32, copy=False)))
        self._hp_tail = padded[-(win - 1):].copy()
        csum = np.zeros((len(padded) + 1, 2), dtype=np.float64)
        np.cumsum(padded, axis=0, out=csum[1:])
        low = ((csum[win:] - csum[:-win]) / win).astype(np.float32)
        return (stereo - low).astype(np.float32)

    def _upmix_to_512(self, pcm: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
        """
        Convert captured PCM (N x C) to:
          - pcm6 (N x 6): [FL, FR, C, LFE, SL, SR]
          - pcm2 (N x 2): [TopL, TopR] (simulated overhead ambience)
        """
        n, ch = pcm.shape
        pcm6 = np.zeros((n, 6), dtype=np.float32)
        if ch >= 6:
            # Real 5.1 / 7.1 capture from Windows / VLC / Game
            pcm6[:, 0:6] = pcm[:, 0:6]
            # Extract ambient height from front + surround spatial difference
            top_l = 0.45 * pcm[:, 0] + 0.45 * pcm[:, 4] - 0.18 * pcm[:, 1]
            top_r = 0.45 * pcm[:, 1] + 0.45 * pcm[:, 5] - 0.18 * pcm[:, 0]
            top_raw = np.column_stack([top_l, top_r]).astype(np.float32)
            pcm2 = self._highpass_height(top_raw) * 0.85
        else:
            # Stereo capture (e.g. YouTube / Spotify / MP3) -> All-Channel 5.1.2 or Matrix 5.1 + Height
            L = pcm[:, 0]
            R = pcm[:, 1] if ch >= 2 else pcm[:, 0]
            mono = 0.5 * (L + R)
            if self.upmix_mode == "all_channel":
                # Full All-Channel Stereo on all 8 speakers (FL, FR, C, LFE, SL, SR, TopL, TopR)
                pcm6[:, 0] = L * 0.90
                pcm6[:, 1] = R * 0.90
                pcm6[:, 2] = mono * 0.78
                pcm6[:, 3] = self._lowpass_lfe(mono) * 1.25
                pcm6[:, 4] = L * 0.88
                pcm6[:, 5] = R * 0.88
                pcm2 = np.column_stack([L * 0.82, R * 0.82]).astype(np.float32)
            else:
                diff = 0.5 * (L - R)
                pcm6[:, 0] = L * 0.85
                pcm6[:, 1] = R * 0.85
                pcm6[:, 2] = mono * 0.70
                pcm6[:, 3] = self._lowpass_lfe(mono) * 1.15
                pcm6[:, 4] = diff * 0.85
                pcm6[:, 5] = -diff * 0.85
                top_raw = np.column_stack([0.5 * L - 0.35 * R, 0.5 * R - 0.35 * L]).astype(np.float32)
                pcm2 = self._highpass_height(top_raw) * 0.75

        return np.clip(pcm6, -1.0, 1.0), np.clip(pcm2, -1.0, 1.0)

    def _apply_delay_and_gain(self, pcm2: np.ndarray) -> np.ndarray:
        delay_ms = max(0.0, float(self.cinema.config.get("heightDelayMs", 0.0)))
        gain_db = float(self.cinema.config.get("heightGainDb", 0.0))
        gain_lin = 10.0 ** (gain_db / 20.0)
        scaled = np.clip(pcm2 * gain_lin, -1.0, 1.0)

        delay_samples = int(delay_ms * TARGET_FS / 1000.0)
        if delay_samples <= 0:
            return scaled
        if len(self._delay_ring) != delay_samples:
            self._delay_ring = np.zeros((delay_samples, 2), dtype=np.float32)
        combined = np.vstack([self._delay_ring, scaled])
        out = combined[: len(scaled)]
        self._delay_ring = combined[len(scaled):]
        return out

    def start(
        self,
        loopback_device_index: int,
        upmix_mode: str = "all_channel",
        output_target: str = "cinema",
        headphone_device_id: Optional[int] = None,
    ):
        self.stop()
        self.upmix_mode = "matrix" if upmix_mode == "matrix" else "all_channel"
        self.output_target = output_target if output_target in ("cinema", "headphones_71", "headphones_8d") else "cinema"
        self.headphone_device_id = headphone_device_id
        self._binaural = Binaural712Renderer(TARGET_FS)

        # Only open Optical & Height hardware streams when targeting Kino 5.1.2
        if self.output_target == "cinema":
            self.cinema.stop_playback()
            self.cinema.ensure_streams_open()

        with _PA_LOCK:
            p = _get_pa()
            dev = p.get_device_info_by_index(int(loopback_device_index))

        self.source_name = str(dev["name"])
        self.source_channels = int(dev["maxInputChannels"])
        self.stop_event.clear()
        self.running = True
        if self.output_target == "cinema":
            mode_lbl = "Wszystkie kanały 5.1.2" if self.upmix_mode == "all_channel" else "Matrix 5.1.2"
            self.status_text = f"Na żywo [{mode_lbl}]: {self.source_name} ({self.source_channels}ch) -> Optical 5.1 + Góra"
        else:
            mode_lbl = "Słuchawki 8D 360°" if self.output_target == "headphones_8d" else "Słuchawki 7.1.2 HRTF"
            self.status_text = f"Na żywo [{mode_lbl}]: {self.source_name} ({self.source_channels}ch) -> Słuchawki PC"

        self.worker_thread = threading.Thread(
            target=self._capture_loop,
            args=(int(loopback_device_index), int(dev["maxInputChannels"]), int(dev["defaultSampleRate"])),
            daemon=True,
        )
        self.worker_thread.start()

    def stop(self):
        self.running = False
        self.stop_event.set()
        if self.worker_thread and self.worker_thread.is_alive():
            self.worker_thread.join(timeout=2.0)
        self.worker_thread = None
        self.peak_level = 0.0
        self.status_text = "Zatrzymano przechwytywanie na żywo"

    def _capture_loop(self, dev_idx: int, in_ch: int, in_sr: int):
        is_hp = self.output_target in ("headphones_71", "headphones_8d")
        # Low-latency 32 ms blocks (1536 samples) for Headphones, 128 ms (4 AC-3 frames) for Optical Cinema
        batch_samples_48k = AC3_FRAME_SAMPLES if is_hp else (AC3_FRAME_SAMPLES * 4)
        frames_per_read = max(512 if is_hp else 1024, int(batch_samples_48k * in_sr / TARGET_FS))

        stream = None
        hp_out = None
        buf = np.empty((0, in_ch), dtype=np.float32)

        try:
            if is_hp:
                hp_out = sd.OutputStream(
                    device=self.headphone_device_id,
                    samplerate=TARGET_FS,
                    channels=2,
                    dtype="float32",
                    blocksize=AC3_FRAME_SAMPLES,
                    latency="low",
                )
                hp_out.start()

            use_int16 = False
            with _PA_LOCK:
                pa = _get_pa()
                try:
                    stream = pa.open(
                        format=pyaudio.paFloat32,
                        channels=in_ch,
                        rate=in_sr,
                        input=True,
                        input_device_index=dev_idx,
                        frames_per_buffer=frames_per_read,
                    )
                except Exception:
                    use_int16 = True
                    stream = pa.open(
                        format=pyaudio.paInt16,
                        channels=in_ch,
                        rate=in_sr,
                        input=True,
                        input_device_index=dev_idx,
                        frames_per_buffer=frames_per_read,
                    )

            while not self.stop_event.is_set():
                try:
                    raw = stream.read(frames_per_read, exception_on_overflow=False)
                except Exception as e:
                    self.status_text = f"Błąd odczytu loopback: {e}"
                    break

                if use_int16:
                    chunk = (np.frombuffer(raw, dtype=np.int16).astype(np.float32) / 32768.0).reshape(-1, in_ch)
                else:
                    chunk = np.frombuffer(raw, dtype=np.float32).reshape(-1, in_ch)
                if in_sr != TARGET_FS:
                    # Linear resample to 48 kHz
                    n_out = int(round(len(chunk) * TARGET_FS / in_sr))
                    x_old = np.linspace(0, 1, len(chunk), endpoint=False)
                    x_new = np.linspace(0, 1, n_out, endpoint=False)
                    chunk = np.column_stack([np.interp(x_new, x_old, chunk[:, c]) for c in range(in_ch)]).astype(np.float32)

                buf = np.vstack([buf, chunk]) if len(buf) > 0 else chunk
                self.peak_level = float(np.max(np.abs(chunk))) if len(chunk) else 0.0

                while len(buf) >= batch_samples_48k and not self.stop_event.is_set():
                    block = buf[:batch_samples_48k]
                    buf = buf[batch_samples_48k:]

                    if is_hp and hp_out is not None:
                        binaural_stereo = self._binaural.process(block, mode=self.output_target)
                        hp_out.write(binaural_stereo)
                        continue

                    pcm6, pcm2 = self._upmix_to_512(block)
                    pcm2_out = self._apply_delay_and_gain(pcm2)

                    bursts = self.cinema.optical_encoder.encode_pcm6_to_bursts(pcm6)
                    if bursts is not None and not self.stop_event.is_set():
                        # Drop oldest if queue falls behind to keep live latency tight
                        if self.cinema.optical_encoder.burst_queue.qsize() > 16:
                            try:
                                self.cinema.optical_encoder.burst_queue.get_nowait()
                            except queue.Empty:
                                pass
                        self.cinema.optical_encoder.play_bursts(bursts, block_until_queued=False)

                        if self.cinema.height_stream is not None:
                            for f in range(len(bursts)):
                                seg = pcm2_out[f * AC3_FRAME_SAMPLES: (f + 1) * AC3_FRAME_SAMPLES]
                                if len(seg) < AC3_FRAME_SAMPLES:
                                    seg = np.vstack([seg, np.zeros((AC3_FRAME_SAMPLES - len(seg), 2), dtype=np.float32)])
                                try:
                                    self.cinema.height_queue.put_nowait(seg)
                                except queue.Full:
                                    pass
        except Exception as e:
            self.status_text = f"Błąd przechwytywania loopback: {e}"
        finally:
            if hp_out is not None:
                try:
                    hp_out.stop()
                    hp_out.close()
                except Exception:
                    pass
            if stream:
                with _PA_LOCK:
                    try:
                        stream.stop_stream()
                        stream.close()
                    except Exception:
                        pass
            self.running = False
