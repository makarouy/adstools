"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { api, auth, ApiError } from "../lib/api";

export default function LoginPage() {
  const router = useRouter();
  const [mode, setMode] = useState<"login" | "register">("login");
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [needCode, setNeedCode] = useState(false);
  const [code, setCode] = useState("");

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const tokens =
        mode === "register"
          ? await api.register({ name, email, password })
          : await api.login({ email, password, ...(needCode ? { totp: code.trim() } : {}) });
      auth.save(tokens);
      // Ensure the user has at least one workspace to land in.
      const workspaces = await api.listWorkspaces();
      const ws =
        workspaces[0] ?? (await api.createWorkspace(`${name || "My"} workspace`));
      auth.workspace = ws.id;
      // Resume a team invite that sent the user here to sign in first.
      const pendingInvite = sessionStorage.getItem("sf_pending_invite");
      if (pendingInvite) {
        sessionStorage.removeItem("sf_pending_invite");
        router.push(`/invite?token=${encodeURIComponent(pendingInvite)}`);
        return;
      }
      router.push("/dashboard/accounts");
    } catch (err) {
      const message = err instanceof ApiError ? err.message : "Something went wrong";
      if (mode === "login" && /two-factor code required/i.test(message)) {
        setNeedCode(true);
        setError("Enter the 6-digit code from your authenticator app, or a backup code.");
      } else {
        setError(message);
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="shell">
      <div className="brand">adstools</div>
      <section style={{ maxWidth: 420, margin: "10vh auto" }}>
        <span className="eyebrow">{mode === "login" ? "WELCOME BACK" : "GET STARTED"}</span>
        <h1 style={{ fontSize: 34, letterSpacing: "-.04em", margin: "14px 0 24px" }}>
          {mode === "login" ? "Sign in" : "Create your account"}
        </h1>
        <form onSubmit={submit} style={{ display: "grid", gap: 14 }}>
          {mode === "register" && (
            <Field label="Name" value={name} onChange={setName} autoComplete="name" />
          )}
          <Field label="Email" type="email" value={email} onChange={setEmail} autoComplete="email" />
          <Field
            label="Password"
            type="password"
            value={password}
            onChange={setPassword}
            autoComplete={mode === "login" ? "current-password" : "new-password"}
          />
          {mode === "login" && needCode && (
            <Field label="Two-factor code" value={code} onChange={setCode} autoComplete="one-time-code" />
          )}
          {error && <p style={{ color: needCode && !code ? "var(--muted)" : "var(--danger)" }}>{error}</p>}
          <button disabled={busy}>
            {busy ? "Please wait…" : mode === "login" ? "Sign in" : "Create account"}
          </button>
        </form>
        {mode === "login" && (
          <p style={{ marginTop: 18 }}>
            <a href="/reset-password" style={{ color: "var(--accent-ink)" }}>Forgot password?</a>
          </p>
        )}
        <p style={{ color: "var(--muted)", marginTop: 18 }}>
          {mode === "login" ? "No account yet? " : "Already have an account? "}
          <a
            style={{ color: "var(--accent-ink)", cursor: "pointer" }}
            onClick={() => {
              setMode(mode === "login" ? "register" : "login");
              setError(null);
            }}
          >
            {mode === "login" ? "Create one" : "Sign in"}
          </a>
        </p>
      </section>
    </main>
  );
}

function Field(props: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  type?: string;
  autoComplete?: string;
}) {
  return (
    <label style={{ display: "grid", gap: 6, fontWeight: 600 }}>
      {props.label}
      <input
        type={props.type ?? "text"}
        value={props.value}
        autoComplete={props.autoComplete}
        onChange={(e) => props.onChange(e.target.value)}
        required
        style={{
          padding: "11px 12px",
          borderRadius: 9,
          border: "1px solid var(--border-strong)",
          background: "var(--surface-2)",
          color: "var(--ink)",
          fontSize: 15,
        }}
      />
    </label>
  );
}
