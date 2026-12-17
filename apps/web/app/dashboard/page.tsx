"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { api, auth } from "../lib/api";
import { FEATURE_COLOR, Icon, Shell, StatusPill } from "./shell";

type Post = { id: string; status: string; caption: string | null; targetCount: number; createdAt: string };
type Account = Awaited<ReturnType<typeof api.listAccounts>>[number];
type Upcoming = Awaited<ReturnType<typeof api.calendar>>["items"][number];

const PLATFORM: Record<string, { bg: string; letter: string; name: string }> = {
  FACEBOOK: { bg: "#1877f2", letter: "f", name: "Facebook" },
  INSTAGRAM: { bg: "linear-gradient(135deg,#f58529,#dd2a7b,#8134af)", letter: "◎", name: "Instagram" },
  YOUTUBE: { bg: "#ff0033", letter: "▶", name: "YouTube" },
  TIKTOK: { bg: "#111", letter: "♪", name: "TikTok" },
};
/** Post types, like a launcher: each opens Create post on that type. */
const POST_TILES = [
  { type: "text", icon: "posts", title: "Text, Link", hint: "Words, link preview, button" },
  { type: "photos", icon: "media", title: "Photos", hint: "1–10 photos in one post" },
  { type: "video", icon: "carousel", title: "Videos", hint: "Each video its own post" },
  { type: "reel", icon: "import", title: "Reels", hint: "Vertical videos" },
  { type: "story", icon: "scheduled", title: "Stories", hint: "24-hour photo or video" },
  { type: "photo_carousel", icon: "overview", title: "Photo Carousel", hint: "2–10 swipeable photos" },
  { type: "link_carousel", icon: "pageposts", title: "Link Carousel", hint: "Cards with links" },
  { href: "/dashboard/carousel", icon: "carousel", title: "Video Carousel", hint: "Video + photo, Follow button" },
];
const TOOLS = [
  { href: "/dashboard/import", icon: "import", color: FEATURE_COLOR.import, title: "Import from links", hint: "YouTube, Facebook, Drive, Dropbox" },
  { href: "/dashboard/scheduled", icon: "scheduled", color: FEATURE_COLOR.scheduled, title: "Scheduled posts", hint: "What goes live next" },
  { href: "/dashboard/page-posts", icon: "pageposts", color: FEATURE_COLOR["page-posts"], title: "Delete posts", hint: "Remove posts from your Pages" },
  { href: "/dashboard/reply", icon: "reply", color: FEATURE_COLOR.reply, title: "Auto reply comments", hint: "Answer comments for you" },
];

function greeting() {
  const h = new Date().getHours();
  return h < 12 ? "Good morning" : h < 18 ? "Good afternoon" : "Good evening";
}

export default function Dashboard() {
  const router = useRouter();
  const [posts, setPosts] = useState<Post[] | null>(null);
  const [accounts, setAccounts] = useState<Account[] | null>(null);
  const [upcoming, setUpcoming] = useState<Upcoming[] | null>(null);
  const [mediaCount, setMediaCount] = useState(0);
  const [name, setName] = useState("");

  useEffect(() => {
    if (!auth.access || !auth.workspace) { router.push("/login"); return; }
    const ws = auth.workspace;
    const now = Math.floor(Date.now() / 1000);
    api.listVisibleAccounts(ws).then(setAccounts).catch(() => setAccounts([]));
    api.listPosts(ws).then(setPosts).catch(() => setPosts([]));
    api.calendar(ws, now, now + 14 * 86400).then((r) => setUpcoming(r.items.filter((i) => i.scheduled).sort((a, b) => a.scheduledFor - b.scheduledFor))).catch(() => setUpcoming([]));
    api.listMedia(ws).then((m) => setMediaCount(m.length)).catch(() => undefined);
    api.me().then((m) => setName(m.name.split(" ")[0] ?? "")).catch(() => undefined);
  }, [router]);

  const list = posts ?? [];
  const published = list.filter((p) => p.status === "PUBLISHED" || p.status === "PARTIALLY_PUBLISHED").length;
  const failed = list.filter((p) => p.status === "FAILED").length;
  const profiles = (accounts ?? []).reduce((n, a) => n + a.profiles.length, 0);
  const attention = (accounts ?? []).filter((a) => a.health !== "connected").length + failed;
  const steps = [
    { done: (accounts?.length ?? 0) > 0, label: "Connect a social account", href: "/dashboard/accounts" },
    { done: mediaCount > 0, label: "Add photos or videos to your library", href: "/dashboard/import" },
    { done: list.length > 0, label: "Publish your first post", href: "/dashboard/create" },
    { done: (upcoming?.length ?? 0) > 0, label: "Schedule a post for later", href: "/dashboard/calendar" },
  ];
  const doneSteps = steps.filter((s) => s.done).length;

  const KPIS = [
    { label: "Connected pages & profiles", value: profiles, icon: "accounts", tone: "var(--accent-soft)", ink: "var(--accent-ink)" },
    { label: "Scheduled (next 14 days)", value: upcoming?.length ?? 0, icon: "calendar", tone: "color-mix(in srgb, #7c3aed 16%, transparent)", ink: "#8b5cf6" },
    { label: "Published", value: published, icon: "check", tone: "var(--success-soft)", ink: "var(--success)" },
    { label: "Needs attention", value: attention, icon: "security", tone: attention ? "var(--danger-soft)" : "var(--surface-3)", ink: attention ? "var(--danger)" : "var(--muted)" },
  ];

  return (
    <Shell active="dashboard">
      <div className="hello">
        <div>
          <h1>{greeting()}{name ? `, ${name}` : ""}</h1>
          <p>Pick a post type to start, or check how your Pages are doing.</p>
        </div>
      </div>

      <h2 className="section-title">Post to Pages</h2>
      <div className="quick post-grid">
        {POST_TILES.map((q) => (
          <a key={q.title} href={q.href ?? `/dashboard/create?type=${q.type}`} className="post-tile">
            <span className="q-icon"><Icon name={q.icon} size={20} /></span>
            <strong>{q.title}</strong>
            <span className="q-hint">{q.hint}</span>
          </a>
        ))}
      </div>
      <h2 className="section-title">More tools</h2>
      <div className="quick tools">
        {TOOLS.map((q) => (
          <a key={q.href} href={q.href} style={{ ["--c" as string]: q.color }}>
            <span className="q-icon"><Icon name={q.icon} size={20} /></span>
            <strong>{q.title}</strong>
            <span className="q-hint">{q.hint}</span>
          </a>
        ))}
      </div>

      <div className="kpis">
        {KPIS.map((k) => (
          <div key={k.label} className="kpi">
            <span className="k-icon" style={{ background: k.tone, color: k.ink }}><Icon name={k.icon} size={20} /></span>
            <div><p>{k.label}</p><strong>{posts === null && accounts === null ? "–" : k.value}</strong></div>
          </div>
        ))}
      </div>

      <div className="grid-2">
        <div style={{ display: "grid", gap: 18 }}>
          <section className="panel">
            <div className="panel-head"><h2>Coming up</h2><a href="/dashboard/calendar">Open calendar →</a></div>
            {upcoming === null ? <p className="muted" style={{ padding: "14px 18px", margin: 0 }}>Loading…</p>
              : upcoming.length === 0 ? <p className="muted" style={{ padding: "14px 18px", margin: 0 }}>Nothing scheduled for the next two weeks. <a href="/dashboard/create">Schedule a post</a>.</p>
                : (
                  <ul className="rows">
                    {upcoming.slice(0, 5).map((u) => {
                      const d = new Date(u.scheduledFor * 1000);
                      return (
                        <li key={u.postId}>
                          <span className="date-chip"><b>{d.getDate()}</b><small>{d.toLocaleDateString(undefined, { month: "short" })}</small></span>
                          <div className="r-main">
                            <strong>{u.caption || "No caption"}</strong>
                            <small>{d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })} · {u.targets.map((t) => t.profile).join(", ")}</small>
                          </div>
                          <span style={{ display: "flex", gap: 4 }}>
                            {[...new Set(u.targets.map((t) => t.provider))].map((p) => <span key={p} className="plat" style={{ background: PLATFORM[p]?.bg ?? "var(--muted)", width: 24, height: 24, fontSize: 11 }} title={PLATFORM[p]?.name ?? p}>{PLATFORM[p]?.letter ?? p[0]}</span>)}
                          </span>
                        </li>
                      );
                    })}
                  </ul>
                )}
          </section>

          <section className="panel">
            <div className="panel-head"><h2>Recent posts</h2><a href="/dashboard/posts">All posts →</a></div>
            {posts === null ? <p className="muted" style={{ padding: "14px 18px", margin: 0 }}>Loading…</p>
              : list.length === 0 ? <p className="muted" style={{ padding: "14px 18px", margin: 0 }}>No posts yet. <a href="/dashboard/create">Create your first post</a>.</p>
                : (
                  <ul className="rows">
                    {list.slice(0, 6).map((p) => (
                      <li key={p.id}>
                        <div className="r-main">
                          <strong>{p.caption || "No caption"}</strong>
                          <small>{new Date(p.createdAt).toLocaleDateString(undefined, { day: "numeric", month: "short" })} · {p.targetCount} {p.targetCount === 1 ? "account" : "accounts"}</small>
                        </div>
                        <StatusPill status={p.status} />
                      </li>
                    ))}
                  </ul>
                )}
          </section>
        </div>

        <div style={{ display: "grid", gap: 18 }}>
          {doneSteps < steps.length && (
            <section className="panel">
              <div className="panel-head"><h2>Get started</h2><span className="mini" style={{ margin: 0 }}>{doneSteps} of {steps.length} done</span></div>
              <div style={{ height: 6, margin: "12px 18px 0", borderRadius: 99, background: "var(--surface-3)", overflow: "hidden" }}>
                <div style={{ width: `${(doneSteps / steps.length) * 100}%`, height: "100%", background: "var(--success)" }} />
              </div>
              <ul className="steps">
                {steps.map((s) => (
                  <li key={s.label} className={s.done ? "done" : ""}>
                    <span className="dot"><Icon name="check" size={13} /></span>
                    {s.done ? <span>{s.label}</span> : <a href={s.href}>{s.label}</a>}
                  </li>
                ))}
              </ul>
            </section>
          )}

          <section className="panel">
            <div className="panel-head"><h2>Accounts</h2><a href="/dashboard/accounts">Manage →</a></div>
            {accounts === null ? <p className="muted" style={{ padding: "14px 18px", margin: 0 }}>Loading…</p>
              : accounts.length === 0 ? <p className="muted" style={{ padding: "14px 18px", margin: 0 }}>No accounts yet. <a href="/dashboard/accounts">Connect Facebook, Instagram, YouTube or TikTok</a>.</p>
                : (
                  <ul className="rows">
                    {accounts.map((a) => {
                      const ok = a.health === "connected";
                      const p = PLATFORM[a.provider];
                      return (
                        <li key={a.id}>
                          <span className="plat" style={{ background: p?.bg ?? "var(--muted)" }}>{p?.letter ?? a.provider[0]}</span>
                          <div className="r-main"><strong>{a.displayName}</strong><small>{p?.name ?? a.provider} · {a.profiles.length} {a.profiles.length === 1 ? "profile" : "profiles"}</small></div>
                          <span className={`pill ${ok ? "success" : a.health === "expiring_soon" ? "warn" : "danger"}`}>{ok ? "Connected" : a.health === "expiring_soon" ? "Expires soon" : "Check"}</span>
                        </li>
                      );
                    })}
                  </ul>
                )}
          </section>
        </div>
      </div>
    </Shell>
  );
}
