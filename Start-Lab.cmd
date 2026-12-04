@echo off
setlocal
cd /d "%~dp0"
set "IFLAB_NODE=node"
where node >nul 2>nul
if errorlevel 1 (
  if exist "%USERPROFILE%\.cache\codex-runtimes\codex-primary-runtime\dependencies\node\bin\node.exe" (
    set "IFLAB_NODE=%USERPROFILE%\.cache\codex-runtimes\codex-primary-runtime\dependencies\node\bin\node.exe"
  ) else (
    echo [Error] Node.js 22+ is required. Please install from https://nodejs.org/
    pause
    exit /b 1
  )
)
echo Open http://127.0.0.1:4173 in your browser.
echo Optional: set DEEPSEEK_API_KEY before running to enable live deepseek-flash rule compilation.
"%IFLAB_NODE%" server.mjs
pause
