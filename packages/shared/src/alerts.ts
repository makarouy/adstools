/**
 * Operator alerts over an incoming webhook. The body carries both `text`
 * (Slack, Mattermost, Google Chat) and `content` (Discord), so one URL works
 * with the common chat tools. Never include secrets in `message`.
 */
export async function sendAlert(webhookUrl: string, message: string, opts: { timeoutMs?: number } = {}): Promise<{ ok: boolean; status?: number; error?: string }> {
  const text = `[adstools] ${message}`.slice(0, 1900);
  try {
    const res = await fetch(webhookUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text, content: text }),
      signal: AbortSignal.timeout(opts.timeoutMs ?? 10_000),
    });
    return { ok: res.ok, status: res.status };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}
