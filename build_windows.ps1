# Build standalone Windows native desktop app (dist\PulsePlot\PulsePlot.exe)
# and Windows Installer (release\PulsePlot-<version>-Windows-Setup.exe) if Inno Setup 6 is installed.
$ErrorActionPreference = "Stop"
Set-Location $PSScriptRoot

$Version = (Get-Content "VERSION" -Raw).Trim()

python -m pip install --upgrade pywebview pyinstaller

python -m PyInstaller `
  --noconfirm `
  --clean `
  --windowed `
  --name "PulsePlot" `
  --icon "assets\pulseplot.ico" `
  --version-file "installer\windows\version_info.txt" `
  --add-data "index.html;." `
  --add-data "styles.css;." `
  --add-data "VERSION;." `
  --add-data "THIRD_PARTY_LICENSES.txt;." `
  --add-data "assets;assets" `
  --add-data "src;src" `
  --add-data "vendor;vendor" `
  app.py

Write-Host ""
Write-Host "Build complete: dist\PulsePlot\PulsePlot.exe" -ForegroundColor Green

$iscc = @(
  (Get-Command iscc -ErrorAction SilentlyContinue | Select-Object -ExpandProperty Source),
  "C:\Program Files (x86)\Inno Setup 6\ISCC.exe",
  "C:\Program Files\Inno Setup 6\ISCC.exe"
) | Where-Object { $_ -and (Test-Path $_) } | Select-Object -First 1

if ($iscc) {
  & $iscc "/DAppVersion=$Version" "installer\windows\pulseplot.iss"
  Write-Host "Installer complete: release\PulsePlot-$Version-Windows-Setup.exe" -ForegroundColor Green
} else {
  Write-Host "Note: Inno Setup 6 not found locally. Install via 'winget install JRSoftware.InnoSetup' or push a v* tag to build on GitHub Actions." -ForegroundColor Yellow
}
