"use client";

/**
 * Posts made in adstools, with each Page's own result. Used by Posts (all) and
 * Scheduled (status SCHEDULED). Status is only "Published" once Facebook
 * confirmed it; retry re-sends only Pages that failed cleanly.
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { api, auth, ApiError, type PostView } from "../lib/api";
import { PageHeader, Panel, StatStrip, EmptyState } from "./ui";

const STATUS: Record<string, [string, string]> = {
  DRAFT: ["", "Draft"], PENDING: ["info", "Queued"], SCHEDULED: ["info", "Scheduled"], PROCESSING: ["info", "Publishing"],
  PUBLISHED: ["success", "Published"], PARTIALLY_PUBLISHED: ["warn", "Partly published"], FAILED: ["danger", "Failed"], CANCELED: ["", "Cancelled"],
};
const KIND: Record<string, string> = { text: "Text / link", photos: "Photos", video: "Video", reel: "Reel", story: "Story", carousel: "Carousel" };
const pill = (s: string) => { const [tone, label] = STATUS[s] ?? ["", s]; return <span className={`pill ${tone}`}>{label}</span>; };
const when = (p: PostView) => (p.scheduledAt ? new Date(p.scheduledAt * 1000) : new Date(p.createdAt));
const fmt = (d: Date) => d.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });

export function PostsList({ scheduledOnly = false }: { scheduledOnly?: boolean }) {
  const router = useRouter();
  const [posts, setPosts] = useState<PostView[] | null>(null);
  const [pages, setPages] = useState<{ id: string; name: string }[]>([]);
  const [q, setQ] = useState("");
  const [page, setPage] = useState("");
  const [kind, setKind] = useState("");
  const [status, setStatus] = useState(scheduledOnly ? "SCHEDULED" : "");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [more, setMore] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);

  const filter = useMemo(() => ({
    q: q.trim() || undefined, profileId: page || undefined, kind: kind || undefined, status: status || undefined,
    from: from ? Math.floor(new Date(from).getTime() / 1000) : undefined,
    to: to ? Math.floor(new Date(`${to}T23:59:59`).getTime() / 1000) : undefined, limit: 30,
  }), [q, page, kind, status, from, to]);

  const load = useCallback(async () => {
    try {
      const list = await api.listPosts(auth.workspace!, filter);
      setPosts(list);
      setMore(list.length === 30);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Couldn't load posts");
    }
  }, [filter]);

  useEffect(() => {
    if (!auth.access || !auth.workspace) { router.push("/login"); return; }
    api.listVisibleAccounts(auth.workspace).then((a) => setPages(a.flatMap((x) => x.profiles.map((p) => ({ id: p.id, name: p.name }))))).catch(() => undefined);
  }, [router]);
  useEffect(() => { const t = setTimeout(() => void load(), 250); return () => clearTimeout(t); }, [load]);
  // While something is still publishing, keep the results fresh.
  useEffect(() => {
    if (!posts?.some((p) => p.status === "PROCESSING" || p.status === "PENDING")) return;
    const t = setInterval(() => void load(), 8000);
    return () => clearInterval(t);
  }, [posts, load]);

  async function loadMore() {
    const last = posts?.at(-1);
    if (!last) return;
    const next = await api.listPosts(auth.workspace!, { ...filter, before: last.createdAt });
    setPosts((p) => [...(p ?? []), ...next]);
    setMore(next.length === 30);
  }

  async function act(fn: () => Promise<unknown>, done: string) {
    setError(null); setNote(null);
    try { await fn(); setNote(done); await load(); }
    catch (e) { setError(e instanceof ApiError ? e.message : "That didn't work"); }
  }

  const list = posts ?? [];
  const counts = (s: string[]) => list.filter((p) => s.includes(p.status)).length;
  const selected = list.find((p) => p.id === open) ?? null;

  return (
    <>
      <PageHeader
        title={scheduledOnly ? "Scheduled" : "Posts"}
        description={scheduledOnly
          ? "Posts waiting for their time. Facebook holds natively scheduled posts itself; change those in Page posts."
          : "Every post made here, and what happened on each Page. \u201cPublished\u201d only appears once Facebook confirmed it."}
        actions={<button onClick={() => router.push("/dashboard/create")}>New post</button>} />
      {error && <p className="err">{error}</p>}
      {note && <p className="ok">{note}</p>}
      {!scheduledOnly && posts && posts.length > 0 && (
        <StatStrip items={[
          { label: "Shown", value: list.length },
          { label: "Published", value: counts(["PUBLISHED"]), tone: "success" },
          { label: "Scheduled or queued", value: counts(["SCHEDULED", "PENDING", "PROCESSING"]), tone: "info" },
          { label: "Need attention", value: counts(["FAILED", "PARTIALLY_PUBLISHED"]), tone: counts(["FAILED", "PARTIALLY_PUBLISHED"]) ? "warn" : undefined },
        ]} />
      )}

      <Panel title={scheduledOnly ? "Waiting to publish" : "All posts"} count={posts ? list.length : undefined} flush
        tools={<>
          <input type="search" placeholder="Search text" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search post text" style={{ width: 150 }} />
          <select value={page} onChange={(e) => setPage(e.target.value)} aria-label="Page" style={{ width: "auto" }}>
            <option value="">All Pages</option>
            {pages.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
          <select value={kind} onChange={(e) => setKind(e.target.value)} aria-label="Post type" style={{ width: "auto" }}>
            <option value="">All types</option>
            {Object.entries(KIND).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
          </select>
          {!scheduledOnly && (
            <select value={status} onChange={(e) => setStatus(e.target.value)} aria-label="Status" style={{ width: "auto" }}>
              <option value="">All statuses</option>
              <option value="DRAFT">Drafts</option>
              <option value="SCHEDULED,PENDING,PROCESSING">Scheduled / queued</option>
              <option value="PUBLISHED">Published</option>
              <option value="FAILED,PARTIALLY_PUBLISHED">Failed or partly</option>
              <option value="CANCELED">Cancelled</option>
            </select>
          )}
          <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} aria-label="Created from" style={{ width: "auto" }} />
          <input type="date" value={to} onChange={(e) => setTo(e.target.value)} aria-label="Created to" style={{ width: "auto" }} />
        </>}>
        {!posts ? <p className="muted" style={{ padding: 18, margin: 0 }}>Loading…</p>
          : list.length === 0 ? (
            <EmptyState title={scheduledOnly ? "Nothing scheduled" : "No posts match"} action={<button onClick={() => router.push("/dashboard/create")}>Create a post</button>}>
              {scheduledOnly ? "Schedule a post from Create post and it shows up here." : "Change the filters, or create your first post."}
            </EmptyState>
          ) : (
            <div className="table-scroll">
              <table>
                <thead><tr><th>Post</th><th>Pages</th><th>Status</th><th>{scheduledOnly ? "Goes live" : "Time"}</th><th style={{ textAlign: "right" }}>Actions</th></tr></thead>
                <tbody>
                  {list.map((p) => (
                    <tr key={p.id} className={open === p.id ? "row-open" : ""}>
                      <td style={{ minWidth: 220, maxWidth: 380 }}>
                        <strong className="clamp-2">{p.caption || p.title || p.link || <span className="muted">No text</span>}</strong>
                        <span className="cell-sub">{KIND[p.kind ?? ""] ?? "Post"}{p.mediaCount ? ` · ${p.mediaCount} file${p.mediaCount === 1 ? "" : "s"}` : ""}</span>
                      </td>
                      <td>
                        <div className="page-results">
                          {p.targets.map((t) => (
                            <span key={t.id} className={`result-dot ${STATUS[t.status]?.[0] ?? ""}`} title={`${t.profile}: ${STATUS[t.status]?.[1] ?? t.status}${t.error ? ` — ${t.error}` : ""}`}>{t.profile}</span>
                          ))}
                        </div>
                      </td>
                      <td>{pill(p.status)}</td>
                      <td className="mini" style={{ whiteSpace: "nowrap" }}>{fmt(when(p))}</td>
                      <td>
                        <div className="row-actions">
                          {p.canRetry && <button className="mini-btn" onClick={() => void act(() => api.retryPost(auth.workspace!, p.id), "Retrying the failed Pages.")}>Retry failed</button>}
                          <button className="mini-btn" onClick={() => setOpen(open === p.id ? null : p.id)} aria-expanded={open === p.id}>{open === p.id ? "Close" : "Details"}</button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {more && <div style={{ padding: 14, textAlign: "center" }}><button className="ghost" onClick={() => void loadMore()}>Load more</button></div>}
            </div>
          )}
      </Panel>

      {selected && <PostDetail key={selected.id} post={selected} onClose={() => setOpen(null)} act={act} />}
    </>
  );
}

function PostDetail({ post, onClose, act }: { post: PostView; onClose: () => void; act: (fn: () => Promise<unknown>, done: string) => Promise<void> }) {
  const ws = auth.workspace!;
  const [editing, setEditing] = useState(false);
  const [caption, setCaption] = useState(post.caption ?? "");
  const [link, setLink] = useState(post.link ?? "");
  const [title, setTitle] = useState(post.title ?? "");
  const [firstComment, setFirstComment] = useState(post.firstComment ?? "");
  return (
    <Panel title="Post details" tools={<button className="mini-btn" onClick={onClose}>Close</button>}>
      <div className="detail-grid">
        <div>
          {editing ? (
            <div className="form-grid one">
              <label className="field"><span>Text</span><textarea rows={5} value={caption} onChange={(e) => setCaption(e.target.value)} /></label>
              {post.kind === "text" && <label className="field"><span>Link</span><input type="url" value={link} onChange={(e) => setLink(e.target.value)} /></label>}
              {post.kind === "video" && <label className="field"><span>Video title</span><input value={title} onChange={(e) => setTitle(e.target.value)} /></label>}
              {!post.scheduledAt && <label className="field"><span>First comment</span><input value={firstComment} onChange={(e) => setFirstComment(e.target.value)} /></label>}
              <div className="row-actions" style={{ justifyContent: "flex-start" }}>
                <button onClick={() => void act(() => api.updatePost(ws, post.id, {
                  caption, ...(post.kind === "text" ? { link: link.trim() || null } : {}), ...(post.kind === "video" ? { title: title.trim() || null } : {}),
                  ...(!post.scheduledAt ? { firstComment: firstComment.trim() || null } : {}),
                }).then(() => setEditing(false)), "Saved.")}>Save</button>
                <button className="ghost" onClick={() => setEditing(false)}>Cancel</button>
              </div>
            </div>
          ) : (
            <>
              <p style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere", marginTop: 0 }}>{post.caption || <span className="muted">No text</span>}</p>
              {post.link && <p className="mini">Link: {post.link}</p>}
              <p className="mini">{KIND[post.kind ?? ""] ?? "Post"} · created {fmt(new Date(post.createdAt))}{post.scheduledAt ? ` · goes live ${fmt(new Date(post.scheduledAt * 1000))}` : ""}</p>
            </>
          )}
          <div className="row-actions" style={{ justifyContent: "flex-start", marginTop: 12 }}>
            {post.canEdit && !editing && <button className="mini-btn" onClick={() => setEditing(true)}>Edit</button>}
            {post.canPublish && <button className="mini-btn" onClick={() => void act(() => api.publishDraft(ws, post.id), "Publishing the draft.")}>Publish now</button>}
            {post.canRetry && <button className="mini-btn" onClick={() => void act(() => api.retryPost(ws, post.id), "Retrying the failed Pages.")}>Retry failed Pages</button>}
            {post.canCancel && <button className="mini-btn danger-btn" onClick={() => { if (confirm("Cancel this post on every Page?")) void act(() => api.cancelCalendarPost(ws, post.id), "Cancelled."); }}>Cancel post</button>}
            <button className="mini-btn" onClick={() => void act(() => api.duplicatePost(ws, post.id), "Copied as a new draft.")}>Duplicate as draft</button>
          </div>
        </div>
        <div className="table-scroll">
          <table>
            <thead><tr><th>Page</th><th>Result</th><th>Facebook post</th></tr></thead>
            <tbody>
              {post.targets.map((t) => (
                <tr key={t.id}>
                  <td><strong>{t.profile}</strong><span className="cell-sub">{t.attempts ? `${t.attempts} attempt${t.attempts === 1 ? "" : "s"}` : "not sent yet"}</span></td>
                  <td>
                    {pill(t.status)}
                    {t.needsReconciliation && <span className="cell-sub" style={{ color: "var(--warn)" }}>Result unclear — checking with Facebook; it won't be sent twice.</span>}
                    {t.error && t.status !== "PUBLISHED" && <span className="cell-sub" style={{ color: "var(--danger)", overflowWrap: "anywhere" }}>{t.error}</span>}
                  </td>
                  <td>
                    {t.permalink ? <a href={t.permalink} target="_blank" rel="noreferrer">Open on Facebook ↗</a> : <span className="mini">—</span>}
                    {t.providerPostId && <span className="cell-sub" style={{ fontFamily: "ui-monospace,monospace" }}>ID {t.providerPostId}</span>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </Panel>
  );
}
