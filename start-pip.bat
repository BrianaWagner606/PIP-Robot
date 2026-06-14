@echo off
title PIP - Launcher

echo(
echo  ============================================================
echo    PIP - one-click launcher
echo  ============================================================
echo(
echo  Starts the code editor + your Bedrock server on the PIP world,
echo  then switches back to your normal world when you stop.
echo(
echo  (If your server is already running for another mod, close that
echo   server window first - only one can use the port at a time.)
echo(

REM --- Where the PIP project lives. If you move c:\dev\PIP-Robot, change this. ---
set "PIPDIR=C:\dev\PIP-Robot"

if not exist "%PIPDIR%\tools\play-pip.ps1" (
  echo  [X] Couldn't find the PIP project at: %PIPDIR%
  echo      If you moved the project, open this .bat in Notepad and set
  echo      the PIPDIR line to the project's new folder.
  echo(
  pause
  exit /b 1
)

powershell -NoProfile -ExecutionPolicy Bypass -File "%PIPDIR%\tools\play-pip.ps1"

echo(
pause
