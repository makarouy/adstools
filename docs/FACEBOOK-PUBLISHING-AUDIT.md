# Facebook publishing — audit and capability report

Branch `refactor/posting-architecture`. Scope: the "Complete Facebook Publishing System Rearchitecture" spec.
Decision (owner, 2026-12-18): **rebuild in place** — keep working code, data and Git history; remove duplication;
build what is missing. Navigation shows **Facebook only**; Instagram, YouTube and TikTok code and data stay.

Legend: ✅ works (tested) · 🟡 partial · ❌ missing · ⛔ not offered by Meta's official API (or not verified).
"Tested" means automated tests with **mocked** Meta responses, plus the CI end-to-end run against a real
Postgres/Redis/S3/worker stack whose Facebook accounts have **no real tokens**. No test in this repository
publishes to a real Facebook Page; real publishing must be verified on the production VPS with a real Page.

## 1. Where things live (reused, not duplicated)

| Spec component | Existing implementation |
|---|---|
| FacebookOAuthService / PageService / PermissionService | `apps/api/src/social/social.service.ts` (OAuth, long-lived tokens, Pages, re-consent, diagnostics, deauth + data-deletion callbacks), `packages/shared/src/providers/facebook.ts`, `packages/shared/src/oauth-scopes.ts` |
| Photo / Video / Reels / Story / Text / Link-carousel publishers | `packages/shared/src/providers/facebook.ts#publish` (one adapter, one branch per format) |
| Publishing orchestrator | `apps/api/src/publishing/publishing.service.ts` (validation, targets, jobs) + `apps/worker/src/processors/publishing.processor.ts` (BullMQ) |
| Reconciliation | `publishing.processor.ts` phases + `reconciliation-scheduler.ts` + `apps/api/src/reconciliation` |
| Capability registry | `packages/shared/src/publishing-capabilities.ts` |
| Media library | `apps/api/src/media`, `packages/shared/src/s3.ts`, `apps/worker/src/processors/import.processor.ts` |
| Scheduling / calendar | `apps/api/src/calendar`, BullMQ delayed jobs, Facebook native `scheduled_publish_time` |
| Insights | `apps/api/src/analytics`, `apps/worker/src/processors/analytics-refresh.ts` |

Graph API version is configurable (`FB_API_VERSION`, default `v26.0`) in one place per package.

## 2. Feature inventory

### Accounts and Pages (spec §2)
| Item | Status |
|---|---|
| Official OAuth connect, long-lived token, Pages list | ✅ |
| Token encryption at rest (AES-GCM), tokens never returned to the browser | ✅ |
| Token validity + granted/declined/missing permissions, Page tasks | ✅ diagnostics |
| Expired/revoked detection, reconnect, re-consent for missing permissions | ✅ |
| Disconnect; **remove** (email-confirmed, history kept) | ✅ |
| Meta deauthorization + data-deletion callbacks (signed_request verified) | ✅ |
| Page ID check on every publish (profile must belong to the workspace) | ✅ |
| Page **profile picture** | ❌ → being added |
| "Refresh Page information" on demand | 🟡 via re-consent only |

### Composer and post types (spec §3, §5)
| Format | Graph API used | Status |
|---|---|---|
| Text, link | `POST /{page}/feed` (`message`, `link`) | ✅ now + native schedule |
| Single / multi photo | unpublished `POST /{page}/photos` then `/feed` with `attached_media` | ✅ up to 10 |
| Video | `POST /{page}/videos` (graph-video host), title + description | ✅ now + native schedule |
| Reel | `POST /{page}/video_reels` start → upload → finish | ✅ now + schedule |
| Story (photo / video) | `/{page}/photo_stories`, `/{page}/video_stories` | ✅ publish now only (no schedule parameter) |
| Link carousel | `/{page}/feed` with `child_attachments` (link, name, description, picture) | ✅ |
| **Mixed video + image carousel (organic)** | — | ⛔ `FACEBOOK_ORGANIC_MIXED_MEDIA_CAROUSEL_UNSUPPORTED` (see §3) |
| Drafts | `draft: true` on create | ✅ create; ❌ edit → being added |
| Drag-and-drop ordering, previews | 🟡 ordering by buttons in places; previews per type | |

### Media library (spec §4)
Presigned upload, finalize with object-existence + exact-size check, magic-byte (file signature) validation,
processing status, signed URLs, public CDN URL setting, URL import with SSRF protection: ✅.
Search + type filter: ✅ (client side). Replace file, server pagination and sort: ❌ → planned.

### Multi-Page publishing (spec §6)
One `PostTarget` + one `PublishJob` per Page with its own status, idempotency key and result: ✅.
Post status `PARTIALLY_PUBLISHED` when some Pages fail: ✅. User-facing **retry of failed Pages only**: ❌ → being added
(must skip any Page whose publish may already have happened — phases `publish_started` / `ambiguous`).

### Scheduling (spec §7)
BullMQ delayed jobs (durable in Redis), retries with exponential backoff, idempotency keys, job locking, worker
recovery of stuck jobs, reschedule/cancel from the Calendar: ✅. Editing the content of a scheduled post: ❌ → being added.
Spec status `QUEUED` = our `PENDING`; `CANCELLED` = our `CANCELED` (same meaning, existing enum kept).

### Post management (spec §8)
Calendar and provider-side "Manage posts" exist. A searchable list of **this app's** posts with per-Page results,
Facebook post ID/URL, errors, retry and edit: ❌ → being added as **Posts**. Audit log of publishing actions: 🟡.

### Reconciliation (spec §10)
Phases (`container_building … publish_started, ambiguous, confirmed`), never re-publishing when a publish may have
started, `NEEDS_RECONCILIATION` + provider status checks (`findRecentPagePost`, `getVideoStatus`): ✅.
Stored: Page ID, provider post ID, timestamp, attempts, last error ✅; API version and method per result: 🟡 → being added.

### Insights (spec §11)
Post insights from the official API, stored verbatim, missing metrics shown as "—": ✅.

### Notifications (spec §12)
No notification infrastructure exists: ❌ → being added (in-app).

## 3. Mixed video + image carousel — finding

Status: **`FACEBOOK_ORGANIC_MIXED_MEDIA_CAROUSEL_UNSUPPORTED`**.

* The organic multi-link post (`/{page}/feed` + `child_attachments`) documents link cards with an image
  (`picture` / `image_hash`), name, description and link. It does not document a video card.
* Video carousel cards exist in the **Marketing API** (ad creatives). An ad creative is not an organic Page post,
  and publishing its story post has not been verified to produce an organic post; adstools never substitutes one.
* This could not be checked against the live API from the build environment (Facebook is not reachable there).
  It stays unsupported unless a real Page test on production shows otherwise. Supported alternatives: a multi-photo
  post, a video post, or a link carousel.

## 4. Work plan (in order)
1. Facebook-only navigation; **Pages** view with picture and Page ID.
2. **Posts**: list/search/filter (Page, type, status, date), per-Page results with post ID/URL and errors, edit drafts
   and scheduled posts, cancel, retry failed Pages without duplicates.
3. **Notifications** (in-app): published, failed, processing, cancelled, connection expired, permission missing,
   media failed.
4. Store API version + method on each result; media replace + server pagination.
5. Tests for each, docs, CI.

## 5. Delivered (2026-12-18)

* **Flow modelled on tube2post** (the owner's reference): the Overview is a "Post to Pages" launcher; Create post is
  Add media (URLs / Upload / Recent) → **1. Posts** (one block per video/Reel/Story, own caption and title, drag to
  reorder) → **2. Destination Pages** (search, Select all) → bar with *posts × Pages*, delay between posts, Schedule,
  **Post now**. Facebook-style preview of the first post.
* **Delay between posts** is a server-side queue delay (`startDelaySeconds`, max 1 h), not a browser timer.
* **Facebook-only navigation** (Facebook · Tools · Settings). `lib/platforms.ts` decides which platforms the screens show;
  the API, data and tests still cover Instagram, YouTube and TikTok.
* **Pages**: Page picture (Facebook's public `/{page-id}/picture`), Page ID, health, permissions, refresh, disconnect, remove.
* **Posts** and **Scheduled**: search, Page / type / status / date filters, paging; each Page's result with Facebook post
  ID and link, error, attempts; Edit (drafts and not-yet-sent scheduled posts), Publish draft, Cancel, Duplicate,
  **Retry failed Pages** (never one whose publish may have reached Facebook). The provider-side list moved to *Page posts*.
* Tests: shared 147, worker 136, API 136 (4 new posts-management tests, 1 batch-delay test); e2e create step updated.

Still open from the spec: in-app notifications; media replace and server-side media paging; custom video thumbnails.
