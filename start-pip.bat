@echo off
title PIP - Launcher
cd /d "%~dp0"

echo(
echo  ============================================================
echo    PIP - one-click launcher
echo  ============================================================
echo(
echo  This starts the code editor + your Bedrock server on the PIP
echo  world, then switches back to your normal world when you stop.
echo(
echo  (If your server is already running for another mod, close that
echo   server window first - only one can use the port at a time.)
echo(

powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0tools\play-pip.ps1"

echo(
pause
