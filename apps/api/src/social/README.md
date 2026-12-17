# Social

OAuth connect for Facebook Pages. The login URL is built server-side with a
signed state; the callback exchanges the code, upgrades to a long-lived token,
lists Pages, and stores each Page token encrypted (AES-256-GCM) in the profile.
Endpoints: POST /v1/social/workspaces/:id/facebook/connect, GET callback,
GET/DELETE accounts.

TODO: Instagram, TikTok, YouTube adapters; token-refresh job; webhook de-auth.
