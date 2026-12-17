# adstools

A multi-tenant social media management SaaS monorepo.

## Stack

- `apps/web`: Next.js frontend
- `apps/api`: NestJS REST API
- `apps/worker`: BullMQ background worker
- `packages/database`: Prisma schema and client
- `packages/shared`: shared types
- PostgreSQL, Redis, Docker Compose, Nginx

## Prerequisites

- Node.js 22+
- pnpm 10+
- Docker Engine + Docker Compose

## Local preview (one command)

Runs the full production stack on your computer at `http://adstools.localhost`
(needs Docker Desktop; Chrome, Edge or Firefox):

```bash
git clone https://github.com/makarouy/adstools.git && cd adstools
ADMIN_EMAIL=you@example.com bash infrastructure/local.sh
```

Then open http://adstools.localhost and create an account with that email to
get admin access. `bash infrastructure/local.sh stop` stops it; `reset` wipes
the local data. Connecting real Facebook/YouTube/TikTok accounts needs the
public HTTPS site, since the providers won't redirect back to a local address.

## Video import & native Facebook video

Paste one or more links in **Add media → URLs**. Direct MP4/MOV/WebM files,
Drive/Dropbox links, and videos from a Facebook Page or Instagram account you've
connected are imported as real files; YouTube, TikTok, Threads and CapCut links
are marked *unsupported source* (their APIs don't provide the file) with an
**Upload original file** button. Video posts publish to Facebook as native
videos and are marked published only after Facebook finishes processing them.
Details: STATUS.md and docs/API.md → "Video import sources".

## Local setup (development)

1. Copy environment variables:

   ```bash
   cp .env.example .env
   ```

2. Start infrastructure:

   ```bash
   docker compose up -d postgres redis
   ```

3. Install dependencies and generate Prisma Client:

   ```bash
   corepack enable
   pnpm install
   pnpm db:generate
   pnpm build:packages   # compiles @socialflow/shared and @socialflow/database to dist/
   ```

   Re-run `pnpm build:packages` after changing code in `packages/`.

4. Apply database migrations:

   ```bash
   # clean database — runs the committed migrations in order
   pnpm db:deploy
   # OR, for an existing db-push database, baseline first (see docs/API.md → Migrations):
   #   npx prisma migrate resolve --applied 20241201000000_init \
   #     --schema packages/database/prisma/schema.prisma && pnpm db:deploy
   ```

   During local development you can use `pnpm db:migrate` instead to create new
   migrations as you change the schema.

5. Start the apps in separate terminals:

   ```bash
   pnpm --filter @socialflow/api dev
   pnpm --filter @socialflow/web dev
   pnpm --filter @socialflow/worker dev
   ```

6. Open:
   - Web: http://localhost:3000
   - API health: http://localhost:4000/v1/health
   - Prisma Studio: `pnpm db:studio`

### Tests

```bash
# shared + worker suites (pure unit / in-memory doubles)
npx tsx --test packages/shared/test/*.test.ts
npx tsx --test apps/worker/test/*.test.ts
# API service/reconciliation tests use test-only module stubs:
TSX_TSCONFIG_PATH=apps/api/test/tsconfig.test.json npx tsx --test apps/api/test/*.test.ts
```

Ambiguous Instagram publishes land in `NEEDS_RECONCILIATION`; admins manage them
via the reconciliation endpoints (see docs/API.md → Reconciliation).

Optional full containerized application stack (builds web, API, worker and Nginx):

```bash
docker compose --profile app up --build -d
```

Optional local S3-compatible storage:

```bash
docker compose --profile storage up -d
```

## Environment variables

See `.env.example`. Never commit `.env`, production secrets, OAuth tokens, or payment credentials.

## Production notes

For a full step-by-step VPS deployment to a single domain with automatic HTTPS
(Caddy), see **[DEPLOY.md](DEPLOY.md)** (`docker-compose.prod.yml` overlay).

- Replace all development passwords and secrets.
- Terminate TLS at Caddy (see DEPLOY.md), Nginx, or a managed load balancer.
- Do not expose PostgreSQL, Redis, or MinIO ports publicly.
- Use managed object storage or a secured private S3-compatible service.
- Run Prisma migrations with `pnpm db:deploy` during deployment.
- Configure provider OAuth apps and obtain required API permissions/reviews.
- Configure payment provider webhook signatures and idempotency before accepting real payments.
- Add authentication, workspace authorization, rate limits, upload scanning, backups, monitoring, and security tests before public launch.

## Current implementation status

The **core publishing engine is implemented** and the apps run end to end:

- **Auth** — register / login / refresh / logout. scrypt password hashing, HS256
  access tokens, rotating refresh sessions.
- **Workspaces** — multi-tenant workspaces with role-based membership; creating
  one seeds Free-plan entitlements.
- **Social (Facebook)** — OAuth connect, long-lived token exchange, Page listing,
  per-Page token encryption (AES-256-GCM).
- **Media** — presigned S3 direct uploads (SigV4), finalize-to-ready.
- **Publishing** — create text / photo / video / reel posts, schedule them,
  fan out to many Pages; one idempotent BullMQ job per target.
- **Worker** — decrypts the Page token and publishes via the Facebook adapter,
  recording results, attempts and rolled-up post status.
- **Billing** — plan catalogue + per-workspace entitlement enforcement
  (account and monthly-post limits). `pnpm db:seed` seeds the plans.
- **Web** — login, connect account, and create-post screens wired to the API.

After cloning, run `pnpm db:generate` once (it downloads Prisma's query engine)
before building the API or worker.

Facebook is complete, and **Instagram publishing** (with duplicate-safe recovery, reconciliation of ambiguous results, strict media validation, and correct scheduled-post status) (official Content Publishing API: single posts, reels, and mixed-media carousels) is implemented — it activates once an Instagram professional account is linked to a connected Page and the app has `instagram_basic` + `instagram_content_publish` approved.

The Facebook feature set:

- **All post types** — text/link (with a call-to-action button), photos, video
  (with title), reels, photo & video stories, and 2–5 card link carousels.
- **First comment** — added automatically after an immediate publish.
- **Post management** — list a Page's published or scheduled posts and
  batch-delete them (`/profiles/:id/provider-posts`).
- **TikTok** — OAuth v2 connect; publish videos via the official Content Posting
  API (init → upload → poll). No native scheduling (worker-delayed). Needs an
  approved TikTok app; unaudited apps post `SELF_ONLY`.
- **Analytics** — pull engagement metrics from the official insights APIs
  (Facebook post, Instagram media, YouTube video) into per-post snapshots, shown
  as totals + a table (`/workspaces/:ws/analytics`). Plan-gated; no fabricated
  numbers.
- **Admin dashboard** — platform-operator view (`/admin`, gated by
  `isPlatformAdmin` or `ADMIN_EMAILS`): fleet totals, revenue, publishing-queue
  health, and user/workspace tables.
- **Team** — invite members by email (signed token), accept flow, role
  management, workspace switcher; seats capped by plan.
- **Auth hardening** — email verification, forgot/reset password (reset revokes
  all sessions, no user enumeration), and TOTP two-factor with **one-time backup
  codes** (RFC 6238; secret + code hashes stored). Email uses a transport-less
  MailService by default (logs instead of sending) — wire a provider for
  production.
- **Billing** — Stripe, **PayPal**, and **ABA PayWay** behind one checkout
  endpoint (`?gateway=`); each inert until its keys are set.
- **YouTube** — Google OAuth connect; upload videos via the Data API v3
  (resumable), with native scheduling (`status.publishAt`). Needs a Google OAuth
  app with the `youtube.upload` scope (`/social/.../youtube/connect`).
- **Content calendar** — month/week/day views over posts and scheduled jobs;
  reschedule or cancel a post that has not yet been dispatched to a provider
  (`/workspaces/:ws/calendar`).
- **Reconciliation (admin)** — list, inspect and re-check jobs parked in
  `NEEDS_RECONCILIATION`; recovery never invents a media id or re-publishes.
- **Auto-reply** — keyword rules per Page; the worker polls recent comments and
  replies once each (HandledComment dedupes so no comment is answered twice),
  with an optional author mention and delay.
- **Billing (Stripe)** — Checkout, Billing Portal, and a signature-verified
  webhook that syncs subscriptions, payments and entitlements. Set
  `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` and `STRIPE_PRICE_<PLAN>`, and
  point a webhook at `POST /v1/billing/webhook/stripe`.

### Still to build

Instagram / TikTok / YouTube adapters; PayPal and ABA PayWay providers; email
verification + 2FA + password reset (token model is in place); analytics; media
re-validation and virus scanning; and the deployment hardening under
**Production notes** above. This is a development foundation, not yet a
production-ready SaaS. Each platform needs its own approved developer app, and
Stripe only moves money once real keys and a live webhook are configured;
complete Meta App Review before non-role users can publish.
