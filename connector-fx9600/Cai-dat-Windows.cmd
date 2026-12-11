@echo off
setlocal
chcp 65001 >nul
set "ARCH=%PROCESSOR_ARCHITECTURE%"
if defined PROCESSOR_ARCHITEW6432 set "ARCH=%PROCESSOR_ARCHITEW6432%"
set "CPU="
if /I "%ARCH%"=="ARM64" set "CPU=arm64"
if /I "%ARCH%"=="AMD64" set "CPU=x64"
if not defined CPU (
  echo Can Windows 64-bit AMD64 hoac ARM64.
  pause
  exit /b 1
)
"%~dp0runtime\win-%CPU%\node.exe" "%~dp0app\connector-fx9600\setup.mjs" install %*
set "STATUS=%errorlevel%"
if "%~1"=="" pause
exit /b %STATUS%
