# Production operations runbook

This runbook is based on the repository's `.env.example`, `docker-compose.yml`, `docker-compose.prod.yml`, Dockerfiles, and Caddy configuration. It documents deployment procedures but does not assert that a production server has been deployed or verified.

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
- Register the exact OAuth redirect URIs documented in `.env.example`. Configure provider app domains, allowed origins, review status, and requested permissions in each provider console.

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

Do not use `prisma migrate reset` in production. Do not use `db push` as a substitute for the committed migration history. Review migration SQL before deployment. Recent social OAuth state, Meta data-deletion confirmation, and provider-scope diagnostics migrations are additive.

## 5. PostgreSQL backup and restore

Create a timestamped logical backup from the running Postgres service:

```bash
mkdir -p backups
docker compose -f docker-compose.yml -f docker-compose.prod.yml \
  exec -T postgres sh -c 'pg_dump -U "$POSTGRES_USER" "$POSTGRES_DB"' \
  > "backups/socialflow-$(date -u +%Y%m%dT%H%M%SZ).sql"
```

Check that the dump is non-empty and periodically perform a restore drill into a separate, isolated database/server. Encrypt backups before copying them off-host and define retention appropriate to your legal obligations.

For a restore, stop API and worker writes, restore into the intended database using an approved recovery procedure, then start the application and verify health and critical workflows. Do not overwrite the only production database during a routine test.

## 6. Redis and object storage

- Compose config enables Redis append-only persistence and mounts `redis_data`. This is queue recovery support, not a substitute for database backups.
- PostgreSQL uses the `postgres_data` volume.
- Bundled SeaweedFS uses `storage_data`; external S3-compatible storage has its own lifecycle and backup policy.
- Back up media objects separately from PostgreSQL. A database dump alone does not contain uploaded media bytes.
- Test object restore and ensure restored object keys remain consistent with `MediaAsset.objectKey`.

## 7. Health, logs, and incident response

The API health endpoint is `GET /v1/health`. Compose health checks also monitor API and web containers. Review logs with:

```bash
docker compose -f docker-compose.yml -f docker-compose.prod.yml logs --since=1h api worker web caddy
```

Monitor at least:
- API/web/worker availability and restart counts.
- PostgreSQL storage, backup age, and restore-test success.
- Redis memory and queue backlog/stalled jobs.
- Publishing failures and jobs in `NEEDS_RECONCILIATION`.
- S3 request failures, public media fetchability, and storage capacity.
- OAuth callback errors and provider rate-limit/authentication errors.
- Certificate renewal and domain expiry.

Do not log access tokens, refresh tokens, OAuth authorization codes, signed requests, passwords, or raw payment credentials.

## 8. Account health interpretation

The account page reports locally observable signals: connection status, whether a credential is stored, whether profiles exist, and known token expiry. A stored refresh credential is distinguished from an expired access token for providers whose worker refreshes credentials on demand.

These signals do not prove that a provider granted every required scope, that a Page/channel remains eligible, or that a provider will accept a publish request. Use provider dashboards and actual API diagnostics for scope and eligibility confirmation.

## 9. Release checklist

- [ ] Production secrets generated, private, and backed up securely.
- [ ] Encryption key preserved and recovery procedure documented.
- [ ] DNS, HTTPS, API URL, and browser API URL match.
- [ ] PostgreSQL backup completed and restore drill current.
- [ ] Redis and object-storage persistence/backup policy confirmed.
- [ ] Media URL is publicly reachable over HTTPS by provider infrastructure.
- [ ] OAuth redirect URIs, app domains, scopes, and provider review configured.
- [ ] Database migrations reviewed and deployed.
- [ ] API/web/worker health and logs reviewed.
- [ ] A controlled test account successfully completes OAuth and a low-risk publishing workflow.
- [ ] Incident contact, rollback plan, and reconciliation procedure documented.

A checked box should represent a completed operational action, not merely a configuration value being present.
