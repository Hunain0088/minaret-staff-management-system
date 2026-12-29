@echo off
title Minaret Staff Portal
cd /d "%~dp0"
if not exist "app\node\node.exe" (
  echo.
  echo   The program is not in this folder ^(the "app" folder is missing^).
  echo   Extract the ZIP file first: right-click Minaret-Full.zip, choose "Extract All", and start this file from the new folder.
  echo   If this folder is the source code ^(msms^), it holds no program. Use Minaret-Full.zip.
  echo.
  pause
  exit /b 1
)
"app\node\node.exe" "app\backend\dist\local\main.js" create-admin
echo.
pause
