# Stop the primary and promote the replica. This ends streaming replication.
# The web tier still sends writes to postgres-primary, which is stopped.
# Restore the pair with: docker compose down -v; docker compose up --build
param(
  [switch]$Yes
)

$ErrorActionPreference = "Stop"
Set-Location (Split-Path -Parent $PSScriptRoot)

if (-not $Yes) {
  Write-Host "This stops postgres-primary and promotes postgres-replica."
  Write-Host "The promoted server stops following the old primary. App writes still target postgres-primary, so edits fail until the stack is rebuilt."
  Write-Host "Run: .\scripts\promote-replica.ps1 -Yes"
  exit 1
}

Write-Host "Recovery flag before promotion (t means this server is still a replica):"
docker compose exec -T postgres-replica psql -U directory -d directory -tAc "SELECT pg_is_in_recovery();"

Write-Host "Stopping postgres-primary."
docker compose stop postgres-primary

Write-Host "Promoting postgres-replica."
docker compose exec -T postgres-replica psql -U directory -d directory -c "SELECT pg_promote(true, 60);"

$recovery = docker compose exec -T postgres-replica psql -U directory -d directory -tAc "SELECT pg_is_in_recovery();"
Write-Host "Recovery flag after promotion: $($recovery.Trim())"
if ($recovery -notmatch "f") {
  Write-Error "Promotion did not finish. pg_is_in_recovery() is still true."
}

Write-Host ""
Write-Host "postgres-replica is now a primary. It will not catch up from postgres-primary again."
Write-Host "List reads, and profile reads that miss Redis, still use postgres-replica. A cached profile is served from Redis. Writes still go to postgres-primary, which is stopped, so an edit fails."
Write-Host "Rebuild the replicated pair (this deletes both database volumes):"
Write-Host "  docker compose down -v"
Write-Host "  docker compose up --build"
