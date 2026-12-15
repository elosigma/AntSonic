# AntSonic 3D — 5.1.2 Spatial Audio & Media Studio

**AntSonic 3D** (by **AntForge Technology**) to natywna aplikacja desktopowa na Windows (w 3 językach: **Polski / English / Deutsch**) z aplikacją towarzyszącą na Androida i pilotem Wi-Fi. Pozwala odtwarzać, konwertować, kalibrować i dubbingować filmy oraz muzykę w **8-kanałowym dźwięku przestrzennym 5.1.2** (5.1 + 2 kanały górne).

---

## Funkcje / Features

- **3 wersje językowe (PL / EN / DE)** — błyskawiczna zmiana języka w górnym pasku aplikacji i w kreatorze instalacji.
- **Odtwarzacz 3D 5.1.2 (HRTF + Kino Domowe)**:
  - Odtwarzanie 8-kanałowych pakietów `.myatmos` (5.1.2) oraz progresywny streaming zwykłych `.mp4` / `.mkv`.
  - Wyjście sprzętowe **Optical S/PDIF (Dolby Digital AC-3 5.1)** + drugi wzmacniacz stereo dla głośników sufitowych (`TopL / TopR`) z kalibracją opóźnienia (ms) i głośności (dB).
- **Muzyka 5.1.2 & Wbudowana Przeglądarka (Spotify / YouTube Music / YouTube)**:
  - Wbudowane natywne okno WebView2 (z trwałym zapisem logowania) dla **Spotify**, **YouTube Music** i **YouTube** z automatycznym miksem na wszystkie 8 głośników przez WASAPI Loopback.
  - Odtwarzacz własnych plików **MP3 / MP4 / FLAC / WAV** na wszystkie 8 kanałów z miernikami VU na żywo.
- **Konwerter 5.1.2 + Eksport do 5.1 / Stereo + Wykresy 8 kanałów**:
  - Dekodowanie przestrzenne 5.1.2, kompresja wideo **NVIDIA GPU NVENC** (H.264 / HEVC) oraz osobne wykresy aktywności wszystkich 8 kanałów.
  - Eksport `.myatmos` → zwykłe **MP4 5.1 (Dolby Digital AC-3)** lub **MP4 Stereo (AAC)** bez rekompresji obrazu.
- **Podgląd Dźwięku 3D & Mikser 3D**:
  - Widok pokoju z góry i z przodu na żywo, zwalnianie tempa (`0.25x–1.5x`) i zapętlanie scen.
- **Lektor AI & AutoDub**:
  - Integracja z lokalnymi silnikami AI na GPU (polski lektor i dubbing 5.1.2 z automatyczną korekcją FPS 23.976 ↔ 25).
- **Android APK (`android-apk/`) & Pilot Wi-Fi (`/remote`)**.

---

## Jak uruchomić? (2 sposoby do wyboru)

### Opcja 1: Gotowy instalator Windows (`AntSonic_Installer.exe`) — najprostsza
1. Pobierz **`AntSonic_Installer.exe`** z zakładki **Releases** (po prawej stronie repozytorium GitHub).
2. Uruchom instalator, wybierz język (**PL / EN / DE**) i kliknij **Zainstaluj** (działa offline, zawiera wbudowanego Pythona 3.11.9).

### Opcja 2: Uruchomienie ręczne ze źródeł (`START_ANTSONIC.bat`)
Wymagany **Python 3.11+** oraz **FFmpeg** w `PATH`:
1. Pobierz repozytorium (`Code → Download ZIP` lub `git clone`).
2. Kliknij dwukrotnie **`START_ANTSONIC.bat`** — skrypt sam utworzy środowisko `.venv`, pobierze biblioteki z `requirements.txt` i uruchomi aplikację **AntSonic 3D**.

### Budowanie własnego pliku `.exe`
Kliknij dwukrotnie **`BUILD_INSTALLER.bat`** (lub uruchom `python installer_builder\build_installer.py`) — wygeneruje świeży plik `AntSonic_Installer.exe` na Pulpicie.

---

## Licencja

Projekt udostępniany na licencji **MIT** — zobacz plik [LICENSE](LICENSE).
