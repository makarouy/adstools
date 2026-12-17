"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { api, auth, ApiError } from "../../lib/api";
import { Shell } from "../shell";
import { EmptyState, PageHeader, Panel, StatStrip } from "../ui";

type Asset = Awaited<ReturnType<typeof api.listMedia>>[number];

export default function MediaPage() {
  const router = useRouter();
  const [query, setQuery] = useState("");
  const [kind, setKind] = useState<"all" | "video" | "image">("all");
  const [assets, setAssets] = useState<Asset[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const load = useCallback(async (quiet = false) => {
    if (!auth.workspace) return;
    if (!quiet) setRefreshing(true);
    try {
      setAssets(await api.listMedia(auth.workspace));
      setError(null);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Failed to load media");
      if (!quiet) setAssets([]);
    } finally {
      if (!quiet) setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    if (!auth.access || !auth.workspace) {
      router.push("/login");
      return;
    }
    void load();
  }, [router, load]);

  // URL imports run asynchronously in BullMQ. Refresh only while an asset is
  // actively processing, so the library updates without requiring a reload.
  useEffect(() => {
    if (!assets?.some((a) => a.status === "PROCESSING" || a.status === "UPLOADING")) return;
    const timer = window.setInterval(() => void load(true), 3000);
    return () => window.clearInterval(timer);
  }, [assets, load]);

  async function del(id: string) {
    if (!confirm("Remove this media from the library?")) return;
    try {
      await api.deleteMedia(auth.workspace!, id);
      await load();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Could not delete media");
    }
  }

  const size = (b: number) => (b > 1e6 ? (b / 1e6).toFixed(1) + " MB" : b > 0 ? Math.ceil(b / 1000) + " KB" : "—");
  const label: Record<string, string> = {
    READY: "Ready", PROCESSING: "Importing…", PREVIEW_ONLY: "Preview only",
    UNSUPPORTED_SOURCE: "Unsupported source", FAILED: "Failed", UPLOADING: "Uploading…",
  };

  const list = assets ?? [];
  const shown = list.filter((a) =>
    (kind === "all" || (kind === "video" ? a.mimeType.startsWith("video/") : a.mimeType.startsWith("image/"))) &&
    (!query.trim() || a.fileName.toLowerCase().includes(query.trim().toLowerCase())));
  const tone = (st: string) => (st === "READY" ? "success" : st === "FAILED" || st === "UNSUPPORTED_SOURCE" ? "danger" : st === "PREVIEW_ONLY" ? "warn" : "info");

  return (
    <Shell active="media">
      <PageHeader title="Media library" description="Every photo and video you uploaded or imported. Reuse them in any post, carousel or ad — imports that are still processing refresh by themselves."
        actions={<>
          <button className="ghost" onClick={() => void load()} disabled={refreshing}>{refreshing ? "Refreshing…" : "Refresh"}</button>
          <button onClick={() => router.push("/dashboard/import")}>Import from links</button>
        </>} />
      {error && <p className="err">{error}</p>}
      {assets && assets.length > 0 && (
        <StatStrip items={[
          { label: "All files", value: list.length },
          { label: "Videos", value: list.filter((a) => a.mimeType.startsWith("video/")).length, tone: "info" },
          { label: "Photos", value: list.filter((a) => a.mimeType.startsWith("image/")).length, tone: "success" },
          { label: "Processing or failed", value: list.filter((a) => a.status !== "READY").length, tone: list.some((a) => a.status !== "READY") ? "warn" : undefined },
        ]} />
      )}
      <Panel title="Files" count={assets ? shown.length : undefined}
        tools={<>
          <input type="search" placeholder="Search file names" value={query} onChange={(e) => setQuery(e.target.value)} style={{ width: 200 }} aria-label="Search file names" />
          <div className="segmented" role="radiogroup" aria-label="File type">
            {(["all", "video", "image"] as const).map((k) => (
              <button key={k} type="button" role="radio" aria-checked={kind === k} className={kind === k ? "on" : ""} onClick={() => setKind(k)}>
                {k === "all" ? "All" : k === "video" ? "Videos" : "Photos"}
              </button>
            ))}
          </div>
        </>}>
        {assets === null ? <p className="muted" style={{ margin: 0 }}>Loading…</p>
          : assets.length === 0 ? (
            <EmptyState title="No media yet" action={<button onClick={() => router.push("/dashboard/import")}>Import from links</button>}>
              Upload a file in Create post, or import videos by link.
            </EmptyState>
          ) : shown.length === 0 ? <EmptyState title="Nothing matches">Try another name or file type.</EmptyState>
          : (
            <div className="media-grid">
              {shown.map((a) => (
                <article key={a.id} className="media-card">
                  <div className="media-thumb">
                    {a.status === "READY" && a.url && a.mimeType.startsWith("video/") ? (
                      <video src={a.url} controls preload="metadata" />
                    ) : a.status === "READY" && a.url && a.mimeType.startsWith("image/") ? (
                      <img src={a.url} alt={a.fileName} />
                    ) : a.thumbnail ? (
                      <img src={a.thumbnail} alt="" />
                    ) : (
                      <span className="muted">{a.status === "PROCESSING" ? "Importing…" : a.mimeType.startsWith("image") ? "Photo" : "Video"}</span>
                    )}
                  </div>
                  <div className="media-meta">
                    <strong title={a.fileName}>{a.fileName}</strong>
                    <span className="cell-sub">{a.source.replace("URL_", "URL ").toLowerCase()} · {size(a.sizeBytes)}</span>
                    {a.error && <span className="cell-sub" style={{ color: "var(--danger)", overflowWrap: "anywhere" }}>{a.error}</span>}
                  </div>
                  <div className="media-foot">
                    <span className={`pill ${tone(a.status)}`}>{label[a.status] ?? a.status}</span>
                    <button className="mini-btn danger-btn" onClick={() => void del(a.id)}>Delete</button>
                  </div>
                </article>
              ))}
            </div>
          )}
      </Panel>
    </Shell>
  );
}
