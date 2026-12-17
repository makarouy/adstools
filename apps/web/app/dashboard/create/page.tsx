"use client";

/**
 * Create post — one flow for every Facebook post type:
 *   Add media → 1. Posts (one block per post) → 2. Destination Pages → Post now / Schedule.
 * Every block becomes its own post on every selected Page; each Page gets an
 * independent result (see Posts). Delays between posts are held by the server
 * queue, not by this page.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { api, auth, ApiError } from "../../lib/api";
import { Shell, Icon } from "../shell";
import { PageHeader, Panel, EmptyState } from "../ui";
import { AddMedia, mediaBusy, mediaDetails, type MediaItem } from "../add-media";

type Account = Awaited<ReturnType<typeof api.listAccounts>>[number];
type Page = { id: string; name: string; account: string; canPublish: boolean | null; problem?: string };

const POST_TYPES = [
  { id: "text", label: "Text, Link", hint: "Words, a link preview and an optional button" },
  { id: "photos", label: "Photos", hint: "One post with 1–10 photos" },
  { id: "video", label: "Videos", hint: "Each video becomes its own post" },
  { id: "reel", label: "Reels", hint: "Vertical videos, each its own Reel" },
  { id: "story", label: "Stories", hint: "Photo or video, published right away" },
  { id: "photo_carousel", label: "Photo Carousel", hint: "2–10 photos in one swipeable post" },
  { id: "link_carousel", label: "Link Carousel", hint: "Cards with image, title and link" },
] as const;
type TypeId = (typeof POST_TYPES)[number]["id"];

const CTAS = [["", "No button"], ["LEARN_MORE", "Learn more"], ["SHOP_NOW", "Shop now"], ["SIGN_UP", "Sign up"], ["CONTACT_US", "Contact us"], ["BOOK_TRAVEL", "Book now"], ["DOWNLOAD", "Download"]] as const;
const DELAYS = [0, 5, 10, 15, 30, 60, 120, 300];
type Card = { link: string; picture: string; title: string };
type Block = { key: string; media: MediaItem[]; caption: string; title: string };

/** Blocks = separate posts. Video, Reel and Story: one per file; the rest: one post. */
const perFile = (t: TypeId) => t === "video" || t === "reel" || t === "story";
const kindOf = (t: TypeId) => (t === "photo_carousel" || t === "link_carousel" ? "carousel" : t);
const accepts = (t: TypeId) => (t === "video" || t === "reel" ? "video" : t === "story" ? "both" : "image") as "video" | "image" | "both";

export default function CreatePage() {
  const router = useRouter();
  const [accounts, setAccounts] = useState<Account[] | null>(null);
  const [type, setType] = useState<TypeId>("video");
  const [media, setMedia] = useState<MediaItem[]>([]);
  const [order, setOrder] = useState<string[]>([]); // block order by media key
  const [captions, setCaptions] = useState<Record<string, string>>({});
  const [titles, setTitles] = useState<Record<string, string>>({});
  const [sharedCaption, setSharedCaption] = useState("");
  const [link, setLink] = useState("");
  const [cta, setCta] = useState("");
  const [firstComment, setFirstComment] = useState("");
  const [cards, setCards] = useState<Card[]>([{ link: "", picture: "", title: "" }, { link: "", picture: "", title: "" }]);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [pageQuery, setPageQuery] = useState("");
  const [delay, setDelay] = useState(0);
  const [schedule, setSchedule] = useState(false);
  const [when, setWhen] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<{ ok: number; failed: string[] } | null>(null);
  const [overrideKey, setOverrideKey] = useState("");
  const dragFrom = useRef<string | null>(null);

  useEffect(() => {
    if (!auth.access || !auth.workspace) { router.push("/login"); return; }
    const q = new URLSearchParams(window.location.search);
    const t = q.get("type");
    if (t && POST_TYPES.some((p) => p.id === t)) setType(t as TypeId);
    api.listVisibleAccounts(auth.workspace).then(setAccounts).catch(() => setAccounts([]));
    // Arriving from "Import from links": attach those media, in that order.
    const ids = (q.get("media") ?? "").split(",").filter((x) => /^[0-9a-f-]{36}$/i.test(x)).slice(0, 20);
    if (ids.length) {
      api.listMedia(auth.workspace).then((all) => {
        const byId = new Map(all.filter((a) => a.status === "READY").map((a) => [a.id, a]));
        const picked: MediaItem[] = ids.flatMap((id, i) => {
          const a = byId.get(id);
          if (!a) return [];
          const kind = a.mimeType.startsWith("image") ? "image" : "video";
          return [{ key: `pre${i}_${id}`, label: a.fileName, type: kind, status: "ready", assetId: a.id, previewUrl: a.thumbnail ?? (kind === "image" ? a.url ?? undefined : undefined), sizeBytes: a.sizeBytes, durationSec: a.durationSec } as MediaItem];
        });
        if (!picked.length) return;
        if (!t) setType(picked.every((m) => m.type === "video") ? "video" : picked.every((m) => m.type === "image") ? "photos" : "story");
        setMedia(picked);
      }).catch(() => undefined);
    }
  }, [router]);

  const pages: Page[] = useMemo(() => (accounts ?? []).flatMap((a) => a.profiles.map((p) => ({
    id: p.id, name: p.name, account: a.displayName, canPublish: p.eligibility?.canPublish ?? null, problem: p.eligibility?.problems[0],
  }))), [accounts]);
  const shownPages = pages.filter((p) => !pageQuery.trim() || p.name.toLowerCase().includes(pageQuery.trim().toLowerCase()));

  // Keep block order in step with the media list (new files go to the end).
  const keys = media.map((m) => m.key);
  const orderedMedia = [...order.filter((k) => keys.includes(k)), ...keys.filter((k) => !order.includes(k))]
    .map((k) => media.find((m) => m.key === k)!);

  const blocks: Block[] = perFile(type)
    ? orderedMedia.map((m) => ({ key: m.key, media: [m], caption: captions[m.key] ?? sharedCaption, title: titles[m.key] ?? "" }))
    : type === "text" || type === "link_carousel"
      ? [{ key: "one", media: [], caption: sharedCaption, title: "" }]
      : media.length ? [{ key: "one", media: orderedMedia, caption: sharedCaption, title: "" }] : [];
  const postCount = blocks.length;
  const pageCount = selected.size;

  function switchType(t: TypeId) {
    setType(t);
    setError(null);
    setDone(null);
    // Keep files that still fit the new type.
    setMedia((m) => m.filter((x) => accepts(t) === "both" || x.type === accepts(t)));
    if (t === "story" || t === "text" || t === "link_carousel") setSchedule((s) => (t === "story" ? false : s));
  }

  function move(key: string, to: string) {
    const list = orderedMedia.map((m) => m.key);
    const from = list.indexOf(key);
    const at = list.indexOf(to);
    if (from < 0 || at < 0 || from === at) return;
    list.splice(at, 0, ...list.splice(from, 1));
    setOrder(list);
  }

  function togglePage(id: string) {
    setSelected((s) => { const n = new Set(s); n.has(id) ? n.delete(id) : n.add(id); return n; });
  }

  function validate(): string | null {
    if (!pageCount) return "Choose at least one Page in step 2.";
    if (mediaBusy(media)) return "Wait for your files to finish uploading or importing.";
    if (media.some((m) => m.status !== "ready") && type !== "text" && type !== "link_carousel") return "Remove the files that couldn't be added (marked in red) first.";
    if (type === "text" && !sharedCaption.trim() && !link.trim()) return "Write some text or add a link.";
    if ((type === "photos") && media.length === 0) return "Add at least one photo.";
    if (type === "photo_carousel" && media.length < 2) return "A photo carousel needs 2–10 photos.";
    if (perFile(type) && media.length === 0) return `Add ${type === "story" ? "a photo or video" : "at least one video"} above.`;
    if (type === "link_carousel" && cards.some((c) => !c.link.trim() || !c.picture.trim())) return "Every card needs a link and an image link.";
    if (schedule) {
      if (type === "story") return "Stories can't be scheduled on Facebook: publish them now.";
      if (!when || new Date(when).getTime() < Date.now() + 10 * 60_000) return "Pick a time at least 10 minutes from now.";
    }
    return null;
  }

  async function submit() {
    setError(null);
    setDone(null);
    const problem = validate();
    if (problem) return setError(problem);
    // The last permission check found problems: say so once; a second click goes ahead.
    const blocked = pages.filter((p) => selected.has(p.id) && p.canPublish === false);
    const key = blocked.map((p) => p.id).sort().join(",");
    if (blocked.length && key !== overrideKey) {
      setOverrideKey(key);
      return setError(`The last permission check found problems for ${blocked.map((p) => `${p.name} (${p.problem ?? "see Pages"})`).join("; ")}. Fix them in Pages, or press the button again to try anyway.`);
    }
    setBusy(true);
    const failed: string[] = [];
    let ok = 0;
    const scheduledAt = schedule ? Math.floor(new Date(when).getTime() / 1000) : undefined;
    for (const [i, b] of blocks.entries()) {
      const body: Record<string, unknown> = {
        kind: kindOf(type),
        socialProfileIds: [...selected],
        caption: (type === "story" ? "" : b.caption).trim() || undefined,
      };
      if (b.title.trim()) body.title = b.title.trim();
      if (b.media.length) body.mediaAssetIds = b.media.map((m) => m.assetId).filter(Boolean);
      if (type === "text") { if (link.trim()) body.link = link.trim(); if (link.trim() && cta) body.cta = cta; }
      if (type === "link_carousel") body.cards = cards.map((c) => ({ link: c.link.trim(), picture: c.picture.trim(), ...(c.title.trim() ? { title: c.title.trim() } : {}) }));
      if (!schedule && firstComment.trim() && type !== "story") body.firstComment = firstComment.trim();
      if (scheduledAt) body.scheduledAt = scheduledAt;
      else if (delay && i > 0) body.startDelaySeconds = Math.min(3600, delay * i);
      try {
        await api.createPost(auth.workspace!, body);
        ok++;
      } catch (e) {
        failed.push(`Post ${i + 1}: ${e instanceof ApiError ? e.message : "couldn't be created"}`);
      }
    }
    setBusy(false);
    setDone({ ok, failed });
    if (!failed.length) { setMedia([]); setOrder([]); setCaptions({}); setTitles({}); setSharedCaption(""); setLink(""); setFirstComment(""); }
  }

  const typeInfo = POST_TYPES.find((p) => p.id === type)!;
  const firstPage = pages.find((p) => selected.has(p.id)) ?? pages[0];

  return (
    <Shell active="create">
      <PageHeader title="Create post" description="Add media, write your posts, pick the Pages — then post now or schedule. Each post goes to every Page you pick, and each Page gets its own result." />

      <div className="segmented type-tabs" role="radiogroup" aria-label="Post type">
        {POST_TYPES.map((p) => (
          <button key={p.id} type="button" role="radio" aria-checked={type === p.id} className={type === p.id ? "on" : ""} title={p.hint} onClick={() => switchType(p.id)}>{p.label}</button>
        ))}
        <a className="type-link" href="/dashboard/carousel" title="Video + photo cards, Follow / Like Page buttons">Video Carousel ↗</a>
      </div>

      {accounts !== null && pages.length === 0 ? (
        <Panel title="Connect a Facebook Page first">
          <EmptyState title="No Pages yet" action={<button onClick={() => router.push("/dashboard/accounts")}>Connect Facebook</button>}>
            Connect your Facebook account and choose the Pages you manage. Then come back to post.
          </EmptyState>
        </Panel>
      ) : (
        <div className="composer">
          <div className="composer-main">
            {type !== "text" && type !== "link_carousel" && (
              <AddMedia items={media} setItems={setMedia} accept={accepts(type)} max={type === "photos" || type === "photo_carousel" ? 10 : 20} showList={!perFile(type)} />
            )}

            <Panel title={<>1. {perFile(type) ? `Create ${typeInfo.label.toLowerCase()}` : "Write the post"}</>} count={perFile(type) ? postCount : undefined}
              tools={perFile(type) && postCount > 1 ? <span className="mini">Drag to reorder · each block is its own post</span> : undefined}>
              {perFile(type) && (
                <label className="field">
                  <span>Caption for all {typeInfo.label.toLowerCase()} {type === "story" && <em className="mini">(Stories show no caption)</em>}</span>
                  <textarea rows={3} value={sharedCaption} disabled={type === "story"} onChange={(e) => setSharedCaption(e.target.value)} placeholder="Write once here, or change it per post below" />
                </label>
              )}

              {perFile(type) ? (
                postCount === 0 ? (
                  <EmptyState title={`No ${typeInfo.label.toLowerCase()} yet`}>Paste links or upload files above. Each file becomes its own post block here.</EmptyState>
                ) : (
                  <ol className="blocks">
                    {blocks.map((b, i) => {
                      const m = b.media[0]!;
                      return (
                        <li key={b.key} className={`block ${m.status !== "ready" ? "not-ready" : ""}`} draggable
                          onDragStart={() => { dragFrom.current = b.key; }}
                          onDragOver={(e) => e.preventDefault()}
                          onDrop={() => { if (dragFrom.current) move(dragFrom.current, b.key); dragFrom.current = null; }}>
                          <span className="block-num" aria-hidden="true">{i + 1}</span>
                          <div className="block-thumb">
                            {m.previewUrl ? <Thumb src={m.previewUrl} /> : <Icon name={m.type === "image" ? "media" : "carousel"} size={22} />}
                          </div>
                          <div className="block-body">
                            <div className="block-top">
                              <strong title={m.label}>{m.label}</strong>
                              <span className={`pill ${m.status === "ready" ? "success" : m.status === "failed" || m.status === "permission_required" || m.status === "original_required" ? "danger" : "info"}`}>{m.status === "ready" ? "Ready" : m.status.replace(/_/g, " ")}{m.progress && m.status !== "ready" ? ` ${Math.round(m.progress)}%` : ""}</span>
                            </div>
                            <span className="cell-sub">{mediaDetails(m)}</span>
                            {type === "video" && (
                              <input value={titles[m.key] ?? ""} onChange={(e) => setTitles((t) => ({ ...t, [m.key]: e.target.value }))} placeholder="Video title (optional)" aria-label={`Title for post ${i + 1}`} />
                            )}
                            {type !== "story" && (
                              <textarea rows={2} value={captions[m.key] ?? sharedCaption} onChange={(e) => setCaptions((c) => ({ ...c, [m.key]: e.target.value }))} aria-label={`Caption for post ${i + 1}`} />
                            )}
                          </div>
                          <div className="block-actions">
                            <button type="button" className="mini-btn" disabled={i === 0} onClick={() => move(m.key, blocks[i - 1]!.key)} aria-label={`Move post ${i + 1} up`}>↑</button>
                            <button type="button" className="mini-btn" disabled={i === blocks.length - 1} onClick={() => move(blocks[i + 1]!.key, m.key)} aria-label={`Move post ${i + 1} down`}>↓</button>
                            <button type="button" className="mini-btn danger-btn" onClick={() => setMedia((all) => all.filter((x) => x.key !== m.key))} aria-label={`Remove post ${i + 1}`}>Remove</button>
                          </div>
                        </li>
                      );
                    })}
                  </ol>
                )
              ) : (
                <div className="form-grid one">
                  <label className="field"><span>{type === "text" ? "Text" : "Caption"}</span>
                    <textarea rows={5} value={sharedCaption} onChange={(e) => setSharedCaption(e.target.value)} placeholder="What do you want to say?" />
                  </label>
                  {type === "text" && (
                    <div className="form-grid">
                      <label className="field"><span>Link (optional)</span><input type="url" value={link} onChange={(e) => setLink(e.target.value)} placeholder="https://" /></label>
                      <label className="field"><span>Button</span>
                        <select value={cta} onChange={(e) => setCta(e.target.value)} disabled={!link.trim()}>
                          {CTAS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                        </select>
                      </label>
                    </div>
                  )}
                  {(type === "photos" || type === "photo_carousel") && (
                    <p className="mini" style={{ margin: 0 }}>{media.length ? `${media.length} photo${media.length === 1 ? "" : "s"} in this post — reorder or remove them in the list above.` : "Add photos above; they appear in this post in that order."}</p>
                  )}
                  {type === "link_carousel" && (
                    <div className="cards-edit">
                      {cards.map((c, i) => (
                        <fieldset key={i}>
                          <legend>Card {i + 1}</legend>
                          <div className="form-grid">
                            <label className="field"><span>Link</span><input type="url" value={c.link} onChange={(e) => setCards((cs) => cs.map((x, j) => (j === i ? { ...x, link: e.target.value } : x)))} placeholder="https://" /></label>
                            <label className="field"><span>Image link</span><input type="url" value={c.picture} onChange={(e) => setCards((cs) => cs.map((x, j) => (j === i ? { ...x, picture: e.target.value } : x)))} placeholder="https://…jpg" /></label>
                            <label className="field"><span>Title</span><input value={c.title} onChange={(e) => setCards((cs) => cs.map((x, j) => (j === i ? { ...x, title: e.target.value } : x)))} /></label>
                          </div>
                          {cards.length > 2 && <button type="button" className="mini-btn danger-btn" onClick={() => setCards((cs) => cs.filter((_, j) => j !== i))}>Remove card</button>}
                        </fieldset>
                      ))}
                      {cards.length < 5 && <button type="button" className="ghost" onClick={() => setCards((cs) => [...cs, { link: "", picture: "", title: "" }])}>Add card</button>}
                    </div>
                  )}
                </div>
              )}

              {type !== "story" && !schedule && (
                <label className="field" style={{ marginTop: 14 }}><span>First comment (optional)</span>
                  <input value={firstComment} onChange={(e) => setFirstComment(e.target.value)} placeholder="Posted as a comment right after publishing" />
                </label>
              )}
            </Panel>

            <Panel title="2. Destination Pages" count={pageCount}
              tools={<>
                <input type="search" placeholder="Search Pages" value={pageQuery} onChange={(e) => setPageQuery(e.target.value)} aria-label="Search Pages" style={{ width: 170 }} />
                <button type="button" className="mini-btn" onClick={() => setSelected(new Set(pages.map((p) => p.id)))}>Select all</button>
                {pageCount > 0 && <button type="button" className="mini-btn" onClick={() => setSelected(new Set())}>Clear</button>}
              </>}>
              {accounts === null ? <p className="muted" style={{ margin: 0 }}>Loading Pages…</p> : (
                <div className="page-pick">
                  {shownPages.map((p) => (
                    <label key={p.id} className={`page-chip ${selected.has(p.id) ? "on" : ""}`}>
                      <input type="checkbox" checked={selected.has(p.id)} onChange={() => togglePage(p.id)} aria-label={p.name} />
                      <span className="avatar">{p.name.slice(0, 1).toUpperCase()}</span>
                      <span style={{ minWidth: 0 }}>
                        <strong>{p.name}</strong>
                        <span className="cell-sub">{p.canPublish === false ? <span style={{ color: "var(--warn)" }} data-status="eligibility">Can't publish — {p.problem ?? "check Pages"}</span> : p.account}</span>
                      </span>
                    </label>
                  ))}
                  {shownPages.length === 0 && <p className="muted" style={{ margin: 0 }}>No Page matches “{pageQuery}”.</p>}
                </div>
              )}
            </Panel>
          </div>

          <aside className="composer-side" aria-label="Post preview">
            <div className="fb-preview">
              <div className="fb-head">
                <span className="avatar">{(firstPage?.name ?? "P").slice(0, 1).toUpperCase()}</span>
                <span><strong>{firstPage?.name ?? "Your Page"}</strong><span className="cell-sub">{schedule && when ? new Date(when).toLocaleString() : "Just now"} · 🌐</span></span>
              </div>
              {type === "story" ? <p className="mini" style={{ margin: "0 14px 10px" }}>Story · shows for 24 hours, no caption</p>
                : (blocks[0]?.caption || sharedCaption) && <p className="fb-text">{blocks[0]?.caption || sharedCaption}</p>}
              {type === "link_carousel" ? (
                <div className="fb-cards">
                  {cards.map((c, i) => (
                    <div key={i} className="fb-card">
                      <div className="fb-card-img">{/^https:\/\//.test(c.picture) ? <img src={c.picture} alt="" /> : <span className="mini">Image</span>}</div>
                      <strong>{c.title || "Card title"}</strong>
                      <span className="cell-sub">{c.link ? (() => { try { return new URL(c.link).hostname; } catch { return c.link; } })() : "link"}</span>
                    </div>
                  ))}
                </div>
              ) : type === "photo_carousel" ? (
                <div className="fb-cards">{orderedMedia.map((m) => <div key={m.key} className="fb-card"><div className="fb-card-img">{m.previewUrl ? <img src={m.previewUrl} alt="" /> : null}</div></div>)}</div>
              ) : blocks[0]?.media.length ? (
                <div className={`fb-media n${Math.min(blocks[0].media.length, 4)}`}>
                  {blocks[0].media.slice(0, 4).map((m) => (
                    <div key={m.key}>{m.previewUrl ? <Thumb src={m.previewUrl} controls /> : <span className="mini">{m.label}</span>}</div>
                  ))}
                </div>
              ) : type === "text" && link ? (
                <div className="fb-link"><span className="cell-sub">{(() => { try { return new URL(link).hostname.toUpperCase(); } catch { return link; } })()}</span>{cta && <span className="mini-btn">{CTAS.find(([v]) => v === cta)?.[1]}</span>}</div>
              ) : !sharedCaption && <p className="mini" style={{ margin: 14 }}>Your post preview appears here.</p>}
              <div className="fb-actions"><span>👍 Like</span><span>💬 Comment</span><span>↗ Share</span></div>
            </div>
            <p className="mini">Preview of the first post. Facebook controls the final layout.</p>
          </aside>
        </div>
      )}

      {(error || done) && (
        <div className="post-result" role="status">
          {error && <p className="err" style={{ margin: 0 }}>{error}</p>}
          {done && done.ok > 0 && (
            <p className="ok" style={{ margin: 0 }}>
              {schedule ? "Scheduled" : "Sent"} {done.ok} post{done.ok === 1 ? "" : "s"} to {pageCount} Page{pageCount === 1 ? "" : "s"}. <a href="/dashboard/posts">Follow each Page's result in Posts →</a>
            </p>
          )}
          {done && done.failed.length > 0 && <p className="err" style={{ margin: 0 }}>Not created — {done.failed.join("; ")}</p>}
        </div>
      )}
      {pages.length > 0 && (
        <div className="post-bar" role="region" aria-label="Publish">
          <div className="post-bar-stats">
            <span><strong>{postCount}</strong> post{postCount === 1 ? "" : "s"}</span>
            <span>×</span>
            <span><strong>{pageCount}</strong> Page{pageCount === 1 ? "" : "s"}</span>
            <span className="cell-sub" style={{ marginTop: 0 }}>= {postCount * pageCount} publish{postCount * pageCount === 1 ? "" : "es"}</span>
          </div>
          {perFile(type) && postCount > 1 && !schedule && (
            <label className="mini post-bar-field">Delay between posts
              <select value={delay} onChange={(e) => setDelay(Number(e.target.value))}>
                {DELAYS.map((d) => <option key={d} value={d}>{d < 60 ? `${d} sec` : `${d / 60} min`}</option>)}
              </select>
            </label>
          )}
          {type !== "story" && (
            <label className="mini post-bar-field">
              <input type="checkbox" checked={schedule} onChange={(e) => setSchedule(e.target.checked)} style={{ width: 16 }} /> Schedule
              {schedule && <input type="datetime-local" value={when} onChange={(e) => setWhen(e.target.value)} aria-label="Publish time" />}
            </label>
          )}
          <button type="button" className="post-now" disabled={busy} onClick={() => void submit()}>
            {busy ? "Sending…" : schedule ? `Schedule ${postCount || ""} post${postCount === 1 ? "" : "s"}`.replace("  ", " ") : "Post now"}
          </button>
        </div>
      )}
    </Shell>
  );
}

/** A preview is either a picture (photos, video thumbnails) or a playable video file. */
function Thumb({ src, controls }: { src: string; controls?: boolean }) {
  const [asVideo, setAsVideo] = useState(/\.(mp4|webm|mov|m4v)(\?|$)/i.test(src));
  return asVideo
    ? <video src={src} muted preload="metadata" controls={controls} />
    : <img src={src} alt="" onError={() => setAsVideo(true)} />;
}
