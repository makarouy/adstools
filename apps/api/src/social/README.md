# Social

OAuth connection flows are implemented for:
- Facebook Pages (Meta OAuth, long-lived user token, encrypted Page tokens).
- Instagram professional accounts linked to Facebook Pages (discovered during the Facebook connection flow and published using the linked Page token).
- YouTube channels (Google OAuth with refresh-token storage).
- TikTok accounts (TikTok OAuth v2 with refresh-token storage).

Provider access tokens and refresh tokens are encrypted at rest. YouTube and TikTok access tokens are refreshed on demand by the publishing worker before publishing; a separate periodic refresh job is not required for the current publish path.

OAuth state is currently held in an in-process, 10-minute cache. Run a single API instance until state storage is moved to a shared durable store; otherwise a callback routed to a different API replica will be rejected.

Remaining integration work:
- Add durable shared OAuth state storage and one-time state consumption.
- Add Meta deauthorization / data deletion webhook handling.
- Add account-level permission and capability diagnostics, including clear reconnect guidance for revoked or expired grants.
- Complete provider app-review, redirect URI, permission, and production credential configuration.

TikTok publishing remains SELF_ONLY in the current adapter because unaudited apps are restricted to private visibility. YouTube publishing currently defaults to public visibility. Neither behavior should be described as a universal platform guarantee; account/app eligibility and review status still apply.
