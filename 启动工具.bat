@echo off
cd /d "%~dp0"

echo ========================================================
echo        Batch File Collector Tool - Launcher
echo          (Powered by ChenBao AI Coding)
echo ========================================================
echo.

echo [1/3] Checking Node.js environment...
node -v >nul 2>&1
if %errorlevel% neq 0 (
    echo [ERROR] Node.js is not found!
    echo Please install Node.js from https://nodejs.org/
    pause
    exit
)

echo [2/3] Starting Backend Server...
:: Opens a new minimized window for the server
start "FileCollector_Backend" /min npm run start

echo [3/3] Waiting for server to initialize (3 seconds)...
timeout /t 3 >nul

echo Opening Browser...
start http://localhost:3000/web/index.html

echo.
echo --------------------------------------------------------
echo   Done! The tool should be open in your browser.
echo   If not, please visit: http://localhost:3000/web/index.html
echo --------------------------------------------------------
echo.
echo Press any key to close this launcher...
pause >nul