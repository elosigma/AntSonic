@echo off
title AntSonic 3D — 5.1.2 Spatial Studio
cd /d "%~dp0"

echo ==================================================
echo   AntSonic 3D — Quick Setup & Launcher (PL/EN/DE)
echo ==================================================

where python >nul 2>nul
if errorlevel 1 (
    echo [ERROR] Python 3.11+ nie jest zainstalowany!
    echo Pobierz Python z https://www.python.org/downloads/ i zaznacz "Add Python to PATH".
    pause
    exit /b 1
)

if not exist ".venv\Scripts\python.exe" (
    echo [1/2] Tworzenie srodowiska .venv i pobieranie bibliotek...
    python -m venv .venv
    if errorlevel 1 (
        echo [ERROR] Nie udalo sie utworzyc .venv.
        pause
        exit /b 1
    )
    ".venv\Scripts\python.exe" -m pip install --upgrade pip
    ".venv\Scripts\python.exe" -m pip install -r requirements.txt
    if errorlevel 1 (
        echo [ERROR] Blad instalacji zaleznosci z requirements.txt.
        pause
        exit /b 1
    )
)

echo [2/2] Uruchamianie AntSonic 3D...
start "" ".venv\Scripts\pythonw.exe" desktop_app.py
exit /b 0
