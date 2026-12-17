"use client";

import { useEffect, useState } from "react";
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
  analytics: "M4 20V10M10 20V4M16 20v-7M22 20H2",
  reply: "M21 12a8 8 0 0 1-11.8 7L4 20l1.2-4.6A8 8 0 1 1 21 12z",
  accounts: "M16 11a4 4 0 1 0-8 0M3 20a9 6 0 0 1 18 0M12 7a3 3 0 1 0 0-.01",
  members: "M17 20a5 5 0 0 0-10 0M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM20 20a4 4 0 0 0-3-3.9M17 4.1a4 4 0 0 1 0 7.8",
  billing: "M3 6h18v12H3zM3 10h18M7 15h3",
  security: "M12 3l8 3v6c0 4.5-3.4 8.3-8 9-4.6-.7-8-4.5-8-9V6z",
  admin: "M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-2.9 1.2V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-2.9-1.2l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1A1.7 1.7 0 0 0 3 15.4H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.2-2.9l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1A1.7 1.7 0 0 0 10 4.6V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 2.9 1.2l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0 1.2 2.9H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z",
  sun: "M12 17a5 5 0 1 0 0-10 5 5 0 0 0 0 10zM12 1v2M12 21v2M4.2 4.2l1.4 1.4M18.4 18.4l1.4 1.4M1 12h2M21 12h2M4.2 19.8l1.4-1.4M18.4 5.6l1.4-1.4",
  moon: "M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z",
};
export function Icon({ name }: { name: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={I[name] ?? ""} />
    </svg>
  );
}

type Theme = "light" | "dark";
const THEME_KEY = "sf_theme";
function currentTheme(): Theme {
  const set = document.documentElement.dataset.theme;
  if (set === "light" || set === "dark") return set;
  return window.matchMedia?.("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}

const SECTIONS: { label: string; links: [string, string, string][] }[] = [
  { label: "Publish", links: [
    ["Overview", "/dashboard", "overview"], ["Create post", "/dashboard/create", "create"], ["Import from links", "/dashboard/import", "import"],
    ["Carousel", "/dashboard/carousel", "carousel"], ["Calendar", "/dashboard/calendar", "calendar"],
  ] },
  { label: "Library & insights", links: [
    ["Media library", "/dashboard/media", "media"], ["Manage posts", "/dashboard/posts", "posts"], ["Analytics", "/dashboard/analytics", "analytics"], ["Auto-reply", "/dashboard/reply", "reply"],
  ] },
  { label: "Workspace", links: [
    ["Social accounts", "/dashboard/accounts", "accounts"], ["Members", "/dashboard/members", "members"], ["Billing", "/dashboard/billing", "billing"], ["Account & security", "/dashboard/security", "security"],
  ] },
];

export function Shell(props: { active: string; children: React.ReactNode }) {
  const [workspaces, setWorkspaces] = useState<{ id: string; name: string }[]>([]);
  const [current, setCurrent] = useState<string>("");
  const [isAdmin, setIsAdmin] = useState(false);
  const [theme, setTheme] = useState<Theme>("light");

  useEffect(() => {
    setCurrent(auth.workspace ?? "");
    setTheme(currentTheme());
    api.isAdmin().then(setIsAdmin);
    api.listWorkspaces().then((ws) => setWorkspaces(ws.map((w) => ({ id: w.id, name: w.name })))).catch(() => undefined);
  }, []);

  function switchWorkspace(id: string) {
    auth.workspace = id;
    setCurrent(id);
    window.location.reload(); // reload the page's data for the new workspace
  }
  function toggleTheme() {
    const next: Theme = theme === "dark" ? "light" : "dark";
    document.documentElement.dataset.theme = next;
    try { localStorage.setItem(THEME_KEY, next); } catch { /* storage unavailable: this visit only */ }
    setTheme(next);
  }
  const isActive = (href: string) => (props.active === "dashboard" ? href === "/dashboard" : href.endsWith(`/${props.active}`) || href === `/${props.active}`);
  const sections = isAdmin ? [...SECTIONS, { label: "Platform", links: [["Admin", "/admin", "admin"] as [string, string, string]] }] : SECTIONS;

  return (
    <main className="dashboard">
      <aside>
        <div className="brand">adstools</div>
        {workspaces.length > 1 && (
          <select className="ws-switch" value={current} onChange={(e) => switchWorkspace(e.target.value)} aria-label="Switch workspace">
            {workspaces.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}
          </select>
        )}
        <nav aria-label="Main">
          {sections.map((s) => (
            <div key={s.label} style={{ display: "contents" }}>
              <div className="nav-label">{s.label}</div>
              {s.links.map(([label, href, icon]) => (
                <a key={href} href={href} className={isActive(href) ? "active" : ""} aria-current={isActive(href) ? "page" : undefined}>
                  <Icon name={icon} />{label}
                </a>
              ))}
            </div>
          ))}
        </nav>
        <div className="aside-foot">
          <button type="button" className="theme-toggle" onClick={toggleTheme} aria-label={`Switch to ${theme === "dark" ? "light" : "dark"} theme`}>
            <span>{theme === "dark" ? "Dark" : "Light"} theme</span>
            <span style={{ width: 18, height: 18, display: "inline-flex" }}><Icon name={theme === "dark" ? "moon" : "sun"} /></span>
          </button>
        </div>
      </aside>
      <section className="content">{props.children}</section>
    </main>
  );
}
