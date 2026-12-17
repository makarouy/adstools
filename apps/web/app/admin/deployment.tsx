"use client";

import { useEffect, useState } from "react";
import { api, ApiError, type Deployment, type StorageCheck } from "../lib/api";

const DOT = (ok: boolean) => <span style={{ color: ok ? "var(--success)" : "#dc2626", fontWeight: 700 }}>{ok ? "✓" : "✕"}</span>;
const box = { border: "1px solid var(--border)", borderRadius: 10, padding: 12, marginBottom: 10 } as const;
const errText = (e: unknown, fallback: string) => (e instanceof ApiError ? e.message : fallback);

/** Readiness, provider callback URLs and a real media reachability check. */
export function DeploymentPanel() {
  const [d, setD] = useState<Deployment | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [check, setCheck] = useState<StorageCheck | null>(null);
  const [checking, setChecking] = useState(false);
  const [checkError, setCheckError] = useState<string | null>(null);
  const [copied, setCopied] = useState("");

  const load = () => api.adminDeployment().then(setD, (e) => setLoadError(errText(e, "Couldn't load deployment status")));
  useEffect(() => { void load(); }, []);

  async function runStorageCheck() {
    setChecking(true);
    setCheckError(null);
    try {
      setCheck(await api.adminStorageCheck());
    } catch (e) {
      setCheckError(errText(e, "The storage check couldn't run"));
    } finally {
      setChecking(false);
    }
  }

  async function copy(url: string) {
    try {
      await navigator.clipboard.writeText(url);
      setCopied(url);
    } catch {
      setCopied("");
    }
  }

  return (
    <>
      <h2 style={{ fontSize: 16 }}>Deployment</h2>
      {loadError && <p className="err">{loadError}</p>}
      {d && (
        <>
          <div style={box}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline" }}>
              <div style={{ fontWeight: 600 }}>Readiness</div>
              <button style={{ width: "auto" }} onClick={() => void load()}>Check again</button>
            </div>
            <ul className="mini" style={{ listStyle: "none", padding: 0, margin: "8px 0 0", display: "grid", gap: 4 }}>
              {(["database", "redis", "storage", "worker"] as const).map((k) => {
                const c = d.readiness.checks[k];
                return (
                  <li key={k} data-status="readiness">
                    {DOT(c.ok)} <strong>{k === "redis" ? "Redis (queue)" : k[0]!.toUpperCase() + k.slice(1)}</strong>
                    {c.ms != null && <span style={{ color: "var(--muted)" }}> · {c.ms} ms</span>}
                    {c.detail && <span style={{ color: "var(--muted)" }}> — {c.detail}</span>}
                  </li>
                );
              })}
            </ul>
            <p className="mini" style={{ color: "var(--muted)", marginBottom: 0 }}>
              Point your uptime monitor at <code>{d.apiUrl.replace(/\/$/, "")}/v1/health/ready</code>. It answers 503 when any of these is down.
            </p>
          </div>

          <div style={box}>
            <div style={{ fontWeight: 600, marginBottom: 6 }}>Redirect and callback URLs</div>
            <p className="mini" style={{ marginTop: 0 }}>Register these exactly as shown in each provider&apos;s developer portal. They&apos;re built from <code>API_URL</code> ({d.apiUrl}), the same way adstools builds them during sign-in.</p>
            {d.warnings.map((w) => <p key={w} className="mini" data-status="warning" style={{ color: "#b45309" }}>{w}</p>)}
            <div style={{ overflowX: "auto" }}>
              <table className="mini" style={{ width: "100%", borderCollapse: "collapse" }}>
                <thead><tr style={{ textAlign: "left" }}><th>Provider</th><th>Where</th><th>URL</th><th /></tr></thead>
                <tbody>
                  {d.callbacks.map((c) => (
                    <tr key={c.url} style={{ borderTop: "1px solid var(--border)" }}>
                      <td style={{ padding: "4px 6px" }}>
                        {c.provider}{" "}
                        {(() => {
                          const set = c.provider.startsWith("Meta") ? d.credentials.meta : c.provider.startsWith("YouTube") ? d.credentials.youtube : d.credentials.tiktok;
                          return <span data-status="credentials" style={{ color: set ? "var(--success)" : "var(--muted)" }}>{set ? "· keys set" : "· keys not set"}</span>;
                        })()}
                      </td>
                      <td style={{ padding: "4px 6px" }}>{c.field}</td>
                      <td style={{ padding: "4px 6px", fontFamily: "monospace", wordBreak: "break-all" }}>{c.url}</td>
                      <td style={{ padding: "4px 6px" }}>
                        <button style={{ width: "auto" }} onClick={() => void copy(c.url)}>{copied === c.url ? "Copied" : "Copy"}</button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          <div style={box}>
            <div style={{ fontWeight: 600, marginBottom: 6 }}>Media storage</div>
            <p className="mini" style={{ marginTop: 0 }}>
              Facebook, Instagram and TikTok download your media from its public URL. This uploads a small test file, downloads it the way they do (no credentials), compares the bytes and deletes it.
            </p>
            <button style={{ width: "auto" }} disabled={checking} onClick={() => void runStorageCheck()}>
              {checking ? "Checking…" : "Check media storage"}
            </button>
            {checkError && <p className="err">{checkError}</p>}
            {check && (
              <div className="mini" style={{ marginTop: 8 }}>
                <div data-status="storage">{DOT(check.upload.ok)} Upload with app credentials{check.upload.detail ? ` — ${check.upload.detail}` : ""}</div>
                <div data-status="storage">
                  {DOT(check.publicFetch.ok)} Anonymous download from <code style={{ wordBreak: "break-all" }}>{check.publicUrl}</code>
                  {check.publicFetch.status != null && ` — HTTP ${check.publicFetch.status}`}
                  {check.publicFetch.bytesMatch === false && " — content didn't match"}
                  {check.publicFetch.detail ? ` — ${check.publicFetch.detail}` : ""}
                </div>
                <div data-status="storage">{DOT(check.cleanup.ok)} Test file removed{check.cleanup.detail && !check.cleanup.ok ? ` — ${check.cleanup.detail}` : ""}</div>
                {check.warnings.map((w) => <p key={w} data-status="warning" style={{ color: "#b45309", margin: "6px 0 0" }}>{w}</p>)}
                <p style={{ color: "var(--muted)", marginBottom: 0 }}>{check.note}</p>
              </div>
            )}
          </div>
        </>
      )}
    </>
  );
}

/** Sends a test message to ALERT_WEBHOOK_URL and shows the real result. */
export function TestAlert() {
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);
  async function send() {
    setBusy(true);
    setResult(null);
    try {
      const r = await api.adminTestAlert();
      setResult(r.sent ? { ok: true, text: "Test alert sent. Check the channel." } : { ok: false, text: r.error ?? "Not sent" });
    } catch (e) {
      setResult({ ok: false, text: errText(e, "Couldn't send the test alert") });
    } finally {
      setBusy(false);
    }
  }
  return (
    <div style={{ marginTop: 10 }}>
      <button style={{ width: "auto" }} disabled={busy} onClick={send}>{busy ? "Sending…" : "Send test alert"}</button>
      {result && <p className={result.ok ? "ok" : "err"} style={{ marginBottom: 0 }}>{result.text}</p>}
    </div>
  );
}
