"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { api, auth, ApiError } from "../../lib/api";
import { Shell } from "../shell";
import { EmptyState, PageHeader, Panel } from "../ui";

type Account = Awaited<ReturnType<typeof api.listAccounts>>[number];
type Post = { id: string; message: string; permalink?: string; time: number; scheduled: boolean };

export default function PostsPage() {
  const router = useRouter();
  const [profiles, setProfiles] = useState<{ id: string; name: string }[]>([]);
  const [profileId, setProfileId] = useState("");
  const [type, setType] = useState("published");
  const [posts, setPosts] = useState<Post[] | null>(null);
  const [sel, setSel] = useState<Set<string>>(new Set());
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!auth.access || !auth.workspace) {
      router.push("/login");
      return;
    }
    api.listVisibleAccounts(auth.workspace).then((accts) => {
      const ps = accts.flatMap((a: Account) => a.profiles.map((p) => ({ id: p.id, name: p.name })));
      setProfiles(ps);
      if (ps[0]) setProfileId(ps[0].id);
    });
  }, [router]);

  useEffect(() => {
    if (profileId) load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [profileId, type]);

  async function load() {
    setPosts(null);
    setSel(new Set());
    setError(null);
    try {
      const r = await api.providerPosts(auth.workspace!, profileId, type);
      setPosts(r.posts);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Failed to load");
      setPosts([]);
    }
  }

  function toggle(id: string) {
    const next = new Set(sel);
    next.has(id) ? next.delete(id) : next.add(id);
    setSel(next);
  }

  async function del() {
    if (!confirm(`Delete ${sel.size} post(s)? This cannot be undone.`)) return;
    setBusy(true);
    try {
      const r = await api.deleteProviderPosts(auth.workspace!, profileId, [...sel]);
      if (r.failed.length) setError(`${r.failed.length} could not be deleted: ${r.failed[0]?.error}`);
      await load();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Delete failed");
    } finally {
      setBusy(false);
    }
  }

  const all = posts ?? [];
  const allChecked = all.length > 0 && all.every((p) => sel.has(p.id));
  return (
    <Shell active="page-posts">
      <PageHeader title="Manage posts" description="Posts that are already on your Facebook Pages, published or scheduled. Select posts to delete them from the Page."
        actions={<button className="danger" disabled={sel.size === 0 || busy} onClick={del}>{sel.size ? `Delete ${sel.size} selected` : "Delete selected"}</button>} />

      {profiles.length === 0 ? (
        <Panel title="Posts"><EmptyState title="No Pages connected" action={<a className="mini-btn" href="/dashboard/accounts">Connect a Facebook account</a>}>Connect a Facebook Page to see and manage its posts.</EmptyState></Panel>
      ) : (
        <Panel title={type === "scheduled" ? "Scheduled posts" : "Published posts"} count={posts?.length} flush
          tools={<>
            <select value={profileId} onChange={(e) => setProfileId(e.target.value)} style={{ width: "auto" }} aria-label="Page">
              {profiles.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
            <select value={type} onChange={(e) => setType(e.target.value)} style={{ width: "auto" }} aria-label="Post type">
              <option value="published">Published</option>
              <option value="scheduled">Scheduled</option>
            </select>
          </>}>
          {error && <p className="err" style={{ margin: 14 }}>{error}</p>}
          {posts === null ? <p className="muted" style={{ padding: 18, margin: 0 }}>Loading…</p>
            : all.length === 0 ? <EmptyState title={`No ${type} posts`}>This Page has no {type} posts yet.</EmptyState> : (
              <div className="table-scroll">
                <table>
                  <thead><tr>
                    <th style={{ width: 44 }}><input type="checkbox" checked={allChecked} aria-label="Select all" onChange={() => setSel(allChecked ? new Set() : new Set(all.map((p) => p.id)))} /></th>
                    <th>Post</th><th>Status</th><th>{type === "scheduled" ? "Scheduled for" : "Posted"}</th><th style={{ textAlign: "right" }}>Link</th>
                  </tr></thead>
                  <tbody>
                    {all.map((p) => (
                      <tr key={p.id} onClick={() => toggle(p.id)} style={{ cursor: "pointer" }}>
                        <td><input type="checkbox" checked={sel.has(p.id)} onChange={() => toggle(p.id)} onClick={(e) => e.stopPropagation()} aria-label="Select post" /></td>
                        <td style={{ maxWidth: 460 }}>{p.message || <span className="muted">Post without text</span>}</td>
                        <td><span className={`pill ${p.scheduled ? "info" : "success"}`}>{p.scheduled ? "Scheduled" : "Published"}</span></td>
                        <td style={{ whiteSpace: "nowrap" }}>{p.time ? new Date(p.time).toLocaleString([], { dateStyle: "medium", timeStyle: "short" }) : "—"}</td>
                        <td><div className="row-actions">{p.permalink ? <a className="mini-btn" href={p.permalink} target="_blank" rel="noopener" onClick={(e) => e.stopPropagation()}>View</a> : <span className="mini">—</span>}</div></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
        </Panel>
      )}
    </Shell>
  );
}
