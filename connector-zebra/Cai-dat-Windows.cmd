@echo off
setlocal
if /I "%PROCESSOR_ARCHITECTURE%"=="ARM64" (set "CPU=arm64") else (
  if /I "%PROCESSOR_ARCHITEW6432%"=="ARM64" (set "CPU=arm64") else (set "CPU=x64")
)
chcp 65001 >nul
"%~dp0runtime\win-%CPU%\node.exe" "%~dp0app\connector-zebra\setup.mjs" install %*
set "STATUS=%errorlevel%"
if "%~1"=="" pause
exit /b %STATUS%
