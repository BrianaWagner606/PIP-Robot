# ============================================================
#  Install PIP onto a Bedrock Dedicated Server, in its OWN world.
# ============================================================
# Safe + additive: only adds pip_robot_bp / pip_robot_rp and a new world folder.
# It NEVER touches your other add-ons (e.g. Study Quiz) or their world.
#
# Usage (from the PIP-Robot folder):
#   powershell -File tools\install-to-bds.ps1
#   powershell -File tools\install-to-bds.ps1 -Activate     # also switch the server to the PIP world
#
# Optional params:
#   -BdsPath "<path to your BDS>"   (defaults to your MinecraftBDS folder)
#   -WorldName "PIP"                (the new world to create for PIP)
# ============================================================
param(
  [string]$BdsPath = "",
  [string]$WorldName = "PIP",
  [switch]$Activate
)
$ErrorActionPreference = 'Stop'

$root = Split-Path -Parent $PSScriptRoot

# PIP pack identities (must match the manifests)
$BP_UUID = "5d9c1b33-1d2a-44df-b735-346deeb1262a"
$RP_UUID = "e60cbe34-a81b-4e16-ac20-02c0838589c1"

# Read a pack's version array straight from its manifest so the world's pack
# reference always matches what's installed (no hardcoded version to drift).
function Get-PackVersion($manifestPath) {
  $j = Get-Content $manifestPath -Raw | ConvertFrom-Json
  return "[" + ($j.header.version -join ", ") + "]"
}

function Fail($msg) { Write-Host "ERROR: $msg" -ForegroundColor Red; exit 1 }

# Write UTF-8 WITHOUT a BOM (Bedrock's JSON parser dislikes a BOM).
$NoBom = New-Object System.Text.UTF8Encoding($false)
function Write-Text($path, $text) { [System.IO.File]::WriteAllText($path, $text, $NoBom) }

# Resolve the BDS path: -BdsPath, else the remembered one, else ask.
if (-not $BdsPath) {
  $cfg = Join-Path $root 'bds-path.txt'
  if (Test-Path $cfg) { $BdsPath = (Get-Content $cfg -Raw).Trim() }
}
if (-not $BdsPath) { Fail "No BDS path. Pass -BdsPath '<folder containing bedrock_server.exe>' (or run start-pip.bat, which remembers it)." }
if (-not (Test-Path $BdsPath)) { Fail "BDS folder not found: $BdsPath  (pass -BdsPath '<path>')" }
foreach ($d in @('behavior_packs','resource_packs','worlds')) {
  if (-not (Test-Path (Join-Path $BdsPath $d))) { Fail "Doesn't look like a BDS (missing '$d') : $BdsPath" }
}

# 1) Build the server packs fresh
Write-Host "Building server packs..." -ForegroundColor Cyan
& (Join-Path $PSScriptRoot 'build-server.ps1') | Out-Null
$srcBp = Join-Path $root 'dist\bds-packs\behavior_packs\pip_robot_bp'
$srcRp = Join-Path $root 'dist\bds-packs\resource_packs\pip_robot_rp'
if (-not (Test-Path $srcBp)) { Fail "Server build missing: $srcBp" }

# 2) Copy the two PIP packs into the BDS (refresh if already there)
$dstBp = Join-Path $BdsPath 'behavior_packs\pip_robot_bp'
$dstRp = Join-Path $BdsPath 'resource_packs\pip_robot_rp'
if (Test-Path $dstBp) { Remove-Item $dstBp -Recurse -Force }
if (Test-Path $dstRp) { Remove-Item $dstRp -Recurse -Force }
Copy-Item $srcBp $dstBp -Recurse -Force
Copy-Item $srcRp $dstRp -Recurse -Force
Write-Host "Copied PIP packs into the BDS (study_quiz packs untouched)." -ForegroundColor Green

# 3) Create the PIP world folder + enable ONLY PIP on it
$world = Join-Path $BdsPath "worlds\$WorldName"
if (-not (Test-Path $world)) { New-Item -ItemType Directory -Path $world -Force | Out-Null }

$bpVer = Get-PackVersion (Join-Path $dstBp 'manifest.json')
$rpVer = Get-PackVersion (Join-Path $dstRp 'manifest.json')
$bpJson = "[ { ""pack_id"": ""$BP_UUID"", ""version"": $bpVer } ]"
$rpJson = "[ { ""pack_id"": ""$RP_UUID"", ""version"": $rpVer } ]"
Write-Text (Join-Path $world 'world_behavior_packs.json') $bpJson
Write-Text (Join-Path $world 'world_resource_packs.json') $rpJson
if (-not (Test-Path (Join-Path $world 'levelname.txt'))) {
  Write-Text (Join-Path $world 'levelname.txt') $WorldName
}
Write-Host "Created world '$WorldName' with PIP enabled." -ForegroundColor Green

# 4) Optionally point the server at the PIP world (backs up server.properties first)
$props = Join-Path $BdsPath 'server.properties'
if ($Activate) {
  if (Test-Path $props) {
    Copy-Item $props "$props.bak-pip" -Force
    $lines = Get-Content $props
    $current = ($lines | Where-Object { $_ -match '^level-name=' }) -replace '^level-name=',''
    Write-Text "$BdsPath\last-world.txt" $current
    $lines = $lines -replace '^level-name=.*', "level-name=$WorldName"
    Write-Text $props (($lines -join "`r`n") + "`r`n")
    Write-Host "Server now points at '$WorldName'. (Was '$current' - saved to last-world.txt; backup: server.properties.bak-pip)" -ForegroundColor Green
  }
}

Write-Host ""
Write-Host "DONE." -ForegroundColor Green
Write-Host "-------------------------------------------------------------" -ForegroundColor DarkGray
if (-not $Activate) {
  Write-Host "To PLAY PIP: set 'level-name=$WorldName' in $props, then start the server." -ForegroundColor Cyan
  Write-Host "To go back to Study Quiz: set 'level-name=TestMod'." -ForegroundColor Cyan
} else {
  Write-Host "Start the server (it will load '$WorldName')." -ForegroundColor Cyan
  Write-Host "To return to Study Quiz later: set 'level-name=TestMod' in server.properties." -ForegroundColor Cyan
}
Write-Host "Then: run tools\bridge\start-bridge.bat, open http://localhost:8080, and /scriptevent pip:spawn in game." -ForegroundColor Cyan
