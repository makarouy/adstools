"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { api, auth, ApiError } from "../../lib/api";
import { Shell } from "../shell";
import { EmptyState, PageHeader, Panel, StatStrip } from "../ui";

type Member = Awaited<ReturnType<typeof api.listMembers>>[number];
type Invite = Awaited<ReturnType<typeof api.listInvites>>[number];
const ROLES = ["ADMIN", "EDITOR", "ANALYST", "VIEWER"];

export default function MembersPage() {
  const router = useRouter();
  const [members, setMembers] = useState<Member[] | null>(null);
  const [invites, setInvites] = useState<Invite[]>([]);
  const [email, setEmail] = useState("");
  const [role, setRole] = useState("EDITOR");
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      const [m, inv] = await Promise.all([api.listMembers(auth.workspace!), api.listInvites(auth.workspace!).catch(() => [])]);
      setMembers(m);
      setInvites(inv);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Failed to load members");
      setMembers([]);
    }
  }, []);

  useEffect(() => {
    if (!auth.access || !auth.workspace) { router.push("/login"); return; }
    load();
  }, [router, load]);

  async function invite(e: React.FormEvent) {
    e.preventDefault();
    setError(null); setNote(null);
    try {
      await api.invite(auth.workspace!, email, role);
      setNote(`Invitation sent to ${email}.`);
      setEmail("");
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not send invite");
    }
  }

  async function act(fn: () => Promise<unknown>) {
    setError(null);
    try { await fn(); await load(); } catch (e) { setError(e instanceof ApiError ? e.message : "Action failed"); }
  }

  const roleTone: Record<string, string> = { OWNER: "info", ADMIN: "info", EDITOR: "success", ANALYST: "", VIEWER: "" };
  return (
    <Shell active="members">
      <PageHeader title="Members" description="Invite your team and choose what each person can do. Owners and admins manage billing and settings; editors create posts; analysts and viewers can only look." />
      <StatStrip items={[
        { label: "Members", value: members?.length ?? "–" },
        { label: "Pending invites", value: invites.length, tone: invites.length ? "warn" : undefined },
        { label: "Editors", value: members?.filter((m) => m.role === "EDITOR").length ?? "–", tone: "success" },
      ]} />

      <Panel title="Invite a teammate">
        <form onSubmit={invite} style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          <input type="email" required placeholder="teammate@email.com" value={email} onChange={(e) => setEmail(e.target.value)} style={{ flex: "1 1 260px" }} aria-label="Email address" />
          <select value={role} onChange={(e) => setRole(e.target.value)} style={{ width: "auto" }} aria-label="Role">
            {ROLES.map((r) => <option key={r} value={r}>{r.charAt(0) + r.slice(1).toLowerCase()}</option>)}
          </select>
          <button type="submit" style={{ width: "auto" }}>Send invite</button>
        </form>
        {note && <p className="ok" style={{ marginBottom: 0 }}>{note}</p>}
        {error && <p className="err" style={{ marginBottom: 0 }}>{error}</p>}
      </Panel>

      <Panel title="Team" count={members?.length} flush>
        {members === null ? <p className="muted" style={{ padding: 18, margin: 0 }}>Loading…</p> : (
          <div className="table-scroll">
            <table>
              <thead><tr><th>Name</th><th>Role</th><th style={{ textAlign: "right" }}>Actions</th></tr></thead>
              <tbody>
                {members.map((m) => (
                  <tr key={m.userId}>
                    <td>
                      <span className="cell-main">
                        <span className="avatar">{m.name.slice(0, 1).toUpperCase()}</span>
                        <span style={{ minWidth: 0 }}>{m.name}<span className="cell-sub">{m.email}</span></span>
                      </span>
                    </td>
                    <td>
                      {m.isOwner ? <span className="pill info">Owner</span> : (
                        <select value={m.role} onChange={(e) => act(() => api.changeRole(auth.workspace!, m.userId, e.target.value))} style={{ width: "auto", padding: "5px 10px" }} aria-label={`Role of ${m.name}`}>
                          {ROLES.map((r) => <option key={r} value={r}>{r.charAt(0) + r.slice(1).toLowerCase()}</option>)}
                        </select>
                      )}
                    </td>
                    <td><div className="row-actions">
                      {m.isOwner ? <span className="mini">—</span> : <button className="mini-btn danger-btn" onClick={() => act(() => api.removeMember(auth.workspace!, m.userId))}>Remove</button>}
                    </div></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Panel>

      <Panel title="Pending invites" count={invites.length} flush>
        {invites.length === 0 ? <EmptyState title="No pending invites">Invited people appear here until they accept.</EmptyState> : (
          <div className="table-scroll">
            <table>
              <thead><tr><th>Email</th><th>Role</th><th>Expires</th><th style={{ textAlign: "right" }}>Actions</th></tr></thead>
              <tbody>
                {invites.map((i) => (
                  <tr key={i.id}>
                    <td>{i.email}</td>
                    <td><span className={`pill ${roleTone[i.role] ?? ""}`}>{i.role.charAt(0) + i.role.slice(1).toLowerCase()}</span></td>
                    <td>{new Date(i.expiresAt).toLocaleDateString()}</td>
                    <td><div className="row-actions"><button className="mini-btn danger-btn" onClick={() => act(() => api.revokeInvite(auth.workspace!, i.id))}>Revoke</button></div></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Panel>
    </Shell>
  );
}
