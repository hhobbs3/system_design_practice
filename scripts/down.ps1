# Stop the router project and both sites. -Volumes also drops the database volumes.
param(
  [switch]$Volumes
)

$ErrorActionPreference = "Stop"
Set-Location (Split-Path -Parent $PSScriptRoot)

docker compose -p directory -f docker-compose.yml down
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

$volumeFlag = @()
if ($Volumes) { $volumeFlag = @("-v") }

$env:SITE = "east"
$env:PEER = "west"
docker compose -p east -f sites/docker-compose.yml down @volumeFlag
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

$env:SITE = "west"
$env:PEER = "east"
docker compose -p west -f sites/docker-compose.yml down @volumeFlag
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

docker network rm directory_backbone 2>$null | Out-Null
Write-Host "Stopped east, west, and the public tier."
if ($Volumes) {
  Write-Host "Database volumes for both sites were removed."
}
