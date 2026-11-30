# deploy

How StockFlow Cloud is hosted. Secrets are never committed - they are typed
into the hosting dashboard.

| File | What |
|---|---|
| `../render.yaml` | Render blueprint: one web service (API + built frontend) |
| `../Dockerfile` | container image, for any other host or a VPS |
| `../scripts/backup.sh`, `restore.sh`, `backup.ps1` | database backup and restore |

Full steps, the environment variable list and the rollback plan are in
`docs/deployment/README.md`.
