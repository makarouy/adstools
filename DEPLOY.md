# Deploying adstools to `tools.adsadviser.com`

Target: a single VPS (Ubuntu 24.04 LTS) running the full stack with Docker Compose,
with **Caddy** terminating HTTPS automatically. Everything (Postgres, Redis, API,
web, worker, proxy) runs on one host under one public domain.

- **VPS IP:** `208.122.28.240`  (name `n3920-startup-plan-1448`)
- **SSH user:** `ubuntu` (use `sudo` for privileged commands)
- **Domain:** `tools.adsadviser.com`
- **Main site** `adsadviser.com` stays on cPanel/dpdatacenter — untouched.

> ⚠️ This plan has **2 GB RAM**. The web build is memory-hungry, so Step 2 (swap)
> is **required** or the build can be killed (OOM). If you upgraded to 4 GB you can
> skip the swap step.

---

## Quick start (one command)

After the DNS record (Step 1) is in place, SSH in and run the bootstrap script —
it does swap, Docker, secrets, `.env`, build, and migrations automatically:

```bash
ssh ubuntu@208.122.28.240

sudo mkdir -p /opt/adstools && sudo chown "$USER":"$USER" /opt/adstools
git clone https://github.com/makarouy/adstools.git /opt/adstools
cd /opt/adstools
ADMIN_EMAIL=you@adsadviser.com ACME_EMAIL=you@adsadviser.com bash infrastructure/bootstrap.sh
```

Replace `you@adsadviser.com` with your real email (the `ADMIN_EMAIL` becomes the
platform admin). The script is idempotent — safe to re-run. When it finishes,
open `https://tools.adsadviser.com`, register with that email, and add provider
keys in **Admin → Integrations**.

The manual steps below explain what the script does, for when you want to run or
adjust them by hand.

---

## 1. DNS — point the subdomain at the VPS

In your dpdatacenter **cPanel → Zone Editor → adsadviser.com → Manage → + Add Record**:

| Field   | Value                     |
| ------- | ------------------------- |
| Type    | A                         |
| Name    | `tools.adsadviser.com.`   |
| TTL     | `300`                     |
| Address | `208.122.28.240`          |

Do **not** use the cPanel "Subdomains" tool. Verify after a few minutes:

```bash
nslookup tools.adsadviser.com      # must return 208.122.28.240
```

Caddy cannot issue a certificate until this resolves to the VPS.

---

## 2. Prepare the server

SSH in as the `ubuntu` user:

```bash
ssh ubuntu@208.122.28.240
```

### 2a. Add swap (required on 2 GB RAM)

```bash
sudo fallocate -l 4G /swapfile
sudo chmod 600 /swapfile
sudo mkswap /swapfile
sudo swapon /swapfile
echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab
free -h            # confirm 4.0Gi swap
```

### 2b. Firewall — expose only 80/443 and SSH

```bash
sudo ufw allow OpenSSH
sudo ufw allow 80/tcp
sudo ufw allow 443/tcp
sudo ufw --force enable
```

Postgres, Redis and MinIO are bound to `127.0.0.1` in compose and are never public.

### 2c. Install Docker + Compose plugin

```bash
curl -fsSL https://get.docker.com | sudo sh
sudo usermod -aG docker ubuntu     # run docker without sudo
newgrp docker                      # apply the group now (or re-login)
docker compose version             # confirm v2+
```

---

## 3. Get the code

```bash
sudo mkdir -p /opt/adstools && sudo chown ubuntu:ubuntu /opt/adstools
git clone https://github.com/makarouy/adstools.git /opt/adstools
cd /opt/adstools
```

---

## 4. Configure environment

```bash
cp .env.example .env
nano .env
```

Set at least these (see the PRODUCTION block in `.env.example`):

```ini
NODE_ENV=production
DOMAIN=tools.adsadviser.com
ACME_EMAIL=you@adsadviser.com
APP_URL=https://tools.adsadviser.com
API_URL=https://tools.adsadviser.com
NEXT_PUBLIC_API_URL=https://tools.adsadviser.com/v1

# Strong, unique values — generate with the commands below
POSTGRES_PASSWORD=...
JWT_ACCESS_SECRET=...
JWT_REFRESH_SECRET=...
TOKEN_ENCRYPTION_KEY=...        # 32-byte hex

# First admin account (the email you will register with)
ADMIN_EMAILS=you@adsadviser.com
```

Generate secrets:

```bash
openssl rand -hex 32     # JWT_ACCESS_SECRET
openssl rand -hex 32     # JWT_REFRESH_SECRET
openssl rand -hex 32     # TOKEN_ENCRYPTION_KEY
openssl rand -hex 24     # POSTGRES_PASSWORD
```

> You can leave the provider API keys (Meta/Google/TikTok/Stripe/PayPal/PayWay)
> **blank** here and fill them later from **Admin → Integrations** in the web UI.

### Media storage (important)

`MEDIA_PUBLIC_BASE_URL` must be a **public HTTPS** URL — Facebook/Instagram fetch
your video from it. On a 20 GB disk, don't store lots of video locally. Options:

- **Recommended:** external object storage (Cloudflare R2 / Backblaze B2). Set
  `S3_ENDPOINT`, `S3_BUCKET`, `S3_ACCESS_KEY`, `S3_SECRET_KEY`, and
  `MEDIA_PUBLIC_BASE_URL` to the bucket's public/CDN URL.
- **Test only:** run the bundled storage (`--profile storage`) and expose it behind
  the domain; fine for trials, fills the disk quickly with real video.

---

## 5. Build and start

Name the services explicitly (this starts Caddy and intentionally does **not**
start the dev-only nginx, so there is no fight for port 80):

```bash
docker compose -f docker-compose.yml -f docker-compose.prod.yml \
  up -d --build postgres redis storage storage-init api web worker caddy
```

`storage` and `storage-init` run the bundled media storage (SeaweedFS), served at `https://tools.adsadviser.com/adstools-media/…`.

The web image builds with swap active (Step 2a). First build on 2 GB RAM takes a
while — that's normal.

The web app is built as **static files** (`STATIC_EXPORT=1 next build` → HTML/JS/CSS)
and served by a tiny Caddy file server inside the `web` container (port 3000, about
15 MB of RAM). There is no Node.js web server in production; the API, worker, database
and storage run as before. To rebuild only the web files after a UI change:
`$DC build web && $DC up -d web`.

---

## 6. Run database migrations

```bash
docker compose -f docker-compose.yml -f docker-compose.prod.yml \
  exec api sh -c "cd /app/packages/database && ./node_modules/.bin/prisma migrate deploy --schema prisma/schema.prisma"
```

This applies the committed migrations in order against the Postgres container.

---

## 7. Verify

```bash
curl -s https://tools.adsadviser.com/v1/health      # {"status":"ok", ...}
```

Open `https://tools.adsadviser.com` in a browser — the padlock should be green
(Caddy issued the certificate automatically). Register with the email you put in
`ADMIN_EMAILS`; that account gets admin access.

---

## 8. Register OAuth redirect URIs

In each provider's developer portal, add the callback URL, then paste the app
keys into **Admin → Integrations**:

| Provider            | Redirect URI                                                     |
| ------------------- | ---------------------------------------------------------------- |
| Facebook/Instagram  | `https://tools.adsadviser.com/v1/social/facebook/callback`       |
| YouTube (Google)    | `https://tools.adsadviser.com/v1/social/youtube/callback`        |
| TikTok              | `https://tools.adsadviser.com/v1/social/tiktok/callback`         |

Meta also needs its **Deauthorize callback URL** (`…/v1/social/meta/deauthorize`)
and **Data deletion request URL** (`…/v1/social/meta/data-deletion`).
**Admin → Deployment** lists all five URLs, generated from your `API_URL`, with
copy buttons and the portal field each one goes in.

Also set each provider's app domain / allowed origin to `tools.adsadviser.com`.

---

## Email (password reset, invites, confirmations)

adstools sends email over SMTP. The simplest source is your cPanel hosting:

1. In cPanel → **Email Accounts**, create e.g. `no-reply@adsadviser.com`.
2. Open **Connect Devices** for that account to see its SMTP server and port
   (usually `mail.adsadviser.com`, port `465`).
3. In adstools → **Admin → Integrations → Email (SMTP)** fill in
   `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER` (the full address), `SMTP_PASS`,
   `MAIL_FROM` (e.g. `adstools <no-reply@adsadviser.com>`), click **Save
   integrations**, then **Send test email**.

Without SMTP, the app still works but those emails are only logged, not sent.

## Plans for your own workspaces

**Admin → Workspaces → Plan** sets any workspace to Free, Pro or Business
without a payment (useful for your own workspace and for manual invoicing).

## Operations

```bash
# Logs (capped at 5 × 10 MB per container)
docker compose -f docker-compose.yml -f docker-compose.prod.yml logs -f api worker
docker compose -f docker-compose.yml -f docker-compose.prod.yml logs -f caddy

# Update to the latest code (take a backup first if there are new migrations)
git pull
docker compose -f docker-compose.yml -f docker-compose.prod.yml \
  up -d --build postgres redis storage storage-init api web worker caddy
docker compose -f docker-compose.yml -f docker-compose.prod.yml \
  exec api sh -c "cd /app/packages/database && ./node_modules/.bin/prisma migrate deploy --schema prisma/schema.prisma"   # if new migrations

# Stop
docker compose -f docker-compose.yml -f docker-compose.prod.yml down

# Health: 200 when database, Redis, storage and the worker are all up (503 otherwise)
curl -s https://tools.adsadviser.com/v1/health/ready

# Database backup, and a full restore drill into a scratch database
infrastructure/scripts/backup-db.sh
infrastructure/scripts/verify-backup.sh
```

Then in **Admin → Deployment**, run **Check media storage**. In Admin →
Integrations → Monitoring, set `ALERT_WEBHOOK_URL` for alerts. The full runbook,
covering restore, alerts, the incident procedure and the release checklist, is
in `docs/PRODUCTION-OPERATIONS.md`.

Nightly backups: `crontab -e` and add
`15 3 * * * cd /opt/adstools && infrastructure/scripts/backup-db.sh >> backups/backup.log 2>&1`

### Troubleshooting

- **Web build killed / OOM:** confirm swap is on (`free -h`). Build one image at a
  time: `... up -d --build api` then `... up -d --build web`.
- **Caddy certificate fails:** DNS must resolve to `208.122.28.240` first, and
  ports 80 + 443 must be open (Step 2b). Check `logs -f caddy`.
- **OAuth redirect mismatch:** the provider's registered URI must match the table
  above exactly, and `API_URL` must be `https://tools.adsadviser.com` (no `/v1`).
