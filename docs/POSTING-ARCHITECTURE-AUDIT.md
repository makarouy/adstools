# SocialFlow Posting Architecture Audit

Branch: `refactor/posting-architecture`

## Scope and safety

This refactor is incremental. Existing Prisma records, legacy `Post.kind` values, `PostTarget.providerOptions` JSON, queue records, OAuth credentials, and provider adapters are retained. No database reset or destructive migration is part of this work.

## Current architecture observations

- The create-post API accepts one legacy `kind` for all selected social profiles.
- Publishing is executed per `PostTarget`, and the worker already has provider-specific adapter branches.
- Facebook and Instagram have different media and carousel rules; TikTok and YouTube currently publish single videos through their official APIs.
- Scheduling is implemented natively for Facebook and YouTube, while Instagram and TikTok use worker-delayed jobs.
- Carousel persistence uses the legacy `kind: "carousel"` plus `carouselMode: "media" | "link"` in each target's `providerOptions`.
- Upload finalization previously trusted the browser's claim that its PUT completed and marked the object READY without checking storage.

## Changes made in this branch

1. Added `packages/shared/src/publishing-capabilities.ts` as a central registry describing currently implemented formats, media counts/types, and scheduling strategy per platform.
2. Added a legacy-format resolver so existing carousel payloads are interpreted as either media carousel or link carousel without changing stored records.
3. Exported the capability registry from the shared package.
4. Added unit tests for capability resolution, media type rejection, unsupported formats, and scheduling strategy.
5. Added API preflight validation against every selected target. Unsupported target/format combinations are rejected before posts, targets, or jobs are written.
6. Added explicit rejection of ambiguous carousel requests that submit both media assets and link cards.
7. Added MIME allow-list validation before format validation; unknown MIME values are no longer silently classified as video.
8. Added S3 upload finalization checks: object existence, exact content length, and initial file-signature checks for JPEG, PNG, GIF, MP4, QuickTime, and WebM. An asset is marked READY only after those checks pass.
9. Added optional `targetKinds` to the create-post API. Each selected `PostTarget` can now persist its own format in the existing `providerOptions.kind`; requests without `targetKinds` retain the legacy global `kind` behavior.
10. Added API validation per target, including format/media compatibility, video-only platform requirements, carousel validation, and per-target scheduling limits.
11. Added per-target Video/Reel selection to the composer, including the split-multiple-video submission path. The media file and caption remain shared across the selected targets.
12. Split the composer carousel flow into Media Carousel and Link Carousel. Media carousel uses the existing ordered `mediaAssetIds` / `PostMedia.position` path; Facebook is restricted to photos, while Instagram can use photos/videos. Link carousel retains the existing card payload and is Facebook-only in the composer.

## Important implementation distinctions

- The registry describes SocialFlow adapter implementation, not blanket guarantees about platform APIs, account permissions, app review, or user eligibility.
- TikTok's current `reel` label is treated as a compatibility alias for video publishing, not a separate native TikTok Reel format.
- Instagram multi-item `photos` requests are implemented by the current adapter as a carousel; the registry reflects that behavior.
- Provider-side publishing has not been live-tested by this refactor. Credentials, app review, platform limits, and public media reachability still affect production behavior.

## Remaining work

1. Complete remaining provider-specific eligibility diagnostics. Meta diagnostics now combine live debug_token granular_scopes target_ids with Page task snapshots from /me/accounts. YouTube/TikTok OAuth scopes remain snapshots, not live revalidation. Instagram professional-account eligibility beyond the linked Page task is not independently confirmed.
2. Add remaining provider-specific metadata controls where official APIs and granted scopes support them. YouTube visibility is configurable (public/unlisted/private); TikTok remains SELF_ONLY in the current adapter because unaudited apps are restricted.
3. Complete production operations on the target infrastructure: verify public S3/CDN reachability, configure off-host backups and monitoring/alerts, validate provider callback settings, and complete provider app review.
4. Complete Docker stack / browser E2E and controlled provider publishing checks before production release. These checks have not been run for the latest changes.

## Latest composer implementation

- Added per-target Photos / Story format selection alongside the existing Video / Reel selection.
- Replaced process-local OAuth state with hashed, expiring PostgreSQL state records and atomic one-time consumption, allowing callbacks to reach any API replica.
- Added a signed Meta deauthorization callback that verifies HMAC-SHA256, revokes Facebook/Instagram account credentials, and clears profile token metadata.
- Added a signed Meta data-deletion callback with persisted confirmation/status records; it revokes and anonymizes provider account/profile identifiers and removes profile-linked automation/comment records.
- Added safe disconnect/reconnect controls that retain historical posts and revoke linked Instagram credentials when a Facebook identity is disconnected.
- Added account health diagnostics for connection status, stored credential presence, profile availability, known token expiry, and expired-but-refreshable access tokens.
- Added provider permission diagnostics: Meta scopes are inspected live through Graph API debug_token, including granular Page target IDs; YouTube/TikTok granted scope strings are stored from OAuth token responses. The account UI reports missing/unconfirmed scopes without treating OAuth scope snapshots as live provider validation.
- Added a per-account Refresh permissions action that re-enters the existing provider OAuth flow. Existing provider identities are upserted in place, and reconnecting an existing identity no longer consumes an additional social-account entitlement slot.
- Retained Meta Page tasks from /me/accounts for Facebook and linked Instagram profiles, displayed CREATE_CONTENT eligibility in diagnostics, and blocked new publishing requests for Pages explicitly missing that task. Legacy profiles without a task snapshot retain their prior behavior.
- Corrected production runbook references and Prisma migration command to match the actual compose, Caddy, Dockerfile, and database workspace paths.
- Fixed mixed Story + non-Story composer behavior so captions remain editable for non-Story targets, with an explicit note that Story targets publish without captions. Added YouTube title validation and shows the title input whenever any selected target uses Video/Reel.
- Added a production operations runbook covering environment configuration, HTTPS/network boundaries, migration rollout, PostgreSQL backup/restore, Redis/object storage persistence, health/log monitoring, and release checks.
- Added YouTube visibility selection (public/unlisted/private) from the composer through API persistence to the worker; TikTok's current SELF_ONLY restriction is explained in the UI.
- Story targets are treated as immediate-only and single-media in the composer; a mixed Photos + Story selection is constrained to one image.
- Added a live content preview showing target-specific format labels, caption, title, link, and selected media thumbnails. It is explicitly approximate because final rendering is provider-controlled.
- Preserved the existing global kind contract and additive targetKinds payload so older clients remain compatible.
- Existing media carousel selection/order controls remain the source of truth for PostMedia.position.

targetKinds is persisted through the existing PostTarget.providerOptions JSON. No schema migration is needed for these composer changes.

## Production-readiness phases (continued)

### Phase 1 — Instagram professional-account eligibility (done)

`apps/api/src/social/eligibility.ts` adds provider-neutral eligibility checks
(`pass` / `warn` / `fail` / `unknown`, each with a reason and a fix) returned per
profile by `GET /v1/social/workspaces/:ws/accounts/:id/diagnostics`.

Instagram (all live Graph calls with the stored Page token):

| Check | Source |
|---|---|
| Linked Facebook Page still links this IG account | `GET /{page-id}?fields=instagram_business_account{id,username}` (new `facebook.getPageInstagramAccount`) |
| Professional (Business/Creator) account | implied by the above: only professional accounts appear in `instagram_business_account`. No separate account-type field is read (the Facebook-Login IG API doesn't expose one). |
| Permissions incl. per-account targets | `debug_token` scopes + `granular_scopes.target_ids` (existing) |
| Page task CREATE_CONTENT | `/me/accounts` tasks snapshot (existing) |
| Publishing API + daily quota | `GET /{ig-user-id}/content_publishing_limit` (existing, previously unused `instagram.getPublishingLimit`); full quota → fail, ≥80 % → warn. Permission errors point to `ads_read`/`ads_management`, which Meta requires when Page access comes through Business Manager. |

Facebook Pages get the same structure (Page token accepted via `facebook.getPage`,
scopes incl. targets, CREATE_CONTENT). A transient provider error is `unknown`
and makes `canPublish` null, never a guessed pass. The latest result is merged
into `SocialProfile.metadata.eligibility` (tokens untouched) and returned by the
account list. UI: Accounts → "Check permissions and publishing eligibility".
No migration (JSON metadata).

Tests: `apps/api/test/eligibility.test.ts` (13, mocked Graph); e2e step in
`e2e/run.ts` (real API + DB, accounts without tokens).

### Phase 2 — OAuth scope recovery (done)

- `packages/shared/src/oauth-scopes.ts` is the single scope catalog per provider
  (required + optional, with purpose). Login URLs, re-consent and diagnostics
  all derive from it (the diagnostics' separate hard-coded list was removed).
- Optional scopes are requested only when approved by the operator:
  Admin → Integrations → OAuth scopes (`META_OPTIONAL_SCOPES`,
  `TIKTOK_OPTIONAL_SCOPES`). Unknown names are ignored. Empty = previous
  default (Meta: `pages_manage_engagement`, `business_management`), so
  existing behaviour is unchanged. YouTube has no optional scopes.
- `POST /v1/social/workspaces/:ws/accounts/:id/reconsent` starts a re-consent:
  Meta with `auth_type=rerequest` (Meta documents that declined permissions
  are otherwise not shown again), Google with `prompt=consent` +
  `include_granted_scopes=true`, TikTok re-authorization.
- `social_oauth_states` gains nullable `account_id` and `intent`
  (migration `20261218090000_oauth_state_reconsent`, additive). Callbacks
  require the same provider identity (Facebook user id / YouTube channel id /
  TikTok open_id) and throw before any write otherwise; the account row,
  profiles, posts and history are updated in place.
- Callback redirect reports `reconsent=ok|partial&missing=…`.
- Diagnostics add `declinedScopes` from `GET /me/permissions` (Meta).
- Fixed: a Page that was new on reconnect was stored without its Page tasks;
  reconnects now merge profile metadata instead of overwriting it.

Tests: `packages/shared/test/oauth-scopes.test.ts` (7),
`apps/api/test/social-reconsent.test.ts` (7, provider HTTP stubbed), e2e step.

### Phase 3 — YouTube account diagnostics (done)

`youtubeEligibility` (`apps/api/src/social/eligibility.ts`) runs from **Check permissions and publishing eligibility** for YouTube accounts. Every check is a live Google call; nothing is inferred:

| Check | Source | Effect |
| --- | --- | --- |
| Google access | refresh-token grant (`oauth2.googleapis.com/token`). `invalid_grant` → fail + reconnect; network errors → unknown | blocking |
| Upload permission | the `scope` Google returns with the refresh; `youtube.upload` must be present. Also stored as `providerScopes` / `scopesCheckedAt`, so YouTube scope diagnostics are now live | blocking |
| Channel access | `channels.list part=snippet,status mine=true` must still contain the connected channel id; `isLinked=false` fails | blocking |
| Channel visibility | `status.privacyStatus` (public/private) | informational |
| Videos longer than 15 minutes | `status.longUploadsStatus` (allowed / eligible → verify at youtube.com/verify / disallowed) | informational |
| Made for kids | `status.madeForKids` | informational |
| Visibility of uploads | `videos.list part=status` for the last adstools upload of this channel, compared with the privacy requested in the post target | informational |

The last check is how adstools surfaces Google's documented rule that uploads from API projects that have not passed the YouTube API Services compliance audit are restricted to private. The API exposes no "is this project audited" field, so adstools does **not** claim to know the audit state; it only reports when a video requested as public/unlisted came back private, and names the audit (and creator account settings) as possible causes.

Checks now carry `blocking?: boolean`. Informational checks are shown but never change `canPublish` or the profile's stored `problems` list. The diagnostics refresh stores the new access token the same way analytics does (`tokenCiphertext`, `tokenExpiresAt`).

`toError` in the YouTube adapter now maps OAuth token-endpoint errors (`{"error":"invalid_grant"}`, a string) to `reason`, so a revoked grant is recognised everywhere the adapter is used.

Tests: `apps/api/test/youtube-eligibility.test.ts` (9, mocked deps); `packages/shared/test/youtube.test.ts` +3 (channel status, video statuses, invalid_grant); e2e step "YouTube channel without a refresh token can't publish and says to reconnect".

### Phase 4 — TikTok account diagnostics (done)

`tiktokEligibility` runs from the same diagnostics button for TikTok accounts:

| Check | Source | Effect |
| --- | --- | --- |
| TikTok access | refresh-token grant; `invalid_grant` → fail + reconnect; other errors → unknown. TikTok rotates refresh tokens, so the new one is stored (same as analytics) | blocking |
| Permissions | the `scope` TikTok returns with the refresh; `user.info.basic` and `video.publish` must be present; also stored as `providerScopes` | blocking |
| Posting status | `POST /v2/post/publish/creator_info/query/`. `spam_risk_user_banned_from_posting` / `scope_not_authorized` / `access_token_invalid` fail; `spam_risk_too_many_posts` / `reached_active_user_cap` warn; anything else → unknown | blocking |
| Privacy options | `privacy_level_options` (`FOLLOWER_OF_CREATOR` ⇒ private account, `PUBLIC_TO_EVERYONE` ⇒ public) | informational |
| App review | see below | blocking only when TikTok would block |
| Longest video | `max_video_post_duration_sec` | informational |
| Interactions | `comment_disabled` / `duet_disabled` / `stitch_disabled` | informational |

**App audit.** TikTok's API cannot report whether a client passed the Content Posting API audit. adstools therefore does not guess. The operator declares it with the new `TIKTOK_APP_AUDITED` setting (Admin → Integrations, default not audited), and diagnostics combine it with live evidence:
- not audited + public account → **fail**. TikTok blocks this at init with `unaudited_client_can_only_post_to_private_accounts`; fix: make the account private, or complete the audit;
- not audited + private account → informational warning: posts stay `SELF_ONLY`, at most 5 posting users per 24 hours;
- marked audited, but the last TikTok job for this profile failed with the unaudited code and nothing has published since → warning that the setting looks wrong.

Publishing is unchanged and still always `SELF_ONLY`; no restriction is bypassed. Offering public TikTok privacy needs both the audit and TikTok's required posting UX, which is out of scope.

**Error text.** TikTok errors now end with TikTok's code, e.g. `… (unaudited_client_can_only_post_to_private_accounts)`, and the documented restriction codes get plain-language text. Before, only TikTok's generic message ("Please review our integration guidelines…") was stored in `lastError`, so a job's failure reason could not be identified.

Tests: `apps/api/test/tiktok-eligibility.test.ts` (7), `packages/shared/test/tiktok.test.ts` +2 (creator_info mapping, code-bearing errors), and the e2e step now covers TikTok too.

### Phase 5 — Publishing reliability (done)

Review of every adapter's failure paths:

| Path | Before | Now |
| --- | --- | --- |
| Instagram (container → media_publish) | phase-aware, reconciles (pre-existing) | unchanged |
| Facebook native video/reel | phase-aware, lookup + reconcile (pre-existing) | unchanged |
| **Facebook feed post** (text, link, photos, carousel) | 5xx/network error after the request → BullMQ retry → **possible duplicate post** | `fb_post_started` stored before the request; an unclear result searches `/{page}/published_posts` (or `/scheduled_posts`) for the same message since the attempt; found → recorded, not posted again; else parked. Only a definitive 4xx resets the phase so a retry may post |
| **YouTube** resumable upload | unclear byte upload → permanent FAILED ("check before retrying"); a manual retry could duplicate | `yt_upload_started` stored when the session opens (before bytes); unclear result → uploads playlist (`channels` contentDetails → `playlistItems`, 1 unit each) searched for the same title added since the attempt; found → recorded; else parked |
| **TikTok** init → upload → poll | upload/poll errors and timeouts → permanent FAILED | `publish_id` stored as soon as init returns (`tt_publish_started`); any later error parks the job; re-runs only call `status/fetch` for that id (`PUBLISH_COMPLETE`/`SEND_TO_USER_INBOX` → recorded, `FAILED` → failed) |

**Bounded waits.** "Not found" right after an unclear result can mean "not visible yet". A parked job becomes FAILED ("wasn't published; publishing again is safe") only after `FB_POST_RECONCILE_GRACE_MS` (15 min), `YT_RECONCILE_GRACE_MS` (2 h) or `TT_RECONCILE_GRACE_MS` (2 h, and only while TikTok still reports `PROCESSING_UPLOAD`). These are measured from the new `phase_at` column. A Facebook post with an empty message can't be matched, so it stays parked for a person to check.

**Reconciliation.** The periodic reconciler now re-queues parked jobs for all four providers; it previously covered only Facebook and Instagram. Admin → Recheck on a Facebook post, YouTube or TikTok job queues the same worker status check (`CHECK_QUEUED`), so the API duplicates no provider logic. Errors during a parked job's status check (e.g. a token refresh failure) keep it parked instead of marking it FAILED.

**Expired tokens.** Google and TikTok `invalid_grant` now mark the account EXPIRED, as Meta 190 already did. A new job for an EXPIRED/REVOKED account fails at once with "Reconnect", without calling the provider. A job whose publish may already have started still gets its status check.

**Stuck jobs.** `recoverStuckJobs` runs every `PUBLISH_STUCK_SWEEP_MS` (5 min). It picks up PROCESSING/QUEUED jobs that haven't changed for `PUBLISH_STUCK_MS` (30 min, new `updated_at` column) and have no waiting, delayed or active BullMQ entry: a worker crash after BullMQ gave up on the stalled job, an API stop between saving and enqueueing, or Redis data loss.
- If the publish may have started, the job is parked (`NEEDS_RECONCILIATION`) and gets a status check only.
- Otherwise it is re-queued (`recover_<id>`) with its remaining delay.

Every transition is conditional on the row being unchanged, so a worker that wakes up at the same time wins.

Trade-off: a Facebook post recovered by lookup skips the first comment, since an earlier run may already have posted it.

Migration `20261219090000_publish_job_recovery` is additive and idempotent: `phase_at` nullable; `updated_at NOT NULL DEFAULT CURRENT_TIMESTAMP`, so existing rows are backfilled; index `(status, updated_at)`. No existing data is changed.

Tests (mocked providers, in-memory Prisma):
- `apps/worker/test/publishing-facebook-post.test.ts`: 7.
- YouTube worker tests: +6.
- TikTok worker tests: +6.
- `recoverStuckJobs`: +5.
- API recheck routing: +1.
- Two existing tests were updated: an interrupted YouTube/TikTok upload is now parked rather than permanently failed.

### Phase 6 — Production readiness (done)

| Area | What exists now | How it's verified |
| --- | --- | --- |
| Public media reachability | `POST /v1/admin/deployment/storage-check`: uploads a probe with app credentials, GETs the public media URL anonymously (exactly the URL providers receive, via the shared `mediaPublicUrl`), compares bytes, deletes the probe; flags non-HTTPS and private hosts. Admin → Deployment → **Check media storage**. The API and worker now share one public-URL rule; it was duplicated before. | unit tests (`apps/api/test/ops.test.ts`); e2e step against the real Caddy + SeaweedFS stack |
| Backup / restore | `infrastructure/scripts/backup-db.sh`, `restore-db.sh`, `verify-backup.sh` (restore drill with exact per-table row counts); restores default to a separate database, and production restore refuses while api/worker run | executed locally against PostgreSQL 16 (drill OK; refusal, checksum, production-restore and retention paths); CI step "Backup and restore drill" |
| Monitoring | `GET /v1/health/ready` (database, Redis, storage, worker heartbeat; 503 when down; public body shows up/down only); worker heartbeat key in Redis (30 s refresh, 90 s expiry); Admin → Deployment shows details and queue counts | unit tests; e2e asserts ready and that no error detail leaks publicly |
| Alerts | `ALERT_WEBHOOK_URL` (Slack/Discord/Mattermost/Google Chat body); the worker posts parked-over-1h, failed-last-hour and stuck-recovered findings, each at most hourly (Redis NX throttle); **Send test alert** | `apps/worker/test/alerts.test.ts`; e2e checks the not-configured path |
| Logs | `x-logging` json-file 5 × 10 MB on every production service | `docker compose config` shows the limits on all services |
| OAuth callbacks | `apps/api/src/social/callback-urls.ts` is the single source for redirect and Meta callback URLs; Admin → Deployment lists all five with portal field names, copy buttons and credential status | unit test; e2e asserts the listed Facebook URL equals what OAuth uses |
| Docs | `docs/PRODUCTION-OPERATIONS.md` (sections 2, 4, 5, 7, 8, 9), `DEPLOY.md` (callbacks, operations), `infrastructure/scripts/README.md` (was a placeholder), `.env.example` (worker reliability variables) all describe files and endpoints that exist | reviewed against the repository |

Not verifiable from here, so it's on the operator: that the public media URL is reachable from the internet, not just from the server; that provider portals contain the URLs; that an uptime monitor watches `/v1/health/ready`; and that backups are copied off-host.

### Phase 7 — Final QA

**Migrations added on this branch** (relative to `main`), reviewed for destructive SQL. None has DROP, RENAME, a type change or a NOT NULL on an existing column without a default:

| Migration | Change |
| --- | --- |
| `20261217120000_social_oauth_states` | new table |
| `20261217130000_social_data_deletion_requests` | new table |
| `20261217140000_provider_scope_diagnostics` | 2 columns; `provider_scopes` NOT NULL with default `{}` |
| `20261218090000_oauth_state_reconsent` | 2 nullable columns |
| `20261219090000_publish_job_recovery` | `phase_at` nullable; `updated_at` NOT NULL DEFAULT now() (backfills); 1 index |

Executed against PostgreSQL 16:
- All 13 migrations applied in order on an empty database.
- The two new migrations re-apply cleanly.
- A database seeded at the previous migration with a 30-day-old post, publishing result and parked job keeps every value after `20261219090000`, with `updated_at` backfilled.
- CI's `migrations` job applied them with `prisma migrate deploy` (twice).

Six older migrations are not re-runnable as raw SQL. That's harmless: Prisma never re-runs a recorded migration.

**Backward compatibility**
- API responses only gained fields (`eligibility`, `declinedScopes`, `canReconsent`, `hint`, `blocking`); the OAuth callback still redirects with `connected=1`, plus the new `reconsent=` variants.
- New settings default to the old behaviour. With `META_OPTIONAL_SCOPES` empty, the previous optional Meta scopes are still requested; with `TIKTOK_APP_AUDITED` empty, TikTok is treated as unaudited (posting is unchanged, `SELF_ONLY`).
- Existing job phases (`ambiguous`, `publish_started`, `container_ready`, `fb_upload_started`, `fb_processing`) keep their old handling. The new phases are only written by new code.
- Behaviour changes, intentional:
  - An unclear YouTube/TikTok upload is parked for a status check instead of becoming a dead FAILED.
  - Jobs for EXPIRED/REVOKED accounts fail at once with "Reconnect". Every reconnect sets the account back to ACTIVE.
  - TikTok error text now ends with TikTok's code.
- **Rollback caveat:** code from before Phase 5 doesn't know `fb_post_started`, `yt_upload_started` or `tt_publish_started`, and could publish such a job again. Before rolling back past `95dd9d9`, resolve or cancel jobs in NEEDS_RECONCILIATION with those phases:
  `SELECT id, phase FROM publish_jobs WHERE status='NEEDS_RECONCILIATION' AND phase IN ('fb_post_started','yt_upload_started','tt_publish_started');`
  The new columns are ignored by old code.

**Tests added**

| Suite | Tests |
| --- | --- |
| shared | `oauth-scopes` (7), YouTube adapter (+3), TikTok adapter (+2) |
| api | `eligibility` (13), `social-reconsent` (7), `youtube-eligibility` (9), `tiktok-eligibility` (7), `ops` (5), reconciliation recheck routing (+1) |
| worker | `publishing-facebook-post` (7), YouTube (+6), TikTok (+6), `recoverStuckJobs` (+5), `alerts` (3) |
| e2e (docker stack) | FB/IG eligibility; YouTube/TikTok eligibility; re-consent URL; readiness; admin deployment callbacks; storage check through Caddy and SeaweedFS; test-alert path; parked TikTok job through admin recheck, BullMQ and the worker without re-publishing; non-admin refused |
| CI | new "Backup and restore drill" step (`verify-backup.sh` on the stack) |

## Smart URL-to-Post (import)

Flow: paste links → detect → preview → import → process → Create post with the media attached → schedule/publish.
It is built on the existing pieces, with no second pipeline: `MediaService`, the `media-import` BullMQ queue, the worker's `processImportJob`, SSRF-safe `safeDownload`, `MediaAsset`, S3 storage, and the existing composer and publishing jobs.

**Sources and what is possible**

| Source | Detected | Preview | File |
| --- | --- | --- | --- |
| Direct MP4 / MOV / WebM / image links | yes (extension, then file signature) | file name | downloaded, signature-checked, stored |
| Google Drive | yes | — | downloaded when shared as "Anyone with the link" (via `drive.usercontent.google.com/download?…&confirm=t`, the endpoint Drive's own Download button uses); private files fail at once with how to share them |
| Dropbox | yes | — | downloaded from public share links (`dl=1`) |
| Facebook | yes | Meta oEmbed when the app is configured and approved for oEmbed Read | Graph API `source` for videos on a **Page connected to this workspace**. No Page connected → *Permission required* with Retry after connecting; someone else's video → *Requires original file* |
| Instagram | yes | Meta oEmbed (as above) | Graph API `media_url` for posts of a **connected professional account**; otherwise as for Facebook |
| YouTube | yes (watch, youtu.be, shorts, embed, live) | public oEmbed (title, channel, thumbnail) | **not downloaded**: the YouTube Data API provides no video files. *Requires original file* (for your own video, download it in YouTube Studio) |
| TikTok | yes | public oEmbed | **not downloaded**: no TikTok API provides video files. *Requires original file* |
| Threads | yes | — | **not downloaded**: Threads accounts can't be connected. *Requires original file* |
| CapCut | yes | — | **not downloaded**: no public export API. *Requires original file* |

Duration is shown after import, read from the MP4/MOV header. oEmbed doesn't provide it, so the preview doesn't invent one.

**Endpoints** (all require workspace membership)
- `POST /v1/workspaces/:ws/media/imports/preview`: `{urls[≤20]}`; detection and metadata. Only the platforms' fixed oEmbed endpoints are called, never a user-supplied host.
- `POST …/media/imports/batch`: `{urls[≤20]}`; a result per link.
- `GET …/media/imports?ids=a,b` (≤50): status, stage, progress, `importStatus`, `needs`, `canRetry`, `duplicateOf`.
- `POST …/media/imports/:id/retry`: allowed for FAILED, or for *Permission required* after connecting the account; at most 5 times, each with a fresh job id.
- Unchanged: `POST …/media/imports`, which now also reuses duplicates, and `GET …/media/imports/:id`.

**Reliability**
- The same link in any form (youtu.be vs watch, tracking parameters, #fragment) reuses the existing import.
- A file with identical SHA-256 is noted as `duplicateOf`.
- Stages are recorded: resolving → downloading (progress saved every 2 s) → verifying → uploading → done.
- Private, 404 or not-media links fail at once with a clear reason; 5xx and timeouts go through BullMQ's three backed-off attempts.
- `recoverStuckImports` re-queues imports a worker restart stranded, up to 3 times. It only touches rows unchanged for `IMPORT_STUCK_MS` that have no live queue entry.

**Security**
- The existing SSRF defences are unchanged: DNS-pinned connections, every redirect hop re-validated, private/loopback/link-local/metadata addresses blocked, a size cap while streaming, and the file signature beats the claimed Content-Type.
- Added in the API:
  - link validation (http(s) only, no credentials, ≤2048 characters, forbidden hosts rejected);
  - per-route throttles: preview 30/min, batch 20/min, single 60/min, retry 30/min;
  - per-workspace quotas `IMPORT_MAX_ACTIVE` (10) and `IMPORT_DAILY_LIMIT` (200), answered with 429;
  - batch status filtered to the caller's workspace.
- Preview thumbnails must be HTTPS.
- Look-alike hosts are no longer misdetected: `eviltiktok.com` used to count as TikTok.

**UI**
- Dashboard → **Import from links**, and the URLs tab in Create post's Add media panel. Each link shows a platform badge, thumbnail, title, duration, progress, size, status and error, with **Retry**, **Upload original file** (replaces the link in place), **Remove** and reorder.
- Statuses: Detecting, Preview ready, Importing, Processing, Completed, Requires original file, Permission required, Failed.
- **Create post with N files** opens the composer with the media attached in that order. Publishing, jobs and duplicate-publish protection are the existing ones.

**Migration** `20261220090000_media_import_tracking`: `media_assets.updated_at` (NOT NULL DEFAULT now(), backfills) and two indexes. It is additive and was verified on PostgreSQL 16 against an existing row.

### Universal video importer (source adapters, Facebook PPCA, YouTube Data API, media processing)

**Adapters.** `packages/shared/src/media-sources.ts` has one adapter per source. Each implements `detectSource`, `extractMetadata` and `checkAccess` and declares its capabilities. The API preview and the worker share them.

Network calls go through an injected `fetchJson`: the API uses a plain fetch with `redirect: "error"`, the worker uses the SSRF-safe client. Adapters only call fixed provider endpoints.

The worker's pipeline steps are `resolveAuthorizedMedia` (resolveSocial, resolveFacebook / resolveFacebookPublicPage / resolveInstagram) → importMedia (download) → `validateMedia` → probe / thumbnail → `storeMedia` (upload + size verification).

| Source | Metadata | Original file |
| --- | --- | --- |
| Direct MP4/MOV/WebM/image | file name | **yes**: download |
| Google Drive, Dropbox (public share) | file name | **yes**: download |
| Facebook, video on a Page connected to the workspace | Graph | **yes**: Video `source` with the Page token |
| Facebook, public Page video not connected | Meta oEmbed (needs oEmbed Read) | **only** with `META_PAGE_PUBLIC_CONTENT_ACCESS=yes` (Meta-approved Page Public Content Access), read with a connected user token, and only when Meta returns `source`; otherwise *Requires original file* / *Permission required* / *Unavailable* with Meta's reason |
| Instagram, connected professional account | Graph | **yes**: `media_url` |
| YouTube | Data API with `YOUTUBE_API_KEY` (title, channel, duration, HD/SD, private/removed); else oEmbed | **no**: the Data API returns metadata; `fileDetails` is owner-only metadata, not a file |
| TikTok | oEmbed | **no** |
| Threads, CapCut | none | **no** |

Meta's Video reference documents `source` as a URL to the raw, playable video file. For published Pages the app user can't manage, reading videos needs a user access token plus Page Public Content Access. Whether a given public video returns `source` is Meta's decision, so adstools tries the call and reports the outcome. It never assumes the video is downloadable.

**Media processing.**
- ffprobe gives duration, resolution and codecs for MP4/MOV/WebM. WebM previously had no duration. The built-in MP4 parser stays as the fallback.
- ffmpeg writes a poster frame (`<id>.thumb.jpg`) from the stored copy.
- After upload, a HEAD request confirms the stored size; a mismatch is retried.
- Temp files, including thumbnails, are always removed.
- ffmpeg is installed in the worker image. Without it, imports still succeed, with no generated thumbnail and built-in MP4 duration only.

**UI.**
- New statuses: *Checking access* and *Unavailable*.
- Links are checked and previewed first, then imported with **Import** or **Import all**.
- Also new: **Retry failed**, **Clear completed** (import page), an import summary, channel/Page name, and resolution (or HD/SD).
- Progress percentages are shown only when the total size is known.
- Create post flags profiles whose last eligibility check failed. Submitting needs an explicit second click; the server still enforces Page tasks.

**Security tests.** `apps/worker/test/safe-fetch.test.ts` covers private, loopback, link-local and metadata targets, DNS rebinding with mixed records, redirects to metadata, private and non-http targets, redirect loops, HTML responses, and Content-Length vs streamed-size limits. API tests cover workspace isolation for retry and duplicates.

**No migration**: the new metadata (width, height, codecs, thumbnailKey, definition, publicPageId) lives in `MediaAsset.metadata`.

### Phase 12 — Universal media extraction engine

**yt-dlp and gallery-dl: evaluated, not integrated.** Both are mature, actively maintained extractors (yt-dlp is Unlicense, gallery-dl is GPL-2.0). They work by reading platform web pages and private player endpoints, not documented APIs, and they include code whose purpose is getting around platform measures. Examples are YouTube signature and "n" challenge solving, and cookie import for logged-in content.

YouTube's Terms of Service prohibit downloading content unless YouTube expressly authorizes it, and prohibit circumventing features that prevent or restrict copying. The Meta, TikTok, Instagram and Pinterest terms prohibit automated collection without permission.

Shipping either tool in a hosted, multi-tenant SaaS would mean the operator automates that collection for every user, so neither is installed. Because neither is integrated, the docs record no version.

The reference repos were reviewed:
- **Fb_Downloder**: user-agent spoofing and HTML scraping; its README and LICENSE disagree (GPL-3.0 vs MIT).
- **MediaPort**: the page doesn't state its tooling or license.

No code was reused from either. Each source here uses an official API, an explicit public file link, or the original file.

**Adapter interface.** Each adapter in `packages/shared/src/media-sources.ts` implements:
- `detect`
- `extractMetadata` (getMetadata)
- `getAvailableFormats`, where the platform lists renditions
- `checkAccess`

The worker's `resolveAuthorizedMedia → importMedia → validateMedia → probe/thumbnail → storeMedia` performs the import. Formats carry `id, label (240p…4K), ext, mimeType, width, height, fps, bitrate, sizeBytes/estimatedSizeBytes, hasVideo, hasAudio`. Provider URLs are internal and are stripped from API responses (`publicFormats`).

**Capability matrix.** "Live-verified" means tested against the real provider from this environment. The sandbox's network allowlist blocks the provider hosts, so nothing in this phase is live-verified. Every row below is covered by unit tests with mocked provider responses.

| Source | Detection | Metadata | Original file | Category |
| --- | --- | --- | --- | --- |
| Direct MP4/MOV/WebM/image | ✓ | file name, ffprobe | download (SSRF-safe, signature check) | implemented and tested (e2e downloads real local fixtures) |
| Google Drive file (public) | ✓ | file name | download via `uc?export=download` | implemented, not live-verified |
| Dropbox file (public share) | ✓ (`/s/`, `/scl/fi/` with `rlkey` kept) | file name | download with `dl=1` | implemented, not live-verified |
| Google Drive / Dropbox **folders** | ✓ | — | no: "share the file itself" | unsupported (by design) |
| X / Twitter | ✓ (x.com, twitter.com) | X API v2 | MP4 variants via API, format choice | implemented, not live-verified; **requires `X_BEARER_TOKEN`** and an X API plan with read access |
| Reddit (v.redd.it, i.redd.it) | ✓ (incl. redd.it, `/s/` short links) | Reddit API (app-only OAuth) | fallback MP4 or DASH video + audio merged by ffmpeg | implemented, not live-verified; **requires `REDDIT_CLIENT_ID/SECRET`** and compliance with Reddit's Data API terms |
| Facebook, connected Page | ✓ (incl. fb.watch) | Graph | Video `source` | implemented, not live-verified |
| Facebook, public Page | ✓ | oEmbed | only with Meta-approved PPCA | requires permission |
| Instagram, connected professional account | ✓ | Graph | `media_url` | implemented, not live-verified; others: requires permission (connected account) |
| YouTube | ✓ | Data API / oEmbed | — | manual upload (metadata only) |
| TikTok | ✓ (incl. vm/vt short links) | oEmbed | — | manual upload |
| Threads, Pinterest, CapCut | ✓ | — / oEmbed | — | manual upload |

**Short links.** fb.watch, vm/vt.tiktok.com, pin.it and Reddit `/s/` links are resolved one hop by reading `Location`. The target is accepted only if it is the same platform, http(s), and carries no credentials.

**Pipeline.** BullMQ `media-import` queue (concurrency `IMPORT_CONCURRENCY`, retries with backoff, stuck-job recovery).

Stages, as the UI shows them:
1. Checking access
2. Downloading (real percentage only when the size is known)
3. Processing (merge, verify, probe, thumbnail)
4. Uploading to storage
5. Completed

An import is only *Completed* after the object exists in S3, its stored size matches (HEAD), and the DB row is READY with key, MIME type, size, and duration/resolution when ffprobe gives them.

**Cancel.** `POST media/imports/:id/cancel` removes a waiting job. A running worker checks `metadata.canceled` before each stage and on every progress tick, stops, and cleans up temp files. Canceled imports can be retried.

**Limits.**
- `MAX_IMPORT_DURATION_SEC` (default 3 h): checked before download when the source reports a duration, and again after probe.
- Size cap `MAX_IMPORT_BYTES`.
- Per-workspace daily quota.
- A batch holds at most 20 links.

**Security.**
- Every outbound request uses the SSRF-safe client (DNS-pinned, private, loopback and metadata ranges blocked, every redirect re-validated).
- Provider media must come from that platform's CDN hosts, checked before download and again on the final URL.
- ffmpeg and ffprobe run through `execFile` with argument arrays. A test proves that file names containing `$(…)`, `;`, backticks, `|` and `&` don't execute.
- Storage keys are `workspaces/<ws>/imports/<id>.<ext>`. URL-derived names are display-only and flattened. A test covers `%2e%2e%2f`.
- Tokens are never logged. Format ids are validated (`[\w.-]{1,64}`).
- Workspace isolation is enforced on cancel and retry, and tested.

**About the reported "Dropbox 403".** The 403 in the earlier screenshot came from the mocked UI demo data used for the browser check, not from a real import. Dropbox can't be reached from the sandbox, so no real Dropbox request was made.

The import does have three real Dropbox fixes:
- it keeps `rlkey` (new `/scl/fi/` links need it);
- it forces `dl=1` and drops `raw`;
- it rejects folder links with a clear message.

A private link, or a link whose owner turned off downloads, still returns 403 from Dropbox and is shown as *Failed* with that status.

### Phase 13: Media extraction engine (yt-dlp) for YouTube and Facebook

**Decision.** The owner decided this, overriding the Phase 12 "official APIs only" rule.

- yt-dlp is **always on** for public YouTube and Facebook video links.
- For Facebook it is tried **first**. The Graph API (connected Page / PPCA) is the fallback when yt-dlp can't read the video.
- YouTube's Terms of Service prohibit downloading except where YouTube expressly authorizes it. Using this feature is the operator's and the user's responsibility.
- adstools requires, server-side, that the user confirm they own each video or have the owner's permission (`rightsConfirmed`). The confirming user and the time are recorded on the import (`metadata.rightsConfirmedBy/At`).

**Licensing.**
- yt-dlp 2026.12.12 is Unlicense (public domain), installed with the `default` extras: `yt-dlp-ejs` 0.9.0, requests, certifi, brotli, mutagen, pycryptodomex, websockets.
- It runs as a separate process and isn't linked, so there is no copyleft impact.
- The `curl-cffi` browser-impersonation extra is **not** installed.

**What it never does.**
- It never signs in: no cookies, no browser cookies, no username/password, no netrc.
- It uses no impersonation, proxy rotation or PO-token providers.
- Private, members-only, age-gated, paid and "confirm you're not a bot" videos fail with a clear reason:
  - private, members-only, age-gated, paid → *Permission required*;
  - removed → *Unavailable*;
  - bot check → retried later with backoff, then *Failed*.
- YouTube's JavaScript challenges are solved by the scripts bundled in `yt-dlp-ejs`, run with Node (`--js-runtimes node`). `--no-remote-components` stops yt-dlp from downloading solver code at runtime.

**Pipeline** (BullMQ `media-import`, unchanged queue, retries and recovery):
1. **Preview.** The API offers two presets: *MP4 up to 1080p (H.264)*, the default and the most compatible for posting, and *Best quality (MP4)*. Metadata comes from oEmbed, or the YouTube Data API when a key is set. The API image does not run yt-dlp.
2. **Worker:**
   - `yt-dlp --dump-single-json` reads the title, channel, duration, thumbnail and the real format list. A summary is kept in `metadata.availableFormats` and `sourceMaxHeight`.
   - Live streams and premieres are refused. The duration limit is checked.
3. **Download** with the preset:
   - **mp4-1080:** `bv*[height<=1080][vcodec^=avc1]+ba[acodec^=mp4a]/…`.
   - **best:** `bv*+ba/b -S res,fps,br`.
   - Both are merged or remuxed to MP4 by ffmpeg (stream copy).
   - "Requested format is not available" → one fallback try with `bv*+ba/b` (`metadata.formatFallback`).
   - Format choice was checked offline with real yt-dlp against YouTube-like and Facebook-like format lists: 1080p → 137+140 (H.264+AAC); best → 2160p VP9+Opus; Facebook → the H.264 HD file.
4. **Conversion.** If *MP4 up to 1080p* came back as VP9/AV1 or above 1080p, ffmpeg re-encodes to H.264/AAC ≤1080p (`metadata.converted`).
5. **Progress.**
   - Live bytes, total, speed, ETA and stream (video/audio) come from yt-dlp's progress template. They are saved every 1.5 s, and the UI shows e.g. "Downloading 43% · 6.2 MB/s · 9 s left".
   - Cancel kills yt-dlp (SIGKILL) and removes the temp dir.
6. **Verify and store** (same as every import):
   - ffprobe and a signature check;
   - SHA-256 dedupe;
   - poster frame;
   - S3 upload;
   - a HEAD size check;
   - the row is marked READY only after the stored object's size matches.

**Security.**
- The URL is validated before yt-dlp runs: https, YouTube/Facebook host, single video, no credentials. YouTube links are rewritten to the canonical `watch?v=<id>`.
- The URL is passed after `--`, through `spawn` with an argument array (no shell).
- `--ignore-config --no-plugin-dirs --no-exec --no-batch-file` keep any config file, plugin or batch file from adding behaviour.
- `--use-extractors youtube,facebook,facebook:reel` keeps the generic extractor off, so a link can't make yt-dlp fetch arbitrary or internal hosts.
- Output goes to a fresh `sfextract-*` temp dir with fixed name `media.<ext>` and `--restrict-filenames`.
- Messages are stripped of signed URLs and paths before storage.
- `--max-filesize`, `MAX_IMPORT_DURATION_SEC`, and info/download timeouts apply.

**Image.** `Dockerfile.worker` installs `python3` and a venv at `/opt/yt-dlp` pinned to `YTDLP_VERSION`, and sets `YTDLP_PATH`. To update yt-dlp, change the build arg and rebuild the worker; YouTube changes often break older versions.

**Tests.**
- `apps/worker/test/extractor.test.ts`: URL validation, hardened arguments, progress parsing, failure classification, message sanitizing, info, download with progress and format fallback, not-installed, and the full pipeline to verified READY. Also private/unavailable/bot outcomes, Facebook fallback, a storage mismatch never marked COMPLETED, cancel, and VP9→H.264 conversion with real ffmpeg.
- These tests use `test/fixtures/fake-ytdlp.mjs` and never download real third-party videos.
- API tests cover the presets in preview and the rights confirmation requirement.
- e2e checks the confirmation is enforced.

**Not verified.** Real downloads from YouTube or Facebook: this environment's network blocks them. The real yt-dlp was run only to check that it accepts the argument lists and to check format selection on offline format lists.

### Phase 14: Facebook carousel ads with buttons (Marketing API)

**Why an ad.** On Facebook, a carousel with video cards and a button on each card is only available as an ad created in an ad account.
- Organic Page posts can't do it. Meta documents `child_attachments` with `call_to_action` as carousel *ad* data, and the Page post `call_to_action` field as ads-only.
- Organic carousels stay as they were: Facebook multi-photo or link cards without buttons, and Instagram mixed photos and videos without buttons.

**Flow** (Carousel editor, "Carousel ad · with buttons" tab; Create post → Carousel links to it):
1. Choose the Facebook account, Page and ad account.
2. Add 2–10 cards with the shared Add media panel: paste links (YouTube/Facebook videos via the extractor, direct files, Drive/Dropbox), upload, or pick from Recent.
3. Set each card's headline, description, link and **button**.
4. Set the primary text, website link, end card, auto-order, daily budget, countries and ages.
5. The live preview approximates the Facebook feed ad.
6. "Create paused ad" queues the `ads` BullMQ job. The worker creates, **all PAUSED**:
   - images in `/act/adimages` and videos in `/act/advideos` (Meta fetches our public media URL; the worker waits for `video_status=ready`; our poster frame becomes the thumbnail);
   - a creative with `object_story_spec.link_data.child_attachments` (per card: `link`, `name`, `description`, `image_hash` or `video_id`, and `call_to_action {type, value.link}`);
   - an `OUTCOME_TRAFFIC` campaign with a campaign daily budget;
   - a `LINK_CLICKS` ad set with countries, ages and `advantage_audience: 0`;
   - the ad.
7. Each id is saved as it's created, so a retry resumes and never duplicates a campaign.
8. On success the UI shows "Open in Ads Manager". Nothing is spent until someone turns the campaign on.

**Buttons offered** (`packages/shared/src/meta-ads.ts`, validated in the API and worker):

| Button | Meta type |
| --- | --- |
| Learn more | `LEARN_MORE` |
| Shop now | `SHOP_NOW` |
| Buy now | `BUY_NOW` |
| Order now | `ORDER_NOW` |
| Sign up | `SIGN_UP` |
| Subscribe | `SUBSCRIBE` |
| Apply now | `APPLY_NOW` |
| Book now | `BOOK_TRAVEL` |
| Get offer | `GET_OFFER` |
| Get quote | `GET_QUOTE` |
| Contact us | `CONTACT_US` |
| Download | `DOWNLOAD` |
| Watch more | `WATCH_MORE` |
| Listen now | `LISTEN_NOW` |
| Donate now | `DONATE_NOW` |
| Buy tickets | `BUY_TICKETS` |
| Get showtimes | `GET_SHOWTIMES` |
| Play game | `PLAY_GAME` |
| No button | `NO_BUTTON` |

All are values of Meta's `AdCreativeLinkDataCallToAction.type`. Meta accepts a subset per objective and validates at creation. Buttons that need a different campaign type (Send message / WhatsApp, Call now, Get directions, app installs, lead forms) are not offered.

**Requirements (not verifiable from this sandbox):**
- The Meta app must have **`ads_management`** approved (App Review, Advanced Access), with Business Verification.
- An admin adds `ads_management` to Admin → Integrations → Meta scopes. Users then refresh the Facebook account's permissions.
- The Facebook user needs an Advertiser role on the ad account and the Page.
- The ad account needs an active payment method.
- The public media URL must be reachable by Meta, so it can fetch videos.
- Only workspace **ADMIN/OWNER** can create ads, and each creation is written to the audit log.

**Data.** New table `ad_creations` (migration `20261221090000_ad_creations`: additive, idempotent, applied twice on Postgres 16 locally).

**Tests.**
- Worker (`ads.test.ts`, fake Graph API): payload shapes, PAUSED everywhere, button per card, video wait and poster thumbnail, currency units (USD cents, JPY), EU DSA fields, resume without duplicates, and permission/budget/inactive/video errors.
- API (`ads.test.ts`): setup listing, role, scope, ad-account access, inactive account, Page ownership, card/button/link rules, workspace media isolation.
- Shared: button list ⊂ Meta's enum, validation, scope opt-in.
- e2e: setup lists buttons; creating without an ad-capable account is refused.
- Mocked browser check of the editor and preview.
- **Not verified:** a real ad creation against Meta (needs an approved app and a real ad account).

## Verification status

What was actually executed on this branch, with results:
- **Local:**
  - `pnpm test:shared` 113/113.
  - `pnpm test:api` 103/103.
  - `pnpm test:worker` 80/80.
  - Typecheck clean for API, worker and web, using a Prisma client generated locally with `--no-engine`.
  - `pnpm build` succeeded.
  - The backup scripts and migrations ran against a local PostgreSQL 16, as described above.
- **CI (GitHub Actions):** each run is recorded in the final report of this work; see the PR's checks for the live state.
- **Not verified, because it needs real provider apps or production infrastructure:**
  - live Meta, Google and TikTok responses: all provider calls are mocked in tests, and diagnostics against real accounts need connected accounts;
  - TikTok app-audit state;
  - reachability of the production media URL from the public internet;
  - provider-portal callback registration;
  - off-host backup copies;
  - alert delivery to a real webhook.

### Admin-system dashboard layout (commits 9b7948d, a63d1e5)
- Shared building blocks in `apps/web/app/dashboard/ui.tsx`: PageHeader, StatStrip, Panel, EmptyState.
- Members, Manage posts, Auto-reply and Social accounts are now data tables with status pills and row actions; every page has a described header; form fieldsets render as titled panels.
- No API or data changes. Verified: shared 145, worker 136, API 120 passing; web tsc and `next build` OK; CI 86/86 e2e, restore drill OK, browser check on every page.

### Unified page template A–Z
- Topbar is now a breadcrumb (workspace / section / page) instead of repeating the page title.
- Media library (search, type filter, stat strip, cards with status pills), Billing (plan cards with readable limits), Account & security (panels with status pills), Analytics (stat strip, trend cards, posts table) and Platform admin (now inside the app shell, split into tabs: Overview, Integrations, Deployment & health, Reconciliation, Users, Workspaces) use the same PageHeader / StatStrip / Panel template as the other pages.
- Secondary ("ghost") buttons are outlined buttons instead of underlined links. No API or data changes.

### Remove a connected social account (confirmed by email)
- `POST /social/workspaces/:ws/accounts/:id/removal` (ADMIN) emails a single-use, 1-hour link to the admin who asked (only its SHA-256 is stored, `verification_tokens.subject_id` = account). Nothing changes until it is confirmed. Refused while scheduled/pending/processing posts target the account; refused (and the link discarded) when email can't be sent.
- `/confirm-account-removal` page shows what the link is for and acts only on a click (`describe` / `confirm`). On confirm: tokens, auto-reply rules and handled-comment records are deleted; profiles without post history are deleted; profiles that historical posts point at keep their row; the account becomes `REMOVED` (hidden from lists, pickers, posting, auto-reply) or is deleted when nothing points at it. A Facebook login takes its Instagram accounts with it. Posts on the platforms are not touched.
- Migration `20261222090000_social_account_removal` is additive (2 enum values, 1 nullable column); applied twice locally without error.
- Tests: 11 API unit tests (mocked Prisma + mail); 2 e2e steps on the real stack with Mailpit. App icon added (removes the `/favicon.ico` 404).
