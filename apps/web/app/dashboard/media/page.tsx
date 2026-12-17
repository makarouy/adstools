"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { api, auth, ApiError } from "../../lib/api";
import { Shell } from "../shell";

type Asset = Awaited<ReturnType<typeof api.listMedia>>[number];

export default function MediaPage() {
  const router = useRouter();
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

  return (
    <Shell active="media">
      <div className="head">
        <div className="ph-text"><h1>Media library</h1><p>Every photo and video you uploaded or imported. Reuse them in any post, carousel or ad.</p></div>
        <div style={{ display: "flex", gap: 8 }}>
          <button className="ghost" onClick={() => void load()} disabled={refreshing}>
            {refreshing ? "Refreshing…" : "Refresh"}
          </button>
          <button onClick={() => router.push("/dashboard/create")}>Add media</button>
        </div>
      </div>
      <p className="muted">Uploads and URL imports live here and can be reused in posts. Processing imports refresh automatically.</p>
      {error && <p className="err">{error}</p>}
      {assets === null ? (
        <p className="muted">Loading…</p>
      ) : assets.length === 0 ? (
        <article className="empty"><h2>No media yet</h2><p className="muted">Upload a file or import a video by URL from Create post.</p></article>
      ) : (
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill,minmax(220px,1fr))", gap: 14 }}>
          {assets.map((a) => (
            <article key={a.id} className="postrow" style={{ display: "grid", gap: 8 }}>
              {a.status === "READY" && a.url && a.mimeType.startsWith("video/") ? (
                <video src={a.url} controls preload="metadata" style={{ width: "100%", height: 150, objectFit: "contain", borderRadius: 8, background: "var(--surface-2)" }} />
              ) : a.status === "READY" && a.url && a.mimeType.startsWith("image/") ? (
                <img src={a.url} alt={a.fileName} style={{ width: "100%", height: 150, objectFit: "contain", borderRadius: 8, background: "var(--surface-2)" }} />
              ) : a.thumbnail ? (
                <img src={a.thumbnail} alt="" style={{ width: "100%", height: 120, objectFit: "cover", borderRadius: 8 }} />
              ) : (
                <div style={{ height: 120, borderRadius: 8, background: "var(--surface-2)", display: "grid", placeItems: "center", color: "var(--muted)" }}>
                  {a.status === "PROCESSING" ? "Importing…" : a.mimeType.startsWith("image") ? "🖼️" : "🎬"}
                </div>
              )}
              <div style={{ fontWeight: 600, overflowWrap: "anywhere" }}>{a.fileName}</div>
              <div className="mini">
                {label[a.status] ?? a.status} · {a.source.replace("URL_", "URL ").toLowerCase()} · {size(a.sizeBytes)}
              </div>
              {a.error && <div className="mini" style={{ color: "var(--danger)", overflowWrap: "anywhere" }}>{a.error}</div>}
              <button className="ghost" style={{ justifySelf: "start" }} onClick={() => void del(a.id)}>Delete</button>
            </article>
          ))}
        </div>
      )}
    </Shell>
  );
}
