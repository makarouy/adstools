# adstools API (v1)

Base: `/v1`. All endpoints except auth and the Stripe/Facebook callbacks require
`Authorization: Bearer <access token>`. Workspace routes enforce membership role.

## Auth
- `POST /auth/register` `{name,email,password}` → tokens (also emails a verification link)
- `POST /auth/login` `{email,password,totp?}` → tokens (`totp` required when 2FA is on)
- `POST /auth/refresh` `{refreshToken}` → tokens
- `POST /auth/logout` `{refreshToken}`
- `POST /auth/verify-email` `{token}` → `{verified:true}`
- `POST /auth/resend-verification` (auth) → `{sent:true}`
- `POST /auth/forgot-password` `{email}` → `{ok:true}` (never reveals whether the email exists)
- `POST /auth/reset-password` `{token,password}` → `{reset:true}` (revokes all sessions)
- `POST /auth/2fa/setup` (auth) → `{secret, otpauthUrl}` — show the otpauth URL as a QR
- `POST /auth/2fa/enable` (auth) `{code}` → `{enabled:true}`
- `POST /auth/2fa/disable` (auth) `{code}` → `{disabled:true}`

2FA is TOTP (RFC 6238, 30s/6-digit, ±1 step). The secret is stored encrypted;
login with 2FA on requires a current code. Email delivery uses a transport-less
MailService by default (it logs/records rather than sending) — wire a real
provider for production; set `MAIL_FROM` and `APP_URL` for the link base.

## Workspaces
- `GET /workspaces` · `POST /workspaces` `{name}`

## Social accounts
- `POST /social/workspaces/:ws/facebook/connect` → `{authorizeUrl}`
  (Facebook Login also discovers linked Instagram professional accounts and
  creates INSTAGRAM profiles that publish with the linked Page's token.)
- `GET  /social/facebook/callback` (OAuth redirect)
- `GET  /social/workspaces/:ws/accounts`
- `DELETE /social/workspaces/:ws/accounts/:id`

## Media
- `POST /workspaces/:ws/media/uploads` `{fileName,mimeType,sizeBytes}` → presigned PUT
- `POST /workspaces/:ws/media/finalize` `{mediaAssetId}`
- `POST /workspaces/:ws/media/imports` `{url}` → import (direct/cloud/social)
- `GET  /workspaces/:ws/media/imports/:id` → `{ id, status, fileName, mimeType, sizeBytes, durationSec, format, platform, sourceKind, authorizedVia, title, thumbnail, author, url, error }`.
  `status`: `PROCESSING` → `READY` (real file stored) | `UNSUPPORTED_SOURCE` (no authorized access; `error` says why) | `FAILED`.
  See "Video import sources" below.
- `GET  /workspaces/:ws/media` · `PATCH /:id` `{fileName}` · `DELETE /:id`

## Posts & carousels
- `POST /workspaces/:ws/posts` → create (kind: text|photos|video|reel|story|carousel).
  Carousel uses ordered `mediaAssetIds` (2–10). `draft:true` saves a draft.
  Per-target platform limits are enforced (Facebook images-only, Instagram
  mixed ≤10, …); unsupported combinations are rejected, never faked.
- `GET  /workspaces/:ws/posts` · `GET /:postId`
- `POST /workspaces/:ws/posts/:postId/publish` `{scheduledAt?}` (publish a draft)
- `POST /workspaces/:ws/posts/:postId/duplicate` (→ new draft)
- `GET  /workspaces/:ws/profiles/:profileId/provider-posts?type=published|scheduled`
- `POST /workspaces/:ws/profiles/:profileId/provider-posts/delete` `{postIds}`

## Engagement
- `GET/POST /workspaces/:ws/engagement/rules` · `POST /rules/:id/toggle` · `DELETE /rules/:id`
- `GET /workspaces/:ws/engagement/comments?profileId=` · `POST /reply`

## Billing (Stripe)
- `GET /billing/plans`
- `POST /billing/workspaces/:ws/checkout` `{planCode}` · `POST /portal`
- `POST /billing/webhook/stripe` (raw body, signature-verified)

## Publishing reliability (Instagram)

Instagram uses the official Content Publishing API (container → publish). Jobs
track a `phase` and store the created container id so an ambiguous result (e.g.
a network timeout after `media_publish`) is reconciled via the container's
`status_code` rather than re-published. If the outcome stays unknown the job
becomes `NEEDS_RECONCILIATION` for manual review — the system does not claim
exactly-once delivery. Retries use bounded exponential backoff; permanent
errors (token/permission/publish-limit) are not retried.

**Retry vs. reconcile at the publish step.** The outcome of `media_publish`
decides what a BullMQ retry does:

- **Definitive rejection (HTTP 4xx, incl. 429 / documented rate-limit codes)** —
  Meta did not accept the request, so the worker rolls `phase` back to
  `container_ready` (keeping the container id) and a retry re-publishes the same
  container. Rate-limit/transient codes are retried; permanent ones fail.
- **Uncertain (HTTP 5xx, network timeout/abort)** — the publish may have
  committed, so it is treated as ambiguous: reconcile once via `status_code`;
  `PUBLISHED` → recovered, otherwise `NEEDS_RECONCILIATION`. A 5xx is never
  blindly re-sent.

A recovered publish stores `providerPostId = NULL`, **`publishedAt = NULL`** (the
real Instagram publication time is unknown and is never fabricated), and
`response_metadata` with `recovered: true`, `recoveredContainerId`, and a
separate **`reconciledAt`** (when the recovery was performed) — so clients can
tell a confirmed publication time from an unknown one.

## Reconciliation (admin)

Workspace admins use the workspace-scoped endpoints below; platform admins use
the fleet-wide ones under `/admin/reconciliation` (see Admin). Access tokens are
never returned, and there is deliberately **no** endpoint that re-sends
`media_publish`. The recovery transition is idempotent and concurrency-safe:
only one recheck can record the single `PublishingResult`, and a repeat after
recovery returns a stable `alreadyRecovered` result rather than an error.

- `GET  /workspaces/:ws/reconciliation/jobs` — list jobs in `NEEDS_RECONCILIATION`
  (workspace, post, profile, provider, container id, last error, timestamp).
- `GET  /workspaces/:ws/reconciliation/jobs/:jobId` — one job's detail.
- `POST /workspaces/:ws/reconciliation/jobs/:jobId/recheck` — ask Meta for the
  container's current `status_code`. If `PUBLISHED`, the job is marked recovered
  (`providerPostId = NULL`, container id preserved); otherwise it stays
  `NEEDS_RECONCILIATION`.

## Migrations

Migrations live in `packages/database/prisma/migrations/`:

- `20241201000000_init` — baseline schema (everything before publish-recovery).
- `20241201000100_publish_recovery` — adds `JobStatus.NEEDS_RECONCILIATION` and
  `publish_jobs.phase` + `publish_jobs.provider_container_id`. Non-destructive:
  one `ALTER TYPE ... ADD VALUE IF NOT EXISTS` and two
  `ADD COLUMN IF NOT EXISTS` (no data is dropped or rewritten). Requires
  PostgreSQL 12+ (all supported targets are 14+).

**Clean database:**

```
pnpm db:generate
pnpm db:deploy        # prisma migrate deploy — runs init, then publish_recovery
pnpm db:seed
```

**Existing database created with `prisma db push`** (tables already present):
baseline the init migration as already-applied, then deploy the incremental one.

```
pnpm db:generate
npx prisma migrate resolve --applied 20241201000000_init \
  --schema packages/database/prisma/schema.prisma
pnpm db:deploy        # applies only 20241201000100_publish_recovery
```

Because the incremental migration is `IF NOT EXISTS`-guarded, it is also safe if
those columns/enum value were already added by an earlier `db push`.

**Regenerate / verify the baseline authoritatively** (needs Prisma engines,
which could not download in the build sandbox):

```
npx prisma migrate diff --from-empty \
  --to-schema-datamodel packages/database/prisma/schema.prisma --script
```

The committed SQL was cross-checked against the schema (tables, mapped columns,
enum values, unique/index, and foreign keys) but was **not executed against a
live Postgres during the build** — run `prisma migrate deploy` on a scratch
database to confirm before production.

## Content calendar

Month/week/day planning over existing posts and scheduled jobs.

- `GET /workspaces/:ws/calendar?from=&to=` (unix seconds; VIEWER) — items with
  `postId`, `caption`, `kind`, `status`, `scheduledFor`, `scheduled`, and per
  `targets` the provider, profile and job status. Defaults to a −30d … +60d
  window when `from`/`to` are omitted.
- `PATCH /workspaces/:ws/calendar/posts/:postId/schedule` `{ scheduledAt }`
  (EDITOR) — reschedule. Re-validates the window (≥10 min ahead; per-kind max;
  stories cannot be scheduled) and shifts the BullMQ job per provider (Facebook
  stays native/immediate, Instagram is worker-delayed).
- `POST /workspaces/:ws/calendar/posts/:postId/cancel` (EDITOR) — cancel and
  remove the queued job.

Reschedule and cancel are allowed **only while a post has not been dispatched to
a provider** (no target job is PROCESSING/SUCCEEDED/NEEDS_RECONCILIATION and the
post is not PUBLISHED/PARTIALLY_PUBLISHED/CANCELED), so a live or ambiguous
provider-side post is never altered from the calendar.

## YouTube

Connect with Google OAuth and publish videos via the official YouTube Data API
v3 (resumable upload). Configure `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET`
(OAuth consent screen with the `youtube.upload` + `youtube.readonly` scopes) and
set the redirect URI to `<API_URL>/v1/social/youtube/callback`.

- `POST /social/workspaces/:ws/youtube/connect` → `{ authorizeUrl }` (ADMIN).
- `GET  /social/youtube/callback` — OAuth redirect; stores a YOUTUBE account
  (refresh token encrypted) and a profile per channel.

Publish by creating a post with `kind: "video"` (or `"reel"`) and exactly one
video file, targeting a YouTube channel profile. Scheduling is **native**: a
scheduled video is uploaded as `private` with `status.publishAt`, so the target
stays `SCHEDULED` until YouTube makes it public (no worker delay).

**Reliability.** The worker refreshes the access token from the stored refresh
token at publish time. A failure *during the byte upload* is **not
auto-retried** — YouTube has no container/reconciliation model like Instagram,
so a blind retry could create a duplicate video; the job fails with a message
asking you to check the channel. Failures *before* any bytes are sent (e.g. a
5xx starting the resumable session) are retried normally.

## Analytics

Engagement metrics pulled from each platform's official insights API and stored
as per-post snapshots. Plan-gated by the `analytics` entitlement; access tokens
are used server-side only and never returned.

- `GET  /workspaces/:ws/analytics` (VIEWER) → `{ totals, rows, analyticsEnabled }`
  — the latest snapshot per published target plus summed totals.
- `POST /workspaces/:ws/analytics/refresh` (ANALYST+) → `{ refreshed, failed, failures }`
  — fetch fresh metrics for every published target and store a snapshot.

Metrics are provider-normalized and stored verbatim (missing fields are 0, never
fabricated): Facebook `impressions/likes/comments/shares`; Instagram
`reach/likes/comments/saved`; YouTube `views/likes/comments`. Posts recovered via
reconciliation (no known provider media id) are skipped. A per-target fetch
failure is recorded and does not abort the batch.

## TikTok

Connect with TikTok OAuth v2 and publish videos via the official Content Posting
API (Direct Post, FILE_UPLOAD). Configure `TIKTOK_CLIENT_KEY` /
`TIKTOK_CLIENT_SECRET` (app with the `video.publish` scope) and register the
redirect URI `<API_URL>/v1/social/tiktok/callback`.

- `POST /social/workspaces/:ws/tiktok/connect` → `{ authorizeUrl }` (ADMIN).
- `GET  /social/tiktok/callback` — OAuth redirect; stores a TIKTOK account
  (refresh token encrypted) and a profile for the creator (open_id).

Publish by creating a post with `kind: "video"` (or `"reel"`) and exactly one
video, targeting a TikTok profile. TikTok has **no native scheduling**, so a
scheduled TikTok post is worker-delayed and published when it runs.

**Reliability.** The worker refreshes the access token, uploads the video
(init → PUT bytes → poll status). A failure *after the upload begins* is **not
auto-retried** (TikTok may have created the post; a blind retry could duplicate
it) — the job fails with a message to check the account. Posts default to
`SELF_ONLY` privacy because unaudited TikTok apps may only post privately; raise
it after your app is approved.

## Members & invites

- `GET  /workspaces/:ws/members` (VIEWER) — members with role + owner flag.
- `GET  /workspaces/:ws/invites` (ADMIN) — pending invites.
- `POST /workspaces/:ws/invites` `{email,role}` (ADMIN) — emails a signed invite
  link; seats capped by the `team_members` entitlement.
- `POST /workspaces/:ws/invites/:id/revoke` (ADMIN).
- `PATCH /workspaces/:ws/members/:userId` `{role}` (ADMIN) — the workspace owner
  cannot be demoted.
- `DELETE /workspaces/:ws/members/:userId` (ADMIN) — the owner cannot be removed.
- `POST /invites/accept` `{token}` (auth) — the logged-in user joins at the
  invited role.

## 2FA backup codes

`POST /auth/2fa/enable` now returns ten one-time backup codes (shown once;
stored only as hashes). At login, `totp` accepts either a TOTP code or an unused
backup code, which is then consumed. `POST /auth/2fa/backup-codes` `{code}`
re-issues a fresh set and invalidates the old ones.

## Billing gateways

`POST /workspaces/:ws/billing/checkout?gateway=stripe|paypal|payway` selects the
gateway (default stripe). PayPal returns an approval `url` (capture via
`POST /workspaces/:ws/billing/paypal/capture` `{orderId}` on return). PayWay
returns `{endpoint, fields}` to POST to its hosted checkout; it confirms via a
hash-verified pushback at `POST /billing/webhook/payway`. Each gateway is inert
until its keys are configured (`PAYPAL_*`, `PAYWAY_*`). Card data never touches
this server.

## Analytics trends & auto-refresh

`GET /workspaces/:ws/analytics/trends` returns daily per-metric series built
from the stored snapshots. The worker can refresh analytics on a timer when
`ANALYTICS_REFRESH_INTERVAL_MIN` is set (off by default). TikTok analytics use
the public video id captured at publish time via `/v2/video/query/`.

## Admin (platform operators)

Gated by `AdminGuard`: the user's `isPlatformAdmin` flag, or their email in the
`ADMIN_EMAILS` allow-list (bootstrap). Independent of workspace roles; read-only.

- `GET /admin/overview` — totals (users, workspaces, posts, paying customers,
  revenue), publishing-queue counts by status, NEEDS_RECONCILIATION count, and
  recent failures.
- `GET /admin/users` — recent users with workspace counts, email-verified / 2FA
  / admin flags (no secrets).
- `GET /admin/workspaces` — recent workspaces with member / post / account counts.
- `GET  /admin/reconciliation` — all jobs in `NEEDS_RECONCILIATION` across every
  workspace (no tokens).
- `GET  /admin/reconciliation/:jobId` — one job's detail.
- `POST /admin/reconciliation/:jobId/recheck` — recheck the provider status and
  recover if `PUBLISHED` (idempotent; never publishes).

## CI & Docker

`.github/workflows/ci.yml` runs install → `prisma generate` → typecheck → tests
→ build, plus a separate job that applies the migrations to a fresh Postgres and
re-applies them to prove idempotency. Images are multi-stage, run as the non-root
`node` user with `NODE_ENV=production` and HEALTHCHECKs; `docker compose
--profile app up --build` starts the hardened stack (health-gated start order,
`no-new-privileges`). Run DB migrations with `pnpm db:deploy` during deploy.

## Integration settings (admin)

Platform admins can configure API keys from the UI instead of `.env`. Values are
stored **encrypted** in `platform_settings` and resolved at runtime as **DB →
env → unset**, so changes take effect without a redeploy; env remains the
fallback for anything not set in the DB.

- `GET /admin/settings` — each known key with `configured`, `source`
  (`db`/`env`/`unset`), and (for non-secret keys only) its `value`. **Secret
  values are never returned.**
- `PUT /admin/settings` `{ KEY: value, ... }` — upsert values (empty string
  unsets a key). Unknown keys are ignored.

Managed keys: `META_APP_ID/SECRET`, `GOOGLE_CLIENT_ID/SECRET`,
`TIKTOK_CLIENT_KEY/SECRET`, `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`,
`PAYPAL_CLIENT_ID/SECRET`, `PAYWAY_MERCHANT_ID`, `PAYWAY_API_KEY`, `ADMIN_EMAILS`.

## Video import sources

`POST /workspaces/:ws/media/imports` resolves the link in the worker:

| Link | Outcome |
|---|---|
| Direct MP4/MOV/WebM/image, Drive/Dropbox/OneDrive share link | `READY`. Type comes from the file signature (`video/mp4`, `video/quicktime`, `video/webm`, images); HTML or contradicting content is `FAILED`. MP4/MOV duration is read from the file. |
| `facebook.com/…/videos/{id}`, `/watch/?v=`, `/reel/{id}` | `READY` only if a Page connected to the workspace can read it (Graph Video `source`); else `UNSUPPORTED_SOURCE`. `fb.watch` short links → `UNSUPPORTED_SOURCE` (paste the full link). |
| `instagram.com/reel|p|tv/{shortcode}` | `READY` only if it belongs to a connected Instagram account (`/{ig-user}/media` → `media_url`); else `UNSUPPORTED_SOURCE`. |
| YouTube, TikTok, Threads, CapCut | `UNSUPPORTED_SOURCE` with the reason; public oEmbed title/thumbnail where offered. Never downloaded. |

The user must hold the rights to republish imported videos.

## Native video publishing (Facebook)

A `kind: "video"` (or `"reel"`) post must reference **exactly one** `READY`
video `MediaAsset` (400 otherwise). Several videos = several posts (the web app
does this for you with per-video times).

The worker uploads with `POST /{page-id}/videos` (`file_url` = the public
storage URL; `published=false` + `scheduled_publish_time` when scheduled), then
polls `GET /{video-id}?fields=status,permalink_url,created_time`:

- `ready` → `SUCCEEDED`; `PublishingResult.providerPostId` = video id,
  `publishedAt` = `created_time` (null for scheduled), `responseMetadata`
  `{ permalink, facebookVideoId }`; target `PUBLISHED` (or `SCHEDULED`).
- `error` → `FAILED` with Facebook's processing message (not retried).
- still processing after `FB_VIDEO_CONFIRM_MS` (default 15 min) →
  `NEEDS_RECONCILIATION` with the video id; admin **Recheck** confirms later.

Failures while uploading: HTTP 4xx = Facebook didn't accept it → retried only
for rate-limit/transient codes (1, 2, 4, 17, 32, 341, 613), otherwise `FAILED`;
code 190 also marks the account `EXPIRED`. Network error / timeout / HTTP 5xx
= unclear → the worker looks for the video on the Page (`/{page}/videos`
since the post was created, matching description/title); found → continue,
not found → `NEEDS_RECONCILIATION`. It never uploads a second time.

Env: `FB_VIDEO_CONFIRM_MS` (default 900000), `FB_VIDEO_POLL_MS` (default 10000).
