param(
  [Parameter(Mandatory = $true)]
  [string]$Version
)

$ErrorActionPreference = "Stop"
Set-Location $PSScriptRoot

$cleanVer = $Version.Trim().TrimStart('v', 'V')
if ($cleanVer -notmatch '^\d+\.\d+\.\d+$') {
  throw "Version must be in X.Y.Z format (e.g. 1.0.1)"
}

$parts = $cleanVer.Split('.')
$tuple = "$($parts[0]), $($parts[1]), $($parts[2]), 0"

$utf8NoBom = New-Object System.Text.UTF8Encoding($false)

# Update VERSION file (no BOM - PowerShell 5.1 Set-Content -Encoding UTF8 adds a BOM)
[System.IO.File]::WriteAllText((Join-Path $PSScriptRoot "VERSION"), $cleanVer, $utf8NoBom)

# Update Windows version_info.txt
$viPath = "installer\windows\version_info.txt"
$viFullPath = Join-Path $PSScriptRoot $viPath
$vi = Get-Content -Path $viFullPath -Raw -Encoding UTF8
$vi = $vi -replace 'filevers=\([^)]+\)', "filevers=($tuple)"
$vi = $vi -replace 'prodvers=\([^)]+\)', "prodvers=($tuple)"
$vi = $vi -replace "StringStruct\(u'FileVersion', u'[^']+'\)", "StringStruct(u'FileVersion', u'$cleanVer.0')"
$vi = $vi -replace "StringStruct\(u'ProductVersion', u'[^']+'\)", "StringStruct(u'ProductVersion', u'$cleanVer')"
[System.IO.File]::WriteAllText($viFullPath, $vi, $utf8NoBom)

git add VERSION $viPath
git commit -m "Release v$cleanVer"
git push origin main
git tag "v$cleanVer"
git push origin "v$cleanVer"

Write-Host ""
Write-Host "Released v$cleanVer! Check GitHub Actions & Releases." -ForegroundColor Green
