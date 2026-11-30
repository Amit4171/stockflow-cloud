#!/usr/bin/env bash
# Full database backup to ./backups/<date-time>/ (or the folder you pass).
#
#   MONGO_URI="mongodb+srv://..." scripts/backup.sh
#   MONGO_URI="..." scripts/backup.sh /path/to/folder
#
# Run it before every deploy that has a migration, and on a schedule (cron,
# Render cron job). Then copy the folder somewhere off the server - a backup
# that lives next to the database is lost with it.
set -euo pipefail
cd "$(dirname "$0")/.."
: "${MONGO_URI:?Set MONGO_URI to the database to back up}"
if [ $# -gt 0 ]; then
  npm run --silent backup -- --out "$1"
else
  npm run --silent backup
fi
