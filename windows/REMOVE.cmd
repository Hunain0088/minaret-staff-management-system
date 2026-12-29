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
echo.
echo   This stops the server and takes back the changes made to Windows.
echo   The staff data is kept.
echo.
choice /c YN /m "Continue"
if errorlevel 2 exit /b 0
"app\node\node.exe" "app\backend\dist\local\main.js" forget
powershell -NoProfile -Command "Remove-Item -ErrorAction SilentlyContinue (Join-Path ([Environment]::GetFolderPath('Desktop')) 'Minaret Staff Portal.lnk')"
del /q "%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup\Minaret Staff Portal.lnk" 2>nul
powershell -NoProfile -ExecutionPolicy Bypass -Command "Start-Process powershell.exe -Verb RunAs -Wait -ArgumentList '-NoProfile -ExecutionPolicy Bypass -File \"%~dp0app\windows\remove.ps1\"'"
pause
