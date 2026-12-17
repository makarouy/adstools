# Media

Presigned S3 direct uploads (POST /uploads → PUT → POST /finalize) and a media
library (GET /, PATCH :id, DELETE :id).

**Video URL import**: POST /imports classifies the URL (direct / cloud / social)
and enqueues a worker job. Downloadable URLs are fetched behind an SSRF-safe
client (DNS validated + IP pinned, size & content-type capped) and stored in S3
(MediaAsset READY). Social URLs get public oEmbed metadata only and become
PREVIEW_ONLY with a fallback to connect the account or upload the original —
never scraped or downloaded from the page. GET /imports/:id polls status.
