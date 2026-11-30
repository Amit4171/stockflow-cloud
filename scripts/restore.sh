#!/usr/bin/env bash
# Put a backup back. This REPLACES the current data in MONGO_URI.
#
#   MONGO_URI="..." scripts/restore.sh backups/2026-11-13T10-00-00-000Z
#
# Steps: stop the API, take a fresh backup of what is there now (in case you
# need it), restore, start the API, check a few screens.
set -euo pipefail
cd "$(dirname "$0")/.."
: "${MONGO_URI:?Set MONGO_URI to the database to restore into}"
FROM="${1:?Give the backup folder to restore}"
echo "This will REPLACE all data in the target database with $FROM."
read -r -p "Type RESTORE to continue: " answer
[ "$answer" = "RESTORE" ] || { echo "Cancelled."; exit 1; }
npm run --silent restore -- "$FROM" --yes
