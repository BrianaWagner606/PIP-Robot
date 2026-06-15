# ============================================================
#  PIP one-click play: bridge + browser editor + dedicated server
# ============================================================
# Refreshes PIP on your BDS (own world), switches the server to the PIP world,
# starts the editor bridge + browser, runs the server, and switches the world
# BACK when you stop the server — so your Study Quiz world is unaffected.
# ============================================================
param([string]$BdsPath)
$ErrorActionPreference = 'Stop'

$root = Split-Path -Parent $PSScriptRoot           # ...\PIP-Robot
$cfg  = Join-Path $root 'bds-path.txt'
$prevFile = Join-Path $root 'bds-prev-world.txt'

function Find-Bds {
  param([string]$p)
  if ($p -and (Test-Path (Join-Path $p 'bedrock_server.exe'))) { return $p }
  if (Test-Path $cfg) {
    $saved = (Get-Content $cfg -Raw).Trim()
    if (Test-Path (Join-Path $saved 'bedrock_server.exe')) { return $saved }
  }
  # default guesses: the known MinecraftBDS locations
  foreach ($guess in @(
      "C:\Users\bjw25\OneDrive\Desktop\Projects\MinecraftBDS",
      "C:\Users\bjw25\OneDrive\Desktop\MinecraftBDS")) {
    if (Test-Path (Join-Path $guess 'bedrock_server.exe')) { return $guess }
  }
  return $null
}

$BdsPath = Find-Bds $BdsPath
while (-not $BdsPath) {
  Write-Host ""
  $entry = Read-Host "Paste the folder that contains bedrock_server.exe"
  $entry = $entry.Trim('"')
  if (Test-Path (Join-Path $entry 'bedrock_server.exe')) { $BdsPath = $entry }
  else { Write-Host "  [X] No bedrock_server.exe there - try again." -ForegroundColor Red }
}
Set-Content $cfg $BdsPath -Encoding ascii
Write-Host "Using server: $BdsPath" -ForegroundColor DarkGray

# 1) Refresh PIP on the BDS (copies packs, ensures a separate 'PIP' world)
Write-Host "Installing/refreshing PIP on the server..." -ForegroundColor Cyan
& (Join-Path $PSScriptRoot 'install-to-bds.ps1') -BdsPath $BdsPath | Out-Null

# 2) Switch the server to the PIP world, remembering the current one
$props = Join-Path $BdsPath 'server.properties'
function Get-Level { (((Get-Content $props) | Where-Object { $_ -match '^level-name=' }) -replace '^level-name=','').Trim() }
function Set-Level([string]$name) { (Get-Content $props) -replace '^level-name=.*', "level-name=$name" | Set-Content $props -Encoding ascii }

$cur = Get-Level
if ($cur -eq 'PIP') {
  $prev = if (Test-Path $prevFile) { (Get-Content $prevFile -Raw).Trim() } else { 'TestMod' }
} else {
  $prev = $cur
  Set-Content $prevFile $prev -Encoding ascii
}
Set-Level 'PIP'
Write-Host "Server world -> PIP   (will switch back to '$prev' when you stop)" -ForegroundColor Green

# The browser bridge uses @minecraft/server-net (a -beta module), which only
# loads if the world has the "Beta APIs" experiment ON. Fresh BDS worlds don't
# have it, so ensure it here (idempotent).
$pipLevel = Join-Path $BdsPath 'worlds\PIP\level.dat'
if (-not (Test-Path $pipLevel)) {
  # First run: seed a valid, experiment-enabled level.dat from the previous world
  $seed = Join-Path $BdsPath "worlds\$prev\level.dat"
  if (Test-Path $seed) {
    Copy-Item $seed $pipLevel -Force
    Copy-Item $seed "${pipLevel}_old" -Force -ErrorAction SilentlyContinue
  }
}
if (Test-Path $pipLevel) {
  & node (Join-Path $root 'tools\enable-beta-apis.mjs') $pipLevel | Out-Null
  Write-Host "Beta APIs experiment ensured on the PIP world." -ForegroundColor Green
} else {
  Write-Host "Note: PIP world's level.dat not found yet - it'll generate on first start." -ForegroundColor Yellow
}

# 3) Start the editor bridge in its own window + open the browser
Write-Host "Starting the code-editor bridge..." -ForegroundColor Cyan
Start-Process -FilePath 'cmd.exe' `
  -ArgumentList '/k','title PIP Bridge && node server.js' `
  -WorkingDirectory (Join-Path $root 'tools\bridge')
Start-Sleep -Seconds 2
Start-Process 'http://localhost:8080'

Write-Host ""
Write-Host "============================================================" -ForegroundColor DarkGray
Write-Host "  1) Wait for the SERVER window to finish loading." -ForegroundColor White
Write-Host "  2) In Minecraft, join:  127.0.0.1" -ForegroundColor White
Write-Host "  3) In game:  /scriptevent pip:spawn" -ForegroundColor White
Write-Host "  4) Write code in the browser (http://localhost:8080) and Run." -ForegroundColor White
Write-Host "  To finish: type  stop  in the server window (world auto-restores)." -ForegroundColor Yellow
Write-Host "============================================================" -ForegroundColor DarkGray
Write-Host ""

try {
  # 4) Run the server here and wait until it closes
  Start-Process -FilePath (Join-Path $BdsPath 'bedrock_server.exe') -WorkingDirectory $BdsPath -Wait
} finally {
  # 5) Always put the server's world back the way it was
  Set-Level $prev
  Write-Host ""
  Write-Host "Restored server world -> $prev  (Study Quiz is back to normal)." -ForegroundColor Green
  Write-Host "You can close the PIP Bridge window now." -ForegroundColor DarkGray
}
