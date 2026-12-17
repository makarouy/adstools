"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { api, auth, ApiError } from "../../lib/api";
import { Shell } from "../shell";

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
    api.listAccounts(auth.workspace).then((accts) => {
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

  return (
    <Shell active="posts">
      <div className="head">
        <div>
          <span className="eyebrow">WORKSPACE</span>
          <h1>Manage posts</h1>
        </div>
        <button className="danger" disabled={sel.size === 0 || busy} onClick={del}>
          {sel.size ? `Delete ${sel.size}` : "Delete selected"}
        </button>
      </div>

      {profiles.length === 0 ? (
        <article className="empty">
          <h2>No Pages</h2>
          <p className="muted">Connect a Facebook account to manage its posts.</p>
        </article>
      ) : (
        <>
          <div style={{ display: "flex", gap: 12, flexWrap: "wrap", marginBottom: 16 }}>
            <select value={profileId} onChange={(e) => setProfileId(e.target.value)} style={{ width: "auto" }}>
              {profiles.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
            <select value={type} onChange={(e) => setType(e.target.value)} style={{ width: "auto" }}>
              <option value="published">Published</option>
              <option value="scheduled">Scheduled</option>
            </select>
          </div>
          {error && <p className="err">{error}</p>}
          {posts === null ? (
            <p className="muted">Loading…</p>
          ) : posts.length === 0 ? (
            <p className="muted">No {type} posts on this Page.</p>
          ) : (
            posts.map((p) => (
              <label key={p.id} className="postrow" style={{ display: "flex", gap: 12, alignItems: "flex-start", cursor: "pointer" }}>
                <input type="checkbox" checked={sel.has(p.id)} onChange={() => toggle(p.id)} style={{ width: 18, height: 18, marginTop: 3 }} />
                <div>
                  <div>{p.message || <span className="muted">Post without text</span>}</div>
                  <div className="mini">
                    {p.scheduled ? "Scheduled for " : "Posted "}
                    {p.time ? new Date(p.time).toLocaleString() : "—"}
                    {p.permalink && (
                      <>
                        {" · "}
                        <a href={p.permalink} target="_blank" rel="noopener">
                          View on Facebook
                        </a>
                      </>
                    )}
                  </div>
                </div>
              </label>
            ))
          )}
        </>
      )}
    </Shell>
  );
}
