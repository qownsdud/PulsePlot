@echo off
setlocal EnableDelayedExpansion
chcp 65001 >nul

set "SRC_DIR=%~dp0"
if "%SRC_DIR:~-1%"=="\" set "SRC_DIR=%SRC_DIR:~0,-1%"
set "INSTALL_DIR=%LOCALAPPDATA%\PulsePlot"
set "APP_NAME=PulsePlot"

echo ==================================================
echo   PulsePlot Windows Installer (Environment-Aware)
echo ==================================================
echo.

:: Check if prebuilt standalone executable exists (zero-dependency path)
if exist "%SRC_DIR%\dist\PulsePlot\PulsePlot.exe" (
    echo [1/3] Standalone executable detected. Installing to %INSTALL_DIR% ...
    if not exist "%INSTALL_DIR%" mkdir "%INSTALL_DIR%"
    xcopy "%SRC_DIR%\dist\PulsePlot\*" "%INSTALL_DIR%\" /E /Y /Q >nul
    set "TARGET_EXE=%INSTALL_DIR%\PulsePlot.exe"
    set "TARGET_ARGS="
    set "ICON_LOC=%INSTALL_DIR%\PulsePlot.exe,0"
    goto :CREATE_SHORTCUT
)

:: Fallback: source install using an isolated Python virtual environment (never pollutes existing Python/Node)
echo [1/3] Checking Python 3 environment...
set "PY_CMD="
where python >nul 2>&1 && (
    python -c "import sys; exit(0 if sys.version_info >= (3, 9) else 1)" >nul 2>&1 && set "PY_CMD=python"
)
if not defined PY_CMD (
    where py >nul 2>&1 && (
        py -3 -c "import sys; exit(0 if sys.version_info >= (3, 9) else 1)" >nul 2>&1 && set "PY_CMD=py -3"
    )
)

if not defined PY_CMD (
    echo [ERROR] Neither standalone dist\PulsePlot\PulsePlot.exe nor Python 3.9+ was found.
    echo         Please run build_windows.ps1 first or install Python 3.
    pause
    exit /b 1
)

echo [2/3] Installing PulsePlot into isolated environment: %INSTALL_DIR% ...
if not exist "%INSTALL_DIR%" mkdir "%INSTALL_DIR%"
copy /Y "%SRC_DIR%\app.py" "%INSTALL_DIR%\" >nul
copy /Y "%SRC_DIR%\index.html" "%INSTALL_DIR%\" >nul
copy /Y "%SRC_DIR%\styles.css" "%INSTALL_DIR%\" >nul
copy /Y "%SRC_DIR%\VERSION" "%INSTALL_DIR%\" >nul
copy /Y "%SRC_DIR%\requirements.txt" "%INSTALL_DIR%\" >nul
if exist "%SRC_DIR%\THIRD_PARTY_LICENSES.txt" copy /Y "%SRC_DIR%\THIRD_PARTY_LICENSES.txt" "%INSTALL_DIR%\" >nul
xcopy "%SRC_DIR%\assets\*" "%INSTALL_DIR%\assets\" /E /Y /Q >nul
xcopy "%SRC_DIR%\src\*" "%INSTALL_DIR%\src\" /E /Y /Q >nul
xcopy "%SRC_DIR%\vendor\*" "%INSTALL_DIR%\vendor\" /E /Y /Q >nul

if not exist "%INSTALL_DIR%\.venv\Scripts\pythonw.exe" (
    %PY_CMD% -m venv "%INSTALL_DIR%\.venv"
)
"%INSTALL_DIR%\.venv\Scripts\python.exe" -m pip install --upgrade pip >nul 2>&1
"%INSTALL_DIR%\.venv\Scripts\python.exe" -m pip install -r "%INSTALL_DIR%\requirements.txt"

set "TARGET_EXE=%INSTALL_DIR%\.venv\Scripts\pythonw.exe"
set "TARGET_ARGS=\"%INSTALL_DIR%\app.py\""
set "ICON_LOC=%INSTALL_DIR%\assets\pulseplot.ico,0"

:CREATE_SHORTCUT
echo [3/3] Creating Desktop & Start Menu shortcuts (updating existing if present)...
powershell -NoProfile -ExecutionPolicy Bypass -Command ^
  "$ws = New-Object -ComObject WScript.Shell; " ^
  "$paths = @([Environment]::GetFolderPath('Desktop') + '\%APP_NAME%.lnk', [Environment]::GetFolderPath('Programs') + '\%APP_NAME%.lnk'); " ^
  "foreach ($p in $paths) { " ^
  "  $sc = $ws.CreateShortcut($p); " ^
  "  $sc.TargetPath = '%TARGET_EXE%'; " ^
  "  $sc.Arguments = '%TARGET_ARGS%'; " ^
  "  $sc.WorkingDirectory = '%INSTALL_DIR%'; " ^
  "  $sc.IconLocation = '%ICON_LOC%'; " ^
  "  $sc.Save(); " ^
  "}"

echo.
echo Installation complete! Launch "%APP_NAME%" from your Desktop or Start Menu.
pause
