@echo off
title PIP Code Editor - Bridge
echo ============================================================
echo   PIP Code Editor bridge
echo ============================================================
echo.
echo   Open this in your browser once it says "Bridge ready":
echo       http://localhost:8080
echo.
echo   Keep this window open while you code. Close it (or Ctrl+C)
echo   to stop the bridge.
echo.
node "%~dp0server.js"
echo.
echo   Bridge stopped.
pause
