Write-Host "============================================================"
Write-Host "  play2TV - Native Messaging Host Installer"
Write-Host "============================================================"
Write-Host ""

$extId = Read-Host -Prompt "Step 1: Enter your extension ID from chrome://extensions"

if ([string]::IsNullOrWhiteSpace($extId)) {
    Write-Host "Error: Extension ID cannot be empty!" -ForegroundColor Red
    exit 1
}

Write-Host ""
Write-Host "Step 2: Installing Native Messaging Host..."
Write-Host ""

$hostName = "com.play2tv.ssdp"
$extDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$cmdPath = Join-Path $extDir "ssdp-scanner.cmd"
$manifestDir = "$env:LOCALAPPDATA\Google\Chrome\User Data\NativeMessagingHosts"

if (-not (Test-Path $manifestDir)) {
    New-Item -ItemType Directory -Path $manifestDir -Force | Out-Null
}

$manifest = @{
    name = $hostName
    description = "SSDP DLNA device scanner for play2TV"
    path = $cmdPath
    type = "stdio"
    allowed_origins = @("chrome-extension://$extId/")
}

$manifestPath = Join-Path $manifestDir "$hostName.json"
$manifest | ConvertTo-Json -Compress | Set-Content -Path $manifestPath -Encoding UTF8

$regPath = "HKCU:\Software\Google\Chrome\NativeMessagingHosts\$hostName"
if (-not (Test-Path $regPath)) {
    New-Item -Path $regPath -Force | Out-Null
}
Set-ItemProperty -Path $regPath -Name "(default)" -Value $manifestPath

Write-Host "  Manifest: $manifestPath" -ForegroundColor Green
Write-Host "  Registry: $regPath" -ForegroundColor Green

Write-Host ""
Write-Host "Verifying manifest content..."
$raw = Get-Content $manifestPath -Raw
Write-Host "  $raw" -ForegroundColor Gray

Write-Host ""
Write-Host "============================================================"
Write-Host "  SUCCESS!" -ForegroundColor Green
Write-Host "============================================================"
Write-Host ""
Write-Host "IMPORTANT: Now do the following:"
Write-Host "  1. Close ALL Chrome windows completely"
Write-Host "  2. Open Chrome again"
Write-Host "  3. Go to chrome://extensions, find play2TV, click refresh"
Write-Host "  4. Open any webpage, click play2TV icon, click SCAN"
Write-Host ""
Write-Host "To uninstall, run:"
Write-Host "  Remove-Item -Path '$regPath' -Recurse -Force"
Write-Host "  Remove-Item -Path '$manifestPath' -Force"
Write-Host ""

Read-Host -Prompt "Press Enter to exit"
