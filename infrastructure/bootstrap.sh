#!/usr/bin/env bash
# adstools one-shot deploy bootstrap for a single-domain VPS (Ubuntu 24.04).
# Idempotent: safe to re-run. Run it from inside the cloned repo:
#
#   sudo mkdir -p /opt/adstools && sudo chown "$USER":"$USER" /opt/adstools
#   git clone https://github.com/makarouy/adstools.git /opt/adstools
#   cd /opt/adstools
#   ADMIN_EMAIL=you@adsadviser.com ACME_EMAIL=you@adsadviser.com bash infrastructure/bootstrap.sh
#
# Overridable via env: DOMAIN, ACME_EMAIL, ADMIN_EMAIL, SWAP_GB.
set -euo pipefail

DOMAIN="${DOMAIN:-tools.adsadviser.com}"
ACME_EMAIL="${ACME_EMAIL:-}"
ADMIN_EMAIL="${ADMIN_EMAIL:-}"
SWAP_GB="${SWAP_GB:-4}"
COMPOSE=(docker compose -f docker-compose.yml -f docker-compose.prod.yml)

log()  { printf '\n\033[1;36m==> %s\033[0m\n' "$*"; }
warn() { printf '\033[1;33m!!  %s\033[0m\n' "$*"; }
die()  { printf '\033[1;31mXX  %s\033[0m\n' "$*" >&2; exit 1; }

[ -f docker-compose.prod.yml ] || die "Run this from the repo root (/opt/adstools)."

# --- collect required emails -------------------------------------------------
if [ -z "$ACME_EMAIL" ]; then
  if [ -t 0 ]; then read -rp "Email for HTTPS certificate notices (ACME): " ACME_EMAIL
  else ACME_EMAIL="admin@adsadviser.com"; warn "ACME_EMAIL not set; using $ACME_EMAIL"; fi
fi
if [ -z "$ADMIN_EMAIL" ]; then
  if [ -t 0 ]; then read -rp "Your admin login email (becomes platform admin): " ADMIN_EMAIL
  else die "Set ADMIN_EMAIL=you@domain so the first account gets admin access."; fi
fi

# --- 1. swap (needed on 2 GB RAM so the web build doesn't OOM) ---------------
mem_mb=$(awk '/MemTotal/{print int($2/1024)}' /proc/meminfo)
if [ "$mem_mb" -lt 3000 ] && ! swapon --show | grep -q .; then
  log "Low RAM (${mem_mb} MB) and no swap — creating ${SWAP_GB}G swapfile"
  sudo fallocate -l "${SWAP_GB}G" /swapfile || sudo dd if=/dev/zero of=/swapfile bs=1M count=$((SWAP_GB*1024))
  sudo chmod 600 /swapfile
  sudo mkswap /swapfile
  sudo swapon /swapfile
  grep -q '^/swapfile ' /etc/fstab || echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab >/dev/null
else
  log "Swap OK (RAM ${mem_mb} MB)"; fi

# --- 2. Docker ---------------------------------------------------------------
if ! command -v docker >/dev/null 2>&1; then
  log "Installing Docker"
  curl -fsSL https://get.docker.com | sudo sh
  sudo usermod -aG docker "$USER" || true
else
  log "Docker already installed"; fi
docker compose version >/dev/null 2>&1 || die "Docker Compose v2 plugin missing."

# --- 3. firewall (best effort) ----------------------------------------------
if command -v ufw >/dev/null 2>&1; then
  log "Opening firewall ports 80/443 + SSH"
  sudo ufw allow OpenSSH >/dev/null 2>&1 || true
  sudo ufw allow 80/tcp  >/dev/null 2>&1 || true
  sudo ufw allow 443/tcp >/dev/null 2>&1 || true
  sudo ufw --force enable >/dev/null 2>&1 || true
fi

# --- 4. .env (generated once, secrets via openssl) --------------------------
set_env() { # key value  — update in place or append
  local k="$1" v="$2"
  if grep -q "^${k}=" .env; then
    python3 - "$k" "$v" <<'PY'
import sys,io
k,v=sys.argv[1],sys.argv[2]
lines=open('.env').read().splitlines()
out=[(f"{k}={v}" if l.startswith(k+"=") else l) for l in lines]
open('.env','w').write("\n".join(out)+"\n")
PY
  else echo "${k}=${v}" >> .env; fi
}
if [ ! -f .env ]; then
  log "Creating .env with generated secrets"
  cp .env.example .env
  set_env NODE_ENV production
  set_env DOMAIN "$DOMAIN"
  set_env ACME_EMAIL "$ACME_EMAIL"
  set_env APP_URL "https://${DOMAIN}"
  set_env API_URL "https://${DOMAIN}"
  set_env NEXT_PUBLIC_API_URL "https://${DOMAIN}/v1"
  set_env ADMIN_EMAILS "$ADMIN_EMAIL"
  set_env POSTGRES_PASSWORD "$(openssl rand -hex 24)"
  set_env JWT_ACCESS_SECRET "$(openssl rand -hex 32)"
  set_env JWT_REFRESH_SECRET "$(openssl rand -hex 32)"
  set_env TOKEN_ENCRYPTION_KEY "$(openssl rand -hex 32)"
  chmod 600 .env
else
  warn ".env already exists — keeping your values"; fi

# --- 4b. media storage (bundled storage behind Caddy) --------------------------
# Upgrades an .env that still has the unused local-dev storage placeholders.
env_get() { grep -E "^$1=" .env | tail -1 | cut -d= -f2-; }
DOMAIN="$(env_get DOMAIN)"; DOMAIN="${DOMAIN:-tools.adsadviser.com}"
if [ "$(env_get S3_ENDPOINT)" = "http://localhost:9000" ] || [ -z "$(env_get S3_ENDPOINT)" ]; then
  log "Configuring bundled media storage at https://${DOMAIN}/adstools-media"
  set_env S3_ENDPOINT "https://${DOMAIN}"
  set_env S3_BUCKET adstools-media
  set_env S3_REGION us-east-1
  set_env S3_ACCESS_KEY adstools
  set_env S3_SECRET_KEY "$(openssl rand -hex 24)"
  set_env S3_FORCE_PATH_STYLE true
  set_env MEDIA_PUBLIC_BASE_URL "https://${DOMAIN}/adstools-media"
fi

# --- 5. build & start (explicit services: starts Caddy, not the dev nginx) ---
log "Building and starting the stack (first build on 2 GB RAM is slow)"
sudo "${COMPOSE[@]}" up -d --build postgres redis storage storage-init api web worker caddy

# --- 5b. wait for media storage to create its bucket ------------------------
log "Waiting for media storage"
sudo bash infrastructure/wait-storage.sh "${COMPOSE[@]}" \
  || warn "Storage setup didn't finish — check: ${COMPOSE[*]} logs storage storage-init"

# --- 6. wait for the API, then run migrations -------------------------------
log "Waiting for the API to become healthy"
for i in $(seq 1 60); do
  if sudo "${COMPOSE[@]}" exec -T api wget -qO- http://127.0.0.1:4000/v1/health >/dev/null 2>&1; then
    ok=1; break; fi
  sleep 5
done
[ "${ok:-0}" = 1 ] || warn "API health check timed out — check: ${COMPOSE[*]} logs api"

log "Applying database migrations"
sudo "${COMPOSE[@]}" exec -T api sh -c "cd /app/packages/database && ./node_modules/.bin/prisma migrate deploy --schema prisma/schema.prisma"

# --- tidy: old image layers fill a small disk quickly -------------------------
sudo docker image prune -f >/dev/null 2>&1 || true

# --- done --------------------------------------------------------------------
log "Deploy finished"
cat <<EOF

  Site:    https://${DOMAIN}
  Health:  https://${DOMAIN}/v1/health
  Admin:   register with ${ADMIN_EMAIL} to get admin access

  Make sure DNS A record  tools -> this server's IP  is in place, or Caddy
  cannot issue the HTTPS certificate.

  Next: open the site, sign in, then add provider API keys in
  Admin -> Integrations. OAuth redirect URIs are listed in DEPLOY.md.

  Logs:    ${COMPOSE[*]} logs -f caddy api worker
EOF
