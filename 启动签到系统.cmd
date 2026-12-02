@echo off
cd /d "%~dp0"
if exist "%~dp0.runtime\node.exe" set "PATH=%~dp0.runtime;%PATH%"
node server.mjs
pause
