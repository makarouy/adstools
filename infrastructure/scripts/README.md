# Operations scripts

Run from anywhere; each script works from the repository root and talks to the
stack through `docker compose -f docker-compose.yml -f docker-compose.prod.yml`
(override with `COMPOSE="docker compose …"`).

| Script | What it does |
| --- | --- |
| `backup-db.sh` | `pg_dump` (custom format) of the live database → `backups/adstools-db-<UTC>.dump` + `.sha256`. Removes dumps older than `BACKUP_KEEP_DAYS` (14). |
| `restore-db.sh <dump>` | Verifies the checksum and restores into a **separate** database (`adstools_restore`). `--target <db>` picks another name; `--production` replaces the live database and refuses while api/worker run. |
| `verify-backup.sh` | Restore drill: fresh backup → scratch database → exact row-count comparison of every table → drop scratch. Non-zero exit on any difference. CI runs it against the e2e stack. |

Nightly backup with cron (as the deploy user):

```cron
15 3 * * * cd /opt/adstools && infrastructure/scripts/backup-db.sh >> backups/backup.log 2>&1
```

Copy `backups/` off the server (encrypted) — a backup on the same disk doesn't
survive losing the server. Uploaded media is in object storage, not in the dump.
