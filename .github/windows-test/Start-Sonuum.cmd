@echo off
setlocal
cd /d "%~dp0"
set "SONUUM_DATA_DIR=%~dp0data"
set "SONUUM_FRONTEND_DIR=%~dp0ui"
set "SONUUM_WHISPER_BIN=%~dp0speech\whisper-cli.exe"
set "SONUUM_WHISPER_MODEL=%~dp0speech\ggml-base.bin"
if not defined SONUUM_PORT set "SONUUM_PORT=3000"
echo Sonuum will listen at http://127.0.0.1:%SONUUM_PORT%
where.exe ffmpeg.exe >nul 2>&1
if errorlevel 1 echo FFmpeg is required for transcription. The other features still work.
"%~dp0sonuum.exe"
if errorlevel 1 pause
