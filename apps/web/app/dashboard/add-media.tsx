"use client";

import { useEffect, useRef, useState } from "react";
import { api, auth, ApiError, type ImportPreview, type ImportView, type PreviewFormat } from "../lib/api";

/**
 * Where a media item is in its life:
 * uploading (from this device) · detecting → preview_ready → importing → processing → ready (from a link),
 * or original_required / permission_required / failed.
 */
export type MediaStatus =
  | "uploading" // from this device
  | "detecting" | "preview_ready" | "checking_access" | "downloading" | "processing" | "uploading_storage" | "ready"
  | "permission_required" | "connected_account_required" | "public_content_access_required"
  | "original_required" | "unavailable" | "canceled" | "failed";

/** One media item being added to a post. The parent owns the list. */
export type MediaItem = {
  key: string;
  label: string;
  type: "image" | "video";
  status: MediaStatus;
  assetId?: string;
  progress?: number; // 0–100 while uploading or importing, when known
  previewUrl?: string;
  error?: string;
  sizeBytes?: number;
  durationSec?: number | null;
  format?: string | null;
  source?: string | null; // e.g. "Facebook Page", "YouTube", "Google Drive", "this device"
  platform?: string | null; // youtube, tiktok, facebook, instagram, threads, capcut, google_drive, dropbox, direct…
  sourceUrl?: string;
  canRetry?: boolean;
  note?: string;
  author?: string | null; // channel / Page / account name
  width?: number | null;
  height?: number | null;
  definition?: string | null; // "hd" / "sd" when only that is known (YouTube Data API)
  access?: string; // how the original file can be obtained (from the preview)
  formats?: PreviewFormat[]; // retrievable formats, when the platform lists them
  formatId?: string; // chosen format
  canCancel?: boolean;
  needsRights?: boolean; // YouTube/Facebook: the user must confirm they may reuse the video
  speedBps?: number | null; // live download speed and time left (extractor and plain downloads)
  etaSec?: number | null;
  part?: number | null; // 2 = the separate audio stream
};

type Accept = "video" | "image" | "both";
export type Tab = "urls" | "upload" | "recent";

let n = 0;
const newKey = () => `m${Date.now()}_${n++}`;
const IMAGE_EXT = /\.(jpe?g|png|webp|gif)(\?|$)/i;

const PLATFORM_NAME: Record<string, string> = {
  facebook: "Facebook", instagram: "Instagram", youtube: "YouTube", tiktok: "TikTok", threads: "Threads", capcut: "CapCut",
  x: "X", reddit: "Reddit", pinterest: "Pinterest",
  google_drive: "Google Drive", dropbox: "Dropbox", onedrive: "OneDrive", s3: "S3", cloudinary: "Cloudinary", direct: "Direct link", generic: "Link",
};
const STATUS_LABEL: Record<MediaStatus, string> = {
  uploading: "Uploading", detecting: "Fetching metadata", preview_ready: "Preview ready", checking_access: "Checking access",
  downloading: "Downloading", processing: "Processing", uploading_storage: "Uploading to storage", ready: "Completed",
  permission_required: "Permission required", connected_account_required: "Connected account required",
  public_content_access_required: "Public content access required", original_required: "Original file unavailable",
  unavailable: "Unavailable", canceled: "Canceled", failed: "Failed",
};
const WARN = "var(--warn)", BUSY = "var(--accent-ink)", MUTED = "var(--muted)";
const STATUS_COLOR: Record<MediaStatus, string> = {
  uploading: MUTED, detecting: MUTED, preview_ready: BUSY, checking_access: BUSY, downloading: BUSY, processing: BUSY, uploading_storage: BUSY,
  ready: "var(--success)", permission_required: WARN, connected_account_required: WARN, public_content_access_required: WARN, original_required: WARN,
  unavailable: MUTED, canceled: MUTED, failed: "var(--danger)",
};
/** "Preview ready" as the user should read it: whether the file can actually be fetched, and whether a format must be picked. */
function statusLabel(it: MediaItem): string {
  if (it.status !== "preview_ready") return STATUS_LABEL[it.status];
  if ((it.formats?.length ?? 0) > 1) return "Waiting for format selection";
  return it.access === "download" || it.access === "platform_api" ? "Original file available" : "Preview ready";
}
/** Waiting on the server (polled). preview_ready waits for the user's "Import". */
const PENDING: MediaStatus[] = ["detecting", "checking_access", "downloading", "processing", "uploading_storage"];
/** States where a person must act (upload the original, connect an account, get access). */
const NEEDS_FILE: MediaStatus[] = ["original_required", "permission_required", "connected_account_required", "public_content_access_required", "unavailable", "failed", "canceled"];

function fmtSize(b?: number) {
  if (!b) return "";
  return b >= 1e9 ? `${(b / 1e9).toFixed(2)} GB` : b >= 1e6 ? `${(b / 1e6).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1e3))} KB`;
}
function fmtDuration(s?: number | null) {
  if (!s) return "";
  const m = Math.floor(s / 60), r = Math.round(s % 60);
  return m ? `${m}:${String(r).padStart(2, "0")}` : `${s < 10 ? s.toFixed(1) : Math.round(s)} s`;
}
/** "MP4 · 1920×1080 · 0:42 · 18.3 MB · from Facebook Page" */
export function mediaDetails(it: MediaItem): string {
  const res = it.width && it.height ? `${it.width}×${it.height}` : it.definition ? it.definition.toUpperCase() : "";
  return [it.format?.toUpperCase(), res, fmtDuration(it.durationSec), fmtSize(it.sizeBytes), it.source ? `from ${it.source}` : ""]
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
  return items.some((i) => i.status === "uploading" || PENDING.includes(i.status));
}

/** Counts per status, for the import summary. */
export function importSummary(items: MediaItem[]): string {
  const n = (st: MediaStatus[]) => items.filter((i) => st.includes(i.status)).length;
  return [
    [n(["ready"]), "completed"], [n(["detecting", "checking_access", "downloading", "processing", "uploading_storage", "uploading"]), "in progress"],
    [n(["preview_ready"]), "ready to import"], [n(["original_required"]), "need the original file"],
    [n(["permission_required", "connected_account_required", "public_content_access_required"]), "need access"],
    [n(["unavailable"]), "unavailable"], [n(["canceled"]), "canceled"], [n(["failed"]), "failed"],
  ].filter(([c]) => (c as number) > 0).map(([c, w]) => `${c} ${w}`).join(" · ");
}
export function readyIds(items: MediaItem[]): string[] {
  return items.filter((i) => i.status === "ready" && i.assetId).map((i) => i.assetId!);
}

/** Failed or canceled imports Retry can restart. */
const retryableFailed = (i: MediaItem) =>
  (i.status === "failed" || i.status === "canceled") && !!(i.canRetry || (!i.assetId && i.sourceUrl && i.canRetry !== false));

/** "1080p (Full HD) · MP4 · ~45 MB" */
function formatOption(f: PreviewFormat): string {
  const size = f.sizeBytes ?? f.estimatedSizeBytes;
  return [f.label, f.label.toUpperCase().includes(f.ext.toUpperCase()) ? "" : f.ext.toUpperCase(), f.fps ? `${Math.round(f.fps)} fps` : "", !f.hasAudio && f.hasVideo ? "no audio" : "", size ? `${f.sizeBytes ? "" : "~"}${fmtSize(size)}` : ""].filter(Boolean).join(" · ");
}

/** Merge the server's view of an import into the item. */
function applyImportView(x: MediaItem, v: ImportView): MediaItem {
  const name = v.platform ? PLATFORM_NAME[v.platform] ?? v.platform : x.source ?? null;
  const via = v.authorizedVia ? `${name}${v.platform === "facebook" ? " Page" : " account"}` : name;
  const common = {
    label: v.title || x.label, previewUrl: v.thumbnail ?? x.previewUrl, durationSec: v.durationSec ?? x.durationSec,
    author: v.author ?? x.author, width: v.width ?? x.width, height: v.height ?? x.height, definition: v.definition ?? x.definition,
  };
  switch (v.importStatus) {
    case "completed": {
      const isImage = v.mimeType.startsWith("image/");
      return {
        ...x, ...common, status: "ready", type: isImage ? "image" : "video", label: v.title || v.fileName || x.label,
        previewUrl: v.thumbnail ?? (isImage ? v.url ?? undefined : x.previewUrl), progress: 100,
        sizeBytes: v.sizeBytes, format: v.format, source: via, error: undefined, canRetry: false, canCancel: false,
        note: v.duplicateOf ? `Same file as “${v.duplicateOf.fileName}” already in your library` : v.formatLabel ? `${v.formatLabel}${v.audioMerged ? " · audio merged" : ""}` : x.note,
      };
    }
    case "checking_access":
    case "downloading":
    case "processing":
    case "uploading": {
      // Percent only when the server knows the total size; otherwise an indeterminate bar (never a made-up number).
      const status: MediaStatus = v.importStatus === "uploading" ? "uploading_storage" : v.importStatus;
      return {
        ...x, ...common, status, canCancel: v.canCancel, error: undefined,
        progress: v.importStatus === "downloading" ? v.progress?.percent ?? undefined : undefined,
        sizeBytes: v.progress?.total ?? x.sizeBytes,
        speedBps: v.importStatus === "downloading" ? v.progress?.speedBps ?? null : null,
        etaSec: v.importStatus === "downloading" ? v.progress?.etaSec ?? null : null,
        part: v.progress?.part ?? null,
      };
    }
    case "permission_required":
    case "connected_account_required":
    case "public_content_access_required":
    case "original_required":
    case "unavailable":
    case "canceled":
      return { ...x, ...common, status: v.importStatus, error: v.error ?? undefined, canRetry: v.canRetry, canCancel: false, source: name };
    default:
      return { ...x, ...common, status: "failed", error: v.error ?? "Import failed", canRetry: v.canRetry, canCancel: false };
  }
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
  initialTab?: Tab;
  /** Show "Clear completed" (the import page; not the composer, where completed items are the post's media). */
  allowClearCompleted?: boolean;
}) {
  const { items, setItems, accept = "both", max = 10, showList = true } = props;
  const [tab, setTab] = useState<Tab>(props.initialTab ?? "upload");
  const [urls, setUrls] = useState("");
  const [recent, setRecent] = useState<Awaited<ReturnType<typeof api.listMedia>> | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [rightsOk, setRightsOk] = useState(false);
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

  /* ---------- import from links: detect → preview → import → process ---------- */
  function importUrls() {
    setNote(null);
    const pieces = [...new Set(urls.split(/[\s,;]+/).map((l) => l.trim()).filter(Boolean))];
    if (!pieces.length) return;
    const links = pieces.filter((l) => /^https?:\/\//i.test(l));
    const bad = pieces.filter((l) => !/^https?:\/\//i.test(l));
    const notes: string[] = [];
    if (bad.length) notes.push(`Skipped text that isn't a link: ${bad.slice(0, 3).join(", ")}${bad.length > 3 ? "…" : ""}`);
    if (links.length > room) notes.push(`Only ${max} allowed here — importing the first ${room}.`);
    if (notes.length) setNote(notes.join(" "));
    setUrls("");
    const entries = links.slice(0, Math.min(room, 20)).map((url) => ({ key: newKey(), url }));
    if (!entries.length) return;
    setItems((xs) => [...xs, ...entries.map((e): MediaItem => ({ key: e.key, label: e.url, sourceUrl: e.url, type: IMAGE_EXT.test(e.url) ? "image" : "video", status: "detecting" }))]);
    void runLinks(entries);
  }

  async function runLinks(entries: { key: string; url: string }[]) {
    let preview: ImportPreview[];
    try {
      preview = (await api.previewImports(ws, entries.map((e) => e.url))).items;
    } catch (e) {
      for (const en of entries) update(en.key, { status: "failed", error: e instanceof ApiError ? e.message : "Couldn't check these links", canRetry: true });
      return;
    }
    const byInput = new Map(preview.map((p) => [p.input, p]));
    for (const en of entries) {
      const p = byInput.get(en.url.trim());
      if (!p) { update(en.key, { status: "failed", error: "Not checked", canRetry: true }); continue; }
      if (!p.valid) { update(en.key, { status: "failed", error: p.error, canRetry: false }); continue; }
      const platform = p.platform ?? p.cloud ?? p.kind;
      if (p.mediaType === "image" && accept === "video") { update(en.key, { status: "failed", error: "This is an image link; a video is needed here.", canRetry: false }); continue; }
      if (p.mediaType === "video" && accept === "image") { update(en.key, { status: "failed", error: "This is a video link; a photo is needed here.", canRetry: false }); continue; }
      const base: Partial<MediaItem> = {
        label: p.title || p.label, previewUrl: p.thumbnail ?? undefined, platform, sourceUrl: p.normalizedUrl,
        source: p.sourceLabel ?? PLATFORM_NAME[platform] ?? p.label, type: p.mediaType === "image" ? "image" : "video",
        author: p.author, durationSec: p.durationSec, definition: p.definition, access: p.access,
        formats: p.formats?.length ? p.formats : undefined, formatId: p.defaultFormatId ?? undefined,
        needsRights: p.requiresRightsConfirmation,
        ...(p.resolvedFrom ? { note: "Short link resolved to the full post" } : {}),
      };
      if (p.existing) {
        update(en.key, { ...base, status: "processing", assetId: p.existing.mediaAssetId, note: "Already imported — reusing it" });
      } else if (p.access === "unavailable") {
        update(en.key, { ...base, status: "unavailable", error: p.reason ?? "This video isn't available." });
      } else if (p.access === "original_file" || p.access === "none") {
        // No file API on this platform: show the preview and ask for the original — nothing is downloaded.
        update(en.key, { ...base, status: "original_required", error: p.reason ?? "This platform doesn't provide the file. Upload the original." });
      } else {
        update(en.key, { ...base, status: "preview_ready", note: p.reason ?? base.note });
      }
    }
  }

  /** Start importing previewed links (one batch request). */
  async function startImports(list: MediaItem[]) {
    const todo = list.filter((i) => i.status === "preview_ready" && i.sourceUrl);
    if (!todo.length) return;
    if (todo.some((t) => t.needsRights) && !rightsOk) {
      setNote("To import YouTube or Facebook videos, first confirm you own them or have the owner's permission (checkbox above the list).");
      return;
    }
    for (const t of todo) update(t.key, { status: "checking_access", note: undefined });
    try {
      const formats = Object.fromEntries(todo.filter((t) => t.formatId).map((t) => [t.sourceUrl!, t.formatId!]));
      const r = await api.createImports(ws, [...new Set(todo.map((t) => t.sourceUrl!))], formats, rightsOk);
      const res = new Map(r.items.map((i) => [i.input, i]));
      for (const t of todo) {
        const it = res.get(t.sourceUrl!);
        if (it && it.ok) update(t.key, { status: "checking_access", assetId: it.mediaAssetId, ...(it.duplicate ? { note: "Already imported — reusing it" } : {}) });
        else update(t.key, { status: "failed", error: it && !it.ok ? it.error : "Import didn't start", canRetry: true });
      }
    } catch (e) {
      for (const t of todo) update(t.key, { status: "failed", error: e instanceof ApiError ? e.message : "Import didn't start", canRetry: true });
    }
  }

  async function cancel(it: MediaItem) {
    if (!it.assetId) return;
    try {
      const v = await api.cancelImport(ws, it.assetId);
      setItems((xs) => xs.map((x) => (x.key === it.key ? applyImportView(x, v) : x)));
    } catch (e) {
      update(it.key, { note: e instanceof ApiError ? e.message : "Couldn't cancel" });
    }
  }

  async function retry(it: MediaItem) {
    if (!it.assetId) {
      if (!it.sourceUrl) return;
      update(it.key, { status: "detecting", error: undefined });
      return void runLinks([{ key: it.key, url: it.sourceUrl }]);
    }
    update(it.key, { status: "checking_access", error: undefined, progress: undefined });
    try {
      const v = await api.retryImport(ws, it.assetId);
      setItems((xs) => xs.map((x) => (x.key === it.key ? applyImportView(x, v) : x)));
    } catch (e) {
      update(it.key, { status: "failed", error: e instanceof ApiError ? e.message : "Retry failed", canRetry: false });
    }
  }

  // One poll for every link still in progress (every 2.5 s).
  const pendingIds = items.filter((i) => i.assetId && PENDING.includes(i.status)).map((i) => i.assetId!).sort().join(",");
  useEffect(() => {
    if (!pendingIds) return;
    let stopped = false;
    const tick = async () => {
      try {
        const r = await api.getImports(ws, pendingIds.split(","));
        if (stopped) return;
        const views = new Map(r.items.map((v) => [v.id, v]));
        setItems((xs) => xs.map((x) => (x.assetId && PENDING.includes(x.status) && views.has(x.assetId) ? applyImportView(x, views.get(x.assetId)!) : x)));
      } catch {
        /* keep polling; a transient error shouldn't fail the imports */
      }
    };
    void tick();
    const t = setInterval(() => void tick(), 2500);
    return () => { stopped = true; clearInterval(t); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingIds]);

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
          <strong style={{ fontSize: 16 }}>{title}</strong>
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
              Paste links (one per line, or separated by spaces)
              <textarea
                rows={4}
                wrap="off"
                value={urls}
                onChange={(e) => setUrls(e.target.value)}
                placeholder={"https://example.com/video1.mp4\nhttps://drive.google.com/file/d/…\nhttps://www.dropbox.com/s/…\nhttps://www.facebook.com/yourpage/videos/…"}
                onKeyDown={(e) => { if ((e.metaKey || e.ctrlKey) && e.key === "Enter") importUrls(); }}
                style={{ ...field, fontFamily: "ui-monospace, monospace", fontSize: 13.5, resize: "vertical" }}
              />
            </label>
            <p className="mini" style={{ margin: "8px 0 14px" }}>
              Imported as real files: direct MP4, MOV, WebM and image links; Google Drive and Dropbox links shared as “anyone with the link”;
              public YouTube and Facebook videos (best quality, or MP4 up to 1080p) — only videos you own or may reuse; Instagram from a connected
              account; X and Reddit through their official APIs (when an admin has added the API keys). TikTok, Threads, Pinterest and CapCut
              links show a preview and ask you to upload the original file. Private or members-only videos can't be imported. Up to 20 links at once;
              each is checked and previewed first, then imported when you choose Import. Only import media you have the right to use — being public
              doesn't grant permission to republish.
            </p>
            <button type="button" onClick={importUrls} disabled={!urls.trim() || room === 0} style={{ width: "auto" }}>＋ Check links</button>
          </>
        )}

        {tab === "upload" && (
          <div
            onDragOver={(e) => { e.preventDefault(); setDragging(true); }}
            onDragLeave={() => setDragging(false)}
            onDrop={(e) => { e.preventDefault(); setDragging(false); addFiles([...e.dataTransfer.files]); }}
            style={{ ...drop, borderColor: dragging ? "var(--accent-ink)" : "var(--border-strong)", background: dragging ? "var(--accent-soft)" : "transparent" }}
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
                  <button key={a.id} type="button" aria-pressed={on} onClick={() => toggleRecent(a)} style={{ ...tile, outline: on ? "2px solid var(--accent-ink)" : "none" }}>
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

        {note && <p className="mini" style={{ color: "var(--warn)", marginBottom: 0 }}>{note}</p>}

        {items.some((i) => i.sourceUrl) && (
          <div className="import-bar" data-status="import-summary">
            <span className="mini">{importSummary(items)}</span>
            {items.some((i) => i.status === "preview_ready" && i.needsRights) && (
              <label className="mini" style={{ display: "flex", gap: 8, alignItems: "flex-start", flexBasis: "100%", order: 3, color: "var(--ink-2)" }}>
                <input type="checkbox" checked={rightsOk} onChange={(e) => { setRightsOk(e.target.checked); setNote(null); }} style={{ width: "auto", marginTop: 2 }} />
                <span>I own the YouTube / Facebook videos in this list, or have the owner&apos;s permission to download and reuse them.</span>
              </label>
            )}
            <span style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
              {items.some((i) => i.status === "preview_ready") && (
                <button type="button" className="mini-btn" onClick={() => void startImports(items)}>
                  Import all ({items.filter((i) => i.status === "preview_ready").length})
                </button>
              )}
              {items.some(retryableFailed) && (
                <button type="button" className="mini-btn" onClick={() => { for (const i of items) if (retryableFailed(i)) void retry(i); }}>Retry failed</button>
              )}
              {props.allowClearCompleted && items.some((i) => i.status === "ready") && (
                <button type="button" className="mini-btn" onClick={() => setItems((xs) => xs.filter((x) => x.status !== "ready"))}>Clear completed</button>
              )}
            </span>
          </div>
        )}

        {showList && items.length > 0 && (
          <div style={{ display: "grid", gap: 8, marginTop: 18 }}>
            {items.map((it, i) => (
              <MediaRow key={it.key} item={it} index={i} count={items.length}
                onUp={() => move(i, i - 1)} onDown={() => move(i, i + 1)}
                onRemove={() => setItems((xs) => xs.filter((x) => x.key !== it.key))}
                onUploadOriginal={(f) => void startUpload(f, ws, setItems, it.key)}
                onRetry={() => void retry(it)}
                onImport={() => void startImports([it])}
                onCancel={() => void cancel(it)}
                onFormat={(formatId) => update(it.key, { formatId })} />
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

/** Small letter badge for where a link comes from (not the brands' logos). */
export function PlatformBadge({ platform }: { platform?: string | null }) {
  const p = platform ?? "";
  const [glyph, bg] =
    p === "youtube" ? ["▶", "#c4302b"] : p === "tiktok" ? ["♪", "#111827"] : p === "facebook" ? ["f", "#1877f2"]
    : p === "instagram" ? ["◎", "#c13584"] : p === "threads" ? ["@", "#000"] : p === "capcut" ? ["✂", "#0f172a"]
    : p === "google_drive" ? ["▲", "#1a73e8"] : p === "dropbox" ? ["◆", "#0061ff"] : p === "onedrive" ? ["☁", "#0364b8"]
    : ["🔗", "var(--border)"];
  return (
    <span title={PLATFORM_NAME[p] ?? "Link"} aria-label={PLATFORM_NAME[p] ?? "Link"}
      style={{ width: 20, height: 20, borderRadius: 6, background: bg, color: "#fff", display: "inline-grid", placeItems: "center", fontSize: 11, fontWeight: 800, flex: "none" }}>
      {glyph}
    </span>
  );
}

/** One added item: thumbnail, name, status/progress, details, and actions. */
export function MediaRow(props: {
  item: MediaItem; index: number; count: number; onUp: () => void; onDown: () => void; onRemove: () => void;
  onUploadOriginal?: (f: File) => void; onRetry?: () => void; onImport?: () => void; onCancel?: () => void;
  onFormat?: (formatId: string) => void; dragProps?: React.HTMLAttributes<HTMLDivElement>;
}) {
  const { item: it, index: i, count } = props;
  const fromLink = it.platform !== undefined || it.sourceUrl !== undefined;
  const working = PENDING.includes(it.status);
  const indeterminate = working && it.progress === undefined;
  const needsFile = NEEDS_FILE.includes(it.status);
  const res = it.width && it.height ? `${it.width}×${it.height}` : it.definition ? it.definition.toUpperCase() : "";
  return (
    <div {...props.dragProps} data-status={`media-${it.status}`} className="media-row">
      <div style={{ width: 72, height: 72, borderRadius: 8, overflow: "hidden", background: "var(--surface-3)", flex: "none", display: "grid", placeItems: "center", position: "relative" }}>
        {it.previewUrl ? (it.type === "video" && it.previewUrl.startsWith("blob:") ? <video src={it.previewUrl} muted style={cover} /> : <img src={it.previewUrl} alt="" style={cover} referrerPolicy="no-referrer" />) : <span>{it.type === "video" ? "🎬" : "🖼"}</span>}
        {it.durationSec ? <span style={durationTag}>{fmtDuration(it.durationSec)}</span> : null}
      </div>
      <div className="mr-body">
        <div style={{ display: "flex", gap: 6, alignItems: "center", fontWeight: 600, overflowWrap: "anywhere" }}>
          {fromLink && <PlatformBadge platform={it.platform} />}
          <span>{count > 1 ? `${i + 1}. ` : ""}{it.label}</span>
        </div>
        <div className="mini" style={{ display: "grid", gap: 2, marginTop: 2 }}>
          <span>
            <span style={{ color: STATUS_COLOR[it.status], fontWeight: 600 }}>{statusLabel(it)}</span>
            {it.status === "downloading" && it.part && it.part > 1 ? " audio" : ""}
            {(it.status === "uploading" || it.status === "downloading") && it.progress !== undefined ? ` ${it.progress}%` : ""}
            {it.status === "downloading" && it.speedBps ? ` · ${fmtSize(it.speedBps)}/s` : ""}
            {it.status === "downloading" && it.etaSec != null && it.etaSec > 0 ? ` · ${fmtDuration(it.etaSec)} left` : ""}
            {it.status === "ready" && mediaDetails(it) ? ` · ${mediaDetails(it)}` : ""}
            {it.status !== "ready" && res ? ` · ${res}` : ""}
            {it.status !== "ready" && it.sizeBytes ? ` · ${fmtSize(it.sizeBytes)}` : ""}
            {it.status !== "ready" && it.source && fromLink ? ` · ${it.source}` : ""}
          </span>
          {it.author && <span style={{ color: "var(--ink-2)" }}>{it.author}</span>}
          {(it.status === "uploading" || working) && <Bar value={it.progress ?? 0} indeterminate={indeterminate} />}
          {it.error && it.status !== "ready" && <span style={{ color: it.status === "failed" ? "var(--danger)" : it.status === "canceled" || it.status === "unavailable" ? MUTED : WARN }}>{it.error}</span>}
          {(it.status === "permission_required" || it.status === "connected_account_required" || it.status === "public_content_access_required") && (
            <a href="/dashboard/accounts" style={{ color: "var(--accent-ink)" }}>Connect an account →</a>
          )}
          {it.status === "preview_ready" && it.formats && it.formats.length > 1 && props.onFormat && (
            <label style={{ display: "flex", gap: 6, alignItems: "center" }}>
              <span>Format</span>
              <select value={it.formatId ?? ""} onChange={(e) => props.onFormat!(e.target.value)} style={{ width: "auto", padding: "3px 6px" }}>
                {it.formats.map((f) => <option key={f.id} value={f.id}>{formatOption(f)}</option>)}
              </select>
            </label>
          )}
          {it.note && <span style={{ color: "var(--muted)" }}>{it.note}</span>}
        </div>
      </div>
      <div className="mr-actions">
        {props.onImport && it.status === "preview_ready" && (
          <button type="button" className="mini-btn" onClick={props.onImport}>Import</button>
        )}
        {props.onCancel && it.assetId && it.canCancel && working && (
          <button type="button" className="mini-btn" onClick={props.onCancel}>Cancel</button>
        )}
        {props.onRetry && (it.canRetry || (it.status === "failed" && !it.assetId && it.sourceUrl && it.canRetry !== false)) && (
          <button type="button" className="mini-btn" onClick={props.onRetry}>Retry</button>
        )}
        {needsFile && props.onUploadOriginal && (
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

function Bar({ value, indeterminate }: { value: number; indeterminate?: boolean }) {
  return (
    <div style={{ height: 4, background: "var(--border)", borderRadius: 4, marginTop: 2, overflow: "hidden" }}>
      <div className={indeterminate ? "bar-indeterminate" : undefined}
        style={{ width: indeterminate ? "35%" : `${value}%`, height: "100%", background: "var(--accent)", transition: "width .2s" }} />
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

const panel: React.CSSProperties = { border: "1px solid var(--border)", borderRadius: 16, background: "var(--surface)", boxShadow: "var(--shadow)", overflow: "hidden" };
const head: React.CSSProperties = { display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, flexWrap: "wrap", padding: "14px 18px", borderBottom: "1px solid var(--border)", background: "var(--surface-2)" };
const iconBox: React.CSSProperties = { width: 40, height: 40, borderRadius: 10, background: "var(--accent-soft)", display: "grid", placeItems: "center" };
const seg: React.CSSProperties = { display: "flex", gap: 4, padding: 4, background: "var(--surface-2)", border: "1px solid var(--border)", borderRadius: 12 };
const segBtn = (on: boolean): React.CSSProperties => ({ width: "auto", minHeight: 0, padding: "8px 14px", borderRadius: 9, background: on ? "var(--surface)" : "transparent", color: on ? "var(--ink)" : "var(--muted)", border: "1px solid transparent", boxShadow: on ? "var(--shadow)" : "none", fontWeight: 600 });
const field: React.CSSProperties = { padding: "11px 12px", borderRadius: 10, border: "1px solid var(--border-strong)", background: "var(--surface)", color: "var(--ink)", width: "100%" };
const drop: React.CSSProperties = { border: "2px dashed", borderRadius: 14, padding: "28px 16px", textAlign: "center" };
const tile: React.CSSProperties = { background: "var(--surface-2)", border: "1px solid var(--border)", borderRadius: 10, padding: 8, display: "grid", gap: 6, color: "var(--ink)", width: "100%", minHeight: 0 };
const tileImg: React.CSSProperties = { height: 80, borderRadius: 6, background: "var(--surface-3)", display: "grid", placeItems: "center", overflow: "hidden" };
const cover: React.CSSProperties = { width: "100%", height: "100%", objectFit: "cover" };
const durationTag: React.CSSProperties = { position: "absolute", right: 3, bottom: 3, background: "#000c", color: "#fff", fontSize: 10, padding: "1px 4px", borderRadius: 4 };
