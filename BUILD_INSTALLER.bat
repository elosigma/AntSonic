@echo off
title AntSonic 3D — Build Windows Installer (.exe)
cd /d "%~dp0"

echo ==================================================
echo   AntSonic 3D — Budowanie AntSonic_Installer.exe
echo ==================================================

where python >nul 2>nul
if errorlevel 1 (
    echo [ERROR] Python 3.11+ nie jest zainstalowany!
    pause
    exit /b 1
)

python -m pip show pyinstaller >nul 2>nul
if errorlevel 1 (
    echo Instalowanie PyInstaller...
    python -m pip install pyinstaller
)

python installer_builder\build_installer.py
if errorlevel 1 (
    echo [ERROR] Budowanie instalatora nie powiodlo sie.
    pause
    exit /b 1
)

echo.
echo [OK] Gotowy plik AntSonic_Installer.exe zostal zapisany na Pulpicie!
pause
