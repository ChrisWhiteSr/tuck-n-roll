@echo off
title MOTOFIT // APEX — 3D Motorcycle Simulator
cd /d "%~dp0"
echo Syncing all motorcycles from Cycle Ergo + custom bikes...
call npm run sync:bikes
if exist "tools\g920-ffb-bridge\bin\Release\net8.0-windows\G920FfbBridge.exe" (
  echo Starting Logitech G920 DirectInput Force Feedback Bridge on ws://127.0.0.1:5174 ...
  start "G920 FFB Bridge" /min "tools\g920-ffb-bridge\bin\Release\net8.0-windows\G920FfbBridge.exe"
)
echo Launching MOTOFIT // APEX at http://127.0.0.1:5173 ...
start "" http://127.0.0.1:5173
call npm run dev:headless
