"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { api, auth } from "./../lib/api";

/* Line icons (24×24, stroke = currentColor). */
const I: Record<string, string> = {
  overview: "M3 13h8V3H3zM13 21h8V11h-8zM3 21h8v-6H3zM13 3v6h8V3z",
  create: "M12 5v14M5 12h14",
  import: "M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7l-1.7 1.7M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7l1.7-1.7",
  calendar: "M8 2v4M16 2v4M3 9h18M5 4h14a2 2 0 0 1 2 2v13a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z",
  carousel: "M7 5h10v14H7zM3 7v10M21 7v10",
  media: "M4 5h16v14H4zM4 15l4-4 4 4 3-3 5 5M15 9.5a1.5 1.5 0 1 0 0-.01",
  posts: "M4 6h16M4 12h16M4 18h10",
  scheduled: "M12 7v5l3 2M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18z",
  pageposts: "M4 4h16v16H4zM8 9h8M8 13h8M8 17h5",
  pages: "M15 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V9zM15 3v6h6M7 13h10M7 17h6",
  analytics: "M4 20V10M10 20V4M16 20v-7M22 20H2",
  reply: "M21 12a8 8 0 0 1-11.8 7L4 20l1.2-4.6A8 8 0 1 1 21 12z",
  accounts: "M9 17H7A5 5 0 0 1 7 7h2M15 7h2a5 5 0 1 1 0 10h-2M8 12h8",
  members: "M17 20a5 5 0 0 0-10 0M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM20 20a4 4 0 0 0-3-3.9M17 4.1a4 4 0 0 1 0 7.8",
  billing: "M3 6h18v12H3zM3 10h18M7 15h3",
  security: "M12 3l8 3v6c0 4.5-3.4 8.3-8 9-4.6-.7-8-4.5-8-9V6z",
  admin: "M4 6h10M18 6h2M4 12h4M12 12h8M4 18h12M20 18h0M14 4v4M8 10v4M16 16v4",
  sun: "M12 17a5 5 0 1 0 0-10 5 5 0 0 0 0 10zM12 1v2M12 21v2M4.2 4.2l1.4 1.4M18.4 18.4l1.4 1.4M1 12h2M21 12h2M4.2 19.8l1.4-1.4M18.4 5.6l1.4-1.4",
  moon: "M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z",
  search: "M11 19a8 8 0 1 0 0-16 8 8 0 0 0 0 16zM21 21l-4.3-4.3",
  menu: "M3 6h18M3 12h18M3 18h18",
  collapse: "M15 18l-6-6 6-6",
  expand: "M9 18l6-6-6-6",
  close: "M18 6L6 18M6 6l12 12",
  arrow: "M5 12h14M13 6l6 6-6 6",
  check: "M20 6L9 17l-5-5",
};
export function Icon({ name, size }: { name: string; size?: number }) {
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={I[name] ?? ""} />
    </svg>
  );
}

type Theme = "light" | "dark";
type Link = { label: string; href: string; icon: string; hint: string };

/** Each feature has its own colour: menu icon, active item, page badge and page glow. */
export const FEATURE_COLOR: Record<string, string> = {
  overview: "#6366f1", create: "#2563eb", import: "#059669", carousel: "#ea580c", calendar: "#7c3aed",
  media: "#0891b2", posts: "#0f766e", scheduled: "#9333ea", "page-posts": "#64748b", analytics: "#d97706", reply: "#db2777",
  accounts: "#1877f2", members: "#0d9488", billing: "#65a30d", security: "#e11d48", admin: "#475569",
};
/** Facebook-only menu (owner's decision); other platforms are hidden, not deleted. */
const SECTIONS: { label: string; links: Link[] }[] = [
  { label: "Facebook", links: [
    { label: "Overview", href: "/dashboard", icon: "overview", hint: "Post types and your workspace at a glance" },
    { label: "Pages", href: "/dashboard/accounts", icon: "accounts", hint: "Connect Facebook and manage your Pages" },
    { label: "Create post", href: "/dashboard/create", icon: "create", hint: "Add media, pick Pages, post or schedule" },
    { label: "Media library", href: "/dashboard/media", icon: "media", hint: "All your photos and videos" },
    { label: "Posts", href: "/dashboard/posts", icon: "posts", hint: "Every post and each Page's result" },
    { label: "Scheduled", href: "/dashboard/scheduled", icon: "scheduled", hint: "Posts waiting for their time" },
    { label: "Calendar", href: "/dashboard/calendar", icon: "calendar", hint: "See and move scheduled posts" },
    { label: "Analytics", href: "/dashboard/analytics", icon: "analytics", hint: "Reach, engagement and trends" },
  ] },
  { label: "Tools", links: [
    { label: "Import from links", href: "/dashboard/import", icon: "import", hint: "Bring in videos from YouTube, Facebook, Drive…" },
    { label: "Video carousel", href: "/dashboard/carousel", icon: "carousel", hint: "Video + photo cards, Follow / Like Page buttons" },
    { label: "Auto-reply", href: "/dashboard/reply", icon: "reply", hint: "Answer comments automatically" },
    { label: "Page posts", href: "/dashboard/page-posts", icon: "pageposts", hint: "Posts already on your Pages, from Facebook" },
  ] },
  { label: "Settings", links: [
    { label: "Members", href: "/dashboard/members", icon: "members", hint: "Invite your team" },
    { label: "Billing", href: "/dashboard/billing", icon: "billing", hint: "Plan and payments" },
    { label: "Account & security", href: "/dashboard/security", icon: "security", hint: "Password and two-step sign-in" },
  ] },
];
const ADMIN: Link = { label: "Admin", href: "/admin", icon: "admin", hint: "Platform settings and health" };

function readTheme(): Theme {
  const set = document.documentElement.dataset.theme;
  if (set === "light" || set === "dark") return set;
  return window.matchMedia?.("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}
const store = {
  get: (k: string) => { try { return localStorage.getItem(k); } catch { return null; } },
  set: (k: string, v: string) => { try { localStorage.setItem(k, v); } catch { /* this visit only */ } },
};

export function Shell(props: { active: string; children: React.ReactNode }) {
  const [workspaces, setWorkspaces] = useState<{ id: string; name: string }[]>([]);
  const [current, setCurrent] = useState<string>("");
  const [isAdmin, setIsAdmin] = useState(false);
  const [theme, setTheme] = useState<Theme>("light");
  const [collapsed, setCollapsed] = useState(false);
  const [drawer, setDrawer] = useState(false);
  const [palette, setPalette] = useState(false);

  useEffect(() => {
    setCurrent(auth.workspace ?? "");
    setTheme(readTheme());
    setCollapsed(store.get("sf_nav") === "rail");
    api.isAdmin().then(setIsAdmin);
    api.listWorkspaces().then((ws) => setWorkspaces(ws.map((w) => ({ id: w.id, name: w.name })))).catch(() => undefined);
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") { e.preventDefault(); setPalette((p) => !p); }
      if (e.key === "Escape") { setPalette(false); setDrawer(false); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  function switchWorkspace(id: string) {
    auth.workspace = id;
    setCurrent(id);
    window.location.reload(); // reload the page's data for the new workspace
  }
  function toggleTheme() {
    const next: Theme = theme === "dark" ? "light" : "dark";
    document.documentElement.dataset.theme = next;
    store.set("sf_theme", next);
    setTheme(next);
  }
  function toggleRail() {
    setCollapsed((c) => { store.set("sf_nav", c ? "full" : "rail"); return !c; });
  }

  const sections = isAdmin ? [...SECTIONS, { label: "Platform", links: [ADMIN] }] : SECTIONS;
  const isActive = (href: string) => (props.active === "dashboard" ? href === "/dashboard" : href.endsWith(`/${props.active}`));
  const here = sections.flatMap((s) => s.links.map((l) => ({ ...l, section: s.label }))).find((l) => isActive(l.href));
  const wsName = workspaces.find((w) => w.id === current)?.name ?? "Workspace";

  return (
    <div className={`app${collapsed ? " rail" : ""}${drawer ? " drawer-open" : ""}`} style={{ ["--feature" as string]: FEATURE_COLOR[here?.icon ?? "overview"] }}>
      <aside className="sidebar" aria-label="Main menu">
        <div className="sb-top">
          <a href="/dashboard" className="brand" aria-label="adstools home"><span className="brand-text">adstools</span></a>
          <button type="button" className="icon-btn rail-toggle" onClick={toggleRail} aria-label={collapsed ? "Expand menu" : "Collapse menu"} title={collapsed ? "Expand menu" : "Collapse menu"}>
            <Icon name={collapsed ? "expand" : "collapse"} size={18} />
          </button>
          <button type="button" className="icon-btn drawer-close" onClick={() => setDrawer(false)} aria-label="Close menu"><Icon name="close" size={18} /></button>
        </div>
        <a href="/dashboard/create" className="new-post" title="New post"><Icon name="create" size={18} /><span>New post</span></a>
        <nav>
          {sections.map((s) => (
            <div key={s.label} className="nav-group">
              <div className="nav-label">{s.label}</div>
              {s.links.map((l) => (
                <a key={l.href} href={l.href} className={isActive(l.href) ? "active" : ""} aria-current={isActive(l.href) ? "page" : undefined} title={l.label} onClick={() => setDrawer(false)} style={{ ["--c" as string]: FEATURE_COLOR[l.icon] }}>
                  <Icon name={l.icon} /><span>{l.label}</span>
                </a>
              ))}
            </div>
          ))}
        </nav>
        <div className="sb-foot">
          <div className="ws-card" title={wsName}>
            <span className="ws-avatar">{wsName.slice(0, 1).toUpperCase()}</span>
            {workspaces.length > 1 ? (
              <select value={current} onChange={(e) => switchWorkspace(e.target.value)} aria-label="Switch workspace">
                {workspaces.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}
              </select>
            ) : <span className="ws-name">{wsName}</span>}
          </div>
        </div>
      </aside>
      {drawer && <div className="scrim" onClick={() => setDrawer(false)} aria-hidden="true" />}

      <div className="main">
        <header className="topbar">
          <button type="button" className="icon-btn menu-btn" onClick={() => setDrawer(true)} aria-label="Open menu"><Icon name="menu" size={20} /></button>
          <div className="crumbs">
            {here ? (
              <>
                <span className="feature-badge sm"><Icon name={here.icon} size={15} /></span>
                <span className="crumb-section">{wsName}</span>
                <span className="crumb-sep">/</span>
                <span className="crumb-section">{here.section}</span>
                <span className="crumb-sep">/</span>
                <span className="crumb-page">{here.label}</span>
              </>
            ) : <span className="crumb-page">adstools</span>}
          </div>
          <button type="button" className="search-btn" onClick={() => setPalette(true)} aria-label="Search pages and actions">
            <Icon name="search" size={16} /><span>Search or jump to…</span><kbd>Ctrl K</kbd>
          </button>
          <button type="button" className="icon-btn" onClick={toggleTheme} aria-label={`Switch to ${theme === "dark" ? "light" : "dark"} theme`} title={theme === "dark" ? "Light theme" : "Dark theme"}>
            <Icon name={theme === "dark" ? "sun" : "moon"} size={18} />
          </button>
          <a href="/dashboard/create" className="top-cta"><Icon name="create" size={16} /><span>New post</span></a>
        </header>
        <section className="content">{props.children}</section>
      </div>

      {palette && <CommandPalette links={sections.flatMap((s) => s.links)} onClose={() => setPalette(false)} />}
    </div>
  );
}

/** Ctrl/⌘ K: type to jump to any page; arrows + Enter to choose. */
function CommandPalette({ links, onClose }: { links: Link[]; onClose: () => void }) {
  const [q, setQ] = useState("");
  const [i, setI] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => { input.current?.focus(); }, []);
  const results = useMemo(() => {
    const t = q.trim().toLowerCase();
    return t ? links.filter((l) => `${l.label} ${l.hint}`.toLowerCase().includes(t)) : links;
  }, [q, links]);
  const go = (l?: Link) => { if (!l) return; onClose(); const a = document.createElement("a"); a.href = l.href; document.body.appendChild(a); a.click(); a.remove(); };
  return (
    <div className="palette-scrim" onClick={onClose}>
      <div className="palette" role="dialog" aria-modal="true" aria-label="Search pages" onClick={(e) => e.stopPropagation()}>
        <div className="palette-input">
          <Icon name="search" size={18} />
          <input ref={input} value={q} placeholder="Search pages and actions…" onChange={(e) => { setQ(e.target.value); setI(0); }}
            onKeyDown={(e) => {
              if (e.key === "ArrowDown") { e.preventDefault(); setI((x) => Math.min(results.length - 1, x + 1)); }
              if (e.key === "ArrowUp") { e.preventDefault(); setI((x) => Math.max(0, x - 1)); }
              if (e.key === "Enter") go(results[i]);
            }} />
          <kbd>Esc</kbd>
        </div>
        <ul className="palette-list" role="listbox">
          {results.map((l, n) => (
            <li key={l.href} role="option" aria-selected={n === i} className={n === i ? "on" : ""} onMouseEnter={() => setI(n)} onClick={() => go(l)}>
              <span className="pal-icon"><Icon name={l.icon} size={18} /></span>
              <span><strong>{l.label}</strong><small>{l.hint}</small></span>
            </li>
          ))}
          {results.length === 0 && <li className="empty-row">Nothing matches “{q}”.</li>}
        </ul>
      </div>
    </div>
  );
}

/** Coloured status badge for posts (Published, Scheduled, Failed…). */
const STATUS_PILL: Record<string, [string, string]> = {
  PUBLISHED: ["success", "Published"], PARTIALLY_PUBLISHED: ["warn", "Partly published"], SCHEDULED: ["info", "Scheduled"],
  QUEUED: ["info", "Queued"], PUBLISHING: ["info", "Publishing"], FAILED: ["danger", "Failed"], DRAFT: ["", "Draft"], CANCELED: ["", "Canceled"],
};
export function StatusPill({ status }: { status: string }) {
  const [tone, label] = STATUS_PILL[status] ?? ["", status.charAt(0) + status.slice(1).toLowerCase().replace(/_/g, " ")];
  return <span className={`pill ${tone}`}>{label}</span>;
}
