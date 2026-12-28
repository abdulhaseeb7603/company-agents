@echo off
setlocal DisableDelayedExpansion
cd /d "%~dp0"
set "SMOOTHWAY_FOLDER=%~1"
"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -Command "$ErrorActionPreference='Stop'; if (-not $env:DEEPSEEK_API_KEY) { $s = Read-Host 'DeepSeek API key (hidden, this session only)' -AsSecureString; $env:DEEPSEEK_API_KEY = [System.Net.NetworkCredential]::new('', $s).Password }; if (-not $env:DEEPSEEK_API_KEY) { throw 'Enter an API key.' }; & '.\runtime\node.exe' '.\launch.mjs' $env:SMOOTHWAY_FOLDER; exit $LASTEXITCODE"
if errorlevel 1 pause
