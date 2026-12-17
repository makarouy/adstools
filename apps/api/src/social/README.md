# Social

OAuth connection flows are implemented for:
- Facebook Pages (Meta OAuth, long-lived user token, encrypted Page tokens).
- Instagram professional accounts linked to Facebook Pages (discovered during the Facebook connection flow and published using the linked Page token).
- YouTube channels (Google OAuth with refresh-token storage).
- TikTok accounts (TikTok OAuth v2 with refresh-token storage).

Provider access tokens and refresh tokens are encrypted at rest. YouTube and TikTok access tokens are refreshed on demand by the publishing worker before publishing; a separate periodic refresh job is not required for the current publish path.

OAuth state is stored as a SHA-256 hash in PostgreSQL with a 10-minute expiry. Callback consumption uses an atomic update so a state can be used only once across API replicas. Expired rows are cleaned when new OAuth states are created.

Meta deauthorization is exposed at POST /v1/social/meta/deauthorize. Meta data deletion is exposed at POST /v1/social/meta/data-deletion; it verifies the signed request, revokes and anonymizes matching Facebook/Instagram account and profile identifiers, removes profile-linked auto-reply/comment records, and returns a persisted confirmation code with a status URL at GET /v1/social/meta/data-deletion/status. Manual disconnect revokes tokens without deleting historical posts; disconnecting a Facebook identity also revokes its linked Instagram account. The callback verifies Meta's signed_request with the configured Meta App Secret, marks matching Facebook/Instagram connections REVOKED, clears encrypted account tokens, and removes profile token metadata.

Account diagnostics expose connection status, credential presence, profile availability, known token expiry, and provider scopes. Meta scopes can be re-inspected live with the official Graph API debug_token edge using the configured app credentials. The diagnostics also expose Meta's granular_scopes target_ids per Page when the provider returns them; a permission without target_ids is shown as applying to all targets. See https://developers.facebook.com/docs/graph-api/reference/debug_token. YouTube and TikTok use the scope string returned during OAuth token exchange; those records are not live revalidation. Missing scopes are reported as missing or unconfirmed, not as proof that a provider has denied access. Google/TikTok access-token expiry is distinguished from a missing refresh credential; their workers refresh access tokens at publish time. Provider app-review, redirect URI, permission, and production credential configuration remain deployment prerequisites.

TikTok publishing remains SELF_ONLY in the current adapter because unaudited apps are restricted to private visibility. YouTube publishing currently defaults to public visibility. Neither behavior should be described as a universal platform guarantee; account/app eligibility and review status still apply.
