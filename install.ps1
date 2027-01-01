# SD Dynamics ERP - One-line PowerShell Web Installer
# Usage: irm https://raw.githubusercontent.com/veeranki97/sd-dynamics-erp/main/install.ps1 | iex

$ErrorActionPreference = 'Stop'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

Write-Host ''
Write-Host '============================================================' -ForegroundColor Cyan
Write-Host '   SD Dynamics ERP - Fast One-Click Installer' -ForegroundColor Cyan
Write-Host '============================================================' -ForegroundColor Cyan
Write-Host ''

$installDir = Join-Path $env:LOCALAPPDATA 'Programs\SD Dynamics'
$releaseApi = 'https://api.github.com/repos/veeranki97/sd-dynamics-erp/releases/latest'
$rel = Invoke-RestMethod -Uri $releaseApi -Headers @{ 'User-Agent' = 'SDDynamics-Installer' } -TimeoutSec 20

# Prefer the full Windows Setup .exe (includes node_modules + WebView2 launcher)
$exeAsset = $rel.assets | Where-Object { $_.name -like '*Setup*.exe' -or $_.name -like '*.exe' } | Select-Object -First 1
if ($exeAsset) {
    $tmpExe = Join-Path $env:TEMP ("SD-Dynamics-Setup-" + [Guid]::NewGuid().ToString('N') + ".exe")
    try {
        Write-Host "-> Downloading full installer: $($exeAsset.name)..." -ForegroundColor Yellow
        Invoke-WebRequest -Uri $exeAsset.browser_download_url -OutFile $tmpExe -UseBasicParsing
        Write-Host "-> Launching SD Dynamics Setup Wizard..." -ForegroundColor Green
        Start-Process -FilePath $tmpExe -Wait
        Write-Host ''
        Write-Host '============================================================' -ForegroundColor Cyan
        Write-Host '   SD Dynamics ERP Installation Complete!' -ForegroundColor Green
        Write-Host '============================================================' -ForegroundColor Cyan
        Write-Host ''
        exit 0
    } catch {
        Write-Host "-> Setup .exe failed: $($_.Exception.Message). Falling back to ZIP install..." -ForegroundColor Yellow
    } finally {
        if (Test-Path $tmpExe) { Remove-Item $tmpExe -Force -ErrorAction SilentlyContinue }
    }
}

# Fallback: resolve latest release update ZIP dynamically and install dependencies
$zipAsset = $rel.assets | Where-Object { $_.name -like '*update*.zip' -or $_.name -like '*.zip' } | Select-Object -First 1
if (-not $zipAsset) { throw "No Setup .exe or ZIP asset found on latest release $($rel.tag_name). Download manually from https://github.com/veeranki97/sd-dynamics-erp/releases/latest" }
$zipUrl = $zipAsset.browser_download_url
$tmpZip = Join-Path $env:TEMP "SD-Dynamics-Setup-$([Guid]::NewGuid().ToString('N')).zip"
$tmpExtract = Join-Path $env:TEMP "SD-Dynamics-Extract-$([Guid]::NewGuid().ToString('N'))"

try {
    Write-Host "-> Target install folder: $installDir"
    if (-not (Test-Path $installDir)) {
        New-Item -ItemType Directory -Path $installDir -Force | Out-Null
    }

    Write-Host '-> Downloading latest SD Dynamics release ZIP...' -ForegroundColor Yellow
    Invoke-WebRequest -Uri $zipUrl -OutFile $tmpZip -UseBasicParsing

    Write-Host '-> Extracting files...' -ForegroundColor Yellow
    Expand-Archive -Path $tmpZip -DestinationPath $tmpExtract -Force

    # If the zip has a nested root folder, copy its contents
    $extractedItems = Get-ChildItem -Path $tmpExtract
    if ($extractedItems.Count -eq 1 -and $extractedItems[0].PSIsContainer) {
        $sourceDir = $extractedItems[0].FullName
    } else {
        $sourceDir = $tmpExtract
    }

    Copy-Item -Path "$sourceDir\*" -Destination $installDir -Recurse -Force
    Write-Host '-> Application files placed successfully.' -ForegroundColor Green
} catch {
    Write-Host "-> Download or extraction failed: $($_.Exception.Message)" -ForegroundColor Red
    Write-Host 'Falling back to local setup if already inside repo...'
    $installDir = $PSScriptRoot
} finally {
    if (Test-Path $tmpZip) { Remove-Item $tmpZip -Force -ErrorAction SilentlyContinue }
    if (Test-Path $tmpExtract) { Remove-Item $tmpExtract -Recurse -Force -ErrorAction SilentlyContinue }
}

$systemDir = Join-Path $installDir '_system'
$scriptCandidates = @(
    (Join-Path $installDir '_system-scripts\install-windows.ps1'),
    (Join-Path $systemDir '_system-scripts\install-windows.ps1'),
    (Join-Path $systemDir 'install-windows.ps1')
)
$installWinScript = $scriptCandidates | Where-Object { Test-Path $_ } | Select-Object -First 1

if ($installWinScript) {
    Write-Host "-> Running local dependency configuration ($installWinScript)..." -ForegroundColor Yellow
    & powershell.exe -ExecutionPolicy Bypass -File $installWinScript
} elseif ((Test-Path (Join-Path $systemDir 'package.json')) -and (Get-Command npm -ErrorAction SilentlyContinue)) {
    Write-Host '-> Installing runtime dependencies (npm install --omit=dev)...' -ForegroundColor Yellow
    Push-Location $systemDir
    try { & npm install --omit=dev --no-audit --no-fund } finally { Pop-Location }
} else {
    Write-Host "-> Note: Install Node.js LTS or use the Setup .exe from GitHub Releases to complete setup." -ForegroundColor Yellow
}

Write-Host ''
Write-Host '============================================================' -ForegroundColor Cyan
Write-Host '   SD Dynamics ERP Installation Complete!' -ForegroundColor Green
Write-Host '============================================================' -ForegroundColor Cyan
Write-Host ''
