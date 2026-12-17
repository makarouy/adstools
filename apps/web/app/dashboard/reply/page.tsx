"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { api, auth, ApiError } from "../../lib/api";
import { Shell } from "../shell";
import { EmptyState, PageHeader, Panel, StatStrip } from "../ui";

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
    const accts = await api.listVisibleAccounts(auth.workspace!);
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

  const on = rules.filter((r) => r.enabled).length;
  const sent = rules.reduce((n, r) => n + r.replyCount, 0);
  return (
    <Shell active="reply">
      <PageHeader title="Auto-reply" description="Answer comments on your Pages automatically. Each new comment on recent posts gets one reply when it matches a rule." />

      {profiles.length === 0 ? (
        <Panel title="Rules"><EmptyState title="No Pages connected" action={<a className="mini-btn" href="/dashboard/accounts">Connect a Facebook account</a>}>Auto-reply works on Facebook Pages.</EmptyState></Panel>
      ) : (
        <>
          <StatStrip items={[
            { label: "Rules", value: rules.length },
            { label: "Active", value: on, tone: "success" },
            { label: "Replies sent", value: sent, tone: "info" },
          ]} />
          <div>
            <Panel title="Rules" count={rules.length} flush>
              {rules.length === 0 ? <EmptyState title="No rules yet">Create your first rule with the form.</EmptyState> : (
                <div className="table-scroll">
                  <table>
                    <thead><tr><th>Page</th><th>When a comment contains</th><th>Reply</th><th>Status</th><th className="num">Sent</th><th style={{ textAlign: "right" }}>Actions</th></tr></thead>
                    <tbody>
                      {rules.map((r) => (
                        <tr key={r.id}>
                          <td style={{ fontWeight: 600 }}>{r.page}</td>
                          <td>{r.keywords.length ? r.keywords.map((k) => <span key={k} className="pill" style={{ marginRight: 4 }}>{k}</span>) : <span className="mini">Any comment</span>}</td>
                          <td style={{ maxWidth: 280 }}>{r.replyText}{r.lastError && <span className="cell-sub" style={{ color: "var(--danger)" }}>{r.lastError}</span>}</td>
                          <td><span className={`pill ${r.enabled ? "success" : ""}`}>{r.enabled ? "On" : "Off"}</span></td>
                          <td className="num">{r.replyCount}</td>
                          <td><div className="row-actions">
                            <button className="mini-btn" onClick={async () => { await api.toggleRule(auth.workspace!, r.id); refresh(); }}>{r.enabled ? "Turn off" : "Turn on"}</button>
                            <button className="mini-btn danger-btn" onClick={async () => { await api.deleteRule(auth.workspace!, r.id); refresh(); }}>Delete</button>
                          </div></td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </Panel>
            <Panel title="New rule">
              <form onSubmit={create} className="form-grid" style={{ gridTemplateColumns: "repeat(auto-fit,minmax(240px,1fr))", alignItems: "start" }}>
                <label>Page
                  <select value={profileId} onChange={(e) => setProfileId(e.target.value)}>
                    {profiles.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                  </select>
                </label>
                <label>Only if the comment contains
                  <input value={keywords} onChange={(e) => setKeywords(e.target.value)} placeholder="price, តម្លៃ" />
                  <span className="mini" style={{ fontWeight: 400 }}>Separate words with commas. Leave empty to answer every comment.</span>
                </label>
                <label style={{ gridColumn: "1 / -1" }}>Reply
                  <textarea rows={3} value={reply} onChange={(e) => setReply(e.target.value)} required />
                </label>
                <label>Wait before replying
                  <select value={delay} onChange={(e) => setDelay(e.target.value)}>
                    <option value="10">10 seconds</option>
                    <option value="60">1 minute</option>
                    <option value="300">5 minutes</option>
                    <option value="1800">30 minutes</option>
                  </select>
                </label>
                <label className="check"><input type="checkbox" checked={mention} onChange={(e) => setMention(e.target.checked)} /> Mention the author</label>
                {error && <p className="err" style={{ margin: 0 }}>{error}</p>}
                <button style={{ gridColumn: "1 / -1", justifySelf: "start" }}>Turn on rule</button>
              </form>
            </Panel>
          </div>
        </>
      )}
    </Shell>
  );
}
