"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { api, auth, ApiError } from "../../lib/api";
import { Shell } from "../shell";

type Account = Awaited<ReturnType<typeof api.listAccounts>>[number];
type Rule = Awaited<ReturnType<typeof api.listRules>>[number];

export default function ReplyPage() {
  const router = useRouter();
  const [profiles, setProfiles] = useState<{ id: string; name: string }[]>([]);
  const [rules, setRules] = useState<Rule[]>([]);
  const [profileId, setProfileId] = useState("");
  const [keywords, setKeywords] = useState("");
  const [reply, setReply] = useState("");
  const [delay, setDelay] = useState("60");
  const [mention, setMention] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!auth.access || !auth.workspace) {
      router.push("/login");
      return;
    }
    refresh();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [router]);

  async function refresh() {
    const accts = await api.listAccounts(auth.workspace!);
    const ps = accts.flatMap((a: Account) => a.profiles.map((p) => ({ id: p.id, name: p.name })));
    setProfiles(ps);
    if (ps[0] && !profileId) setProfileId(ps[0].id);
    setRules(await api.listRules(auth.workspace!));
  }

  async function create(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    try {
      await api.createRule(auth.workspace!, {
        socialProfileId: profileId,
        replyText: reply,
        keywords: keywords.split(",").map((k) => k.trim()).filter(Boolean),
        mentionAuthor: mention,
        delaySeconds: Number(delay),
      });
      setReply("");
      setKeywords("");
      await refresh();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Could not create rule");
    }
  }

  return (
    <Shell active="reply">
      <div className="head">
        <div>
          <span className="eyebrow">WORKSPACE</span>
          <h1>Auto-reply</h1>
        </div>
      </div>

      {profiles.length === 0 ? (
        <article className="empty">
          <h2>No Pages</h2>
          <p className="muted">Connect a Facebook account first.</p>
        </article>
      ) : (
        <div className="two">
          <div>
            <p className="muted">New comments on each Page's recent posts get one reply. Runs while the worker is online.</p>
            {rules.length === 0 && <p className="muted">No rules yet.</p>}
            {rules.map((r) => (
              <div key={r.id} className="job">
                <h3>{r.page}</h3>
                <p className="mini">{r.keywords.length ? `Comments with: ${r.keywords.join(", ")}` : "Every comment"}</p>
                <p style={{ margin: "6px 0" }}>Reply: {r.replyText}</p>
                <p className={r.enabled ? "ok" : "mini"}>
                  {r.enabled ? "On" : "Off"} · {r.replyCount} sent
                </p>
                {r.lastError && <p className="err mini">{r.lastError}</p>}
                <button className="ghost" onClick={async () => { await api.toggleRule(auth.workspace!, r.id); refresh(); }}>
                  {r.enabled ? "Turn off" : "Turn on"}
                </button>
                <button className="ghost" style={{ marginLeft: 14 }} onClick={async () => { await api.deleteRule(auth.workspace!, r.id); refresh(); }}>
                  Delete
                </button>
              </div>
            ))}
          </div>
          <form onSubmit={create} className="empty" style={{ display: "grid", gap: 12, marginTop: 0 }}>
            <h3>New rule</h3>
            <label style={lbl}>Page
              <select value={profileId} onChange={(e) => setProfileId(e.target.value)} style={inp}>
                {profiles.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </select>
            </label>
            <label style={lbl}>Only if the comment contains
              <input value={keywords} onChange={(e) => setKeywords(e.target.value)} placeholder="price, តម្លៃ" style={inp} />
            </label>
            <label style={lbl}>Reply
              <textarea rows={3} value={reply} onChange={(e) => setReply(e.target.value)} required style={inp} />
            </label>
            <label style={lbl}>Wait before replying
              <select value={delay} onChange={(e) => setDelay(e.target.value)} style={inp}>
                <option value="10">10 seconds</option>
                <option value="60">1 minute</option>
                <option value="300">5 minutes</option>
                <option value="1800">30 minutes</option>
              </select>
            </label>
            <label style={{ fontWeight: 400 }}>
              <input type="checkbox" checked={mention} onChange={(e) => setMention(e.target.checked)} /> Mention the author
            </label>
            {error && <p className="err">{error}</p>}
            <button>Turn on rule</button>
          </form>
        </div>
      )}
    </Shell>
  );
}

const lbl: React.CSSProperties = { display: "grid", gap: 6, fontWeight: 600 };
const inp: React.CSSProperties = { padding: "10px 12px", borderRadius: 9, border: "1px solid var(--border-strong)", background: "var(--surface-2)", color: "var(--ink)", width: "100%" };
