"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { api, auth, ApiError } from "../../lib/api";
import { Shell } from "../shell";
import { PageHeader, Panel } from "../ui";

type Me = Awaited<ReturnType<typeof api.me>>;

export default function SecurityPage() {
  const router = useRouter();
  const [me, setMe] = useState<Me | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [setup, setSetup] = useState<{ secret: string; otpauthUrl: string } | null>(null);
  const [code, setCode] = useState("");
  const [backupCodes, setBackupCodes] = useState<string[] | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      setMe(await api.me());
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Couldn't load your account");
    }
  }, []);

  useEffect(() => {
    if (!auth.access) { router.push("/login"); return; }
    load();
  }, [router, load]);

  async function run(fn: () => Promise<void>) {
    setError(null);
    setNote(null);
    setBusy(true);
    try { await fn(); } catch (e) {
      setError(e instanceof ApiError ? e.message : "Something went wrong");
    } finally { setBusy(false); }
  }

  const startSetup = () => run(async () => {
    setBackupCodes(null);
    setSetup(await api.twoFactorSetup());
    setCode("");
  });
  const enable = () => run(async () => {
    const r = await api.twoFactorEnable(code.trim());
    setSetup(null);
    setCode("");
    setBackupCodes(r.backupCodes);
    await load();
  });
  const disable = () => run(async () => {
    await api.twoFactorDisable(code.trim());
    setCode("");
    setBackupCodes(null);
    setNote("Two-factor sign-in is turned off.");
    await load();
  });
  const newBackupCodes = () => run(async () => {
    const r = await api.twoFactorBackupCodes(code.trim());
    setCode("");
    setBackupCodes(r.backupCodes);
    await load();
  });
  const resend = () => run(async () => {
    await api.resendVerification();
    setNote(`We've sent a new confirmation link to ${me?.email}.`);
  });

  const codeInput = (
    <input
      inputMode="numeric"
      autoComplete="one-time-code"
      placeholder="6-digit code"
      value={code}
      onChange={(e) => setCode(e.target.value)}
      style={{ width: 160 }}
    />
  );

  return (
    <Shell active="security">
      <PageHeader title="Account & security" description="Your profile, email confirmation and two-step sign-in." />

      {note && <p className="muted">{note}</p>}
      {error && <p className="err">{error}</p>}
      {!me ? <p className="muted">Loading…</p> : (
        <>
          <div className="grid-2 tight">
          <Panel title="Profile">
            <div className="cell-main">
              <span className="avatar lg">{(me.name || me.email).slice(0, 1).toUpperCase()}</span>
              <span><strong>{me.name}</strong><span className="cell-sub">{me.email}</span></span>
            </div>
          </Panel>
          <Panel title="Email address" tools={<span className={`pill ${me.emailVerified ? "success" : "warn"}`}>{me.emailVerified ? "Confirmed" : "Not confirmed"}</span>}>
          {me.emailVerified ? (
            <p className="muted" style={{ margin: 0 }}>{me.email} is confirmed. Sign-in and team emails go here.</p>
          ) : (
            <div style={{ display: "flex", gap: 12, alignItems: "center", flexWrap: "wrap" }}>
              <p className="muted" style={{ margin: 0 }}>Not confirmed yet. Use the link we emailed you.</p>
              <button style={{ width: "auto" }} disabled={busy} onClick={resend}>Send a new link</button>
            </div>
          )}
          </Panel>
          </div>

          <Panel title="Two-factor sign-in" tools={<span className={`pill ${me.twoFactorEnabled ? "success" : ""}`}>{me.twoFactorEnabled ? "On" : "Off"}</span>}>
          {me.twoFactorEnabled ? (
            <>
              <p className="muted">
                On. Signing in asks for a code from your authenticator app. {me.backupCodesLeft} backup code{me.backupCodesLeft === 1 ? "" : "s"} left.
              </p>
              <p className="mini">Enter a current code to turn it off or to get new backup codes.</p>
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
                {codeInput}
                <button style={{ width: "auto" }} disabled={busy || code.trim().length < 6} onClick={newBackupCodes}>New backup codes</button>
                <button className="danger" style={{ width: "auto" }} disabled={busy || code.trim().length < 6} onClick={disable}>Turn off</button>
              </div>
            </>
          ) : setup ? (
            <>
              <p className="muted">
                1. In your authenticator app (Google Authenticator, Microsoft Authenticator, 1Password…), add an account and choose to enter a setup key.
              </p>
              <p>Setup key: <code style={{ userSelect: "all", fontSize: 15 }}>{setup.secret}</code></p>
              <p className="mini" style={{ wordBreak: "break-all" }}>
                Or open this link on your phone: <a href={setup.otpauthUrl} style={{ color: "var(--accent-ink)" }}>{setup.otpauthUrl}</a>
              </p>
              <p className="muted">2. Enter the 6-digit code the app shows to finish.</p>
              <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
                {codeInput}
                <button style={{ width: "auto" }} disabled={busy || code.trim().length < 6} onClick={enable}>Turn on</button>
                <button className="secondary" style={{ width: "auto" }} onClick={() => setSetup(null)}>Cancel</button>
              </div>
            </>
          ) : (
            <>
              <p className="muted" style={{ marginTop: 0 }}>Turn it on so signing in also needs a 6-digit code from an authenticator app on your phone.</p>
              <button style={{ width: "auto" }} disabled={busy} onClick={startSetup}>Set up two-factor sign-in</button>
            </>
          )}

          </Panel>

          {backupCodes && backupCodes.length > 0 && (
            <div style={{ marginTop: 20, padding: 16, border: "1px solid var(--border-strong)", borderRadius: 12 }}>
              <p style={{ marginTop: 0 }}>
                Backup codes — save these somewhere safe. Each works once if you lose your phone. They won't be shown again.
              </p>
              <pre style={{ fontSize: 15, lineHeight: 1.6, margin: 0, userSelect: "all" }}>{backupCodes.join("\n")}</pre>
            </div>
          )}
        </>
      )}
    </Shell>
  );
}
