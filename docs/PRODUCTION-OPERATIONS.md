# Production operations runbook

This runbook is based on the repository's `.env.example`, `docker-compose.yml`, `docker-compose.prod.yml`, Dockerfiles, Caddy configuration, `infrastructure/scripts/`, and the API's health and admin endpoints. It documents procedures; it does not assert that any particular server has been deployed or verified.

## 1. Required configuration

Start from `.env.example` and the production overlay in `docker-compose.prod.yml`. At minimum, set:

- `NODE_ENV=production`
- `DOMAIN`, `ACME_EMAIL`
- `APP_URL`, `API_URL`, `NEXT_PUBLIC_API_URL`
- `POSTGRES_PASSWORD`
- `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET`
- `TOKEN_ENCRYPTION_KEY`
- `S3_ENDPOINT`, `S3_REGION`, `S3_BUCKET`, `S3_ACCESS_KEY`, `S3_SECRET_KEY`
- `MEDIA_PUBLIC_BASE_URL` to a publicly reachable HTTPS origin
- Provider credentials only for integrations being enabled: `META_APP_ID`, `META_APP_SECRET`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `TIKTOK_CLIENT_KEY`, `TIKTOK_CLIENT_SECRET`

Generate unique secrets with a cryptographically secure generator such as `openssl rand -hex 32`. Keep the same `TOKEN_ENCRYPTION_KEY` for the lifetime of stored encrypted provider credentials. Losing or rotating it without a planned re-encryption process makes existing encrypted credentials unreadable.

Never commit `.env`, OAuth tokens, payment secrets, database dumps, or object-storage credentials. Restrict access to the deployment user and use encrypted off-host backups.

## 2. Network and HTTPS

- Expose only SSH and the configured public HTTP/HTTPS ports at the VPS firewall.
- Do not expose PostgreSQL, Redis, or the private S3 API directly to the public internet.
- Use the Caddy production overlay for HTTPS and automatic certificate renewal.
- Set `APP_URL` and `API_URL` to the public HTTPS origin; set `NEXT_PUBLIC_API_URL` to the public API origin plus `/v1`.
- `MEDIA_PUBLIC_BASE_URL` must be reachable by Meta/Instagram from outside the VPS. A localhost, RFC1918, or otherwise private URL is not suitable for provider-side media fetching.
- Register the exact redirect and callback URLs shown in **Admin → Deployment**. They are generated from `API_URL` by `apps/api/src/social/callback-urls.ts`, the same function the OAuth flows use. There are five: the Meta OAuth redirect, the Meta deauthorize callback, the Meta data-deletion request URL, the Google redirect and the TikTok redirect. Configure provider app domains, review status and requested permissions in each provider console as well.

## 3. Deployment and startup

The production overlay documents the intended service set. From the repository root, after creating `.env` and pointing DNS at the VPS:

```bash
docker compose -f docker-compose.yml -f docker-compose.prod.yml \
  up -d --build postgres redis storage storage-init api web worker caddy
```

The production overlay uses Caddy for public HTTPS; do not start the base `nginx` service alongside it. The bundled SeaweedFS `storage` and `storage-init` services are optional only when an external S3-compatible service is configured and the storage profile is not needed.

## 4. Database migrations


Before every deployment that changes Prisma schema:

1. Take and verify a database backup.
2. Deploy the new application image.
3. Run the committed migrations from the API image. The Prisma CLI is installed at the workspace root:

```bash
docker compose -f docker-compose.yml -f docker-compose.prod.yml \
  exec api sh -c "cd /app/packages/database && ./node_modules/.bin/prisma migrate deploy --schema prisma/schema.prisma"
```

Do not use `prisma migrate reset` in production. Do not use `db push` as a substitute for the committed migration history. Review migration SQL before deployment. Every migration added on `refactor/posting-architecture` is additive and guarded with `IF NOT EXISTS`:
- `20261217120000_social_oauth_states`
- `20261217130000_social_data_deletion_requests`
- `20261217140000_provider_scope_diagnostics`
- `20261218090000_oauth_state_reconsent`
- `20261219090000_publish_job_recovery`
- `20261220090000_media_import_tracking`

## 5. PostgreSQL backup and restore

Scripts live in `infrastructure/scripts/` (see its README) and drive the running stack through Docker Compose:

```bash
infrastructure/scripts/backup-db.sh        # → backups/adstools-db-<UTC>.dump + .sha256, prunes > BACKUP_KEEP_DAYS (14)
infrastructure/scripts/verify-backup.sh    # restore drill: backup → scratch DB → exact row counts per table → drop scratch
infrastructure/scripts/restore-db.sh <dump>                # restore into a separate database "adstools_restore"
infrastructure/scripts/restore-db.sh <dump> --production   # replace the live database (api and worker must be stopped)
```

- `backup-db.sh` writes a `pg_dump` custom-format archive, rejects output that isn't one, and stores a SHA-256 checksum.
- `restore-db.sh` verifies the checksum first. It refuses `--target` set to the live database, and refuses `--production` while `api` or `worker` is running.
- CI runs `verify-backup.sh` against the full e2e stack on every push, so the backup and restore path is exercised, not just documented.

Nightly backup (as the deploy user):

```cron
15 3 * * * cd /opt/adstools && infrastructure/scripts/backup-db.sh >> backups/backup.log 2>&1
```

Copy backups off the server, encrypted, and define retention appropriate to your legal obligations. A backup on the same disk doesn't survive losing the server.

Production restore:
1. `docker compose -f docker-compose.yml -f docker-compose.prod.yml stop api worker`.
2. `restore-db.sh <dump> --production`.
3. Start `api` and `worker`.
4. Check `GET /v1/health/ready` and Admin → Deployment.

Rehearse with the default (separate database) mode first.

## 6. Redis and object storage

- Compose config enables Redis append-only persistence and mounts `redis_data`. This is queue recovery support, not a substitute for database backups.
- PostgreSQL uses the `postgres_data` volume.
- Bundled SeaweedFS uses `storage_data`; external S3-compatible storage has its own lifecycle and backup policy.
- Back up media objects separately from PostgreSQL. A database dump alone does not contain uploaded media bytes.
- Test object restore and ensure restored object keys remain consistent with `MediaAsset.objectKey`.

## 7. Health, logs, alerts, and incident response

| Endpoint | Auth | Use |
| --- | --- | --- |
| `GET /v1/health` | public | Liveness (the API answers). Used by the container healthcheck. |
| `GET /v1/health/ready` | public | Readiness: database, Redis, storage and a worker heartbeat no older than 90 s. **503** if any is down. Reports up/down only. Point your uptime monitor (UptimeRobot, Better Stack, etc.) here. |
| Admin → Deployment (`GET /v1/admin/deployment`) | platform admin | The same checks with timings and error detail, publishing-queue counts, credentials status, and callback URLs. |
| Admin → Deployment → Check media storage (`POST /v1/admin/deployment/storage-check`) | platform admin | Uploads a probe object, downloads it anonymously from the public media URL (the URL providers get), compares bytes, deletes it. Flags non-HTTPS and private hosts. It runs from the server, so also confirm the URL from outside (e.g. `curl -I` from your laptop). |

**Alerts.** Set `ALERT_WEBHOOK_URL` in Admin → Integrations → Monitoring. It takes an incoming-webhook URL for Slack, Discord, Mattermost or Google Chat; use **Send test alert** to confirm it. Every 5 minutes the worker posts, at most once per hour per kind:
- publish jobs parked over an hour for a provider status check;
- publish jobs that failed in the last hour;
- stuck jobs it recovered.

The worker can't report its own death; the readiness endpoint covers that.

**Logs.** Production containers use Docker's `json-file` driver capped at 5 × 10 MB each (`x-logging` in `docker-compose.prod.yml`).

```bash
docker compose -f docker-compose.yml -f docker-compose.prod.yml logs --since=1h api worker web caddy
```

**Publishing incidents.** A publish whose result is unclear is never sent again automatically. It waits in `NEEDS_RECONCILIATION` and the worker re-checks the provider every minute. Admin → Reconciliation shows these jobs, and **Recheck** triggers a check now. Jobs a crashed worker left behind are recovered by the stuck-job sweep. The same sweep re-queues link imports stranded in PROCESSING (`IMPORT_STUCK_MS`, at most 3 times per import). The tuning variables are in `.env.example` under "Worker reliability": `PUBLISH_STUCK_MS`, `*_RECONCILE_GRACE_MS`.

Monitor at least:
- `/v1/health/ready`, plus container restart counts.
- Backup age, and the last restore drill result.
- PostgreSQL disk usage and object-storage capacity.
- Alert webhook messages: parked, failed and recovered jobs.
- Certificate renewal and domain expiry.

Do not log access tokens, refresh tokens, OAuth authorization codes, signed requests, passwords, or raw payment credentials.

## 8. Account health and publishing eligibility

The account list shows locally known signals: connection status, stored credentials, profiles and token expiry. **Check permissions and publishing eligibility** on an account runs live provider checks and stores the result on each profile:
- **Instagram:** linked Page, professional account, permissions, Page task, and the `content_publishing_limit` quota.
- **Facebook Page:** Page token, permissions, and the CREATE_CONTENT task.
- **YouTube:** token refresh, the `youtube.upload` scope, channel status, long uploads, and the visibility of the last upload compared with what was requested.
- **TikTok:** token refresh, scopes, `creator_info` posting status, privacy options, max duration, and the app-audit state.

Results distinguish blocking failures from warnings and "not confirmed". TikTok's audit status can't be read from any API; set `TIKTOK_APP_AUDITED=yes` only after TikTok approves the app. Details are in `docs/POSTING-ARCHITECTURE-AUDIT.md`.

## 9. Release checklist

- [ ] Production secrets generated, private, and backed up securely.
- [ ] Encryption key preserved and recovery procedure documented.
- [ ] DNS, HTTPS, API URL, and browser API URL match.
- [ ] `infrastructure/scripts/verify-backup.sh` passed on the server; nightly `backup-db.sh` cron installed; backups copied off-host.
- [ ] Redis and object-storage persistence/backup policy confirmed.
- [ ] Admin → Deployment → **Check media storage** passes with no warnings, and the public media URL also loads from outside the server.
- [ ] Every URL in Admin → Deployment → Redirect and callback URLs registered in its provider portal; app domains, scopes and provider review configured.
- [ ] Database migrations reviewed and deployed.
- [ ] `GET /v1/health/ready` returns 200 and an uptime monitor watches it; `ALERT_WEBHOOK_URL` set and **Send test alert** received.
- [ ] A controlled test account successfully completes OAuth and a low-risk publishing workflow.
- [ ] Incident contact, rollback plan, and reconciliation procedure documented.

A checked box should represent a completed operational action, not merely a configuration value being present.
