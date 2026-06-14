# Builds the DEDICATED-SERVER packs (with the browser-IDE bridge) as ready-to-copy
# folders under dist/bds-packs/. Copy these into your Bedrock Dedicated Server.
$ErrorActionPreference = 'Stop'

$root  = Split-Path -Parent $PSScriptRoot
$out   = Join-Path $root 'dist/bds-packs'
$bpOut = Join-Path $out 'behavior_packs/pip_robot_bp'
$rpOut = Join-Path $out 'resource_packs/pip_robot_rp'

if (Test-Path $out) { Remove-Item $out -Recurse -Force }
New-Item -ItemType Directory -Path $bpOut -Force | Out-Null
New-Item -ItemType Directory -Path $rpOut -Force | Out-Null

# Behavior pack: copy everything, then use the SERVER manifest as manifest.json
Copy-Item (Join-Path $root 'pip_robot_bp/*') $bpOut -Recurse -Force
Remove-Item (Join-Path $bpOut 'manifest.json') -Force -ErrorAction SilentlyContinue
Remove-Item (Join-Path $bpOut 'manifest.server.json') -Force -ErrorAction SilentlyContinue
Copy-Item (Join-Path $root 'pip_robot_bp/manifest.server.json') (Join-Path $bpOut 'manifest.json') -Force

# Resource pack: copy as-is
Copy-Item (Join-Path $root 'pip_robot_rp/*') $rpOut -Recurse -Force

Write-Host "Built server packs -> $out" -ForegroundColor Green
Write-Host "Next: copy 'behavior_packs\pip_robot_bp' and 'resource_packs\pip_robot_rp' into your BDS," -ForegroundColor Cyan
Write-Host "      enable both on a world, run tools\bridge\start-bridge.bat, open http://localhost:8080" -ForegroundColor Cyan
