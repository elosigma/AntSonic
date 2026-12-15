# -*- coding: utf-8 -*-
"""
================================================================================
KOMPRESOR DOLBY DIGITAL 5.1 (AC-3 IEC 61937 S/PDIF BITSTREAM)
================================================================================
Samodzielny moduł do kodowania i wysyłania 6-kanałowego dźwięku przestrzennego 5.1
w czasie rzeczywistym przez wyjście optyczne S/PDIF (Toslink) lub HDMI do amplitunerów:
Panasonic, Denon, Yamaha, Sony, Onkyo, Marantz i innych.

GŁÓWNE CECHY MODUŁU:
--------------------------------------------------------------------------------
1. Kodowanie w locie do AC-3 (Dolby Digital 5.1, 640 kbps, 48 kHz, dialnorm -31 dB)
   za pomocą FFmpeg pipe z natychmiastowym pakowaniem w ramki IEC 61937 (bursts).
2. Obsługa WASAPI Exclusive (Bit-Perfect) w systemie Windows – zapobiega
   miksowaniu, resamplowaniu i niszczeniu nagłówków AC-3 przez mikser Windows.
3. Wymuszenie 100% głośności Windows (0 dB CoreAudio COM API) dla punktu wyjścia.
4. Prekompilowany Keep-Alive Silent Burst – gdy żaden dźwięk nie gra, moduł wysyła
   ciche ramki AC-3, dzięki czemu wyświetlacz amplitunera STALE pokazuje
   "DOLBY DIGITAL 3/2.1", a przekaźniki wewnątrz wzmacniacza nigdy nie klikają.
5. Samodzielny – nie wymaga żadnych plików zewnętrznych, oprócz standardowych bibliotek:
   - pip install sounddevice numpy
   - FFmpeg (zainstalowany w systemie lub przez pip install imageio-ffmpeg)

JAK UŻYĆ W TWOIM INNYM PROJEKCIE (SZYBKI PRZYKŁAD):
--------------------------------------------------------------------------------
    from kompresor_dolby_digital_51 import DolbyDigital51Encoder
    import numpy as np

    # 1. Inicjalizacja i uruchomienie (automatycznie znajduje optyk S/PDIF)
    encoder = DolbyDigital51Encoder()
    encoder.start()

    # 2. Tworzymy bufor 6 kanałów (np. 1 sekunda, float32, 48 kHz)
    #    Układ kanałów: [0: FL, 1: FR, 2: Center, 3: Subwoofer LFE, 4: Rear L, 5: Rear R]
    probki = np.zeros((48000, 6), dtype=np.float32)

    # Np. wstrzykujemy ton 1000 Hz w głośnik Centralny (dialogi):
    t = np.linspace(0, 1.0, 48000, endpoint=False)
    probki[:, 2] = 0.5 * np.sin(2 * np.pi * 1000 * t)

    # 3. Odtwarzamy przez optyk w Dolby Digital 5.1:
    encoder.play_pcm6(probki)

    # 4. Zatrzymanie po zakończeniu:
    encoder.stop()
================================================================================
"""

import os
import sys
import zlib
import base64
import shutil
import ctypes
from ctypes import wintypes, Structure
import subprocess
import threading
import queue
import time
from typing import Optional, List, Tuple

try:
    import numpy as np
except ImportError:
    print("[BLAD] Wymagana jest biblioteka numpy! Zainstaluj: pip install numpy")
    sys.exit(1)

try:
    import sounddevice as sd
except ImportError:
    print("[BLAD] Wymagana jest biblioteka sounddevice! Zainstaluj: pip install sounddevice")
    sys.exit(1)


# ==============================================================================
# STAŁE STANDARDU AC-3 / IEC 61937
# ==============================================================================
TARGET_FS = 48000          # Częstotliwość próbkowania Dolby Digital (48 kHz)
AC3_FRAME_SAMPLES = 1536   # Liczba próbek na 1 blok AC-3 (32 ms przy 48 kHz)
CREATE_NO_WINDOW = 0x08000000 if os.name == "nt" else 0

# Prekompilowany zlib/base64 pakiet ciszy AC-3 Keep-Alive (z projektu LHAA / Kino Skrzynia)
# Posiada poprawny nagłówek IEC 61937: Pa=0xF872, Pb=0x4E1F, Pc=0x0001 (AC-3)
B64_SILENT_AC3_BURST = (
    "eJztlbFr20AUxp/w4KHguYttKPkXstRGpNChU+msoaGzEAkZchoE9tTRpkOXLKJrg/AkJeWC8KYp0aYMyiUGQQQtuVhosa"
    "DQvks8yCANdVvqwv024/c+7vvuvdPBovtaAXhDnnz2d7YW39Sdtx/fPe2+P87DVLULK83t0FLz4td+DazJxfrdhfUj85+v"
    "353m34Pi6/rddph30+P1uy31YjD4sjX68OrlM0DMZpKRgBAgUEkLOPfujLjwtNyNdKesNC9ERefe7HMEZtUKTGEs9jxDvd"
    "F0N7Kc8mlABWhDkLTHjF2x6n4A2vOoEcfeeSoU7EnZEUwBzhqZSRNKh7S6vwmExIeeYcVOIRTKqSwsUTEm/Q5BYL9agWMK"
    "4gT2nrOt6X5UThZskVJ3/liZtYKEjzANXq3UBsaEUm64t7pzqZXvZ5YDKNC/zkyGCGeVaTQo9QwjtnxxH4VWdgPopgfjoN"
    "eh9LQmDcA0DBJ7J8ZRKBTU3RU3w82YCXXZiaMRsDamcVWt1ANKhVIa6+eRNnHLUz9NARpgniUZRYSzyjSah0TcSGHpToSG"
    "ym5ggf9DB8eDkP2aNHA6eMw9Yy/etoWC5a+4gc2YCWvZiaMxpj1M47QmDZwOoRSeREeOu6uXd20Yil3KzCB52JW6NFp3XN"
    "xIXkSa46Z62Q3gltxDv8NNzmc1aSiYhod53Hi6KhRWXzFRsQkzsVh2/v7LkWSj4GFXamDtmIkbuc0dV9PDy7IbsV/Xitln"
    "GWPTmvezgWkYmIdv4KKhwurXQFRswkzMlcdK+TX5MzNR1/n/8enFvz6BRCKRSCQSiUQikUj+Lj8BESvsxw=="
)


# ==============================================================================
# FUNKCJE POMOCNICZE: DETEKCJA FFMPEG I KART AUDIO
# ==============================================================================
def znajdz_ffmpeg() -> str:
    """Wyszukuje plik wykonywalny ffmpeg.exe w systemie lub środowisku Python."""
    try:
        import imageio_ffmpeg
        p = imageio_ffmpeg.get_ffmpeg_exe()
        if p and os.path.exists(p):
            return p
    except Exception:
        pass

    sys_ff = shutil.which("ffmpeg")
    if sys_ff:
        return sys_ff

    for standard_path in [
        r"C:\ffmpeg\bin\ffmpeg.exe",
        r"C:\Program Files\ffmpeg\bin\ffmpeg.exe",
        os.path.join(os.path.dirname(os.path.abspath(__file__)), "ffmpeg.exe"),
        os.path.join(os.path.dirname(os.path.abspath(__file__)), "bin", "ffmpeg.exe"),
    ]:
        if os.path.exists(standard_path):
            return standard_path

    raise FileNotFoundError(
        "Nie znaleziono programu FFmpeg! Zainstaluj go w systemie lub wpisz: pip install imageio-ffmpeg"
    )


def ustaw_glosnosc_windows_100():
    """
    Wymusza 100% głośności (0 dB bit-perfect) w Windows CoreAudio API.
    Konieczne, aby mikser Windows nie modyfikował bajtów nagłówka bitstreamu AC-3.
    """
    if os.name != "nt":
        return
    try:
        class GUID(Structure):
            _fields_ = [
                ("Data1", wintypes.DWORD),
                ("Data2", wintypes.WORD),
                ("Data3", wintypes.WORD),
                ("Data4", ctypes.c_ubyte * 8),
            ]
            def __init__(self, l, w1, w2, b1, b2, b3, b4, b5, b6, b7, b8):
                self.Data1, self.Data2, self.Data3 = l, w1, w2
                self.Data4[:] = (b1, b2, b3, b4, b5, b6, b7, b8)

        CLSID_MMDeviceEnumerator = GUID(0xBCDE0395, 0xE52F, 0x467C, 0x8E, 0x3D, 0xC4, 0x57, 0x92, 0x91, 0x69, 0x2E)
        IID_IMMDeviceEnumerator = GUID(0xA95664D2, 0x9614, 0x4F35, 0xA7, 0x46, 0xDE, 0x8D, 0xB6, 0x36, 0x17, 0xE6)
        IID_IAudioEndpointVolume = GUID(0x5CDF2C82, 0x841E, 0x4546, 0x97, 0x22, 0x0C, 0xF7, 0x40, 0x78, 0x22, 0x9A)

        ole32 = ctypes.windll.ole32
        ole32.CoInitialize(None)

        class IMMDeviceEnumerator(ctypes.c_void_p):
            pass

        class IMMDevice(ctypes.c_void_p):
            pass

        class IAudioEndpointVolume(ctypes.c_void_p):
            pass

        enumerator = IMMDeviceEnumerator()
        hr = ole32.CoCreateInstance(
            ctypes.byref(CLSID_MMDeviceEnumerator),
            None,
            1,
            ctypes.byref(IID_IMMDeviceEnumerator),
            ctypes.byref(enumerator)
        )
        if hr != 0:
            return

        vtbl_enum = ctypes.cast(enumerator.value, ctypes.POINTER(ctypes.c_void_p))
        GetDefaultAudioEndpoint = ctypes.WINFUNCTYPE(
            ctypes.c_long,
            ctypes.c_void_p,
            ctypes.c_int,
            ctypes.c_int,
            ctypes.POINTER(IMMDevice)
        )(vtbl_enum[4])

        device = IMMDevice()
        hr = GetDefaultAudioEndpoint(enumerator, 0, 0, ctypes.byref(device))
        if hr != 0:
            return

        vtbl_dev = ctypes.cast(device.value, ctypes.POINTER(ctypes.c_void_p))
        Activate = ctypes.WINFUNCTYPE(
            ctypes.c_long,
            ctypes.c_void_p,
            ctypes.POINTER(GUID),
            ctypes.c_ulong,
            ctypes.c_void_p,
            ctypes.POINTER(IAudioEndpointVolume)
        )(vtbl_dev[3])

        vol_ctrl = IAudioEndpointVolume()
        hr = Activate(device, ctypes.byref(IID_IAudioEndpointVolume), 7, None, ctypes.byref(vol_ctrl))
        if hr != 0:
            return

        vtbl_vol = ctypes.cast(vol_ctrl.value, ctypes.POINTER(ctypes.c_void_p))
        SetMasterVolumeLevelScalar = ctypes.WINFUNCTYPE(
            ctypes.c_long,
            ctypes.c_void_p,
            ctypes.c_float,
            ctypes.c_void_p
        )(vtbl_vol[7])

        # Ustawiamy głośność 1.0 (100% = 0 dB bit-perfect)
        SetMasterVolumeLevelScalar(vol_ctrl, 1.0, None)
    except Exception:
        pass


def pobierz_urzadzenia_wyjsciowe() -> List[str]:
    """Zwraca czytelną listę wszystkich wyjściowych kart audio w systemie."""
    wyniki = []
    try:
        devs = sd.query_devices()
        for idx, d in enumerate(devs):
            if d.get("max_output_channels", 0) > 0:
                name = d.get("name", "Nieznana karta")
                wyniki.append(f"{idx}: {name}")
    except Exception:
        pass
    return wyniki


def dopasuj_urzadzenie_spdif(szukana_fraza: str = "") -> int:
    """
    Znajduje najlepszy indeks urządzenia wyjściowego S/PDIF / Optical / USB pod kątem WASAPI.
    Jeśli szukana_fraza jest pusta, automatycznie wybiera kartę ze słowem SPDIF/Digital/Optical/USB.
    """
    try:
        devs = sd.query_devices()
        apis = sd.query_hostapis()
        wasapi_idx = next((i for i, a in enumerate(apis) if "WASAPI" in a["name"].upper()), None)
    except Exception:
        return 0

    # 1. Jeśli użytkownik podał konkretną frazę (lub indeks np. "18: Realtek Digital...")
    if szukana_fraza:
        q_clean = szukana_fraza.split(":", 1)[1].strip().lower() if ":" in szukana_fraza else szukana_fraza.strip().lower()
        if wasapi_idx is not None:
            for idx, d in enumerate(devs):
                if d["hostapi"] == wasapi_idx and d["max_output_channels"] > 0:
                    if q_clean in d["name"].lower() or d["name"].lower() in q_clean:
                        return idx
        for idx, d in enumerate(devs):
            if d["max_output_channels"] > 0 and (q_clean in d["name"].lower() or d["name"].lower() in q_clean):
                return idx

    # 2. Automatyczne wykrycie karty optycznej S/PDIF
    slowa_klucze = ("SPDIF", "S/PDIF", "DIGITAL", "OPTICAL", "OPTYK", "DENON", "DOLBY")
    if wasapi_idx is not None:
        for idx, d in enumerate(devs):
            if d["hostapi"] == wasapi_idx and d["max_output_channels"] > 0:
                if any(k in d["name"].upper() for k in slowa_klucze):
                    return idx

    for idx, d in enumerate(devs):
        if d["max_output_channels"] > 0 and any(k in d["name"].upper() for k in slowa_klucze):
            return idx

    # 3. Fallback: domyślne urządzenie wyjściowe
    try:
        def_out = sd.default.device[1]
        if def_out >= 0 and devs[def_out]["max_output_channels"] > 0:
            return def_out
    except Exception:
        pass
    return 0


# ==============================================================================
# GŁÓWNA KLASA KOMPRESORA DOLBY DIGITAL 5.1
# ==============================================================================
class DolbyDigital51Encoder:
    """
    Główny silnik kodowania i transmisji AC-3 (IEC 61937) przez S/PDIF.
    
    Mapowanie 6 kanałów PCM (48 kHz float32):
      Kanał 0: Front Lewy (FL)
      Kanał 1: Front Prawy (FR)
      Kanał 2: Centralny / Dialogi (FC)
      Kanał 3: Subwoofer / Niskie tony (LFE)
      Kanał 4: Surround Lewy (SL)
      Kanał 5: Surround Prawy (SR)
    """

    def __init__(self, device_name_or_index=None):
        self.device_id = None
        if device_name_or_index is not None:
            if isinstance(device_name_or_index, int):
                self.device_id = device_name_or_index
            else:
                self.device_id = dopasuj_urzadzenie_spdif(str(device_name_or_index))
        else:
            self.device_id = dopasuj_urzadzenie_spdif("")

        self.ffmpeg_exe = znajdz_ffmpeg()
        self.stream: Optional[sd.OutputStream] = None
        self.running = False
        self.lock = threading.Lock()

        # Dekompresujemy cichy pakiet Keep-Alive
        decomp = zlib.decompress(base64.b64decode(B64_SILENT_AC3_BURST))
        self.silent_burst = np.frombuffer(decomp, dtype=np.int16).reshape(AC3_FRAME_SAMPLES, 2).copy()

        # Kolejki i bufor FIFO callbacku audio
        self.burst_queue = queue.Queue(maxsize=120)
        self.fifo_buf = np.empty((0, 2), dtype=np.int16)
        self.stream_status_text = "NIEAKTYWNY"

    def start(self) -> bool:
        """Uruchamia strumień S/PDIF w trybie WASAPI Exclusive."""
        ustaw_glosnosc_windows_100()

        # Próba 1: WASAPI Exclusive z buforem 1536 próbek (standard IEC 61937)
        try:
            extra = sd.WasapiSettings(exclusive=True)
            self.stream = sd.OutputStream(
                device=self.device_id,
                channels=2,
                samplerate=TARGET_FS,
                dtype="int16",
                blocksize=AC3_FRAME_SAMPLES,
                extra_settings=extra,
                callback=self._audio_callback,
            )
            self.stream.start()
            self.running = True
            self.stream_status_text = "WASAPI EXCLUSIVE (Bit-Perfect OK)"
            return True
        except Exception as e1:
            pass

        # Próba 2: WASAPI Exclusive z auto-buforem (blocksize=0)
        try:
            extra = sd.WasapiSettings(exclusive=True)
            self.stream = sd.OutputStream(
                device=self.device_id,
                channels=2,
                samplerate=TARGET_FS,
                dtype="int16",
                blocksize=0,
                extra_settings=extra,
                callback=self._audio_callback,
            )
            self.stream.start()
            self.running = True
            self.stream_status_text = "WASAPI EXCLUSIVE AUTO-BUFOR (OK)"
            return True
        except Exception as e2:
            pass

        # Próba 3: Fallback standardowy
        try:
            self.stream = sd.OutputStream(
                device=self.device_id,
                channels=2,
                samplerate=TARGET_FS,
                dtype="int16",
                blocksize=AC3_FRAME_SAMPLES,
                callback=self._audio_callback,
            )
            self.stream.start()
            self.running = True
            self.stream_status_text = "SHARED MODE (Standardowy mikser Windows)"
            return True
        except Exception as e3:
            self.stream_status_text = f"BLAD: {e3}"
            self.running = False
            return False

    def stop(self):
        """Zatrzymuje strumień i zwalnia zasoby karty dźwiękowej."""
        self.running = False
        if self.stream:
            try:
                self.stream.stop()
                self.stream.close()
            except Exception:
                pass
            self.stream = None
        with self.lock:
            self.fifo_buf = np.empty((0, 2), dtype=np.int16)
            while not self.burst_queue.empty():
                try:
                    self.burst_queue.get_nowait()
                except queue.Empty:
                    break

    def _audio_callback(self, outdata: np.ndarray, frames: int, time_info, status):
        """Callback wątku audio czasu rzeczywistego (karmi bufor karty pakietami AC-3)."""
        with self.lock:
            while len(self.fifo_buf) < frames:
                try:
                    next_burst = self.burst_queue.get_nowait()
                except queue.Empty:
                    # Jeśli nie ma dźwięku w kolejce, wysyłamy Keep-Alive (ikona DOLBY DIGITAL nie gaśnie)
                    next_burst = self.silent_burst

                if len(self.fifo_buf) > 0:
                    self.fifo_buf = np.vstack([self.fifo_buf, next_burst])
                else:
                    self.fifo_buf = next_burst

            outdata[:] = self.fifo_buf[:frames]
            self.fifo_buf = self.fifo_buf[frames:]

    def encode_pcm6_to_bursts(self, pcm6_48k: np.ndarray) -> Optional[np.ndarray]:
        """
        Koduje tablicę numpy 6 kanałów float32 (kształt N x 6, 48000 Hz)
        do ramek IEC 61937 int16 (kształt N_bursts x 1536 x 2).
        """
        if pcm6_48k is None or len(pcm6_48k) == 0:
            return None

        # Uzupełniamy do pełnych bloków 1536 próbek
        rem = len(pcm6_48k) % AC3_FRAME_SAMPLES
        if rem != 0:
            pad = np.zeros((AC3_FRAME_SAMPLES - rem, 6), dtype=np.float32)
            pcm6_48k = np.vstack([pcm6_48k, pad])

        pcm6_clipped = np.clip(pcm6_48k, -1.0, 1.0).astype(np.float32)

        # Komenda FFmpeg kompresująca do strumienia bitstream AC-3 640 kbps
        cmd = [
            self.ffmpeg_exe,
            "-loglevel", "error",
            "-y",
            "-f", "f32le",
            "-ar", str(TARGET_FS),
            "-ac", "6",
            "-channel_layout", "5.1",
            "-i", "-",
            "-c:a", "ac3",
            "-b:a", "640k",
            "-dialnorm", "-31",
            "-f", "spdif",
            "-",
        ]
        try:
            proc = subprocess.Popen(
                cmd,
                stdin=subprocess.PIPE,
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                creationflags=CREATE_NO_WINDOW,
            )
            raw_spdif, _ = proc.communicate(pcm6_clipped.tobytes(), timeout=20)
            if proc.returncode == 0 and raw_spdif:
                bytes_per_frame = AC3_FRAME_SAMPLES * 4  # 1536 * 2 ch * 2 bytes = 6144
                n_frames = len(raw_spdif) // bytes_per_frame
                if n_frames > 0:
                    trimmed = raw_spdif[: n_frames * bytes_per_frame]
                    return np.frombuffer(trimmed, dtype=np.int16).reshape(n_frames, AC3_FRAME_SAMPLES, 2).copy()
        except Exception as e:
            print(f"[BLAD KODOWANIA AC-3]: {e}")
        return None

    def play_pcm6(self, pcm6_48k: np.ndarray, block_until_queued: bool = True):
        """
        Wygodna funkcja: przyjmuje 6-kanałowy dźwięk PCM, kompresuje go do Dolby Digital
        i wrzuca do kolejki odtwarzania przez kabel optyczny.
        """
        bursts = self.encode_pcm6_to_bursts(pcm6_48k)
        if bursts is not None:
            self.play_bursts(bursts, block_until_queued=block_until_queued)

    def play_bursts(self, bursts: np.ndarray, block_until_queued: bool = True):
        """Wrzuca gotowe ramki IEC 61937 do kolejki odtwarzania."""
        if bursts is None or len(bursts) == 0:
            return
        for b in bursts:
            if block_until_queued:
                self.burst_queue.put(b)
            else:
                try:
                    self.burst_queue.put_nowait(b)
                except queue.Full:
                    pass

    @staticmethod
    def generate_single_channel_tone(
        channel_idx: int,
        freq_hz: float = 1000.0,
        duration_sec: float = 1.5,
        volume: float = 0.5
    ) -> np.ndarray:
        """
        Generuje bufor 6 kanałów, w którym dźwięk gra tylko w JEDNYM wybranym głośniku.
        (0=FL, 1=FR, 2=Center, 3=Subwoofer LFE, 4=Surround L, 5=Surround R).
        """
        total_samples = int(duration_sec * TARGET_FS)
        t = np.arange(total_samples, dtype=np.float32) / TARGET_FS

        # Płynne wyciszenie na początku i końcu (fade in/out 50 ms), aby uniknąć stuków
        fade_len = int(0.05 * TARGET_FS)
        envelope = np.ones(total_samples, dtype=np.float32)
        if fade_len > 0 and total_samples > 2 * fade_len:
            envelope[:fade_len] = np.linspace(0.0, 1.0, fade_len)
            envelope[-fade_len:] = np.linspace(1.0, 0.0, fade_len)

        sine_wave = volume * np.sin(2.0 * np.pi * freq_hz * t) * envelope

        pcm_6ch = np.zeros((total_samples, 6), dtype=np.float32)
        pcm_6ch[:, channel_idx] = sine_wave
        return pcm_6ch


# ==============================================================================
# INTERAKTYWNY PROGRAM TESTOWY (URUCHOMIENIE PLIKU BEZPOŚREDNIO)
# ==============================================================================
def demo_test_51():
    print("=" * 76)
    print("  KOMPRESOR DOLBY DIGITAL 5.1 (AC-3 IEC 61937 BITSTREAM) — TEST WYJŚCIA")
    print("=" * 76)

    # 1. Sprawdzamy FFmpeg
    try:
        ff_path = znajdz_ffmpeg()
        print(f"[OK] FFmpeg wykryty: {ff_path}")
    except Exception as e:
        print(f"[BLAD] {e}")
        return

    # 2. Wyświetlamy karty audio
    print("\n[DOSTĘPNE WYJŚCIA AUDIO W SYSTEMIE]:")
    karty = pobierz_urzadzenia_wyjsciowe()
    for k in karty:
        print(f"   {k}")

    # 3. Inicjalizacja kompresora
    print("\nInicjalizuję kompresor Dolby Digital...")
    encoder = DolbyDigital51Encoder()
    print(f"Wybrane urządzenie wyjściowe ID={encoder.device_id}")

    ok = encoder.start()
    if not ok:
        print(f"[BLAD] Nie udało się otworzyć karty! Status: {encoder.stream_status_text}")
        return

    print(f"[SUKCES] Strumień AC-3 Bitstream otwarty: {encoder.stream_status_text}")
    print("\nSpójrz teraz na amplituner (Panasonic, Denon itp.):")
    print(" -> Na wyświetlaczu powinna zapalić się kontrolka: [DOLBY DIGITAL 5.1 / 3/2.1]")
    print(" -> Nadajemy ciągły sygnał ciszy (Keep-Alive), przekaźnik nie klika.\n")

    kanaly = [
        (0, "FRONT LEWY (FL)", 1000.0, 1.5),
        (1, "FRONT PRAWY (FR)", 1000.0, 1.5),
        (2, "GŁOŚNIK CENTRALNY / DIALOGI (FC)", 1000.0, 1.5),
        (3, "SUBWOOFER / LFE (Głęboki Bas 50 Hz)", 50.0, 2.0),
        (4, "TYŁ SURROUND LEWY (SL)", 1000.0, 1.5),
        (5, "TYŁ SURROUND PRAWY (SR)", 1000.0, 1.5),
    ]

    try:
        input("Naciśnij [ENTER], aby rozpocząć sekwencyjny test wszystkich 6 głośników...")
        for ch_idx, ch_name, freq, dur in kanaly:
            print(f" -> Odtwarzam w Dolby Digital 5.1: [{ch_name}] ({freq:.0f} Hz)...")
            pcm = encoder.generate_single_channel_tone(ch_idx, freq_hz=freq, duration_sec=dur, volume=0.6)
            encoder.play_pcm6(pcm)
            time.sleep(dur + 0.3)

        print("\n[OK] Zakończono pełny test 6 kanałów 5.1!")
        print("Możesz teraz zaimportować ten plik do dowolnego innego projektu.")
        input("\nNaciśnij [ENTER], aby zatrzymać strumień i zakończyć...")
    except KeyboardInterrupt:
        print("\nPrzerwano przez użytkownika.")
    finally:
        encoder.stop()
        print("[OK] Zatrzymano silnik audio.")


if __name__ == "__main__":
    demo_test_51()
