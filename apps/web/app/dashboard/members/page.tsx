"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { api, auth, ApiError } from "../../lib/api";
import { Shell } from "../shell";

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

  return (
    <Shell active="members">
      <div className="head">
        <div>
          <span className="eyebrow">WORKSPACE</span>
          <h1>Members</h1>
        </div>
      </div>

      <form onSubmit={invite} style={{ display: "flex", gap: 8, flexWrap: "wrap", marginBottom: 20 }}>
        <input type="email" required placeholder="teammate@email.com" value={email} onChange={(e) => setEmail(e.target.value)} style={{ flex: "1 1 240px" }} />
        <select value={role} onChange={(e) => setRole(e.target.value)} style={{ width: "auto" }}>
          {ROLES.map((r) => <option key={r} value={r}>{r}</option>)}
        </select>
        <button type="submit" style={{ width: "auto" }}>Send invite</button>
      </form>

      {note && <p className="muted">{note}</p>}
      {error && <p className="err">{error}</p>}

      <h2 style={{ fontSize: 16 }}>Current members</h2>
      {members === null ? <p className="muted">Loading…</p> : members.map((m) => (
        <div key={m.userId} className="postrow" style={{ display: "flex", alignItems: "center", gap: 12, justifyContent: "space-between", padding: "8px 0" }}>
          <div>
            <div>{m.name} {m.isOwner && <span className="mini">(owner)</span>}</div>
            <div className="mini">{m.email}</div>
          </div>
          <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
            {m.isOwner ? (
              <span className="mini">OWNER</span>
            ) : (
              <>
                <select value={m.role} onChange={(e) => act(() => api.changeRole(auth.workspace!, m.userId, e.target.value))} style={{ width: "auto" }}>
                  {ROLES.map((r) => <option key={r} value={r}>{r}</option>)}
                </select>
                <button className="danger" style={{ width: "auto" }} onClick={() => act(() => api.removeMember(auth.workspace!, m.userId))}>Remove</button>
              </>
            )}
          </div>
        </div>
      ))}

      {invites.length > 0 && (
        <>
          <h2 style={{ fontSize: 16, marginTop: 20 }}>Pending invites</h2>
          {invites.map((i) => (
            <div key={i.id} className="postrow" style={{ display: "flex", justifyContent: "space-between", alignItems: "center", padding: "8px 0" }}>
              <div className="mini">{i.email} · {i.role} · expires {new Date(i.expiresAt).toLocaleDateString()}</div>
              <button className="danger" style={{ width: "auto" }} onClick={() => act(() => api.revokeInvite(auth.workspace!, i.id))}>Revoke</button>
            </div>
          ))}
        </>
      )}
    </Shell>
  );
}
