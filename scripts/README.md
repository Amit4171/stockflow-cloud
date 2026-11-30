# scripts

Helpers that run outside the web server.

| File | What it does |
|---|---|
| `backup.sh` / `backup.ps1` | full database backup to `backups/<date-time>/` (needs `MONGO_URI`) |
| `restore.sh` | puts a backup back - replaces current data, asks you to type RESTORE |
| `move-files.js` | moves source files with `git mv` and rewrites every import (used for the Stage 1 folder layout) |

The Node code behind them lives in `backend/src/scripts/` (`backup.js`,
`restore.js`, `migrate.js`, `seed.js`), and the same tasks are available as
npm commands from the repo root:

```
npm run migrate            # run pending database migrations
npm run migrate -- --status
npm run backup
npm run restore -- <folder> --yes
npm run seed               # demo data (never on production)
```

Step-by-step guide: `docs/deployment/README.md`.
