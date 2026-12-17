"use client";

import { useEffect, useRef, useState } from "react";
import { api, auth, ApiError } from "../lib/api";

/** One media item being added to a post. The parent owns the list. */
export type MediaItem = {
  key: string;
  label: string;
  type: "image" | "video";
  status: "uploading" | "importing" | "ready" | "preview" | "failed";
  assetId?: string;
  progress?: number; // 0–100 while uploading
  previewUrl?: string;
  error?: string;
  sizeBytes?: number;
  durationSec?: number | null;
  format?: string | null;
  source?: string | null; // e.g. "Facebook Page", "Instagram account", "link", "this device"
};

type Accept = "video" | "image" | "both";
type Tab = "urls" | "upload" | "recent";

let n = 0;
const newKey = () => `m${Date.now()}_${n++}`;
const IMAGE_EXT = /\.(jpe?g|png|webp|gif)(\?|$)/i;

const PLATFORM_NAME: Record<string, string> = {
  facebook: "Facebook", instagram: "Instagram", youtube: "YouTube", tiktok: "TikTok", threads: "Threads", capcut: "CapCut",
};

function fmtSize(b?: number) {
  if (!b) return "";
  return b >= 1e9 ? `${(b / 1e9).toFixed(2)} GB` : b >= 1e6 ? `${(b / 1e6).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1e3))} KB`;
}
function fmtDuration(s?: number | null) {
  if (!s) return "";
  const m = Math.floor(s / 60), r = Math.round(s % 60);
  return m ? `${m}:${String(r).padStart(2, "0")}` : `${s < 10 ? s.toFixed(1) : Math.round(s)} s`;
}
/** "MP4 · 0:42 · 18.3 MB · from Facebook Page" */
export function mediaDetails(it: MediaItem): string {
  return [it.format?.toUpperCase(), fmtDuration(it.durationSec), fmtSize(it.sizeBytes), it.source ? `from ${it.source}` : ""]
    .filter(Boolean)
    .join(" · ");
}

/** Duration of a local video file, read by the browser (no upload needed). */
function localVideoDuration(file: File): Promise<number | null> {
  return new Promise((resolve) => {
    const v = document.createElement("video");
    v.preload = "metadata";
    v.onloadedmetadata = () => resolve(Number.isFinite(v.duration) ? Math.round(v.duration * 10) / 10 : null);
    v.onerror = () => resolve(null);
    v.src = URL.createObjectURL(file);
  });
}

export function mediaBusy(items: MediaItem[]): boolean {
  return items.some((i) => i.status === "uploading" || i.status === "importing");
}
export function readyIds(items: MediaItem[]): string[] {
  return items.filter((i) => i.status === "ready" && i.assetId).map((i) => i.assetId!);
}

/**
 * "Add media" panel: paste links (several at once), upload from this device
 * (uploads start immediately, with progress), or reuse recent files.
 */
export function AddMedia(props: {
  items: MediaItem[];
  setItems: React.Dispatch<React.SetStateAction<MediaItem[]>>;
  accept?: Accept;
  max?: number;
  showList?: boolean;
}) {
  const { items, setItems, accept = "both", max = 10, showList = true } = props;
  const [tab, setTab] = useState<Tab>("upload");
  const [urls, setUrls] = useState("");
  const [recent, setRecent] = useState<Awaited<ReturnType<typeof api.listMedia>> | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const ws = auth.workspace!;
  const room = Math.max(0, max - items.length);
  const noun = accept === "video" ? "videos" : accept === "image" ? "photos" : "photos or videos";
  const title = accept === "video" ? "Add videos" : accept === "image" ? "Add photos" : "Add media";
  const acceptAttr = accept === "video" ? "video/*" : accept === "image" ? "image/*" : "image/*,video/*";

  const update = (key: string, patch: Partial<MediaItem>) =>
    setItems((xs) => xs.map((x) => (x.key === key ? { ...x, ...patch } : x)));

  useEffect(() => {
    if (tab !== "recent") return;
    api.listMedia(ws).then((all) => setRecent(all.filter((a) => a.status === "READY" && fits(a.mimeType)))).catch(() => setRecent([]));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab]);

  function fits(mime: string) {
    return accept === "both" || mime.startsWith(accept === "video" ? "video" : "image");
  }

  /* ---------- upload from device ---------- */
  function addFiles(list: File[]) {
    setNote(null);
    const ok = list.filter((f) => fits(f.type || "video/"));
    if (ok.length < list.length) setNote(`Skipped ${list.length - ok.length} file(s) that aren't ${noun}.`);
    if (ok.length > room) setNote(`Only ${max} allowed here — added the first ${room}.`);
    for (const f of ok.slice(0, room)) void uploadOne(f);
  }

  const uploadOne = (f: File) => startUpload(f, ws, setItems);

  /* ---------- import from links ---------- */
  async function importUrls() {
    setNote(null);
    const lines = [...new Set(urls.split(/\r?\n/).map((l) => l.trim()).filter(Boolean))];
    if (!lines.length) return;
    const bad = lines.filter((l) => !/^https?:\/\//i.test(l));
    if (bad.length) return setNote(`These aren't links: ${bad.slice(0, 3).join(", ")}${bad.length > 3 ? "…" : ""}`);
    if (lines.length > room) setNote(`Only ${max} allowed here — importing the first ${room}.`);
    setUrls("");
    for (const url of lines.slice(0, room)) void importOne(url);
  }

  async function importOne(url: string) {
    const key = newKey();
    const type = IMAGE_EXT.test(url) ? "image" : "video";
    setItems((xs) => [...xs, { key, label: url, type, status: "importing" }]);
    try {
      const r = await api.createImport(ws, url);
      update(key, { assetId: r.mediaAssetId, label: r.label || url });
      for (let i = 0; i < 200; i++) {
        await new Promise((res) => setTimeout(res, 3000));
        const st = await api.getImport(ws, r.mediaAssetId);
        const via = st.platform ? `${PLATFORM_NAME[st.platform] ?? st.platform}${st.authorizedVia ? (st.platform === "facebook" ? " Page" : " account") : ""}` : "link";
        if (st.status === "READY") {
          const isImage = st.mimeType.startsWith("image/");
          return update(key, {
            status: "ready",
            label: st.title || st.fileName || url,
            type: isImage ? "image" : "video",
            previewUrl: st.thumbnail ?? (isImage ? st.url ?? undefined : undefined),
            sizeBytes: st.sizeBytes, durationSec: st.durationSec, format: st.format, source: via,
          });
        }
        if (st.status === "UNSUPPORTED_SOURCE" || st.status === "PREVIEW_ONLY") {
          return update(key, {
            status: "preview",
            label: st.title || url,
            previewUrl: st.thumbnail ?? undefined,
            source: st.platform ? PLATFORM_NAME[st.platform] ?? st.platform : null,
            error: st.error ?? "This site doesn't allow downloading. Upload the original file instead.",
          });
        }
        if (st.status === "FAILED") return update(key, { status: "failed", error: st.error ?? "Import failed" });
      }
      update(key, { status: "failed", error: "Still importing after 10 minutes — try again or upload the file." });
    } catch (e) {
      update(key, { status: "failed", error: e instanceof ApiError ? e.message : "Import failed" });
    }
  }

  /* ---------- recent ---------- */
  function toggleRecent(a: { id: string; fileName: string; mimeType: string; thumbnail: string | null; url: string | null }) {
    const existing = items.find((x) => x.assetId === a.id);
    if (existing) return setItems((xs) => xs.filter((x) => x.key !== existing.key));
    if (room === 0) return setNote(`Only ${max} allowed here.`);
    const type = a.mimeType.startsWith("image") ? "image" : "video";
    setItems((xs) => [...xs, { key: newKey(), label: a.fileName, type, status: "ready", assetId: a.id, previewUrl: a.thumbnail ?? (type === "image" ? a.url ?? undefined : undefined) }]);
  }

  const move = (from: number, to: number) =>
    setItems((xs) => {
      if (to < 0 || to >= xs.length) return xs;
      const c = [...xs];
      const [it] = c.splice(from, 1);
      c.splice(to, 0, it!);
      return c;
    });

  return (
    <section style={panel}>
      <header style={head}>
        <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
          <span aria-hidden style={iconBox}>{accept === "image" ? "🖼" : "🎬"}</span>
          <strong style={{ letterSpacing: ".06em", textTransform: "uppercase", fontSize: 15 }}>{title}</strong>
        </div>
        <div role="tablist" aria-label="How to add media" style={seg}>
          {([["urls", "🔗 URLs"], ["upload", "⤴ Upload"], ["recent", "🕘 Recent"]] as [Tab, string][]).map(([t, label]) => (
            <button key={t} role="tab" type="button" aria-selected={tab === t} onClick={() => setTab(t)} style={segBtn(tab === t)}>{label}</button>
          ))}
        </div>
      </header>

      <div style={{ padding: 18 }}>
        {tab === "urls" && (
          <>
            <label style={{ display: "grid", gap: 8, fontWeight: 600 }}>
              Paste links (one per line)
              <textarea
                rows={4}
                wrap="off"
                value={urls}
                onChange={(e) => setUrls(e.target.value)}
                placeholder={"https://example.com/video1.mp4\nhttps://drive.google.com/file/d/…\nhttps://www.dropbox.com/s/…"}
                style={{ ...field, fontFamily: "ui-monospace, monospace", fontSize: 13.5, resize: "vertical" }}
              />
            </label>
            <p className="mini" style={{ margin: "8px 0 14px" }}>
              Imported as real files: direct MP4, MOV, WebM and image links, Google Drive and Dropbox share links, and videos from a
              Facebook Page or Instagram account connected to this workspace. YouTube, TikTok, Threads and CapCut don't offer
              their video files through an API — those links show a preview and ask you to upload the original file.
            </p>
            <button type="button" onClick={importUrls} disabled={!urls.trim() || room === 0} style={{ width: "auto" }}>＋ Import links</button>
          </>
        )}

        {tab === "upload" && (
          <div
            onDragOver={(e) => { e.preventDefault(); setDragging(true); }}
            onDragLeave={() => setDragging(false)}
            onDrop={(e) => { e.preventDefault(); setDragging(false); addFiles([...e.dataTransfer.files]); }}
            style={{ ...drop, borderColor: dragging ? "#8da2ff" : "#2a3a5e", background: dragging ? "#16224033" : "transparent" }}
          >
            <p style={{ margin: "0 0 12px", fontWeight: 600 }}>Drag {noun} here</p>
            <button type="button" onClick={() => fileInput.current?.click()} disabled={room === 0} style={{ width: "auto" }}>Choose from this device</button>
            <input ref={fileInput} type="file" multiple={max > 1} accept={acceptAttr} hidden onChange={(e) => { addFiles([...(e.target.files ?? [])]); e.currentTarget.value = ""; }} />
            <p className="mini" style={{ margin: "12px 0 0" }}>{max > 1 ? `Up to ${max}. ` : "One file. "}Uploading starts right away.</p>
          </div>
        )}

        {tab === "recent" && (
          recent === null ? <p className="muted">Loading your files…</p>
          : recent.length === 0 ? <p className="muted">No {noun} in your library yet. Upload or import some first.</p>
          : (
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill,minmax(120px,1fr))", gap: 10 }}>
              {recent.map((a) => {
                const on = items.some((x) => x.assetId === a.id);
                const thumb = a.thumbnail ?? (a.mimeType.startsWith("image") ? a.url : null);
                return (
                  <button key={a.id} type="button" aria-pressed={on} onClick={() => toggleRecent(a)} style={{ ...tile, outline: on ? "2px solid #8da2ff" : "none" }}>
                    <div style={tileImg}>
                      {thumb ? <img src={thumb} alt="" style={cover} />
                        : a.mimeType.startsWith("video") && a.url ? <video src={a.url} muted preload="metadata" style={cover} />
                        : <span>{a.mimeType.startsWith("image") ? "🖼" : "🎬"}</span>}
                    </div>
                    <span className="mini" style={{ overflowWrap: "anywhere", textAlign: "left" }}>{on ? "✓ " : ""}{a.fileName}</span>
                  </button>
                );
              })}
            </div>
          )
        )}

        {note && <p className="mini" style={{ color: "#ffcf6b", marginBottom: 0 }}>{note}</p>}

        {showList && items.length > 0 && (
          <div style={{ display: "grid", gap: 8, marginTop: 18 }}>
            {items.map((it, i) => (
              <MediaRow key={it.key} item={it} index={i} count={items.length}
                onUp={() => move(i, i - 1)} onDown={() => move(i, i + 1)}
                onRemove={() => setItems((xs) => xs.filter((x) => x.key !== it.key))}
                onUploadOriginal={(f) => void startUpload(f, ws, setItems, it.key)} />
            ))}
          </div>
        )}
      </div>
    </section>
  );
}

/**
 * Upload a local file into the list: appends a new item, or replaces the item
 * `replaceKey` in place (used for "upload the original" on an unsupported link).
 */
export async function startUpload(
  f: File,
  ws: string,
  setItems: React.Dispatch<React.SetStateAction<MediaItem[]>>,
  replaceKey?: string,
): Promise<void> {
  const key = replaceKey ?? newKey();
  const update = (patch: Partial<MediaItem>) => setItems((xs) => xs.map((x) => (x.key === key ? { ...x, ...patch } : x)));
  const type = f.type.startsWith("image") ? "image" : "video";
  const ext = (f.name.split(".").pop() ?? "").toLowerCase();
  const item: MediaItem = { key, label: f.name, type, status: "uploading", progress: 0, previewUrl: URL.createObjectURL(f), sizeBytes: f.size, format: ext, source: "this device" };
  setItems((xs) => (replaceKey ? xs.map((x) => (x.key === key ? item : x)) : [...xs, item]));
  if (type === "video") void localVideoDuration(f).then((d) => update({ durationSec: d }));
  try {
    const up = await api.createUpload(ws, { fileName: f.name, mimeType: f.type || "application/octet-stream", sizeBytes: f.size });
    await putWithProgress(up.uploadUrl, f, (p) => update({ progress: p }));
    await api.finalizeUpload(ws, up.mediaAssetId);
    update({ status: "ready", assetId: up.mediaAssetId, progress: 100 });
  } catch (e) {
    update({ status: "failed", error: e instanceof ApiError ? e.message : (e as Error).message || "Upload failed" });
  }
}

/** One added item: thumbnail, name, status/progress, reorder and remove. */
export function MediaRow(props: { item: MediaItem; index: number; count: number; onUp: () => void; onDown: () => void; onRemove: () => void; onUploadOriginal?: (f: File) => void; dragProps?: React.HTMLAttributes<HTMLDivElement> }) {
  const { item: it, index: i, count } = props;
  return (
    <div {...props.dragProps} style={{ display: "flex", gap: 12, alignItems: "center", padding: 8, border: "1px solid #22304d", borderRadius: 12, background: "#0e1629" }}>
      <div style={{ width: 64, height: 64, borderRadius: 8, overflow: "hidden", background: "#0b1020", flex: "none", display: "grid", placeItems: "center" }}>
        {it.previewUrl ? (it.type === "video" && it.previewUrl.startsWith("blob:") ? <video src={it.previewUrl} muted style={cover} /> : <img src={it.previewUrl} alt="" style={cover} />) : <span>{it.type === "video" ? "🎬" : "🖼"}</span>}
      </div>
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ fontWeight: 600, overflowWrap: "anywhere" }}>{count > 1 ? `${i + 1}. ` : ""}{it.label}</div>
        <div className="mini">
          {it.status === "uploading" && <>Uploading {it.progress ?? 0}%<Bar value={it.progress ?? 0} /></>}
          {it.status === "importing" && "Importing…"}
          {it.status === "ready" && <><span style={{ color: "#7ee0a8" }}>Ready</span>{mediaDetails(it) ? ` · ${mediaDetails(it)}` : ""}</>}
          {it.status === "preview" && <span style={{ color: "#ffcf6b" }}>Can't import{it.source ? ` from ${it.source}` : ""} — {it.error}</span>}
          {it.status === "failed" && <span style={{ color: "#ff8097" }}>{it.error ?? "Failed"}</span>}
        </div>
      </div>
      <div style={{ display: "flex", gap: 4, alignItems: "center", flexWrap: "wrap", justifyContent: "flex-end" }}>
        {(it.status === "preview" || it.status === "failed") && props.onUploadOriginal && (
          <label className="mini-btn" style={{ whiteSpace: "nowrap" }}>
            Upload original file
            <input type="file" accept={it.type === "image" ? "image/*" : "video/*"} hidden onChange={(e) => { const f = e.target.files?.[0]; if (f) props.onUploadOriginal!(f); e.currentTarget.value = ""; }} />
          </label>
        )}
        {count > 1 && <button type="button" className="mini-btn" aria-label="Move up" onClick={props.onUp} disabled={i === 0}>↑</button>}
        {count > 1 && <button type="button" className="mini-btn" aria-label="Move down" onClick={props.onDown} disabled={i === count - 1}>↓</button>}
        <button type="button" className="mini-btn" aria-label="Remove" onClick={props.onRemove}>✕</button>
      </div>
    </div>
  );
}

function Bar({ value }: { value: number }) {
  return (
    <div style={{ height: 4, background: "#22304d", borderRadius: 4, marginTop: 4, overflow: "hidden" }}>
      <div style={{ width: `${value}%`, height: "100%", background: "#6575f5", transition: "width .2s" }} />
    </div>
  );
}

/** PUT a file to a presigned URL, reporting upload progress (fetch can't). */
function putWithProgress(url: string, file: File, onProgress: (pct: number) => void): Promise<void> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("PUT", url);
    xhr.setRequestHeader("Content-Type", file.type || "application/octet-stream");
    xhr.upload.onprogress = (e) => { if (e.lengthComputable) onProgress(Math.round((e.loaded / e.total) * 100)); };
    xhr.onload = () => (xhr.status >= 200 && xhr.status < 300 ? resolve() : reject(new Error(`Upload failed (${xhr.status})`)));
    xhr.onerror = () => reject(new Error("Upload failed — check your connection"));
    xhr.send(file);
  });
}

const panel: React.CSSProperties = { border: "1px solid #26334e", borderRadius: 18, background: "linear-gradient(180deg,#131d33,#0f182b)", overflow: "hidden" };
const head: React.CSSProperties = { display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, flexWrap: "wrap", padding: "14px 18px", borderBottom: "1px solid #22304d" };
const iconBox: React.CSSProperties = { width: 40, height: 40, borderRadius: 10, background: "#1a2647", display: "grid", placeItems: "center" };
const seg: React.CSSProperties = { display: "flex", gap: 4, padding: 4, background: "#0e1629", border: "1px solid #22304d", borderRadius: 12 };
const segBtn = (on: boolean): React.CSSProperties => ({ width: "auto", minHeight: 0, padding: "8px 14px", borderRadius: 9, background: on ? "#22304d" : "transparent", color: on ? "#eef2ff" : "#9cabc7", border: on ? "1px solid #3a4a6e" : "1px solid transparent", fontWeight: 600 });
const field: React.CSSProperties = { padding: "11px 12px", borderRadius: 10, border: "1px solid #2a3a5e", background: "#0e1629", color: "#eef2ff", width: "100%" };
const drop: React.CSSProperties = { border: "2px dashed", borderRadius: 14, padding: "28px 16px", textAlign: "center" };
const tile: React.CSSProperties = { background: "#0e1629", border: "1px solid #26334e", borderRadius: 10, padding: 8, display: "grid", gap: 6, color: "#eef2ff", width: "100%", minHeight: 0 };
const tileImg: React.CSSProperties = { height: 80, borderRadius: 6, background: "#0b1020", display: "grid", placeItems: "center", overflow: "hidden" };
const cover: React.CSSProperties = { width: "100%", height: "100%", objectFit: "cover" };
