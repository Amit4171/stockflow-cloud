# 14. Backup, restore and rollback

Detailed document: [../deployment/README.md](../deployment/README.md)
§4-6. Scripts are in `scripts/` (`backup.sh`, `restore.sh`, `backup.ps1`).

## Backups

```bash
# Linux / macOS / Git Bash
MONGO_URI="mongodb+srv://..." scripts/backup.sh

# Windows PowerShell
$env:MONGO_URI = "mongodb+srv://..."; .\scripts\backup.ps1
```

- **What you get:** `backups/<date-time>/` with one compressed file per
  collection and a `manifest.json` with the counts. It works on any MongoDB
  host and keeps exact data types.
- **When:** before every deploy with a migration, and at least daily.
- **Where:** **off the server** (Google Drive, S3, another disk). A backup
  next to the database is lost with it. Render's disk is temporary.
- **Privacy:** backups contain customer data. `backups/` is git-ignored;
  keep the copies private.
- **Atlas:** on M10 or higher, also switch on Atlas cloud backups. The free
  M0 tier has none.
- **Migrations:** a migration marked `backupFirst` also writes its own
  backup (`backups/pre-<name>-<time>/`) before changing data. On Render,
  download it or rely on your own backup.

## Restore

1. Stop the app (Render > Suspend) so nobody writes during the restore.
2. Back up what is there now.
3. Run:
   `MONGO_URI="..." scripts/restore.sh backups/<folder>`.
   Type `RESTORE` to confirm. It replaces the data in each collection that
   is in the backup.
4. Start the app, then check health, sign-in, Dashboard and Billing.

**Practise once on staging before you need it.** A restore that has never
been tried is not a plan.

## Rollback

| Situation | Action |
|---|---|
| Bad code, no data change | Render > service > Events > previous deploy > **Rollback** |
| The update ran a migration that changed data | restore the backup taken just before the deploy, then roll back the code |
| Only one company's data is wrong | restore the backup into a **separate** database, and copy that company's records across with care; never restore the whole production database for one customer |

All migrations so far are additive or reversible by restore. None deletes
customer data.

## Encryption key

Integration credentials in the backup are encrypted with `ENCRYPTION_KEY`. A
restore onto a server with a different key keeps the stock data, but each
company must re-enter its integration keys. Keep the key in a password
manager, separately from the backups.

## Recovery targets (suggested, with daily backups)

| Measure | Target |
|---|---|
| Data loss (RPO) | up to 24 h with daily script backups; minutes with Atlas continuous backup (M10+) |
| Time to restore (RTO) | about 1 h for a small database: suspend, restore, check |
