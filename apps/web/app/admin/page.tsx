"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { api, auth, ApiError } from "../lib/api";
import { DeploymentPanel, TestAlert } from "./deployment";

type Overview = Awaited<ReturnType<typeof api.adminOverview>>;
type User = Awaited<ReturnType<typeof api.adminUsers>>[number];
type Workspace = Awaited<ReturnType<typeof api.adminWorkspaces>>[number];
type ReconJob = Awaited<ReturnType<typeof api.adminReconciliation>>[number];
type Setting = Awaited<ReturnType<typeof api.adminSettings>>[number];

const money = (c: number) => `$${(c / 100).toLocaleString(undefined, { minimumFractionDigits: 2 })}`;

export default function AdminPage() {
  const router = useRouter();
  const [overview, setOverview] = useState<Overview | null>(null);
  const [users, setUsers] = useState<User[]>([]);
  const [workspaces, setWorkspaces] = useState<Workspace[]>([]);
  const [recon, setRecon] = useState<ReconJob[]>([]);
  const [reconNote, setReconNote] = useState<string | null>(null);
  const [recheckingId, setRecheckingId] = useState("");
  const [settings, setSettings] = useState<Setting[]>([]);
  const [draft, setDraft] = useState<Record<string, string>>({});
  const [settingsNote, setSettingsNote] = useState<string | null>(null);
  const [savingSettings, setSavingSettings] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      const [o, u, w, r, s] = await Promise.all([
        api.adminOverview(), api.adminUsers(), api.adminWorkspaces(),
        api.adminReconciliation().catch(() => []), api.adminSettings().catch(() => []),
      ]);
      setOverview(o); setUsers(u); setWorkspaces(w); setRecon(r); setSettings(s);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Failed to load admin data");
    }
  }, []);

  async function saveSettings() {
    // Only send fields the operator actually typed into (non-empty drafts).
    const changed = Object.fromEntries(Object.entries(draft).filter(([, v]) => v !== undefined));
    if (Object.keys(changed).length === 0) { setSettingsNote("Nothing to save — type a value first."); return; }
    setSavingSettings(true); setSettingsNote(null);
    try {
      const s = await api.adminSettingsSave(changed);
      setSettings(s); setDraft({});
      setSettingsNote("Saved. Secrets are stored encrypted and never shown back.");
    } catch (e) {
      setSettingsNote(e instanceof ApiError ? e.message : "Save failed");
    } finally {
      setSavingSettings(false);
    }
  }

  async function recheck(jobId: string) {
    setRecheckingId(jobId); setReconNote(null);
    try {
      const r = await api.adminReconciliationRecheck(jobId);
      setReconNote(
        r.reconciled
          ? `Job ${jobId.slice(0, 8)}: recovered (provider ${r.providerStatus}${r.alreadyRecovered ? ", already recovered" : ""}).`
          : r.providerStatus === "CHECK_QUEUED"
            ? `Job ${jobId.slice(0, 8)}: status check queued. Refresh in a few seconds to see the result.`
            : `Job ${jobId.slice(0, 8)}: still ${r.providerStatus} — kept for reconciliation.`,
      );
      await load();
    } catch (e) {
      setReconNote(e instanceof ApiError ? e.message : "Recheck failed");
    } finally {
      setRecheckingId("");
    }
  }

  useEffect(() => {
    if (!auth.access) { router.push("/login"); return; }
    load();
  }, [router, load]);

  const tile = (label: string, value: string | number) => (
    <div style={{ border: "1px solid var(--border)", borderRadius: 10, padding: "12px 14px" }}>
      <div className="mini">{label}</div>
      <div style={{ fontSize: 24, fontWeight: 700 }}>{value}</div>
    </div>
  );

  return (
    <main style={{ maxWidth: 1100, margin: "0 auto", padding: 24 }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
        <h1>Platform admin</h1>
        <a href="/dashboard" className="mini">← Back to app</a>
      </div>

      {error && <p className="err">{error} {error.includes("admin") && "(you need platform-admin access)"}</p>}

      {overview && (
        <>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(140px,1fr))", gap: 12, margin: "16px 0" }}>
            {tile("Users", overview.totals.users)}
            {tile("Workspaces", overview.totals.workspaces)}
            {tile("Posts", overview.totals.posts)}
            {tile("Paying customers", overview.totals.payingCustomers)}
            {tile("Revenue", money(overview.totals.revenueCents))}
            {tile("Needs reconciliation", overview.needsReconciliation)}
          </div>

          <h2 style={{ fontSize: 16 }}>Publishing queue</h2>
          <div style={{ display: "flex", gap: 10, flexWrap: "wrap", marginBottom: 8 }}>
            {Object.entries(overview.queue).map(([k, v]) => (
              <span key={k} className="mini" style={{ border: "1px solid var(--border)", borderRadius: 6, padding: "3px 8px" }}>{k}: {v}</span>
            ))}
          </div>
          {overview.recentFailures.length > 0 && (
            <details style={{ marginBottom: 20 }}>
              <summary className="mini">Recent failures ({overview.recentFailures.length})</summary>
              <ul className="mini">
                {overview.recentFailures.map((f) => <li key={f.id}>{new Date(f.at).toLocaleString()} — {f.error ?? "—"}</li>)}
              </ul>
            </details>
          )}
        </>
      )}

      <h2 style={{ fontSize: 16 }}>Integrations</h2>
      <p className="mini">Set your API keys here instead of editing <code>.env</code>. Secrets are stored encrypted and never shown back — a configured field shows ✓; leave a field blank to keep the current value, or type a new one to replace it.</p>
      {settingsNote && <p className="mini" style={{ color: "#2563eb" }}>{settingsNote}</p>}
      {Object.entries(settings.reduce<Record<string, Setting[]>>((acc, s) => { (acc[s.group] ??= []).push(s); return acc; }, {})).map(([group, items]) => (
        <div key={group} style={{ border: "1px solid var(--border)", borderRadius: 10, padding: 12, marginBottom: 10 }}>
          <div style={{ fontWeight: 600, marginBottom: 8 }}>{group}</div>
          <div style={{ display: "grid", gap: 8 }}>
            {items.map((s) => (
              <label key={s.key} style={{ display: "grid", gridTemplateColumns: "220px 1fr auto", gap: 10, alignItems: "center" }}>
                <span className="mini" style={{ fontFamily: "monospace" }}>{s.key}</span>
                <input
                  type={s.secret ? "password" : "text"}
                  placeholder={s.secret ? (s.configured ? "•••••••• (set — type to replace)" : "not set") : (s.value ?? "not set")}
                  value={draft[s.key] ?? ""}
                  onChange={(e) => setDraft((d) => ({ ...d, [s.key]: e.target.value }))}
                />
                <span className="mini" title={`source: ${s.source}`} style={{ color: s.configured ? "var(--success)" : "var(--muted)" }}>
                  {s.configured ? `✓ ${s.source}` : "—"}
                </span>
                {s.hint && <span className="mini" style={{ gridColumn: "2 / 4", color: "var(--muted)" }}>{s.hint}</span>}
              </label>
            ))}
          </div>
          {group.startsWith("Email") && <TestEmail />}
          {group === "Monitoring" && <TestAlert />}
        </div>
      ))}
      <button onClick={saveSettings} disabled={savingSettings} style={{ width: "auto", marginBottom: 24 }}>
        {savingSettings ? "Saving…" : "Save integrations"}
      </button>

      <DeploymentPanel />

      <h2 style={{ fontSize: 16 }}>Reconciliation</h2>
      <p className="mini">Publishes whose result was unclear, waiting for a provider status check. Recheck only asks the provider what happened; it never publishes again. The worker also rechecks these every minute.</p>
      {reconNote && <p className="mini" style={{ color: "#2563eb" }}>{reconNote}</p>}
      {recon.length === 0 ? (
        <p className="muted">Nothing awaiting reconciliation. 🎉</p>
      ) : (
        <div style={{ overflowX: "auto", marginBottom: 24 }}>
          <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 14 }}>
            <thead><tr>{["Post", "Provider", "Profile", "Container", "Attempts", "Last error", "Created", ""].map((h) => <th key={h} style={{ textAlign: "left", padding: "6px 8px" }}>{h}</th>)}</tr></thead>
            <tbody>
              {recon.map((j) => (
                <tr key={j.jobId} style={{ borderTop: "1px solid var(--border)" }}>
                  <td style={{ padding: "6px 8px" }}>{j.post.caption || <span className="muted">No caption</span>}</td>
                  <td style={{ padding: "6px 8px" }}>{j.provider}</td>
                  <td style={{ padding: "6px 8px" }}>{j.profile.name}</td>
                  <td style={{ padding: "6px 8px" }} className="mini">{j.providerContainerId ?? "—"}</td>
                  <td style={{ padding: "6px 8px" }}>{j.attempts}</td>
                  <td style={{ padding: "6px 8px" }} className="mini">{j.lastError ?? "—"}</td>
                  <td style={{ padding: "6px 8px" }} className="mini">{new Date(j.createdAt).toLocaleString()}</td>
                  <td style={{ padding: "6px 8px" }}>
                    <button style={{ width: "auto" }} disabled={recheckingId === j.jobId} onClick={() => recheck(j.jobId)}>
                      {recheckingId === j.jobId ? "Checking…" : "Recheck status"}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <h2 style={{ fontSize: 16 }}>Users</h2>
      <div style={{ overflowX: "auto", marginBottom: 24 }}>
        <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 14 }}>
          <thead><tr>{["Name", "Email", "Status", "WS", "Verified", "2FA", "Admin", "Joined"].map((h) => <th key={h} style={{ textAlign: "left", padding: "6px 8px" }}>{h}</th>)}</tr></thead>
          <tbody>
            {users.map((u) => (
              <tr key={u.id} style={{ borderTop: "1px solid var(--border)" }}>
                <td style={{ padding: "6px 8px" }}>{u.name}</td>
                <td style={{ padding: "6px 8px" }}>{u.email}</td>
                <td style={{ padding: "6px 8px" }}>{u.status}</td>
                <td style={{ padding: "6px 8px" }}>{u.workspaces}</td>
                <td style={{ padding: "6px 8px" }}>{u.emailVerified ? "✓" : "—"}</td>
                <td style={{ padding: "6px 8px" }}>{u.twoFactor ? "✓" : "—"}</td>
                <td style={{ padding: "6px 8px" }}>{u.isPlatformAdmin ? "✓" : "—"}</td>
                <td style={{ padding: "6px 8px" }} className="mini">{new Date(u.createdAt).toLocaleDateString()}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <h2 style={{ fontSize: 16 }}>Workspaces</h2>
      <div style={{ overflowX: "auto" }}>
        <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 14 }}>
          <thead><tr>{["Name", "Slug", "Plan", "Members", "Posts", "Accounts", "Created"].map((h) => <th key={h} style={{ textAlign: "left", padding: "6px 8px" }}>{h}</th>)}</tr></thead>
          <tbody>
            {workspaces.map((w) => (
              <tr key={w.id} style={{ borderTop: "1px solid var(--border)" }}>
                <td style={{ padding: "6px 8px" }}>{w.name}</td>
                <td style={{ padding: "6px 8px" }} className="mini">{w.slug}</td>
                <td style={{ padding: "6px 8px" }}>
                  <select
                    aria-label={`Plan for ${w.name}`}
                    value={w.plan}
                    onChange={async (e) => {
                      const planCode = e.target.value;
                      try {
                        await api.adminSetWorkspacePlan(w.id, planCode);
                        setWorkspaces((list) => list.map((x) => (x.id === w.id ? { ...x, plan: planCode } : x)));
                      } catch (err) {
                        setError(err instanceof ApiError ? err.message : "Couldn't change the plan");
                      }
                    }}
                  >
                    {w.plan === "custom" && <option value="custom" disabled>Custom</option>}
                    <option value="free">Free</option>
                    <option value="pro">Pro</option>
                    <option value="business">Business</option>
                  </select>
                </td>
                <td style={{ padding: "6px 8px" }}>{w.members}</td>
                <td style={{ padding: "6px 8px" }}>{w.posts}</td>
                <td style={{ padding: "6px 8px" }}>{w.accounts}</td>
                <td style={{ padding: "6px 8px" }} className="mini">{new Date(w.createdAt).toLocaleDateString()}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </main>
  );
}

/** Sends a test message with the saved SMTP settings and shows the real result. */
function TestEmail() {
  const [to, setTo] = useState("");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);
  async function send() {
    setBusy(true);
    setResult(null);
    try {
      const r = await api.adminTestEmail(to.trim());
      setResult(r.sent ? { ok: true, text: `Sent to ${to.trim()}. Check that inbox (and spam).` } : { ok: false, text: r.error ?? "Not sent" });
    } catch (e) {
      setResult({ ok: false, text: e instanceof ApiError ? e.message : "Couldn't send the test email" });
    } finally {
      setBusy(false);
    }
  }
  return (
    <div style={{ marginTop: 10 }}>
      <div className="mini" style={{ marginBottom: 6 }}>Save first, then send a test. Port 465 uses SSL; 587 uses STARTTLS.</div>
      <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
        <input type="email" placeholder="you@example.com" value={to} onChange={(e) => setTo(e.target.value)} style={{ flex: "1 1 220px" }} />
        <button style={{ width: "auto" }} disabled={busy || !to.trim()} onClick={send}>{busy ? "Sending…" : "Send test email"}</button>
      </div>
      {result && <p className={result.ok ? "ok" : "err"} style={{ marginBottom: 0 }}>{result.text}</p>}
    </div>
  );
}
