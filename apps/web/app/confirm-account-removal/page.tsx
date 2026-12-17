"use client";

import { Suspense, useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import { api, ApiError } from "../lib/api";

const PROVIDER: Record<string, string> = { FACEBOOK: "Facebook", INSTAGRAM: "Instagram", YOUTUBE: "YouTube", TIKTOK: "TikTok" };

/**
 * Opened from the removal email. It only shows what the link is for; nothing
 * is removed until the button is pressed (mail scanners open links on their own).
 */
function Confirm() {
  const token = useSearchParams().get("token") ?? "";
  const [info, setInfo] = useState<{ accountName: string; provider: string; expiresAt: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<{ removed: string[]; keptForHistory: number } | null>(null);

  useEffect(() => {
    if (!token) { setError("This page needs the link from the email."); return; }
    api.describeAccountRemoval(token)
      .then(setInfo)
      .catch((e) => setError(e instanceof ApiError ? e.message : "Couldn't check this link."));
  }, [token]);

  async function confirm() {
    setBusy(true);
    setError(null);
    try {
      setDone(await api.confirmAccountRemoval(token));
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Couldn't remove the account.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="shell">
      <div className="brand">adstools</div>
      <section style={{ maxWidth: 480, margin: "10vh auto" }}>
        <h1 style={{ fontSize: 28, letterSpacing: "-.03em", margin: "0 0 16px" }}>
          {done ? "Account removed" : "Remove connected account"}
        </h1>
        {done ? (
          <>
            <p style={{ color: "var(--ink-2)" }}>
              Removed {done.removed.join(" and ")} from adstools. Its sign-in tokens and auto-reply rules are deleted.
              {done.keptForHistory > 0 && " Your earlier posts still show the Page name in Manage posts and Analytics."}
              {" "}Posts already on the platforms were not changed.
            </p>
            <p style={{ marginTop: 20 }}><a href="/dashboard/accounts" style={{ color: "var(--accent-ink)" }}>Back to Social accounts</a></p>
          </>
        ) : info ? (
          <>
            <p style={{ color: "var(--ink-2)" }}>
              This removes <strong>{info.accountName}</strong> ({PROVIDER[info.provider] ?? info.provider}) from your workspace.
              {info.provider === "FACEBOOK" && " Instagram accounts connected through this Facebook login are removed too."}
            </p>
            <ul style={{ color: "var(--ink-2)", paddingLeft: 18, lineHeight: 1.7 }}>
              <li>Its sign-in tokens, auto-reply rules and comment records are deleted.</li>
              <li>It disappears from Social accounts and from every “Post to” list.</li>
              <li>Earlier posts keep their history. Posts on the platforms themselves are not touched.</li>
              <li>You can connect it again later as a new account.</li>
            </ul>
            {error && <p className="err">{error}</p>}
            <div style={{ display: "flex", gap: 10, marginTop: 18, flexWrap: "wrap" }}>
              <button className="danger" disabled={busy} onClick={() => void confirm()}>{busy ? "Removing…" : "Remove account"}</button>
              <a href="/dashboard/accounts" className="btnlike" style={{ background: "var(--surface)", color: "var(--ink)", border: "1px solid var(--border-strong)", boxShadow: "none" }}>Keep it</a>
            </div>
            <p className="mini" style={{ marginTop: 14 }}>This link works once and expires {new Date(info.expiresAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}.</p>
          </>
        ) : error ? (
          <>
            <p className="err">{error}</p>
            <p style={{ marginTop: 20 }}><a href="/dashboard/accounts" style={{ color: "var(--accent-ink)" }}>Go to Social accounts</a></p>
          </>
        ) : (
          <p className="muted">Checking the link…</p>
        )}
      </section>
    </main>
  );
}

export default function ConfirmAccountRemovalPage() {
  return (
    <Suspense fallback={null}>
      <Confirm />
    </Suspense>
  );
}
