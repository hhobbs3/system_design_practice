# Start the backbone, the east project, the west project, and the public tier.
# East builds directory-web:step10. West runs that same tag.
$ErrorActionPreference = "Stop"
Set-Location (Split-Path -Parent $PSScriptRoot)

$ErrorActionPreference = "Continue"
docker network inspect directory_backbone *> $null
$networkMissing = $LASTEXITCODE -ne 0
$ErrorActionPreference = "Stop"
if ($networkMissing) {
  docker network create directory_backbone | Out-Null
}

Write-Host "Building directory-web:step10 and starting east."
$env:SITE = "east"
$env:PEER = "west"
docker compose -p east -f sites/docker-compose.yml up --build -d
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

Write-Host "Starting west on directory-web:step10."
$env:SITE = "west"
$env:PEER = "east"
docker compose -p west -f sites/docker-compose.yml up -d
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

Write-Host "Starting the router, the edge, the origin, and the queue."
docker compose -p directory -f docker-compose.yml up --build -d
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

Write-Host ""
Write-Host "Site:   http://localhost:8080"
Write-Host "Health: http://localhost:8080/health"
Write-Host "Edge:   http://localhost:8081"
Write-Host "Origin: http://localhost:8082"
Write-Host "Queue:  http://localhost:15672  (directory / directory)"
Write-Host ""
Write-Host "Stop everything with .\scripts\down.ps1"
