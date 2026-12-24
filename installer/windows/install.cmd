@echo off
chcp 65001 >nul
setlocal
title ReMusic Setup
if not exist "%~dp0install.ps1" goto notExtracted
if not exist "%~dp0app\app.asar" goto notExtracted
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0install.ps1" %*
if errorlevel 1 (
  echo.
  pause
  exit /b 1
)
timeout /t 4 >nul
exit /b 0

:notExtracted
echo.
echo Сначала распакуйте архив целиком: правой кнопкой по архиву - «Извлечь всё…»,
echo затем запустите install.cmd из распакованной папки.
echo.
pause
exit /b 1
