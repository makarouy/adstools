"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { api, auth, ApiError } from "../lib/api";
import { DeploymentPanel, TestAlert } from "./deployment";
import { Shell } from "../dashboard/shell";
import { EmptyState, PageHeader, Panel, StatStrip } from "../dashboard/ui";

type Overview = Awaited<ReturnType<typeof api.adminOverview>>;
type User = Awaited<ReturnType<typeof api.adminUsers>>[number];
type Workspace = Awaited<ReturnType<typeof api.adminWorkspaces>>[number];
type ReconJob = Awaited<ReturnType<typeof api.adminReconciliation>>[number];
type Setting = Awaited<ReturnType<typeof api.adminSettings>>[number];

const money = (c: number) => `$${(c / 100).toLocaleString(undefined, { minimumFractionDigits: 2 })}`;

export default function AdminPage() {
  const router = useRouter();
  const [tab, setTab] = useState<"overview" | "integrations" | "health" | "recon" | "users" | "workspaces">("overview");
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


  const groups = Object.entries(settings.reduce<Record<string, Setting[]>>((acc, s) => { (acc[s.group] ??= []).push(s); return acc; }, {}));
  const TABS = [
    { id: "overview", label: "Overview" },
    { id: "integrations", label: "Integrations" },
    { id: "health", label: "Deployment & health" },
    { id: "recon", label: `Reconciliation${recon.length ? ` (${recon.length})` : ""}` },
    { id: "users", label: "Users" },
    { id: "workspaces", label: "Workspaces" },
  ] as const;
  const yes = (v: boolean) => <span className={`pill ${v ? "success" : ""}`}>{v ? "Yes" : "No"}</span>;

  return (
    <Shell active="admin">
      <PageHeader title="Platform admin" description="Health, API keys, publishing queue, users and workspaces for the whole platform." />
      {error && <p className="err">{error} {error.includes("admin") && "(you need platform-admin access)"}</p>}

      <div className="segmented page-tabs" role="tablist" aria-label="Admin sections">
        {TABS.map((t) => (
          <button key={t.id} type="button" role="tab" aria-selected={tab === t.id} className={tab === t.id ? "on" : ""} onClick={() => setTab(t.id)}>{t.label}</button>
        ))}
      </div>

      {tab === "overview" && overview && (
        <>
          <StatStrip items={[
            { label: "Users", value: overview.totals.users },
            { label: "Workspaces", value: overview.totals.workspaces, tone: "info" },
            { label: "Posts", value: overview.totals.posts },
            { label: "Paying customers", value: overview.totals.payingCustomers, tone: "success" },
            { label: "Revenue", value: money(overview.totals.revenueCents), tone: "success" },
            { label: "Needs reconciliation", value: overview.needsReconciliation, tone: overview.needsReconciliation ? "warn" : undefined },
          ]} />
          <Panel title="Publishing queue">
            <div className="queue-row">
              {Object.entries(overview.queue).map(([k, v]) => (
                <div key={k} className="queue-cell"><span>{k.charAt(0).toUpperCase() + k.slice(1)}</span><strong>{v}</strong></div>
              ))}
            </div>
            {overview.recentFailures.length > 0 && (
              <details style={{ marginTop: 14 }}>
                <summary className="mini">Recent failures ({overview.recentFailures.length})</summary>
                <ul className="mini">
                  {overview.recentFailures.map((f) => <li key={f.id}>{new Date(f.at).toLocaleString()} — {f.error ?? "—"}</li>)}
                </ul>
              </details>
            )}
          </Panel>
        </>
      )}

      {tab === "integrations" && (
        <>
          <p className="mini" style={{ marginTop: 0 }}>Set API keys here instead of editing <code>.env</code>. Secrets are stored encrypted and never shown back. Leave a field blank to keep its current value, or type a new one to replace it.</p>
          {settingsNote && <p className="ok">{settingsNote}</p>}
          <div className="settings-grid">
            {groups.map(([group, items]) => {
              const done = items.filter((s) => s.configured).length;
              return (
                <Panel key={group} title={group} tools={<span className={`pill ${done === items.length ? "success" : done ? "warn" : ""}`}>{done}/{items.length} set</span>}>
                  <div className="setting-list">
                    {items.map((s) => (
                      <label key={s.key} className="setting-row">
                        <span className="setting-key">{s.key}</span>
                        <input
                          type={s.secret ? "password" : "text"}
                          placeholder={s.secret ? (s.configured ? "•••••••• (set — type to replace)" : "not set") : (s.value ?? "not set")}
                          value={draft[s.key] ?? ""}
                          onChange={(e) => setDraft((d) => ({ ...d, [s.key]: e.target.value }))}
                        />
                        <span className="cell-sub" title={`source: ${s.source}`} style={{ color: s.configured ? "var(--success)" : "var(--muted)" }}>
                          {s.configured ? `Set (${s.source})` : "Not set"}{s.hint ? ` · ${s.hint}` : ""}
                        </span>
                      </label>
                    ))}
                  </div>
                  {group.startsWith("Email") && <TestEmail />}
                  {group === "Monitoring" && <TestAlert />}
                </Panel>
              );
            })}
          </div>
          <div className="sticky-save">
            <span className="mini">Changes apply after saving.</span>
            <button onClick={saveSettings} disabled={savingSettings}>{savingSettings ? "Saving…" : "Save integrations"}</button>
          </div>
        </>
      )}

      {tab === "health" && <Panel title="Deployment & health"><DeploymentPanel /></Panel>}

      {tab === "recon" && (
        <Panel title="Reconciliation" count={recon.length} flush>
          <p className="mini" style={{ padding: "12px 18px 0", margin: 0 }}>Publishes whose result was unclear, waiting for a provider status check. Recheck only asks the provider what happened; it never publishes again. The worker also rechecks these every minute.</p>
          {reconNote && <p className="ok" style={{ padding: "0 18px" }}>{reconNote}</p>}
          {recon.length === 0 ? <EmptyState title="Nothing awaiting reconciliation">Every publish has a confirmed result.</EmptyState> : (
            <div className="table-scroll">
              <table>
                <thead><tr><th>Post</th><th>Provider</th><th>Profile</th><th>Container</th><th className="num">Attempts</th><th>Last error</th><th>Created</th><th style={{ textAlign: "right" }}>Actions</th></tr></thead>
                <tbody>
                  {recon.map((j) => (
                    <tr key={j.jobId}>
                      <td>{j.post.caption || <span className="muted">No caption</span>}</td>
                      <td>{j.provider}</td>
                      <td>{j.profile.name}</td>
                      <td className="mini">{j.providerContainerId ?? "—"}</td>
                      <td className="num">{j.attempts}</td>
                      <td className="mini">{j.lastError ?? "—"}</td>
                      <td className="mini" style={{ whiteSpace: "nowrap" }}>{new Date(j.createdAt).toLocaleString()}</td>
                      <td><div className="row-actions">
                        <button className="mini-btn" disabled={recheckingId === j.jobId} onClick={() => recheck(j.jobId)}>{recheckingId === j.jobId ? "Checking…" : "Recheck status"}</button>
                      </div></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Panel>
      )}

      {tab === "users" && (
        <Panel title="Users" count={users.length} flush>
          <div className="table-scroll">
            <table>
              <thead><tr><th>User</th><th>Status</th><th className="num">Workspaces</th><th>Email confirmed</th><th>2FA</th><th>Admin</th><th>Joined</th></tr></thead>
              <tbody>
                {users.map((u) => (
                  <tr key={u.id}>
                    <td><span className="cell-main"><span className="avatar">{(u.name || u.email).slice(0, 1).toUpperCase()}</span><span><strong>{u.name}</strong><span className="cell-sub">{u.email}</span></span></span></td>
                    <td><span className={`pill ${u.status === "ACTIVE" ? "success" : "warn"}`}>{u.status.charAt(0) + u.status.slice(1).toLowerCase()}</span></td>
                    <td className="num">{u.workspaces}</td>
                    <td>{yes(u.emailVerified)}</td>
                    <td>{yes(u.twoFactor)}</td>
                    <td>{yes(u.isPlatformAdmin)}</td>
                    <td className="mini" style={{ whiteSpace: "nowrap" }}>{new Date(u.createdAt).toLocaleDateString(undefined, { dateStyle: "medium" })}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Panel>
      )}

      {tab === "workspaces" && (
        <Panel title="Workspaces" count={workspaces.length} flush>
          <div className="table-scroll">
            <table>
              <thead><tr><th>Workspace</th><th>Plan</th><th className="num">Members</th><th className="num">Posts</th><th className="num">Accounts</th><th>Created</th></tr></thead>
              <tbody>
                {workspaces.map((w) => (
                  <tr key={w.id}>
                    <td><strong>{w.name}</strong><span className="cell-sub">{w.slug}</span></td>
                    <td>
                      <select
                        aria-label={`Plan for ${w.name}`}
                        value={w.plan}
                        style={{ width: "auto" }}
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
                    <td className="num">{w.members}</td>
                    <td className="num">{w.posts}</td>
                    <td className="num">{w.accounts}</td>
                    <td className="mini" style={{ whiteSpace: "nowrap" }}>{new Date(w.createdAt).toLocaleDateString(undefined, { dateStyle: "medium" })}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Panel>
      )}
    </Shell>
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
