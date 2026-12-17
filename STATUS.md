# adstools — build status

Living record of what is implemented, what needs external setup, and what
remains. Updated as the build progresses across sessions.

## How this was verified

Everything below is verified in **GitHub Actions** on every push (the build
sandbox can't download Prisma's engine, so CI is the authoritative check):

- **build-and-test**: `pnpm install --frozen-lockfile`, `prisma generate`
  (real client), build workspace packages, strict typecheck of every app,
  unit tests, `pnpm build`.
- **Unit tests — 204, all passing:**
  `packages/shared/test` 97 (url-import 16, carousel 6, instagram 11,
  instagram-reliability 12, instagram-params 8, scheduling 8, youtube 11,
  totp 7, insights 7, tiktok 8, payway 3);
  `apps/worker/test` 49 (**import-sources 18**, **publishing-facebook-video 11**,
  publishing-recovery 8, publishing-retry 7, publishing-youtube 3,
  publishing-tiktok 2);
  `apps/api/test` 58 (scheduling-service 7, reconciliation 9, calendar 7,
  auth 11, analytics 6, members 6, billing-payway 3, admin 4, settings 5).
  **These are mocked tests**: provider APIs (Graph, YouTube, TikTok) are fetch
  stubs and Prisma is an in-memory double. No live Facebook/Instagram/YouTube/
  TikTok account is contacted.
- **migrations**: every migration applied to a clean PostgreSQL 16, then
  re-applied (must be a no-op).
- **docker-stack** (end-to-end, real services): builds the production images,
  starts Postgres, Redis, SeaweedFS storage, API, worker, web and Caddy with
  `infrastructure/local.sh`, then:
  - `e2e/run.ts` — **74 checks** through the web app's own API client: auth,
    sessions, 2FA, workspaces, plans, media upload/storage, **direct MP4/MOV/WebM
    imports from real URLs stored byte-identical**, unsupported social sources,
    video-post rules, posts/scheduling/calendar, worker processing, analytics,
    auto-reply, members, billing errors, admin, settings, and real email
    (verification, reset, invite) through a Mailpit SMTP server.
  - `e2e/ui.ts` — real Chromium: signs in through the form, opens every page
    (no page errors, failed calls or error banners), drives the Add media panel
    (device upload, link import, unsupported link → upload original) and
    Create post → several videos → separate video posts.
- **Not verified anywhere automated:** publishing to a *real* Facebook Page /
  Instagram / YouTube / TikTok account (needs your connected accounts and app
  permissions). Do one manual publish per platform after connecting.

## Implemented (code-complete, typechecked)

### Native Facebook video from URLs (this phase)

Paste one or many video links → the worker resolves an **authorized** source →
downloads the real file → stores it as a `MediaAsset` → publishes it to the
Page as a **native video** via `/{page-id}/videos` (never `/feed` links,
`child_attachments` or a link carousel).

| Source | Result | How |
|---|---|---|
| Direct MP4 / MOV / WebM (and images) | Imported | SSRF-safe download; file signature decides the type (server labels are not trusted); size cap; duration read from MP4/MOV headers |
| Google Drive / Dropbox / OneDrive share links | Imported | normalized to the provider's direct-download link |
| Facebook video on a Page connected to the workspace | Imported | Graph API Video `source` with that Page's token |
| Instagram reel/video of a connected IG account | Imported | Instagram Graph API `media_url` (account media, matched by shortcode) |
| Facebook / Instagram not owned by a connected account | `UNSUPPORTED_SOURCE` | no authorized access |
| YouTube | `UNSUPPORTED_SOURCE` | the YouTube Data API has no video download |
| TikTok | `UNSUPPORTED_SOURCE` | TikTok's APIs don't provide the file |
| Threads | `UNSUPPORTED_SOURCE` | Threads accounts can't be connected yet |
| CapCut | `UNSUPPORTED_SOURCE` | no public API |

Unsupported sources keep public oEmbed title/thumbnail where available, store
the reason, and the UI offers **Upload original file** in place — a link is
never published instead of the video.

Publishing modes: **A** one video → one native video post; **B** several videos
on Create post → one native video post each, each with its own optional time;
**C** a Facebook "video carousel" is rejected with a clear message (no organic
video carousel exists).

Facebook video reliability: job phases `fb_upload_started` → `fb_processing`
(video id saved) make it crash-safe; a definite 4xx rejection may retry
(rate limits back off); an unclear result (network error, timeout, HTTP 5xx) is
resolved by finding the video on the Page, otherwise the job is parked in
`NEEDS_RECONCILIATION` and never re-uploaded. Success is recorded only after
Facebook reports `video_status: ready`, storing the real video id, permalink
and `created_time`. Token error 190 marks the account `EXPIRED`. Admin
**Recheck** confirms parked Facebook videos the same way.

| Area | Status |
|---|---|
| Auth: register / login / refresh / logout, scrypt, JWT, sessions | ✅ |
| Auth hardening: email verify, forgot/reset password, TOTP 2FA | ✅ |
| Workspaces + role-based membership + entitlement seeding | ✅ |
| Facebook: OAuth, long-lived tokens, Page listing, token encryption | ✅ |
| Instagram: Content Publishing API (single + carousel, mixed media) | ✅ (needs IG pro account + review) |
| YouTube: Data API v3 video upload (resumable) + native scheduling | ✅ (needs Google OAuth app) |
| TikTok: Content Posting API (init → upload → poll) | ✅ (needs approved TikTok app) |
| Publishing: text/link (+CTA), photos, video, reel, story, carousel | ✅ |
| First comment, scheduling, multi-Page fan-out, idempotent jobs | ✅ |
| Worker: publish processor + async video status + status roll-up | ✅ |
| Post management: list published/scheduled, batch delete | ✅ |
| Auto-reply: keyword rules + worker poller + dedupe | ✅ |
| Media: presigned S3 uploads, finalize, **library (list/rename/delete)** | ✅ |
| **Video URL Import** | ✅ |
| **Carousel editor** (media slides, reorder, validation, draft/duplicate) | ✅ |
| Billing: Stripe checkout, portal, signature-verified webhook, entitlements | ✅ (needs keys) |
| Web: login, accounts, create (all kinds + import), posts, media, auto-reply, billing | ✅ |
| **Content calendar** (month/week/day, reschedule, cancel) | ✅ |
| **Reconciliation admin API** (list/view/recheck parked jobs) | ✅ |
| **Analytics** (FB/IG/YouTube/TikTok insights + trends + auto-refresh) | ✅ |
| **Team invites** (email token, roles, members UI, workspace switcher) | ✅ |
| **2FA backup codes** (one-time recovery codes) | ✅ |
| **Billing gateways** (Stripe + PayPal + ABA PayWay) | ✅ (need keys) |
| **Admin dashboard** (fleet totals, revenue, queue health, users/workspaces) | ✅ |
| **CI** (GitHub Actions) + **Docker** production hardening | ✅ |

### Video URL Import (this phase)

- `@socialflow/shared/url-import`: classify direct / cloud / social / generic;
  normalize Dropbox, Google Drive, OneDrive, S3, Cloudinary share links to
  direct downloads; detect YouTube / TikTok / Instagram / Facebook; oEmbed
  endpoints; **SSRF address guards** (private IPv4/IPv6, mapped, reserved).
- Worker `net/safe-fetch`: DNS-resolve-and-validate, **pin the validated IP**
  (anti-rebinding), manual redirect re-validation, size cap, Content-Type allow
  list; `safeFetchJson` for oEmbed.
- Worker `import.processor`: downloadable URLs → safe download → upload to S3 →
  `MediaAsset` becomes `READY`. Social URLs → fetch public oEmbed metadata
  (title/thumbnail) → `PREVIEW_ONLY` with a clear reason + fallback. Never
  downloads video from a social page; no scraping, no DRM/access-control bypass.
- API: `POST /media/imports`, `GET /media/imports/:id`; schema gains
  `MediaSource`, `MediaStatus.PREVIEW_ONLY`, `sourceUrl`, `importError`.
- Web: "Import a video by URL" in Create post (detect, progress, thumbnail,
  fallback message) + Media library page.

### Carousel Editor (Phase 10)

- `@socialflow/shared/carousel`: real per-platform capability table + validation
  (Facebook images-only ≤10, Instagram mixed ≤10, TikTok images ≤35, YouTube
  none, X images ≤4). **Unit tests 6/6 pass** (17 shared tests total).
- Media carousels reuse `Post` / `PostMedia` (ordered `position`) / `PostTarget`
  — no duplicate schema. The service validates every target platform's limits
  and that the platform has a working adapter (**Facebook only today**), and
  rejects unsupported combinations with a clear reason instead of faking success.
- Worker publishes a media carousel to a Facebook Page as a multi-photo post
  (reusing the proven photos path); video/mixed carousels are blocked for FB.
- Draft, publish-draft, and duplicate: `POST /posts` with `draft:true`,
  `POST /posts/:id/publish`, `POST /posts/:id/duplicate`.
- Web `/dashboard/carousel`: bulk upload, URL import, add-from-library,
  drag-and-drop + ↑/↓ reorder, replace, duplicate, remove, caption + hashtag
  editor, live per-platform validation, live preview, Save draft / Publish /
  Schedule.

### Instagram Publishing Adapter (Phase 11)

- `@socialflow/shared/providers/instagram.ts`: official Content Publishing API
  only — container → publish. Single image, reel/video, story, and **carousel**
  (per-item child containers with `is_carousel_item=true`; images via
  `image_url`, videos via `media_type=VIDEO`; parent `media_type=CAROUSEL` with
  `children`; up to 10 items, images and videos mixed). Video containers are
  **polled on `status_code` until FINISHED** before publishing; a post is never
  marked published until `media_publish` returns a media id. Non-retryable
  Meta subcodes (2207024 publish-limit, 2207010 invalid count, …) are flagged so
  the worker does not retry them; transient errors stay retryable.
  `getPublishingLimit` reads `content_publishing_limit`.
- Discovery: Facebook Login now requests `instagram_basic` +
  `instagram_content_publish`; each Page's linked IG professional account
  (`instagram_business_account`) becomes an INSTAGRAM social account whose
  profiles publish with the linked Page's encrypted token. No new OAuth system.
- Worker dispatches by provider (FACEBOOK → Pages API, INSTAGRAM → IG adapter);
  idempotency, retries, status tracking and token handling reuse the existing
  publishing engine. `PUBLISHABLE` now includes Instagram in the service and the
  Carousel Editor.
- **Tests (mocked Graph API, 11/11):** image / video / mixed carousel,
  too-many-slides, invalid media, missing permissions, expired token (non-retry),
  publish-limit subcode (non-retry), transient rate limit (retry), errored
  container (no publish), single image. **28/28 shared tests total.** These are
  mocked — no live Instagram account was contacted.

### Instagram Reliability & Hardening (Phase 11.1)

- **Scheduled-status bug fixed.** Instagram has no native scheduling, so a
  scheduled IG job is delayed by BullMQ and publishes when it runs; it is now
  marked PUBLISHED (not left SCHEDULED). Facebook keeps native scheduling
  (enqueued immediately, SCHEDULED until Facebook publishes). Decision centralised
  in `shared/scheduling.ts` (`successTargetStatus`, `needsWorkerDelay`).
- **Strict pre-flight validation** (`assertInstagramPublishable`): reel→video,
  single image→image, story→image/video, carousel 2–10, mixed per API rules,
  and media URLs must be public HTTPS (dev-only override env). Invalid media is
  rejected before any Graph API call.
- **Duplicate-safe publishing.** The adapter is split into
  `buildInstagramContainer` (repeatable, never publishes) and
  `publishInstagramContainer`. The worker persists the container id and a `phase`
  (`container_building → container_ready → publish_started → confirmed/ambiguous`)
  before publishing. A clean FacebookError at publish = definite failure; a
  network/timeout = `AmbiguousPublishError` → the worker reconciles via
  `getContainerStatus` (PUBLISHED?) and, if still unknown, marks the job
  `NEEDS_RECONCILIATION` for manual review instead of blindly re-publishing.
  Exactly-once is **not** claimed; this is at-least-once with reconciliation.
- **Error classification** (`classifyPublishOutcome`): permanent (no retry),
  retryable (BullMQ bounded exponential backoff, 5 attempts), ambiguous
  (reconcile). HTTP 429/5xx are retryable; token/permission/publish-limit
  subcodes are permanent.
- **Worker reliability:** long lock (120s) + stalled interval so slow IG video
  processing is not treated as stalled and re-run; concurrency and timeouts are
  env-tunable; graceful shutdown closes both workers.
- **Tests (mocked, run):** `scheduling.test.ts` 4, `instagram-reliability.test.ts`
  12 — validation (reel/story/image/carousel/https/empty), classification,
  429/5xx retryable, ambiguous-on-network, reconciliation status, definite vs
  ambiguous publish. **43/43 shared tests total.** Mocked only — no live
  Instagram account was contacted.

## Needs external setup (Type 2 — code done, inert until configured)

- **Stripe** — set `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`,
  `STRIPE_PRICE_<PLAN>`; register the webhook. Until then: "not configured".
- **Facebook / Instagram app** — `META_APP_ID` / `META_APP_SECRET` and Meta App
  Review before non-role users can publish or before IG/FB oEmbed tokens work.

## Remaining (next phases, per the execution order)

- (Facebook, Instagram, YouTube and TikTok publishing are all done.)
- Audit-log surfacing in the UI.

- A real email/SMTP transport; richer admin tooling (suspend user, impersonate).

## Changed files this phase

### Native Facebook video from URLs
- `packages/shared/src/url-import.ts` — Threads/CapCut detection, per-source reasons, `facebookVideoId`, `instagramShortcode`, `sniffMediaType`
- `packages/shared/src/providers/facebook.ts` — HTTP status on errors, `videoId` in results, `getVideoStatus` (state/permalink/created_time), `findRecentPageVideo`
- `packages/shared/src/carousel.ts` — Facebook video carousel message
- `packages/database/prisma/schema.prisma`, `migrations/20241201000700_media_unsupported_source` — `MediaStatus.UNSUPPORTED_SOURCE`
- `apps/worker/src/processors/import.processor.ts` — authorized FB/IG resolution, signature + type checks, duration, injectable deps
- `apps/worker/src/media-probe.ts` — MP4/MOV duration from `mvhd`
- `apps/worker/src/processors/publishing.processor.ts` — confirmed, duplicate-safe native video publishing; expired-token handling
- `apps/api/src/reconciliation/reconciliation.service.ts` — Facebook video recheck
- `apps/api/src/media/media.service.ts` — import details (platform, duration, format, size, URL)
- `apps/api/src/publishing/publishing.service.ts` — a video post = exactly one video file
- `apps/web/app/dashboard/add-media.tsx`, `create/page.tsx`, `carousel/page.tsx`, `media/page.tsx`, `lib/api.ts` — import details, upload-original fallback, separate video posts
- Tests: `apps/worker/test/import-sources.test.ts`, `publishing-facebook-video.test.ts`, `packages/shared/test/url-import.test.ts`, `carousel.test.ts`, `e2e/run.ts`, `e2e/ui.ts`, `e2e/fixtures/sample.{mp4,mov,webm}`


- `packages/shared/src/url-import.ts`, `s3.ts`, `index.ts`
- `packages/shared/test/url-import.test.ts`
- `packages/database/prisma/schema.prisma` (MediaSource, PREVIEW_ONLY, fields)
- `apps/worker/src/net/safe-fetch.ts`, `processors/import.processor.ts`, `main.ts`
- `apps/api/src/media/*`, `queue/*`
- `apps/web/app/dashboard/create/page.tsx`, `dashboard/media/page.tsx`,
  `dashboard/shell.tsx`, `lib/api.ts`

### Carousel phase
- `packages/shared/src/carousel.ts` + `test/carousel.test.ts`
- `apps/api/src/publishing/publishing.service.ts` (media carousel, draft,
  publish-draft, duplicate), `publishing.controller.ts`, `publishing/dto.ts`
- `apps/worker/src/processors/publishing.processor.ts` (carousel→photos)
- `apps/web/app/dashboard/carousel/page.tsx`, `dashboard/shell.tsx`

### Instagram phase
- `packages/shared/src/providers/instagram.ts` + `test/instagram.test.ts`
- `packages/shared/src/providers/facebook.ts` (IG scopes + page discovery), `index.ts`
- `apps/api/src/social/social.service.ts` (IG account/profile creation)
- `apps/api/src/publishing/publishing.service.ts` (PUBLISHABLE += Instagram)
- `apps/worker/src/processors/publishing.processor.ts` (provider dispatch)
- `apps/web/app/dashboard/carousel/page.tsx` (Instagram publishable)
- `docs/API.md`

### Instagram reliability phase (11.1)
- `packages/database/prisma/schema.prisma` (JobStatus.NEEDS_RECONCILIATION, PublishJob.phase/providerContainerId)
- `packages/shared/src/providers/instagram.ts` (validation, split build/publish, classify, ambiguous), `scheduling.ts`, `index.ts`
- `packages/shared/test/instagram-reliability.test.ts`, `scheduling.test.ts`
- `apps/api/src/publishing/publishing.service.ts` (provider-aware scheduling)
- `apps/worker/src/processors/publishing.processor.ts` (reconciliation, status), `main.ts` (worker options)

### Critical publishing bug fixes (11.2)
- `apps/worker/src/processors/publishing.processor.ts` — duplicate-publish
  recovery now driven by the persisted `phase`: if a publish was already
  in-flight (`publish_started`/`ambiguous`), the worker reconciles and NEVER
  re-sends `media_publish` just because the container still reports `FINISHED`.
  A recovered publish is stored accurately (providerPostId = NULL, container id
  kept in `response_metadata.recoveredContainerId`) — no fabricated
  `ig_container:` media id. `PrismaClient` is now a type-only import.
- `apps/api/src/publishing/publishing.service.ts` — `createPost()` now sets the
  BullMQ delay per provider via `needsWorkerDelay()` (Facebook enqueues
  immediately and schedules natively; Instagram is worker-delayed), matching
  `publishDraft()`.
- `packages/shared/src/providers/instagram.ts` — new exported `singleMediaParams()`
  builds correct params per media type; **image Story now uses
  `media_type=STORIES`** (was sending feed-image params).
- `packages/database/prisma/migrations/` — NEW: `20241201000000_init` (baseline)
  + `20241201000100_publish_recovery` (enum value + 2 nullable columns,
  non-destructive, `IF NOT EXISTS`-guarded) + `migration_lock.toml`.
- Tests: `apps/worker/test/publishing-recovery.test.ts` (8, incl. the 7
  crash-recovery scenarios), `packages/shared/test/instagram-params.test.ts` (8),
  extended `scheduling.test.ts` (createPost/publishDraft contract).

### Instagram retry correctness & reconciliation (11.3)
- `packages/shared/src/providers/facebook.ts` — `FacebookError.httpStatus` (so a
  5xx can be told from a 4xx without parsing messages); `retryable` now mutable.
- `packages/shared/src/providers/instagram.ts` — `toError` records httpStatus and
  marks documented rate-limit codes (4/17/32/613) retryable;
  `publishInstagramContainer` now treats a **5xx at media_publish as ambiguous**
  (may have committed) while a 4xx/429 is a definitive rejection.
- `apps/worker/src/processors/publishing.processor.ts` — **the retry bug fix**: a
  definitive provider rejection at media_publish rolls `phase` back to
  `container_ready` (keeping the container id) so a BullMQ retry re-publishes the
  SAME container instead of parking it in reconciliation. Ambiguous/5xx/network
  results still reconcile and never blind-retry. Duplicate protection intact.
- Reconciliation admin API (NEW): `apps/api/src/reconciliation/` (service,
  controller, module) + wired into `app.module.ts`. List/view parked jobs and
  request a provider status re-check (ADMIN only, workspace-isolated, no tokens
  exposed, **no manual media_publish**). Recovery records providerPostId = NULL.
- Tests: `apps/worker/test/publishing-retry.test.ts` (7 end-to-end retry
  scenarios), `apps/api/test/scheduling-service.test.ts` (7, real service),
  `apps/api/test/reconciliation.test.ts` (4). Test-only stubs in
  `apps/api/test/_stubs/` + `tsconfig.test.json` (run with
  `TSX_TSCONFIG_PATH=apps/api/test/tsconfig.test.json`).

### Analytics
- `packages/shared/src/providers/*` — `facebook.getPostInsights`,
  `instagram.getMediaInsights`, `youtube.getVideoStats`: official insights APIs,
  normalized to numeric metrics, missing fields read as 0 (never fabricated).
- `packages/database/prisma/schema.prisma` + migration
  `20241201000300_post_metrics` — `PostMetric` snapshot table (per target,
  provider, providerPostId, metrics JSON, fetchedAt).
- `apps/api/src/analytics/*` — `refresh` pulls metrics for every published
  target and stores a snapshot (entitlement-gated on `analytics`, workspace-
  isolated, tokens used locally and never returned; per-target failures don't
  abort the batch); `summary` returns the latest snapshot per target + totals.
- `apps/web/app/dashboard/analytics/page.tsx` — totals tiles + per-post table +
  "Refresh from platforms"; `lib/api.ts` client + nav link.
- Tests: `packages/shared/test/insights.test.ts` (6),
  `apps/api/test/analytics.test.ts` (4).

### Auth hardening
- `packages/shared/src/totp.ts` — dependency-free Base32 + HOTP/TOTP (RFC
  4226/6238), secret generation, `otpauth://` URL. Tests include the RFC
  vectors.
- `packages/database/prisma/schema.prisma` + migration
  `20241201000200_two_factor` — `users.two_factor_secret` (encrypted) +
  `two_factor_enabled_at` (nullable, non-destructive, `IF NOT EXISTS`).
- `apps/api/src/mail/mail.service.ts` — transactional email abstraction.
  **No transport is bound in this build** (none available in the sandbox): it
  records to an outbox and logs, and never claims a message was sent. Wire a
  real provider in `deliver()` for production.
- `apps/api/src/auth/*` — register now issues an email-verification token;
  `verify-email`, `resend-verification`, `forgot-password` (no user
  enumeration), `reset-password` (revokes sessions), and TOTP `2fa/setup` /
  `2fa/enable` / `2fa/disable`. Login requires a valid TOTP code when 2FA is on.
- Tests: `apps/api/test/auth.test.ts` (9), `packages/shared/test/totp.test.ts` (7).

### Admin-managed integration settings
- `PlatformSetting` model + migration `20241201000600_platform_settings`;
  `apps/api/src/settings/settings.service.ts` (@Global) stores integration keys
  **encrypted** in the DB and resolves them at runtime as **DB → env → ""**, so
  operators configure integrations from the admin UI without a redeploy.
- Wired every consumer to read via SettingsService (env still works as fallback):
  `social.service` (Meta/Google/TikTok OAuth), `stripe.service` (lazy client +
  webhook secret), `paypal.service`, `payway.service`, `analytics.service`
  (YouTube/TikTok refresh), `admin.guard` (`ADMIN_EMAILS`), and the worker
  (`apps/worker/src/settings.ts` → publish + analytics-refresh token refresh).
- Admin endpoints `GET/PUT /admin/settings` (platform-admin): `status()` returns
  configured flags + source and reveals non-secret values only — **secrets are
  never returned**. Web: an Integrations panel on `/admin` grouped by platform
  (password inputs; ✓/source badges; blank keeps current value).
- Tests: `apps/api/test/settings.test.ts` (5 — encrypted storage, env fallback,
  unset-on-empty, unknown-key ignore, masked status).

### Reconciliation accuracy & admin interface (11.4)
- **Accurate recovered timestamps**: a recovered publish now stores
  `publishedAt = null` (real Instagram publication time is unknown and is never
  fabricated), `providerPostId = null`, and `responseMetadata` with
  `recovered: true`, `recoveredContainerId`, and a separate **`reconciledAt`**
  (when WE reconciled it). Applied in both the worker recovery path
  (`publishing.processor.ts`) and admin/workspace reconciliation
  (`reconciliation.service.ts`). The reconciliation projection surfaces
  `recovered`, `publishedAt` (null), and `reconciledAt` so the UI distinguishes
  confirmed vs unknown publication time.
- **Idempotent & concurrency-safe recovery**: the transition runs in a
  transaction guarded by a conditional `updateMany` (NEEDS_RECONCILIATION →
  SUCCEEDED) so exactly one recheck wins; the single `PublishingResult`
  (unique `publishJobId`) plus a P2002 catch make a duplicate impossible. A
  repeat recheck after recovery returns a stable `alreadyRecovered` result, not
  a 500. Never calls `media_publish`. Workspace authorization/isolation
  preserved.
- **Admin reconciliation interface**: platform-admin endpoints
  `GET /admin/reconciliation`, `GET /admin/reconciliation/:jobId`,
  `POST /admin/reconciliation/:jobId/recheck` (ReconciliationService `*Any`
  methods span workspaces); the `/admin` page gains a Reconciliation table with
  provider container id, attempts, last error, created time, a **Recheck
  status** action, and recovered state — **no Publish Again button**, no tokens
  exposed. Workspace admins keep their own workspace-scoped endpoints.
- Tests: `apps/api/test/reconciliation.test.ts` (9 — publishedAt null +
  reconciledAt, repeated recheck, concurrent rechecks, unique-constraint
  conflict, already-recovered, workspace isolation, unauthorized, listAll no
  tokens) and a worker recovery assertion for `publishedAt=null`/`reconciledAt`.

### Admin dashboard + CI + Docker hardening
- **Admin**: `users.is_platform_admin` + migration `20241201000500_platform_admin`;
  `apps/api/src/admin/*` — `AdminGuard` (flag or `ADMIN_EMAILS` allow-list) and
  read-only `overview` (users/workspaces/posts/paying-customers/revenue, queue
  counts, NEEDS_RECONCILIATION, recent failures) + user/workspace lists. Web:
  `/admin` page. Tests: `apps/api/test/admin.test.ts` (4).
- **CI**: `.github/workflows/ci.yml` — install (frozen lockfile), prisma
  generate, `pnpm -r typecheck`, `pnpm test`, `pnpm build`, plus a `migrations`
  job that applies the migrations to a fresh Postgres and re-applies them to
  prove idempotency. Root `test` / `test:*` scripts added.
- **Docker**: multi-stage `Dockerfile.{api,web,worker}` (builder → slim runner),
  `NODE_ENV=production`, non-root `node` user, HEALTHCHECKs, frozen lockfile;
  `.dockerignore`; compose app services gain healthchecks,
  `no-new-privileges`, and health-gated `depends_on`.

### "Do-it-all" batch (team / 2FA codes / analytics+ / TikTok analytics / gateways)
- **Schema** migration `20241201000400_invites_backup_codes` —
  `WorkspaceInvite` table + `users.two_factor_backup_codes` (both additive,
  `IF NOT EXISTS`-guarded).
- **Team invites**: `apps/api/src/members/*` (NEW) — invite by email token,
  accept (creates membership), list/revoke, members list, change role, remove;
  owner is protected; seats capped by the `team_members` entitlement. Web:
  `dashboard/members` page + `/invite` accept page + a **workspace switcher** in
  the shell. Tests: `apps/api/test/members.test.ts` (6).
- **2FA backup codes**: `auth.service` issues 10 one-time codes (sha256-hashed)
  on enable; login accepts a backup code in place of a TOTP code and consumes
  it; `2fa/backup-codes` regenerates. Tests in `auth.test.ts` (+3).
- **TikTok analytics**: `tiktok.getVideoStats` (/v2/video/query/); publish now
  captures TikTok's public post id into result metadata; the analytics refresh
  resolves that id for TikTok targets. Tests in `insights.test.ts` (+1) and
  `analytics.test.ts` (+1).
- **Analytics auto-refresh + trends**: `analytics.service.trends` (daily series
  over snapshot history) + `apps/worker/.../analytics-refresh.ts` periodic pass
  (env `ANALYTICS_REFRESH_INTERVAL_MIN`, off by default). Web: sparkline trend
  tiles. Test in `analytics.test.ts` (+1).
- **Billing gateways**: `packages/shared/src/payway.ts` (HMAC-SHA512 request
  signing); `apps/api/src/billing/paypal.service.ts` (Orders v2: order → capture
  → activate) and `payway.service.ts` (signed purchase + verified pushback →
  activate); `billing.controller` routes checkout by `?gateway=`. Web: gateway
  selector on the billing page (PayPal redirect / PayWay form POST). Tests:
  `payway.test.ts` (3), `billing-payway.test.ts` (3).

### TikTok publishing adapter
- `packages/shared/src/providers/tiktok.ts` — OAuth v2 (login/exchange/refresh),
  `getCreatorInfo`, `publishVideo` (Content Posting API: init FILE_UPLOAD →
  PUT bytes → poll status), `TikTokError` + `classifyTikTokOutcome`. No native
  scheduling, so scheduled posts are worker-delayed (like Instagram). A failure
  after the upload begins is **non-retryable** (TikTok may have created the
  post) — fails with a "check your TikTok" message. Defaults to `SELF_ONLY`
  privacy (unaudited apps can only post privately).
- `apps/api/src/social/*` — TikTok connect + callback (refresh token encrypted,
  one profile per open_id); `config` tiktok keys; `publishing.service` TikTok is
  video-only + publishable.
- `apps/worker/.../publishing.processor.ts` — TIKTOK branch: refresh token,
  stream the video from storage, publish, persist the refreshed token.
- `apps/web` — "Connect TikTok" button + `connectTikTok` client method.
- Tests: `packages/shared/test/tiktok.test.ts` (8),
  `apps/worker/test/publishing-tiktok.test.ts` (2).

### YouTube publishing adapter
- `packages/shared/src/providers/youtube.ts` — Google OAuth (authorize/exchange/
  refresh), `getChannels`, `publishVideo` (resumable upload: metadata → session
  URL → PUT bytes), native scheduling via `status.publishAt`, `YouTubeError`
  (retryable + httpStatus) and `classifyYouTubeOutcome`. A failure during the
  byte-upload step is **non-retryable** (YouTube has no container/reconciliation
  model, so a blind retry could duplicate the video) — it fails with a
  "check the channel" message instead.
- `packages/shared/src/scheduling.ts` — `providerSchedulesNatively` now includes
  YOUTUBE; `classifyPublishOutcome` recognizes any error's `retryable` flag.
- `apps/api/src/social/{social.service,social.controller}.ts` — Google OAuth
  connect + callback creating a YOUTUBE account (refresh token encrypted) and a
  profile per channel; `config/configuration.ts` google keys.
- `apps/api/src/publishing/publishing.service.ts` — YOUTUBE publishable; a
  YouTube target requires a single video.
- `apps/worker/src/processors/publishing.processor.ts` — YOUTUBE branch: refresh
  the access token, stream the video from storage, upload, native-scheduled
  status; persists the fresh access token.
- `apps/web` — "Connect YouTube" button + `connectYouTube` client method.
- Tests: `packages/shared/test/youtube.test.ts` (11),
  `apps/worker/test/publishing-youtube.test.ts` (3), scheduling +1.

### Phase 12 — Content calendar
- `apps/api/src/calendar/` (service, controller, module, dto) + wired into
  `app.module.ts`. `GET /workspaces/:ws/calendar?from&to` returns dated items
  for month/week/day rendering; `PATCH .../posts/:id/schedule` reschedules and
  `POST .../posts/:id/cancel` cancels — both only for a post NOT yet dispatched
  to a provider (never touches a live/ambiguous publish), re-validating the
  schedule window and shifting the BullMQ job per provider (FB immediate/native,
  IG worker-delayed).
- `apps/api/src/queue/queue.service.ts` — `reschedulePublish` (remove + re-add a
  delayed job by its stable id) and `cancelPublish` (remove it).
- `apps/web/app/dashboard/calendar/page.tsx` — month/week/day calendar with
  status colours; **drag an event to another day to reschedule** (keeps its
  time-of-day, drop target highlights, only editable items are draggable);
  reschedule + cancel in Day view; `lib/api.ts` client methods;
  `dashboard/shell.tsx` nav link.
- Tests: `apps/api/test/calendar.test.ts` (7 — range filtering, FB/IG
  reschedule, window validation, dispatch guard, cancel).
