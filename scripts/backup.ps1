# Windows version of scripts/backup.sh.
#   $env:MONGO_URI = "mongodb+srv://..."; .\scripts\backup.ps1
param([string]$Out)
$ErrorActionPreference = "Stop"
Set-Location (Join-Path $PSScriptRoot "..")
if (-not $env:MONGO_URI) { throw "Set MONGO_URI to the database to back up" }
if ($Out) { npm run --silent backup -- --out $Out } else { npm run --silent backup }
