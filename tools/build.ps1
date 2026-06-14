# Packages the two packs into dist/PIP-Robot.mcaddon for one-click import.
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem

$root = Split-Path -Parent $PSScriptRoot
$dist = Join-Path $root 'dist'
if (-not (Test-Path $dist)) { New-Item -ItemType Directory -Path $dist | Out-Null }
$zip = Join-Path $dist 'PIP-Robot.mcaddon'
if (Test-Path $zip) { Remove-Item $zip -Force }

$archive = [System.IO.Compression.ZipFile]::Open($zip, [System.IO.Compression.ZipArchiveMode]::Create)
try {
    # Files that belong only to the dedicated-server build (would pull in
    # @minecraft/server-net, which single-player doesn't have).
    $serverOnly = @(
        'pip_robot_bp/manifest.server.json',
        'pip_robot_bp/scripts/bridge.js',
        'pip_robot_bp/scripts/server-main.js'
    )
    foreach ($pack in @('pip_robot_bp', 'pip_robot_rp')) {
        Get-ChildItem -Path (Join-Path $root $pack) -Recurse -File | ForEach-Object {
            $rel = $_.FullName.Substring($root.Length + 1).Replace('\', '/')
            if ($serverOnly -contains $rel) { return }
            [void][System.IO.Compression.ZipFileExtensions]::CreateEntryFromFile($archive, $_.FullName, $rel)
        }
    }
} finally {
    $archive.Dispose()
}
Write-Host "Built $zip" -ForegroundColor Green
