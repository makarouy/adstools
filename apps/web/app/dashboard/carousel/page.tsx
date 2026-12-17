"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { api, auth, uploadToStorage, ApiError } from "../../lib/api";
import { Shell } from "../shell";

/**
 * Carousel Editor. Slides are ordered MediaAssets (images/videos) stored via
 * PostMedia; the backend enforces each platform's real API limits before it
 * queues anything. Mirror of the shared capability table for instant feedback.
 */
const CAP: Record<string, { min: number; max: number; image: boolean; video: boolean; mixed: boolean; note: string }> = {
  facebook: { min: 2, max: 10, image: true, video: false, mixed: false, note: "Up to 10 photos (organic video carousels are ads-only)." },
  instagram: { min: 2, max: 10, image: true, video: true, mixed: true, note: "2–10 items, photos and videos can be mixed." },
  tiktok: { min: 2, max: 35, image: true, video: false, mixed: false, note: "Photo carousel only (2–35 images)." },
  youtube: { min: 0, max: 0, image: false, video: false, mixed: false, note: "YouTube has no carousel." },
  x: { min: 2, max: 4, image: true, video: false, mixed: false, note: "Up to 4 images." },
};
const PUBLISHABLE = new Set(["facebook", "instagram"]); // adapters wired today

function validate(platform: string, types: string[]): string[] {
  const cap = CAP[platform];
  if (!cap) return [`${platform} is not supported.`];
  const errs: string[] = [];
  if (cap.max === 0) return [`${platform} does not support carousels.`];
  if (types.length < cap.min) errs.push(`needs at least ${cap.min} slides`);
  if (types.length > cap.max) errs.push(`allows at most ${cap.max} slides`);
  const img = types.includes("image"), vid = types.includes("video");
  if (vid && !cap.video) errs.push("supports images only");
  if (img && vid && !cap.mixed) errs.push("can't mix images and videos");
  return errs;
}

type Slide = {
  key: string;
  type: "image" | "video";
  assetId?: string; // set once uploaded/imported
  file?: File;
  previewUrl?: string;
  label: string;
  status: "pending" | "ready" | "error";
  error?: string;
};

let counter = 0;
const uid = () => `s${Date.now()}_${counter++}`;

export default function CarouselPage() {
  const router = useRouter();
  const [profiles, setProfiles] = useState<{ id: string; name: string; platform: string }[]>([]);
  const [targets, setTargets] = useState<Set<string>>(new Set());
  const [slides, setSlides] = useState<Slide[]>([]);
  const [caption, setCaption] = useState("");
  const [hashtag, setHashtag] = useState("");
  const [schedule, setSchedule] = useState(false);
  const [when, setWhen] = useState("");
  const [importUrl, setImportUrl] = useState("");
  const [library, setLibrary] = useState<Awaited<ReturnType<typeof api.listMedia>>>([]);
  const [showLib, setShowLib] = useState(false);
  const [busy, setBusy] = useState("");
  const [msg, setMsg] = useState<{ t: "err" | "ok"; m: string } | null>(null);
  const dragFrom = useRef<number | null>(null);

  useEffect(() => {
    if (!auth.access || !auth.workspace) { router.push("/login"); return; }
    api.listAccounts(auth.workspace).then((accts) => {
      const ps = accts.flatMap((a) => a.profiles.map((p) => ({ id: p.id, name: p.name, platform: a.provider.toLowerCase() })));
      setProfiles(ps);
      if (ps[0]) setTargets(new Set([ps[0].id]));
    });
  }, [router]);

  const selectedPlatforms = useMemo(
    () => [...new Set(profiles.filter((p) => targets.has(p.id)).map((p) => p.platform))],
    [profiles, targets],
  );
  const types = slides.map((s) => s.type);
  const perPlatform = selectedPlatforms.map((pl) => ({ pl, errors: validate(pl, types), publishable: PUBLISHABLE.has(pl) }));

  /* ---- slide building ---- */
  function addFiles(files: File[]) {
    setSlides((xs) => [
      ...xs,
      ...files.slice(0, 35).map((f) => ({
        key: uid(),
        type: (f.type.startsWith("image") ? "image" : "video") as "image" | "video",
        file: f,
        previewUrl: URL.createObjectURL(f),
        label: f.name,
        status: "pending" as const,
      })),
    ]);
  }
  async function addImport() {
    const url = importUrl.trim(); if (!url) return;
    setBusy("import"); setMsg(null);
    try {
      const r = await api.createImport(auth.workspace!, url);
      const key = uid();
      setSlides((xs) => [...xs, { key, type: "video", assetId: r.mediaAssetId, label: r.label, status: "pending", error: r.reason ?? undefined }]);
      setImportUrl("");
      for (let i = 0; i < 60; i++) {
        await new Promise((res) => setTimeout(res, 2000));
        const st = await api.getImport(auth.workspace!, r.mediaAssetId);
        if (["READY", "PREVIEW_ONLY", "FAILED"].includes(st.status)) {
          setSlides((xs) => xs.map((s) => s.key === key ? {
            ...s, previewUrl: st.thumbnail ?? s.previewUrl, label: st.title ?? s.label,
            status: st.status === "READY" ? "ready" : "error",
            error: st.status === "READY" ? undefined : (st.error ?? "Can't import this link — upload the original file."),
          } : s));
          break;
        }
      }
    } catch (e) { setMsg({ t: "err", m: e instanceof ApiError ? e.message : "Import failed" }); }
    finally { setBusy(""); }
  }
  async function openLibrary() {
    setLibrary((await api.listMedia(auth.workspace!)).filter((a) => a.status === "READY"));
    setShowLib(true);
  }
  function addFromLibrary(a: { id: string; fileName: string; mimeType: string; thumbnail: string | null }) {
    setSlides((xs) => [...xs, { key: uid(), type: a.mimeType.startsWith("image") ? "image" : "video", assetId: a.id, label: a.fileName, previewUrl: a.thumbnail ?? undefined, status: "ready" }]);
    setShowLib(false);
  }
  const move = (from: number, to: number) => setSlides((xs) => { if (to < 0 || to >= xs.length) return xs; const c = [...xs]; const [s] = c.splice(from, 1); c.splice(to, 0, s!); return c; });
  const remove = (i: number) => setSlides((xs) => xs.filter((_, j) => j !== i));
  const duplicate = (i: number) => setSlides((xs) => { const c = [...xs]; c.splice(i + 1, 0, { ...xs[i]!, key: uid() }); return c; });
  function replace(i: number, f: File) {
    setSlides((xs) => xs.map((s, j) => j === i ? { key: s.key, type: f.type.startsWith("image") ? "image" : "video", file: f, previewUrl: URL.createObjectURL(f), label: f.name, status: "pending" } : s));
  }

  /* ---- submit ---- */
  async function go(draft: boolean) {
    setMsg(null);
    if (targets.size === 0) return setMsg({ t: "err", m: "Choose at least one account." });
    if (slides.length < 2) return setMsg({ t: "err", m: "A carousel needs at least 2 slides." });
    const blocking = perPlatform.filter((p) => !p.publishable || p.errors.length);
    if (!draft && blocking.length) return setMsg({ t: "err", m: `Fix: ${blocking.map((b) => `${b.pl} (${b.publishable ? b.errors.join(", ") : "not connected"})`).join("; ")}` });
    if (schedule && (!when || new Date(when).getTime() < Date.now() + 10 * 60000)) return setMsg({ t: "err", m: "Pick a time at least 10 minutes ahead." });
    setBusy(draft ? "draft" : "publish");
    try {
      // Upload any pending file slides, keep order.
      const ids: string[] = [];
      for (const s of slides) {
        if (s.assetId) { ids.push(s.assetId); continue; }
        if (!s.file) throw new Error("A slide is missing its media.");
        const up = await api.createUpload(auth.workspace!, { fileName: s.file.name, mimeType: s.file.type || "application/octet-stream", sizeBytes: s.file.size });
        await uploadToStorage(up.uploadUrl, s.file);
        await api.finalizeUpload(auth.workspace!, up.mediaAssetId);
        ids.push(up.mediaAssetId);
      }
      const body: Record<string, unknown> = {
        kind: "carousel", socialProfileIds: [...targets], caption: caption || undefined, mediaAssetIds: ids, draft,
      };
      if (!draft && schedule) body.scheduledAt = Math.floor(new Date(when).getTime() / 1000);
      const r = await api.createPost(auth.workspace!, body);
      setMsg({ t: "ok", m: draft ? "Saved as draft." : `Queued carousel to ${r.targets} account(s) — status ${r.status}.` });
      if (!draft) { setSlides([]); setCaption(""); }
    } catch (e) { setMsg({ t: "err", m: e instanceof ApiError ? e.message : "Could not save the carousel" }); }
    finally { setBusy(""); }
  }

  return (
    <Shell active="carousel">
      <div className="head">
        <div><span className="eyebrow">COMPOSE</span><h1>Carousel editor</h1></div>
        <div style={{ display: "flex", gap: 8 }}>
          <button className="ghost" disabled={!!busy} onClick={() => go(true)}>{busy === "draft" ? "Saving…" : "Save draft"}</button>
          <button disabled={!!busy} onClick={() => go(false)}>{busy === "publish" ? "Publishing…" : schedule ? "Schedule" : "Publish"}</button>
        </div>
      </div>

      {msg && <p className={msg.t === "err" ? "err" : "ok"}>{msg.m}</p>}

      <div className="two">
        <div>
          {/* add media */}
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginBottom: 12 }}>
            <label className="btnlike" title="Choose photos and videos from this device (you can pick several)">Upload photos or videos<input type="file" multiple accept="image/*,video/*" hidden onChange={(e) => { addFiles([...(e.target.files ?? [])]); e.currentTarget.value = ""; }} /></label>
            <button type="button" onClick={openLibrary} style={{ background: "#1a2540" }}>From library</button>
          </div>
          <div style={{ display: "flex", gap: 8, marginBottom: 14 }}>
            <input value={importUrl} onChange={(e) => setImportUrl(e.target.value)} placeholder="Import a video by URL (Drive, Dropbox, .mp4, YouTube…)" style={inp} />
            <button type="button" onClick={addImport} disabled={busy === "import"} style={{ background: "#1a2540", whiteSpace: "nowrap" }}>{busy === "import" ? "…" : "Import"}</button>
          </div>

          {/* slides (drag to reorder) */}
          {slides.length === 0 ? (
            <article className="empty"><h2>No slides yet</h2><p className="muted">Use “Upload photos or videos” to pick files from this device (several at once), add from your library, or import a link. Drag slides to reorder.</p></article>
          ) : (
            <div style={{ display: "grid", gap: 10 }}>
              {slides.map((s, i) => (
                <div key={s.key} draggable
                  onDragStart={() => (dragFrom.current = i)}
                  onDragOver={(e) => e.preventDefault()}
                  onDrop={() => { if (dragFrom.current !== null) move(dragFrom.current, i); dragFrom.current = null; }}
                  className="postrow" style={{ display: "flex", gap: 12, alignItems: "center", cursor: "grab" }}>
                  <span style={{ color: "#71809f" }}>⣿</span>
                  <div style={{ width: 70, height: 70, borderRadius: 8, overflow: "hidden", background: "#0e1629", flex: "none", display: "grid", placeItems: "center" }}>
                    {s.previewUrl ? (s.type === "video" && s.file ? <video src={s.previewUrl} muted style={{ width: "100%", height: "100%", objectFit: "cover" }} /> : <img src={s.previewUrl} alt="" style={{ width: "100%", height: "100%", objectFit: "cover" }} />) : <span>{s.type === "video" ? "🎬" : "🖼️"}</span>}
                  </div>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontWeight: 600, overflowWrap: "anywhere" }}>{i + 1}. {s.label}</div>
                    <div className="mini">{s.type}{s.status === "pending" && !s.assetId ? " · will upload" : s.status === "error" ? " · " : ""}{s.status === "error" && <span style={{ color: "#ffcf6b" }}>{s.error}</span>}</div>
                  </div>
                  <div style={{ display: "flex", gap: 4, flexWrap: "wrap" }}>
                    <button className="mini-btn" onClick={() => move(i, i - 1)} disabled={i === 0}>↑</button>
                    <button className="mini-btn" onClick={() => move(i, i + 1)} disabled={i === slides.length - 1}>↓</button>
                    <label className="mini-btn">⇄<input type="file" accept="image/*,video/*" hidden onChange={(e) => { const f = e.target.files?.[0]; if (f) replace(i, f); }} /></label>
                    <button className="mini-btn" onClick={() => duplicate(i)} title="Duplicate">⧉</button>
                    <button className="mini-btn" onClick={() => remove(i)}>✕</button>
                  </div>
                </div>
              ))}
            </div>
          )}

          {/* caption + hashtags */}
          <div className="field" style={{ marginTop: 18 }}>
            <label>Caption</label>
            <textarea rows={3} value={caption} onChange={(e) => setCaption(e.target.value)} style={inp} />
          </div>
          <div style={{ display: "flex", gap: 8, marginTop: 8 }}>
            <input value={hashtag} onChange={(e) => setHashtag(e.target.value)} placeholder="Add a hashtag" style={inp}
              onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); const t = hashtag.trim().replace(/^#/, ""); if (t) setCaption((c) => `${c}${c && !c.endsWith(" ") ? " " : ""}#${t} `); setHashtag(""); } }} />
            <button type="button" style={{ background: "#1a2540" }} onClick={() => { const t = hashtag.trim().replace(/^#/, ""); if (t) setCaption((c) => `${c}${c && !c.endsWith(" ") ? " " : ""}#${t} `); setHashtag(""); }}>Add #</button>
          </div>
        </div>

        {/* right: targets, validation, preview, schedule */}
        <div style={{ display: "grid", gap: 16 }}>
          <fieldset style={fs}><legend style={lg}>Publish to</legend>
            <div style={{ display: "grid", gap: 6 }}>
              {profiles.map((p) => (
                <label key={p.id} style={{ display: "flex", gap: 9, alignItems: "center", fontWeight: 400 }}>
                  <input type="checkbox" checked={targets.has(p.id)} onChange={() => setTargets((t) => { const n = new Set(t); n.has(p.id) ? n.delete(p.id) : n.add(p.id); return n; })} style={{ width: 17, height: 17 }} />
                  {p.name} <span className="mini">· {p.platform}</span>
                </label>
              ))}
              {profiles.length === 0 && <span className="mini">Connect an account first.</span>}
            </div>
          </fieldset>

          <fieldset style={fs}><legend style={lg}>Platform check</legend>
            {perPlatform.length === 0 ? <span className="mini">Pick accounts to validate.</span> : perPlatform.map((p) => (
              <div key={p.pl} style={{ marginBottom: 8 }}>
                <div style={{ fontWeight: 600, textTransform: "capitalize" }}>{p.pl} {!p.publishable ? <span className="mini" style={{ color: "#ffcf6b" }}>· not connected yet</span> : p.errors.length ? <span className="mini" style={{ color: slides.length === 0 ? "#9cabc7" : "#ff8097" }}>· {p.errors.join(", ")}</span> : <span className="mini" style={{ color: "#7ee0a8" }}>· ok</span>}</div>
                <div className="mini">{CAP[p.pl]?.note}</div>
              </div>
            ))}
          </fieldset>

          <fieldset style={fs}><legend style={lg}>Live preview</legend>
            <div style={{ display: "flex", gap: 6, overflowX: "auto", padding: 4 }}>
              {slides.length === 0 ? <span className="mini">Slides appear here.</span> : slides.map((s) => (
                <div key={s.key} style={{ flex: "0 0 96px" }}>
                  <div style={{ width: 96, height: 96, borderRadius: 8, overflow: "hidden", background: "#0e1629", display: "grid", placeItems: "center" }}>
                    {s.previewUrl ? <img src={s.previewUrl} alt="" style={{ width: "100%", height: "100%", objectFit: "cover" }} /> : <span>{s.type === "video" ? "🎬" : "🖼️"}</span>}
                  </div>
                </div>
              ))}
            </div>
            {caption && <p style={{ marginTop: 8, whiteSpace: "pre-wrap" }}>{caption}</p>}
          </fieldset>

          <fieldset style={fs}><legend style={lg}>When</legend>
            <label style={{ fontWeight: 400 }}><input type="radio" checked={!schedule} onChange={() => setSchedule(false)} /> Publish now</label>{" "}
            <label style={{ fontWeight: 400 }}><input type="radio" checked={schedule} onChange={() => setSchedule(true)} /> Schedule</label>
            {schedule && <input type="datetime-local" value={when} onChange={(e) => setWhen(e.target.value)} style={{ ...inp, marginTop: 8 }} />}
          </fieldset>
        </div>
      </div>

      {showLib && (
        <div onClick={() => setShowLib(false)} style={{ position: "fixed", inset: 0, background: "#0b1020cc", display: "grid", placeItems: "center", zIndex: 10 }}>
          <div onClick={(e) => e.stopPropagation()} className="card" style={{ background: "#111c32", padding: 20, maxWidth: 640, maxHeight: "80vh", overflow: "auto", borderRadius: 14 }}>
            <h3 style={{ marginBottom: 10 }}>Add from library</h3>
            {library.length === 0 ? <p className="muted">No ready media. Upload or import first.</p> : (
              <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill,minmax(130px,1fr))", gap: 10 }}>
                {library.map((a) => (
                  <button key={a.id} onClick={() => addFromLibrary(a)} style={{ background: "#0e1629", border: "1px solid #26334e", borderRadius: 10, padding: 8, display: "grid", gap: 6, color: "#eef2ff" }}>
                    <div style={{ height: 80, borderRadius: 6, background: "#0b1020", display: "grid", placeItems: "center" }}>{a.thumbnail ? <img src={a.thumbnail} alt="" style={{ width: "100%", height: "100%", objectFit: "cover", borderRadius: 6 }} /> : (a.mimeType.startsWith("image") ? "🖼️" : "🎬")}</div>
                    <span className="mini" style={{ overflowWrap: "anywhere" }}>{a.fileName}</span>
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    </Shell>
  );
}

const inp: React.CSSProperties = { padding: "10px 12px", borderRadius: 9, border: "1px solid #2a3a4e", background: "#0e1629", color: "#eef2ff", width: "100%" };
const fs: React.CSSProperties = { border: "1px solid #26334e", borderRadius: 12, padding: 14, margin: 0 };
const lg: React.CSSProperties = { padding: "0 8px", fontWeight: 700 };
