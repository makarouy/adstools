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

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const tokens =
        mode === "register"
          ? await api.register({ name, email, password })
          : await api.login({ email, password });
      auth.save(tokens);
      // Ensure the user has at least one workspace to land in.
      const workspaces = await api.listWorkspaces();
      const ws =
        workspaces[0] ?? (await api.createWorkspace(`${name || "My"} workspace`));
      auth.workspace = ws.id;
      router.push("/dashboard/accounts");
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Something went wrong");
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
          {error && <p style={{ color: "#ff8097" }}>{error}</p>}
          <button disabled={busy}>
            {busy ? "Please wait…" : mode === "login" ? "Sign in" : "Create account"}
          </button>
        </form>
        <p style={{ color: "#9cabc7", marginTop: 18 }}>
          {mode === "login" ? "No account yet? " : "Already have an account? "}
          <a
            style={{ color: "#8da2ff", cursor: "pointer" }}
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
          border: "1px solid #2a3a4e",
          background: "#0e1629",
          color: "#eef2ff",
          fontSize: 15,
        }}
      />
    </label>
  );
}
