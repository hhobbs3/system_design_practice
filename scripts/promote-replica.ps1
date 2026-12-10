# Stop one site's primary and promote that site's replica. This ends streaming
# replication inside that site. The web tier still sends writes to postgres-primary.
param(
  [switch]$Yes,
  [ValidateSet("east", "west")]
  [string]$Site = "east"
)

$ErrorActionPreference = "Stop"
Set-Location (Split-Path -Parent $PSScriptRoot)

$Peer = $(if ($Site -eq "east") { "west" } else { "east" })
$env:SITE = $Site
$env:PEER = $Peer
$compose = @("-p", $Site, "-f", "sites/docker-compose.yml")

if (-not $Yes) {
  Write-Host "This stops postgres-primary on $Site and promotes postgres-replica."
  Write-Host "The promoted server stops following the old primary. App writes still target postgres-primary, so edits on $Site fail until that site is rebuilt."
  Write-Host "Run: .\scripts\promote-replica.ps1 -Site $Site -Yes"
  exit 1
}

Write-Host "Recovery flag before promotion (t means this server is still a replica):"
docker compose @compose exec -T postgres-replica psql -U directory -d directory -tAc "SELECT pg_is_in_recovery();"

Write-Host "Stopping postgres-primary on $Site."
docker compose @compose stop postgres-primary

Write-Host "Promoting postgres-replica."
docker compose @compose exec -T postgres-replica psql -U directory -d directory -c "SELECT pg_promote(true, 60);"

$recovery = docker compose @compose exec -T postgres-replica psql -U directory -d directory -tAc "SELECT pg_is_in_recovery();"
Write-Host "Recovery flag after promotion: $($recovery.Trim())"
if ($recovery -notmatch "f") {
  Write-Error "Promotion did not finish. pg_is_in_recovery() is still true."
}

Write-Host ""
Write-Host "postgres-replica on $Site is now a primary. It will not catch up from postgres-primary again."
Write-Host "List reads, and profile reads that miss Redis, still use postgres-replica. A cached profile is served from Redis. Writes still go to postgres-primary, which is stopped, so an edit on $Site fails."
Write-Host "The other site is unchanged. Rebuild $Site (this deletes that site's database volumes):"
Write-Host "  `$env:SITE = '$Site'; `$env:PEER = '$Peer'"
Write-Host "  docker compose -p $Site -f sites/docker-compose.yml down -v"
Write-Host "  docker compose -p $Site -f sites/docker-compose.yml up --build -d"
