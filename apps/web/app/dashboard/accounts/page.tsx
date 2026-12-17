"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { api, auth, ApiError } from "../../lib/api";
import { Shell } from "../shell";
import { EmptyState, PageHeader, Panel, StatStrip } from "../ui";
import { EligibilityBadge, EligibilityChecks } from "../eligibility";

type Account = Awaited<ReturnType<typeof api.listAccounts>>[number];

export default function AccountsPage() {
  const router = useRouter();
  const [accounts, setAccounts] = useState<Account[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [diagnostics, setDiagnostics] = useState<Record<string, Awaited<ReturnType<typeof api.accountDiagnostics>> | null>>({});
  const [checking, setChecking] = useState<string | null>(null);
  const [removing, setRemoving] = useState<string | null>(null);

  useEffect(() => {
    if (!auth.access || !auth.workspace) {
      router.push("/login");
      return;
    }
    const params = new URLSearchParams(window.location.search);
    if (params.get("connected")) setNotice("Account connected.");
    if (params.get("reconsent") === "ok") setNotice("Permissions refreshed. All requested permissions are granted.");
    if (params.get("reconsent") === "partial") {
      setError(`Permissions refreshed, but these were not granted: ${params.get("missing")?.split(",").join(", ")}. Publishing features that need them won't work until you approve them.`);
    }
    if (params.get("error")) setError(params.get("error"));
    api
      .listVisibleAccounts(auth.workspace)
      .then(setAccounts)
      .catch((e) => setError(e instanceof ApiError ? e.message : "Failed to load accounts"));
  }, [router]);

  async function connect() {
    setError(null);
    try {
      const { authorizeUrl } = await api.connectFacebook(auth.workspace!);
      window.location.href = authorizeUrl;
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Could not start connection");
    }
  }

  async function connectYouTube() {
    setError(null);
    try {
      const { authorizeUrl } = await api.connectYouTube(auth.workspace!);
      window.location.href = authorizeUrl;
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Could not start connection");
    }
  }

  async function connectTikTok() {
    setError(null);
    try {
      const { authorizeUrl } = await api.connectTikTok(auth.workspace!);
      window.location.href = authorizeUrl;
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Could not start connection");
    }
  }

  async function disconnect(accountId: string, displayName: string) {
    if (!confirm(`Disconnect ${displayName}? Existing posts and history will be kept, but publishing to this account will stop.`)) return;
    setError(null);
    try {
      await api.disconnectAccount(auth.workspace!, accountId);
      setAccounts((current) => current?.map((a) => a.id === accountId
        ? { ...a, status: "REVOKED" }
        : a) ?? null);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Could not disconnect account");
    }
  }

  async function remove(accountId: string, displayName: string, provider: string) {
    const extra = provider === "FACEBOOK" ? " Instagram accounts connected through this Facebook login are removed too." : "";
    if (!confirm(`Remove ${displayName} from adstools?${extra}\n\nWe'll email you a confirmation link first — nothing is removed until you open it.`)) return;
    setError(null);
    setNotice(null);
    setRemoving(accountId);
    try {
      const r = await api.requestAccountRemoval(auth.workspace!, accountId);
      setNotice(`We sent a confirmation link to ${r.sentTo}. Open it within 1 hour to finish removing ${r.accounts.join(" and ")}.`);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Could not start removing the account");
    } finally {
      setRemoving(null);
    }
  }

  async function inspectPermissions(accountId: string) {
    setChecking(accountId);
    setError(null);
    try {
      const result = await api.accountDiagnostics(auth.workspace!, accountId);
      setDiagnostics((current) => ({ ...current, [accountId]: result }));
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Could not inspect provider permissions");
    } finally {
      setChecking(null);
    }
  }

  /**
   * Refresh permissions / reconnect an existing account: the provider asks again
   * for missing or declined permissions, and the same account record is updated
   * (it must be the same provider identity; ids, posts and history are kept).
   */
  async function reconnect(accountId: string) {
    setError(null);
    try {
      const { authorizeUrl } = await api.reconsentAccount(auth.workspace!, accountId);
      window.location.href = authorizeUrl;
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Couldn't start the permission refresh");
    }
  }

  const PLAT: Record<string, { bg: string; letter: string; name: string }> = {
    FACEBOOK: { bg: "#1877f2", letter: "f", name: "Facebook" },
    INSTAGRAM: { bg: "linear-gradient(135deg,#f58529,#dd2a7b,#8134af)", letter: "◎", name: "Instagram" },
    YOUTUBE: { bg: "#ff0033", letter: "▶", name: "YouTube" },
    TIKTOK: { bg: "#111", letter: "♪", name: "TikTok" },
  };
  const HEALTH: Record<string, [string, string, string]> = {
    connected: ["success", "Healthy", "Connection looks healthy based on stored credentials and profile data."],
    inactive: ["danger", "Inactive", "Connection is inactive; reconnect to restore access."],
    credentials_missing: ["danger", "No credential", "No stored access or refresh credential. Reconnect this account."],
    expired: ["danger", "Expired", "Stored token expiry has passed and no refresh credential is stored. Reconnect is required."],
    access_expired_refreshable: ["warn", "Refreshes on use", "Access token has expired, but a refresh credential is stored. The worker refreshes it when publishing."],
    expiring_soon: ["warn", "Expires soon", "Stored token is due to expire within 7 days. Reconnect if publishing fails."],
    expiry_unknown: ["", "Expiry unknown", "Credential is stored, but the provider did not supply a known expiry time."],
    no_profiles: ["warn", "No profiles", "No publishable profiles are currently associated with this account."],
  };
  const list = accounts ?? [];
  const healthy = list.filter((a) => a.health === "connected").length;
  return (
    <Shell active="accounts">
      <PageHeader title="Pages" description="Connect your Facebook account with official Facebook Login, then publish to the Pages you manage. Check permissions, refresh an expiring connection, or remove it — post history is kept."
        actions={<button onClick={connect}><span className="plat" style={{ background: "#fff", color: "#1877f2", width: 20, height: 20, fontSize: 12, borderRadius: 6 }}>f</span>{accounts && accounts.length ? "Connect another Facebook account" : "Connect Facebook"}</button>} />
      {notice && <p className="ok">{notice}</p>}
      {error && <p className="err">{error}</p>}
      {accounts && accounts.length > 0 && (
        <StatStrip items={[
          { label: "Facebook logins", value: list.length },
          { label: "Pages", value: list.reduce((n, a) => n + a.profiles.length, 0), tone: "info" },
          { label: "Healthy", value: healthy, tone: "success" },
          { label: "Need attention", value: list.length - healthy, tone: list.length - healthy ? "warn" : undefined },
        ]} />
      )}
      <Panel title="Connected Facebook accounts" count={accounts?.length} flush>
        {!accounts ? <p className="muted" style={{ padding: 18, margin: 0 }}>Loading…</p>
          : accounts.length === 0 ? (
            <EmptyState title="No accounts connected" action={<button onClick={connect}>Connect Facebook</button>}>
              Connect a Facebook account to pick the Pages you manage, then publish to them.
            </EmptyState>
          ) : (
            <div className="table-scroll">
              <table>
                <thead><tr><th>Facebook login</th><th>Pages</th><th>Status</th><th>Token expires</th><th style={{ textAlign: "right" }}>Actions</th></tr></thead>
                <tbody>
                  {accounts.map((a) => {
                    const pl = PLAT[a.provider];
                    const [tone, label, detail] = HEALTH[a.health] ?? ["", a.health, ""];
                    return [
                      <tr key={a.id}>
                        <td>
                          <span className="cell-main">
                            <span className="plat" style={{ background: pl?.bg ?? "var(--muted)" }}>{pl?.letter ?? a.provider[0]}</span>
                            <span style={{ minWidth: 0 }}><strong>{a.displayName}</strong><span className="cell-sub">{pl?.name ?? a.provider} · {a.status.toLowerCase()}</span></span>
                          </span>
                        </td>
                        <td>
                          {a.profiles.map((p) => (
                            <div key={p.id} className="page-line">
                              <PagePic id={p.providerProfileId} name={p.name} provider={a.provider} />
                              <span style={{ minWidth: 0 }}>
                              <strong>{p.name}</strong>{p.providerProfileId && <span className="cell-sub" style={{ marginTop: 0 }}>Page ID {p.providerProfileId}</span>}
                              {p.eligibility && <span className="mini" style={{ display: "block" }}><EligibilityBadge canPublish={p.eligibility.canPublish} />{p.eligibility.canPublish !== true && p.eligibility.problems[0] ? ` — ${p.eligibility.problems[0]}` : ""}</span>}
                              </span>
                            </div>
                          ))}
                        </td>
                        <td title={detail}><span className={`pill ${tone}`}>{label}</span>{a.status !== "ACTIVE" && <span className="cell-sub" style={{ color: "var(--warn)" }}>Reconnect to restore publishing.</span>}</td>
                        <td style={{ whiteSpace: "nowrap" }}>{a.tokenExpiresAt ? new Date(a.tokenExpiresAt).toLocaleDateString(undefined, { dateStyle: "medium" }) : <span className="mini">—</span>}</td>
                        <td>
                          <div className="row-actions">
                            <button className="mini-btn" disabled={checking === a.id} onClick={() => void inspectPermissions(a.id)}>{checking === a.id ? "Checking…" : "Check permissions"}</button>
                            <button className="mini-btn" onClick={() => void reconnect(a.id)}>{a.status === "ACTIVE" ? "Refresh permissions" : "Reconnect"}</button>
                            {a.status === "ACTIVE" && <button className="mini-btn" onClick={() => void disconnect(a.id, a.displayName)}>Disconnect</button>}
                            <button className="mini-btn danger-btn" disabled={removing === a.id} onClick={() => void remove(a.id, a.displayName, a.provider)}>{removing === a.id ? "Sending…" : "Remove"}</button>
                          </div>
                        </td>
                      </tr>,
                      diagnostics[a.id] ? (
                        <tr key={`${a.id}-diag`}><td colSpan={5} style={{ background: "var(--surface)" }}>
                  <div style={{ padding: 14, borderRadius: 12, background: "var(--surface-2)", border: "1px solid var(--border)" }}>
                    <strong>Permission diagnostics</strong>
                    <p className="mini" style={{ marginTop: 6 }}>
                      Token validity: {diagnostics[a.id]!.tokenValidity}. Checked: {diagnostics[a.id]!.scopesCheckedAt ? new Date(diagnostics[a.id]!.scopesCheckedAt!).toLocaleString() : "not available"}.
                    </p>
                    {diagnostics[a.id]!.missingScopes.length > 0 ? (
                      <div className="mini" style={{ color: "var(--warn)" }}>
                        <p style={{ margin: "6px 0" }}>Missing or unconfirmed: {diagnostics[a.id]!.missingScopes.join(", ")}</p>
                        {diagnostics[a.id]!.declinedScopes.length > 0 && (
                          <p style={{ margin: "6px 0" }}>You declined: {diagnostics[a.id]!.declinedScopes.join(", ")}. Fix permissions asks for these again.</p>
                        )}
                        <button style={{ width: "auto" }} onClick={() => void reconnect(a.id)}>Fix permissions</button>
                      </div>
                    ) : (
                      <p className="mini" style={{ color: "var(--success)" }}>All listed required scopes are present in the available scope record.</p>
                    )}
                    <p className="mini" style={{ marginTop: 6 }}>Granted: {diagnostics[a.id]!.grantedScopes.length ? diagnostics[a.id]!.grantedScopes.join(", ") : "No scope list returned"}.</p>
                    {diagnostics[a.id]!.diagnosticError && <p className="mini" style={{ color: "var(--warn)" }}>{diagnostics[a.id]!.diagnosticError}</p>}
                    <p className="mini" style={{ marginTop: 6 }}>{diagnostics[a.id]!.note}</p>
                    {diagnostics[a.id]!.profiles.some((profile) => profile.eligibility) && (
                      <div style={{ marginTop: 10 }}>
                        <strong className="mini">Publishing eligibility</strong>
                        {diagnostics[a.id]!.profiles.map((profile) => profile.eligibility && (
                          <div key={profile.id} style={{ marginTop: 8 }}>
                            <div className="mini">{profile.name}: <EligibilityBadge canPublish={profile.eligibility.canPublish} /></div>
                            <EligibilityChecks e={profile.eligibility} />
                          </div>
                        ))}
                      </div>
                    )}
                    {(diagnostics[a.id]!.granularScopes.length > 0 || diagnostics[a.id]!.profiles.some((profile) => profile.pageTasks !== null)) && (
                      <div style={{ marginTop: 8 }}>
                        <strong className="mini">Meta Page permissions and publishing tasks</strong>
                        {diagnostics[a.id]!.profiles.map((profile) => (
                          <p className="mini" key={profile.id} style={{ marginTop: 5 }}>
                            {profile.name}: {profile.metaTargetedScopes.length ? profile.metaTargetedScopes.join(", ") : "No Page-specific target listed"}
                            {profile.metaScopesApplyingToAllTargets.length ? ` · Applies to all targets: ${profile.metaScopesApplyingToAllTargets.join(", ")}` : ""}
                            {profile.pageTasks ? ` · Page tasks: ${profile.pageTasks.join(", ") || "None returned"} · Create content: ${profile.canCreateContent ? "Yes" : "No"}` : " · Page tasks unavailable; reconnect to refresh"}
                          </p>
                        ))}
                      </div>
                    )}
                  </div>
                        </td></tr>
                      ) : null,
                    ];
                  })}
                </tbody>
              </table>
            </div>
          )}
      </Panel>
      <p className="mini">Refresh permissions opens the provider's authorization screen again. Disconnect stops publishing but keeps the account listed so you can reconnect. Remove deletes the account from adstools after you confirm by email; earlier post history is kept and posts on the platforms are never touched.</p>
    </Shell>
  );
}

/** Facebook serves a Page's public profile picture by ID; falls back to the initial. */
function PagePic({ id, name, provider }: { id?: string; name: string; provider: string }) {
  const [failed, setFailed] = useState(false);
  if (!id || provider !== "FACEBOOK" || failed) return <span className="avatar">{name.slice(0, 1).toUpperCase()}</span>;
  return <img className="avatar" src={`https://graph.facebook.com/${encodeURIComponent(id)}/picture?type=square`} alt="" onError={() => setFailed(true)} />;
}
