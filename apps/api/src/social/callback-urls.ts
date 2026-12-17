/**
 * Every URL a provider's developer portal must know about, derived from API_URL.
 * The OAuth flows and Admin → Deployment use this one function, so what the
 * admin copies is exactly what adstools sends as redirect_uri.
 */
export function providerCallbackUrls(apiUrl: string) {
  const base = `${apiUrl.replace(/\/$/, "")}/v1/social`;
  return {
    facebookOAuth: `${base}/facebook/callback`,
    metaDeauthorize: `${base}/meta/deauthorize`,
    metaDataDeletion: `${base}/meta/data-deletion`,
    metaDataDeletionStatus: `${base}/meta/data-deletion/status`,
    youtubeOAuth: `${base}/youtube/callback`,
    tiktokOAuth: `${base}/tiktok/callback`,
  };
}

/** Grouped for display: where each URL goes in each portal. */
export function callbackChecklist(apiUrl: string) {
  const u = providerCallbackUrls(apiUrl);
  return [
    { provider: "Meta (Facebook / Instagram)", field: "Facebook Login → Settings → Valid OAuth Redirect URIs", url: u.facebookOAuth },
    { provider: "Meta (Facebook / Instagram)", field: "App settings → Advanced → Deauthorize callback URL", url: u.metaDeauthorize },
    { provider: "Meta (Facebook / Instagram)", field: "App settings → Basic → Data deletion request URL", url: u.metaDataDeletion },
    { provider: "YouTube (Google Cloud)", field: "OAuth client → Authorized redirect URIs", url: u.youtubeOAuth },
    { provider: "TikTok", field: "Login Kit → Redirect URI", url: u.tiktokOAuth },
  ];
}
