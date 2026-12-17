#!/usr/bin/env bash
# Run the full adstools stack on your own computer for previewing and testing:
# web, API, worker, Postgres, Redis, media storage and Caddy — the same images
# as production, served over plain HTTP at http://adstools.localhost.
#
#   bash infrastructure/local.sh          # start (first run builds; takes a while)
#   bash infrastructure/local.sh stop     # stop everything (data is kept)
#   bash infrastructure/local.sh reset    # stop and DELETE all local data
#
# Options (environment): ADMIN_EMAIL (default admin@example.com), HTTP_PORT
# (default 80), LOCAL_HOST (default adstools.localhost).
set -euo pipefail
cd "$(dirname "$0")/.."

HOST="${LOCAL_HOST:-adstools.localhost}"
PORT="${HTTP_PORT:-80}"
ADMIN="${ADMIN_EMAIL:-admin@example.com}"
BASE="http://${HOST}$([ "$PORT" = 80 ] || echo ":$PORT")"
COMPOSE=(docker compose -f docker-compose.yml -f docker-compose.prod.yml)

say() { printf '\n\033[1;36m==> %s\033[0m\n' "$*"; }
die() { printf '\033[1;31m%s\033[0m\n' "$*" >&2; exit 1; }

command -v docker >/dev/null 2>&1 || die "Docker isn't installed. Install Docker Desktop: https://www.docker.com/products/docker-desktop/"
docker info >/dev/null 2>&1 || die "Docker isn't running. Open Docker Desktop, wait until it says it's running, then try again."

case "${1:-start}" in
  stop)  "${COMPOSE[@]}" --profile app --profile storage down; exit 0 ;;
  reset) "${COMPOSE[@]}" --profile app --profile storage down -v; rm -f .env; echo "Local data deleted."; exit 0 ;;
  start) ;;
  *) die "Usage: bash infrastructure/local.sh [start|stop|reset]" ;;
esac

if [ ! -f .env ]; then
  say "Creating .env for local use"
  cp .env.example .env
  {
    echo ""
    echo "# ---- local preview (written by infrastructure/local.sh) ----"
    echo "NODE_ENV=production"
    echo "DOMAIN=$HOST"
    echo "SITE_ADDRESS=http://$HOST"
    echo "HTTP_PORT=$PORT"
    echo "APP_URL=$BASE"
    echo "API_URL=$BASE"
    echo "NEXT_PUBLIC_API_URL=$BASE/v1"
    echo "ADMIN_EMAILS=$ADMIN"
    echo "POSTGRES_PASSWORD=$(openssl rand -hex 24)"
    echo "JWT_ACCESS_SECRET=$(openssl rand -hex 32)"
    echo "JWT_REFRESH_SECRET=$(openssl rand -hex 32)"
    echo "TOKEN_ENCRYPTION_KEY=$(openssl rand -hex 32)"
    echo "S3_ENDPOINT=$BASE"
    echo "S3_BUCKET=adstools-media"
    echo "S3_ACCESS_KEY=adstools"
    echo "S3_SECRET_KEY=$(openssl rand -hex 24)"
    echo "S3_FORCE_PATH_STYLE=true"
    echo "MEDIA_PUBLIC_BASE_URL=$BASE/adstools-media"
    echo "ALLOW_INSECURE_MEDIA_URLS=1"
    echo "HTTPS_PORT=${HTTPS_PORT:-8443}"
  } >> .env
else
  echo "Using your existing .env (delete it, or run 'reset', to start fresh)."
fi

say "Building and starting (the first build takes several minutes)"
"${COMPOSE[@]}" up -d --build postgres redis storage storage-init api worker web caddy

say "Waiting for media storage"
bash infrastructure/wait-storage.sh "${COMPOSE[@]}"

say "Waiting for the API"
for _ in $(seq 1 60); do
  "${COMPOSE[@]}" exec -T api wget -qO- http://127.0.0.1:4000/v1/health >/dev/null 2>&1 && break
  sleep 3
done

say "Applying database migrations"
"${COMPOSE[@]}" exec -T api sh -c "cd /app/packages/database && ./node_modules/.bin/prisma migrate deploy --schema prisma/schema.prisma"

say "Ready"
cat <<MSG

  Open:   $BASE      (use Chrome, Edge or Firefox)
  Admin:  create an account with $ADMIN — it gets admin access ($BASE/admin)

  Logs:   ${COMPOSE[*]} logs -f api worker web
  Stop:   bash infrastructure/local.sh stop
  Wipe:   bash infrastructure/local.sh reset
MSG
