"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { api, auth } from "../lib/api";
import { Shell } from "./shell";

export default function Dashboard() {
  const router = useRouter();
  const [posts, setPosts] = useState<{ id: string; status: string; caption: string | null; targetCount: number }[]>([]);
  const [accounts, setAccounts] = useState(0);

  useEffect(() => {
    if (!auth.access || !auth.workspace) {
      router.push("/login");
      return;
    }
    api.listAccounts(auth.workspace).then((a) => setAccounts(a.length)).catch(() => undefined);
    api.listPosts(auth.workspace).then(setPosts).catch(() => undefined);
  }, [router]);

  const published = posts.filter((p) => p.status === "PUBLISHED" || p.status === "PARTIALLY_PUBLISHED").length;
  const scheduled = posts.filter((p) => p.status === "SCHEDULED").length;
  const failed = posts.filter((p) => p.status === "FAILED").length;

  return (
    <Shell active="dashboard">
      <div className="head">
        <div>
          <span className="eyebrow">WORKSPACE</span>
          <h1>Dashboard</h1>
        </div>
        <button onClick={() => router.push("/dashboard/create")}>Create post</button>
      </div>
      <div className="cards">
        <article className="stat"><p>Connected accounts</p><strong>{accounts}</strong></article>
        <article className="stat"><p>Scheduled</p><strong>{scheduled}</strong></article>
        <article className="stat"><p>Published</p><strong>{published}</strong></article>
        <article className="stat"><p>Failures</p><strong>{failed}</strong></article>
      </div>
      <h2 style={{ marginTop: 26 }}>Recent posts</h2>
      {posts.length === 0 ? (
        <p className="muted">No posts yet. Create one to see it here.</p>
      ) : (
        posts.slice(0, 20).map((p) => (
          <div key={p.id} className="postrow">
            <div>{p.caption || <span className="muted">No caption</span>}</div>
            <div className="mini">{p.status} · {p.targetCount} page(s)</div>
          </div>
        ))
      )}
    </Shell>
  );
}
