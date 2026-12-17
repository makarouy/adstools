"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { api, auth, ApiError } from "../../lib/api";
import { Shell } from "../shell";

type Asset = Awaited<ReturnType<typeof api.listMedia>>[number];

export default function MediaPage() {
  const router = useRouter();
  const [assets, setAssets] = useState<Asset[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!auth.access || !auth.workspace) {
      router.push("/login");
      return;
    }
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [router]);

  async function load() {
    try {
      setAssets(await api.listMedia(auth.workspace!));
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Failed to load");
      setAssets([]);
    }
  }

  async function del(id: string) {
    if (!confirm("Remove this media from the library?")) return;
    await api.deleteMedia(auth.workspace!, id);
    load();
  }

  const size = (b: number) => (b > 1e6 ? (b / 1e6).toFixed(1) + " MB" : b > 0 ? Math.ceil(b / 1000) + " KB" : "—");
  const label: Record<string, string> = {
    READY: "Ready", PROCESSING: "Processing…", PREVIEW_ONLY: "Preview only", UNSUPPORTED_SOURCE: "Unsupported source", FAILED: "Failed", UPLOADING: "Uploading…",
  };

  return (
    <Shell active="media">
      <div className="head">
        <div>
          <span className="eyebrow">WORKSPACE</span>
          <h1>Media library</h1>
        </div>
        <button onClick={() => router.push("/dashboard/create")}>Add media</button>
      </div>
      <p className="muted">Uploads and URL imports live here and can be reused in posts.</p>
      {error && <p className="err">{error}</p>}
      {assets === null ? (
        <p className="muted">Loading…</p>
      ) : assets.length === 0 ? (
        <article className="empty"><h2>No media yet</h2><p className="muted">Upload a file or import a video by URL from Create post.</p></article>
      ) : (
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill,minmax(220px,1fr))", gap: 14 }}>
          {assets.map((a) => (
            <article key={a.id} className="postrow" style={{ display: "grid", gap: 8 }}>
              {a.thumbnail ? (
                <img src={a.thumbnail} alt="" style={{ width: "100%", height: 120, objectFit: "cover", borderRadius: 8 }} />
              ) : (
                <div style={{ height: 120, borderRadius: 8, background: "#0e1629", display: "grid", placeItems: "center", color: "#71809f" }}>
                  {a.mimeType.startsWith("image") ? "🖼️" : "🎬"}
                </div>
              )}
              <div style={{ fontWeight: 600, overflowWrap: "anywhere" }}>{a.fileName}</div>
              <div className="mini">
                {label[a.status] ?? a.status} · {a.source.replace("URL_", "URL ").toLowerCase()} · {size(a.sizeBytes)}
              </div>
              {a.error && <div className="mini" style={{ color: "#9cabc7" }}>{a.error}</div>}
              <button className="ghost" style={{ justifySelf: "start" }} onClick={() => del(a.id)}>Delete</button>
            </article>
          ))}
        </div>
      )}
    </Shell>
  );
}
