"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { api, auth, ApiError } from "../../lib/api";
import { Shell } from "../shell";
import { EligibilityBadge, EligibilityChecks } from "../eligibility";

type Account = Awaited<ReturnType<typeof api.listAccounts>>[number];

export default function AccountsPage() {
  const router = useRouter();
  const [accounts, setAccounts] = useState<Account[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [diagnostics, setDiagnostics] = useState<Record<string, Awaited<ReturnType<typeof api.accountDiagnostics>> | null>>({});
  const [checking, setChecking] = useState<string | null>(null);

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
      .listAccounts(auth.workspace)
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

  return (
    <Shell active="accounts">
      <header>
        <div>
          <span className="eyebrow">WORKSPACE</span>
          <h1>Social accounts</h1>
        </div>
        <div style={{ display: "flex", gap: 8 }}>
          <button onClick={connect}>Connect Facebook</button>
          <button onClick={connectYouTube}>Connect YouTube</button>
          <button onClick={connectTikTok}>Connect TikTok</button>
        </div>
      </header>
      {notice && <p style={{ color: "var(--success)" }}>{notice}</p>}
      {error && <p style={{ color: "var(--danger)" }}>{error}</p>}
      {!accounts ? (
        <p style={{ color: "var(--muted)" }}>Loading…</p>
      ) : accounts.length === 0 ? (
        <article className="empty">
          <h2>No accounts connected</h2>
          <p>Connect a Facebook account to pick the Pages you manage, then publish to them.</p>
          <button onClick={connect}>Connect Facebook</button>
        </article>
      ) : (
        <div style={{ display: "grid", gap: 14 }}>
          {accounts.map((a) => (
            <article key={a.id} className="empty" style={{ marginTop: 0 }}>
              <div style={{ display: "flex", justifyContent: "space-between", gap: 12, alignItems: "center", flexWrap: "wrap" }}>
                <div>
                  <strong style={{ fontSize: 18 }}>{a.displayName}</strong>{" "}
                  <span style={{ color: "var(--muted)" }}>· {a.provider.toLowerCase()} · {a.status.toLowerCase()}</span>
                </div>
                <div style={{ display: "flex", gap: 8 }}>
                  <button className="ghost" style={{ width: "auto" }} onClick={() => void reconnect(a.id)}>
                    {a.status === "ACTIVE" ? "Refresh permissions" : "Reconnect"}
                  </button>
                  {a.status === "ACTIVE" && (
                    <button className="ghost" style={{ width: "auto" }} onClick={() => void disconnect(a.id, a.displayName)}>Disconnect</button>
                  )}
                </div>
              </div>
              <p className="mini" style={{ marginTop: 8, color: a.health === "connected" ? "var(--success)" : a.health === "expiring_soon" || a.health === "expired" || a.health === "access_expired_refreshable" || a.health === "no_profiles" || a.health === "credentials_missing" ? "var(--warn)" : "var(--muted)" }}>
                {a.health === "connected" && "Connection looks healthy based on stored credentials and profile data."}
                {a.health === "inactive" && "Connection is inactive; reconnect to restore access."}
                {a.health === "credentials_missing" && "No stored access or refresh credential. Reconnect this account."}
                {a.health === "expired" && "Stored token expiry has passed and no refresh credential is stored. Reconnect is required."}
                {a.health === "access_expired_refreshable" && "Access token has expired, but a refresh credential is stored. The worker refreshes it when publishing."}
                {a.health === "expiring_soon" && "Stored token is due to expire within 7 days. Reconnect if publishing fails."}
                {a.health === "expiry_unknown" && "Credential is stored, but the provider did not supply a known expiry time."}
                {a.health === "no_profiles" && "No publishable profiles are currently associated with this account."}
                {a.tokenExpiresAt && <> Token expiry: {new Date(a.tokenExpiresAt).toLocaleString()}.</>}
              </p>
              <p className="mini" style={{ marginTop: 8, color: "var(--muted)" }}>
                Refresh permissions opens the provider's authorization screen again. Approve the requested access to update this connection; existing posts and profile history are retained.
              </p>
              <div style={{ marginTop: 12 }}>
                <button className="ghost" style={{ width: "auto" }} disabled={checking === a.id} onClick={() => void inspectPermissions(a.id)}>
                  {checking === a.id ? "Checking…" : "Check permissions and publishing eligibility"}
                </button>
                {diagnostics[a.id] && (
                  <div style={{ marginTop: 10, padding: 12, borderRadius: 10, background: "rgba(120,140,180,.08)" }}>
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
                )}
              </div>
              <ul style={{ color: "var(--muted)", marginTop: 10 }}>
                {a.profiles.map((p) => (
                  <li key={p.id}>
                    {p.name}
                    {p.eligibility && (
                      <span className="mini">
                        {" · "}<EligibilityBadge canPublish={p.eligibility.canPublish} />
                        {p.eligibility.canPublish !== true && p.eligibility.problems[0] ? ` — ${p.eligibility.problems[0]}` : ""}
                        {p.eligibility.checkedAt ? ` (checked ${new Date(p.eligibility.checkedAt).toLocaleString()})` : ""}
                      </span>
                    )}
                  </li>
                ))}
              </ul>
              {a.status !== "ACTIVE" && <p className="mini" style={{ color: "var(--warn)" }}>This connection is inactive. Reconnect to restore publishing access. Existing post history is retained.</p>}
            </article>
          ))}
        </div>
      )}
    </Shell>
  );
}

