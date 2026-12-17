"use client";

import { useEffect, useState } from "react";
import { api, auth } from "./../lib/api";

export function Shell(props: { active: string; children: React.ReactNode }) {
  const links: [string, string][] = [
    ["Overview", "/dashboard"],
    ["Create post", "/dashboard/create"],
    ["Import from links", "/dashboard/import"],
    ["Calendar", "/dashboard/calendar"],
    ["Carousel", "/dashboard/carousel"],
    ["Media library", "/dashboard/media"],
    ["Manage posts", "/dashboard/posts"],
    ["Analytics", "/dashboard/analytics"],
    ["Auto-reply", "/dashboard/reply"],
    ["Social accounts", "/dashboard/accounts"],
    ["Members", "/dashboard/members"],
    ["Billing", "/dashboard/billing"],
    ["Account & security", "/dashboard/security"],
  ];
  const [workspaces, setWorkspaces] = useState<{ id: string; name: string }[]>([]);
  const [current, setCurrent] = useState<string>("");
  const [isAdmin, setIsAdmin] = useState(false);

  useEffect(() => {
    setCurrent(auth.workspace ?? "");
    api.isAdmin().then(setIsAdmin);
    api.listWorkspaces().then((ws) => setWorkspaces(ws.map((w) => ({ id: w.id, name: w.name })))).catch(() => undefined);
  }, []);

  function switchWorkspace(id: string) {
    auth.workspace = id;
    setCurrent(id);
    window.location.reload(); // reload the page's data for the new workspace
  }

  return (
    <main className="dashboard">
      <aside>
        <div className="brand">adstools</div>
        {workspaces.length > 1 && (
          <select
            value={current}
            onChange={(e) => switchWorkspace(e.target.value)}
            style={{ width: "100%", marginBottom: 12 }}
            aria-label="Switch workspace"
          >
            {workspaces.map((w) => (
              <option key={w.id} value={w.id}>{w.name}</option>
            ))}
          </select>
        )}
        <nav>
          {(isAdmin ? [...links, ["Admin", "/admin"] as [string, string]] : links).map(([label, href]) => (
            <a
              key={href}
              href={href}
              className={
                (props.active === "dashboard" ? href === "/dashboard" : href.endsWith(props.active))
                  ? "active"
                  : ""
              }
            >
              {label}
            </a>
          ))}
        </nav>
      </aside>
      <section className="content">{props.children}</section>
    </main>
  );
}
