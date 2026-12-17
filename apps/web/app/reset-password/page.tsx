"use client";

import { Suspense, useState } from "react";
import { useSearchParams } from "next/navigation";
import { api, ApiError } from "../lib/api";

const field = { display: "grid", gap: 6, fontWeight: 600 } as const;

/** Without a token: ask for the email and send a reset link. With one: set a new password. */
function Reset() {
  const token = useSearchParams().get("token") ?? "";
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  async function requestLink(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api.forgotPassword(email.trim());
      setDone("If an account uses that address, we've sent it a link to reset the password. Check your inbox.");
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Couldn't send the reset link.");
    } finally {
      setBusy(false);
    }
  }

  async function setNewPassword(e: React.FormEvent) {
    e.preventDefault();
    if (password.length < 8) return setError("Use at least 8 characters.");
    if (password !== confirm) return setError("The two passwords don't match.");
    setBusy(true);
    setError(null);
    try {
      await api.resetPassword(token, password);
      setDone("Your password is changed. Sign in with the new password.");
    } catch (err) {
      setError(err instanceof ApiError ? `${err.message}. The link may have expired — request a new one.` : "Couldn't change the password.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="shell">
      <div className="brand">adstools</div>
      <section style={{ maxWidth: 420, margin: "10vh auto" }}>
        <h1 style={{ fontSize: 30, letterSpacing: "-.03em", margin: "0 0 20px" }}>
          {token ? "Choose a new password" : "Reset your password"}
        </h1>
        {done ? (
          <>
            <p style={{ color: "var(--ink-2)" }}>{done}</p>
            <p style={{ marginTop: 20 }}><a href="/login" style={{ color: "var(--accent-ink)" }}>Back to sign in</a></p>
          </>
        ) : token ? (
          <form onSubmit={setNewPassword} style={{ display: "grid", gap: 14 }}>
            <label style={field}>
              New password
              <input type="password" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} />
            </label>
            <label style={field}>
              Repeat new password
              <input type="password" autoComplete="new-password" value={confirm} onChange={(e) => setConfirm(e.target.value)} />
            </label>
            {error && <p style={{ color: "var(--danger)" }}>{error}</p>}
            <button disabled={busy}>{busy ? "Please wait…" : "Change password"}</button>
          </form>
        ) : (
          <form onSubmit={requestLink} style={{ display: "grid", gap: 14 }}>
            <p style={{ color: "var(--muted)", margin: 0 }}>Enter your account email and we'll send you a link to set a new password.</p>
            <label style={field}>
              Email
              <input type="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} />
            </label>
            {error && <p style={{ color: "var(--danger)" }}>{error}</p>}
            <button disabled={busy || !email}>{busy ? "Please wait…" : "Send reset link"}</button>
            <p style={{ margin: 0 }}><a href="/login" style={{ color: "var(--accent-ink)" }}>Back to sign in</a></p>
          </form>
        )}
      </section>
    </main>
  );
}

export default function ResetPasswordPage() {
  return (
    <Suspense fallback={null}>
      <Reset />
    </Suspense>
  );
}
