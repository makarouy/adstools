"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { api, auth, uploadToStorage, ApiError } from "../../lib/api";
import { Shell } from "../shell";

type Account = Awaited<ReturnType<typeof api.listAccounts>>[number];
const KINDS = ["text", "photos", "video", "reel", "story", "carousel"] as const;
type Kind = (typeof KINDS)[number];
const KIND_LABEL: Record<Kind, string> = {
  text: "Text / link",
  photos: "Photos",
  video: "Video",
  reel: "Reel",
  story: "Story",
  carousel: "Carousel",
};
const CTAS = ["", "LEARN_MORE", "SHOP_NOW", "SIGN_UP", "CONTACT_US", "BOOK_TRAVEL", "DOWNLOAD"];
type Card = { link: string; picture: string; title: string };

export default function CreatePage() {
  const router = useRouter();
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [kind, setKind] = useState<Kind>("text");
  const [caption, setCaption] = useState("");
  const [title, setTitle] = useState("");
  const [link, setLink] = useState("");
  const [cta, setCta] = useState("");
  const [firstComment, setFirstComment] = useState("");
  const [files, setFiles] = useState<File[]>([]);
  const [importUrl, setImportUrl] = useState("");
  const [imported, setImported] = useState<{ id: string; label: string; status: string; thumbnail?: string | null; error?: string | null }[]>([]);
  const [importing, setImporting] = useState(false);
  const [cards, setCards] = useState<Card[]>([
    { link: "", picture: "", title: "" },
    { link: "", picture: "", title: "" },
  ]);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [schedule, setSchedule] = useState(false);
  const [when, setWhen] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!auth.access || !auth.workspace) {
      router.push("/login");
      return;
    }
    api.listAccounts(auth.workspace).then(setAccounts).catch(() => undefined);
  }, [router]);

  const profiles = accounts.flatMap((a) =>
    a.profiles.map((p) => ({ id: p.id, name: p.name, account: a.displayName })),
  );
  const needsMedia = kind === "photos" || kind === "video" || kind === "reel" || kind === "story";
  const single = kind === "video" || kind === "reel" || kind === "story";

  function toggle(id: string) {
    const next = new Set(selected);
    next.has(id) ? next.delete(id) : next.add(id);
    setSelected(next);
  }

  async function doImport() {
    const url = importUrl.trim();
    if (!url) return;
    setError(null);
    setImporting(true);
    try {
      const r = await api.createImport(auth.workspace!, url);
      const item = { id: r.mediaAssetId, label: r.label, status: "PROCESSING" as string, thumbnail: null as string | null, error: r.reason };
      setImported((xs) => [...xs, item]);
      setImportUrl("");
      // Poll until the import reaches a terminal state.
      for (let i = 0; i < 60; i++) {
        await new Promise((res) => setTimeout(res, 2000));
        const st = await api.getImport(auth.workspace!, r.mediaAssetId);
        setImported((xs) => xs.map((x) => (x.id === r.mediaAssetId ? { ...x, status: st.status, thumbnail: st.thumbnail, error: st.error } : x)));
        if (["READY", "PREVIEW_ONLY", "FAILED"].includes(st.status)) break;
      }
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Import failed");
    } finally {
      setImporting(false);
    }
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setResult(null);
    if (selected.size === 0) return setError("Choose at least one Page.");
    if (kind === "text" && !caption.trim() && !link.trim())
      return setError("Write a caption or add a link.");
    const importedReady = imported.filter((i) => i.status === "READY").map((i) => i.id);
    if (needsMedia && files.length === 0 && importedReady.length === 0) return setError("Add media (upload or import a video URL).");
    if (kind === "carousel" && cards.some((c) => !c.link || !c.picture))
      return setError("Each carousel card needs a link and an image link.");
    if (schedule) {
      if (kind === "story") return setError("Stories cannot be scheduled.");
      if (!when || new Date(when).getTime() < Date.now() + 10 * 60000)
        return setError("Pick a time at least 10 minutes ahead.");
    }
    setBusy(true);
    try {
      // Upload any media via presigned PUT, then finalize.
      const mediaAssetIds: string[] = [];
      for (const f of files) {
        const up = await api.createUpload(auth.workspace!, {
          fileName: f.name,
          mimeType: f.type || "application/octet-stream",
          sizeBytes: f.size,
        });
        await uploadToStorage(up.uploadUrl, f);
        await api.finalizeUpload(auth.workspace!, up.mediaAssetId);
        mediaAssetIds.push(up.mediaAssetId);
      }
      const body: Record<string, unknown> = {
        kind,
        socialProfileIds: [...selected],
        caption: caption || undefined,
        title: title || undefined,
      };
      if (kind === "text") {
        body.link = link || undefined;
        if (link && cta) body.cta = cta;
      }
      if (needsMedia) body.mediaAssetIds = [...mediaAssetIds, ...importedReady];
      if (kind === "carousel") body.cards = cards;
      if (!schedule && firstComment) body.firstComment = firstComment;
      if (schedule) body.scheduledAt = Math.floor(new Date(when).getTime() / 1000);

      const r = await api.createPost(auth.workspace!, body);
      setResult(`Queued to ${r.targets} page(s). Status: ${r.status}.`);
      setCaption("");
      setLink("");
      setTitle("");
      setFirstComment("");
      setFiles([]);
      setImported([]);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not create the post");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Shell active="create">
      <div className="head">
        <div>
          <span className="eyebrow">WORKSPACE</span>
          <h1>Create post</h1>
        </div>
      </div>

      {profiles.length === 0 ? (
        <article className="empty">
          <h2>No Pages yet</h2>
          <p className="muted">Connect a Facebook account first, then publish.</p>
          <button onClick={() => router.push("/dashboard/accounts")}>Connect an account</button>
        </article>
      ) : (
        <form onSubmit={submit} style={{ display: "grid", gap: 18, maxWidth: 680 }}>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            {KINDS.map((k) => (
              <button
                key={k}
                type="button"
                onClick={() => {
                  setKind(k);
                  setFiles([]);
                }}
                style={{ background: kind === k ? "#6575f5" : "#1a2540" }}
              >
                {KIND_LABEL[k]}
              </button>
            ))}
          </div>

          {(kind === "video" || kind === "reel") && (
            <L label="Title">
              <input value={title} onChange={(e) => setTitle(e.target.value)} style={inp} />
            </L>
          )}

          {kind !== "story" && (
            <L label="Caption">
              <textarea rows={4} value={caption} onChange={(e) => setCaption(e.target.value)} style={inp} />
            </L>
          )}

          {kind === "text" && (
            <>
              <L label="Link (optional)">
                <input type="url" value={link} onChange={(e) => setLink(e.target.value)} placeholder="https://" style={inp} />
              </L>
              {link && (
                <L label="Button">
                  <select value={cta} onChange={(e) => setCta(e.target.value)} style={inp}>
                    {CTAS.map((c) => (
                      <option key={c} value={c}>
                        {c ? c.replace("_", " ").toLowerCase() : "No button"}
                      </option>
                    ))}
                  </select>
                </L>
              )}
            </>
          )}

          {needsMedia && (
            <L label={single ? "Media file" : "Media files"}>
              <input
                type="file"
                multiple={!single}
                accept={kind === "photos" || kind === "story" ? "image/*,video/*" : "video/*"}
                onChange={(e) => setFiles([...(e.target.files ?? [])].slice(0, single ? 1 : 10))}
                style={inp}
              />
              {files.length > 0 && <p className="mini">{files.map((f) => f.name).join(", ")}</p>}
            </L>
          )}

          {(needsMedia || kind === "carousel") && (
            <L label="Or import a video by URL">
              <div style={{ display: "flex", gap: 8 }}>
                <input
                  value={importUrl}
                  onChange={(e) => setImportUrl(e.target.value)}
                  placeholder="https://… (direct .mp4, Drive, Dropbox, YouTube, TikTok)"
                  style={{ ...inp, flex: 1 }}
                />
                <button type="button" onClick={doImport} disabled={importing} style={{ background: "#1a2540", whiteSpace: "nowrap" }}>
                  {importing ? "Importing…" : "Import"}
                </button>
              </div>
              {imported.map((it) => (
                <div key={it.id} className="mini" style={{ marginTop: 6 }}>
                  {it.thumbnail && <img src={it.thumbnail} alt="" style={{ height: 40, borderRadius: 6, verticalAlign: "middle", marginRight: 8 }} />}
                  {it.label} — {" "}
                  {it.status === "READY" ? <span style={{ color: "#7ee0a8" }}>imported ✓</span>
                    : it.status === "PROCESSING" ? "importing…"
                    : it.status === "PREVIEW_ONLY" ? <span style={{ color: "#ffcf6b" }}>preview only — upload the original to publish</span>
                    : <span style={{ color: "#ff8097" }}>failed</span>}
                  {it.error && (it.status === "PREVIEW_ONLY" || it.status === "FAILED") && <div className="mini" style={{ color: "#9cabc7" }}>{it.error}</div>}
                </div>
              ))}
            </L>
          )}

          {kind === "carousel" &&
            cards.map((c, i) => (
              <fieldset key={i} style={{ border: "1px solid #26334e", borderRadius: 12, padding: 14, display: "grid", gap: 8 }}>
                <legend style={{ padding: "0 8px" }}>Card {i + 1}</legend>
                <input placeholder="Card link https://" value={c.link} onChange={(e) => editCard(i, "link", e.target.value)} style={inp} />
                <input placeholder="Image link https://" value={c.picture} onChange={(e) => editCard(i, "picture", e.target.value)} style={inp} />
                <input placeholder="Card title (optional)" value={c.title} onChange={(e) => editCard(i, "title", e.target.value)} style={inp} />
              </fieldset>
            ))}
          {kind === "carousel" && cards.length < 5 && (
            <button type="button" onClick={() => setCards([...cards, { link: "", picture: "", title: "" }])} style={{ background: "#1a2540", justifySelf: "start" }}>
              Add card
            </button>
          )}

          {kind !== "story" && (
            <L label="First comment (optional)">
              <input value={firstComment} onChange={(e) => setFirstComment(e.target.value)} style={inp} />
            </L>
          )}

          <fieldset style={{ border: "1px solid #26334e", borderRadius: 12, padding: 16 }}>
            <legend style={{ padding: "0 8px" }}>Post to</legend>
            <div style={{ display: "grid", gap: 8 }}>
              {profiles.map((p) => (
                <label key={p.id} style={{ display: "flex", gap: 10, alignItems: "center", fontWeight: 400 }}>
                  <input type="checkbox" checked={selected.has(p.id)} onChange={() => toggle(p.id)} style={{ width: 18, height: 18 }} />
                  {p.name} <span style={{ color: "#71809f" }}>· {p.account}</span>
                </label>
              ))}
            </div>
          </fieldset>

          {kind !== "story" && (
            <div style={{ display: "flex", gap: 18, alignItems: "center", flexWrap: "wrap" }}>
              <label style={{ fontWeight: 400 }}>
                <input type="radio" checked={!schedule} onChange={() => setSchedule(false)} /> Publish now
              </label>
              <label style={{ fontWeight: 400 }}>
                <input type="radio" checked={schedule} onChange={() => setSchedule(true)} /> Schedule
              </label>
              {schedule && (
                <input type="datetime-local" value={when} onChange={(e) => setWhen(e.target.value)} style={{ ...inp, width: "auto" }} />
              )}
            </div>
          )}

          {error && <p className="err">{error}</p>}
          {result && <p className="ok">{result}</p>}
          <button disabled={busy}>{busy ? "Publishing…" : schedule ? "Schedule" : "Publish"}</button>
        </form>
      )}
    </Shell>
  );

  function editCard(i: number, field: keyof Card, value: string) {
    setCards((cs) => cs.map((c, j) => (j === i ? { ...c, [field]: value } : c)));
  }
}

function L(props: { label: string; children: React.ReactNode }) {
  return (
    <label style={{ display: "grid", gap: 6, fontWeight: 600 }}>
      {props.label}
      {props.children}
    </label>
  );
}

const inp: React.CSSProperties = {
  padding: "11px 12px",
  borderRadius: 9,
  border: "1px solid #2a3a4e",
  background: "#0e1629",
  color: "#eef2ff",
  fontSize: 15,
  width: "100%",
};
