@echo off
setlocal DisableDelayedExpansion
cd /d "%~dp0"
"runtime\node.exe" "launch.mjs" "%~1"
if errorlevel 1 pause
