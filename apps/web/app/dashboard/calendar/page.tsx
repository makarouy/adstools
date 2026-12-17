"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { api, auth, ApiError } from "../../lib/api";
import { Shell } from "../shell";

type Item = Awaited<ReturnType<typeof api.calendar>>["items"][number];
type View = "month" | "week" | "day";

const DAY = 86400;
const startOfDay = (d: Date) => { const x = new Date(d); x.setHours(0, 0, 0, 0); return x; };
const addDays = (d: Date, n: number) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };
const fmtDay = (d: Date) => d.toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" });
const sameDay = (a: Date, b: Date) => a.toDateString() === b.toDateString();

/** Visible [from,to] window (unix seconds) for a view anchored on `anchor`. */
function windowFor(view: View, anchor: Date): { from: number; to: number; days: Date[] } {
  if (view === "day") {
    const s = startOfDay(anchor);
    return { from: s.getTime() / 1000, to: s.getTime() / 1000 + DAY - 1, days: [s] };
  }
  if (view === "week") {
    const s = startOfDay(addDays(anchor, -anchor.getDay()));
    const days = Array.from({ length: 7 }, (_, i) => addDays(s, i));
    return { from: s.getTime() / 1000, to: addDays(s, 7).getTime() / 1000 - 1, days };
  }
  // month: pad to whole weeks
  const first = new Date(anchor.getFullYear(), anchor.getMonth(), 1);
  const gridStart = startOfDay(addDays(first, -first.getDay()));
  const days = Array.from({ length: 42 }, (_, i) => addDays(gridStart, i));
  return { from: gridStart.getTime() / 1000, to: addDays(gridStart, 42).getTime() / 1000 - 1, days };
}

const STATUS_COLORS: Record<string, string> = {
  SCHEDULED: "#2563eb", PENDING: "#64748b", PROCESSING: "#d97706",
  PUBLISHED: "#16a34a", PARTIALLY_PUBLISHED: "#ca8a04", FAILED: "#dc2626",
  DRAFT: "#94a3b8", CANCELED: "#9ca3af",
};
const canEdit = (it: Item) =>
  !["PUBLISHED", "PARTIALLY_PUBLISHED", "CANCELED"].includes(it.status) &&
  !it.targets.some((t) => ["SUCCEEDED", "PROCESSING", "NEEDS_RECONCILIATION"].includes(t.jobStatus ?? ""));

export default function CalendarPage() {
  const router = useRouter();
  const [view, setView] = useState<View>("month");
  const [anchor, setAnchor] = useState(() => new Date());
  const [items, setItems] = useState<Item[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [dragItem, setDragItem] = useState<Item | null>(null);
  const [dragOverKey, setDragOverKey] = useState<string | null>(null);

  const win = useMemo(() => windowFor(view, anchor), [view, anchor]);

  const load = useCallback(async () => {
    setItems(null);
    setError(null);
    try {
      const r = await api.calendar(auth.workspace!, win.from, win.to);
      setItems(r.items);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Failed to load calendar");
      setItems([]);
    }
  }, [win.from, win.to]);

  useEffect(() => {
    if (!auth.access || !auth.workspace) { router.push("/login"); return; }
    load();
  }, [router, load]);

  const byDay = useMemo(() => {
    const map = new Map<string, Item[]>();
    (items ?? []).forEach((it) => {
      const key = new Date(it.scheduledFor * 1000).toDateString();
      (map.get(key) ?? map.set(key, []).get(key)!).push(it);
    });
    return map;
  }, [items]);

  async function doReschedule(postId: string, ts: number) {
    if (!ts || Number.isNaN(ts)) { setError("Could not parse that date/time."); return; }
    try {
      await api.rescheduleCalendarPost(auth.workspace!, postId, ts);
      await load();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Reschedule failed");
    }
  }

  async function reschedule(it: Item) {
    const current = new Date(it.scheduledFor * 1000);
    const input = prompt("New date & time (YYYY-MM-DD HH:MM, local):", toLocalInput(current));
    if (!input) return;
    await doReschedule(it.postId, Math.floor(new Date(input.replace(" ", "T")).getTime() / 1000));
  }

  // Drag-and-drop reschedule: dropping an event on another day keeps its
  // time-of-day and moves it to that date. The server still validates the
  // window (≥10 min ahead, per-kind max) and rejects a drop into the past.
  async function dropOnDay(day: Date) {
    const it = dragItem;
    setDragOverKey(null);
    setDragItem(null);
    if (!it) return;
    const orig = new Date(it.scheduledFor * 1000);
    const target = new Date(day);
    target.setHours(orig.getHours(), orig.getMinutes(), 0, 0);
    const ts = Math.floor(target.getTime() / 1000);
    if (ts === it.scheduledFor) return; // dropped on the same day
    await doReschedule(it.postId, ts);
  }

  async function cancel(it: Item) {
    if (!confirm("Cancel this scheduled post? It will not be published.")) return;
    try {
      await api.cancelCalendarPost(auth.workspace!, it.postId);
      await load();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Cancel failed");
    }
  }

  const step = (dir: number) => {
    if (view === "day") setAnchor(addDays(anchor, dir));
    else if (view === "week") setAnchor(addDays(anchor, dir * 7));
    else setAnchor(new Date(anchor.getFullYear(), anchor.getMonth() + dir, 1));
  };

  const title =
    view === "month"
      ? anchor.toLocaleDateString(undefined, { month: "long", year: "numeric" })
      : view === "week"
        ? `Week of ${fmtDay(win.days[0]!)}`
        : fmtDay(win.days[0]!);

  return (
    <Shell active="calendar">
      <div className="head">
        <div className="ph-text"><h1>Content calendar</h1><p>Everything scheduled and published. Drag a post to another day to move it.</p></div>
        <div style={{ display: "flex", gap: 8 }}>
          {(["month", "week", "day"] as View[]).map((v) => (
            <button key={v} className={v === view ? "" : "ghost"} onClick={() => setView(v)} style={{ width: "auto", textTransform: "capitalize" }}>
              {v}
            </button>
          ))}
        </div>
      </div>

      <div style={{ display: "flex", alignItems: "center", gap: 12, marginBottom: 16 }}>
        <button className="ghost" onClick={() => step(-1)} style={{ width: "auto" }}>←</button>
        <button className="ghost" onClick={() => setAnchor(new Date())} style={{ width: "auto" }}>Today</button>
        <button className="ghost" onClick={() => step(1)} style={{ width: "auto" }}>→</button>
        <strong style={{ marginLeft: 8 }}>{title}</strong>
      </div>

      {error && <p className="err">{error}</p>}
      {items === null ? (
        <p className="muted">Loading…</p>
      ) : view === "month" || view === "week" ? (
        <div style={{ display: "grid", gridTemplateColumns: "repeat(7, minmax(0, 1fr))", gap: 6 }}>
          {["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].map((d) => (
            <div key={d} className="mini" style={{ textAlign: "center", fontWeight: 600 }}>{d}</div>
          ))}
          {win.days.map((d) => {
            const dayItems = byDay.get(d.toDateString()) ?? [];
            const dim = view === "month" && d.getMonth() !== anchor.getMonth();
            const key = d.toDateString();
            const isOver = dragOverKey === key;
            return (
              <div
                key={d.toISOString()}
                onDragOver={(e) => { if (dragItem) { e.preventDefault(); if (dragOverKey !== key) setDragOverKey(key); } }}
                onDragLeave={() => { if (dragOverKey === key) setDragOverKey(null); }}
                onDrop={(e) => { e.preventDefault(); void dropOnDay(d); }}
                style={{
                  minHeight: 92, borderRadius: 8, padding: 6,
                  border: isOver ? "2px dashed var(--accent-ink)" : sameDay(d, new Date()) ? "1px solid var(--accent)" : "1px solid var(--border)",
                  background: isOver ? "var(--accent-soft)" : sameDay(d, new Date()) ? "var(--accent-soft)" : "var(--surface-2)",
                  opacity: dim ? 0.5 : 1,
                }}
              >
                <div className="mini" style={{ fontWeight: 600 }}>{d.getDate()}</div>
                {dayItems.map((it) => (
                  <EventChip key={it.postId} it={it} />
                ))}
              </div>
            );
          })}
        </div>
      ) : (
        <div>
          {(byDay.get(win.days[0]!.toDateString()) ?? []).length === 0 ? (
            <p className="muted">Nothing scheduled for this day.</p>
          ) : (
            (byDay.get(win.days[0]!.toDateString()) ?? []).map((it) => (
              <article key={it.postId} className="postrow" style={{ padding: 12, marginBottom: 8 }}>
                <div style={{ display: "flex", justifyContent: "space-between", gap: 12 }}>
                  <div>
                    <div><strong>{new Date(it.scheduledFor * 1000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</strong> · {it.caption || <span className="muted">No caption</span>}</div>
                    <div className="mini">
                      <span style={{ color: STATUS_COLORS[it.status] ?? "#64748b" }}>{it.status}</span>
                      {" · "}{it.kind}{" · "}
                      {it.targets.map((t) => `${t.provider} (${t.profile})`).join(", ")}
                    </div>
                  </div>
                  {canEdit(it) && (
                    <div style={{ display: "flex", gap: 8 }}>
                      <button className="ghost" style={{ width: "auto" }} onClick={() => reschedule(it)}>Reschedule</button>
                      <button className="danger" style={{ width: "auto" }} onClick={() => cancel(it)}>Cancel</button>
                    </div>
                  )}
                </div>
              </article>
            ))
          )}
        </div>
      )}

      <p className="mini" style={{ marginTop: 16 }}>
        Drag an event to another day to reschedule it (its time of day is kept). Only posts
        not yet sent to a provider can be moved or cancelled. Switch to Day view to set an exact time.
      </p>
    </Shell>
  );

  function EventChip({ it }: { it: Item }) {
    const draggable = canEdit(it);
    return (
      <div
        draggable={draggable}
        onDragStart={draggable ? () => setDragItem(it) : undefined}
        onDragEnd={() => { setDragItem(null); setDragOverKey(null); }}
        title={draggable ? `${it.status} · ${it.kind} · drag to another day to reschedule` : `${it.status} · ${it.kind}`}
        style={{
          fontSize: 11, marginTop: 3, padding: "2px 5px", borderRadius: 5, color: "#fff",
          background: STATUS_COLORS[it.status] ?? "#64748b", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis",
          cursor: draggable ? "grab" : "default",
        }}
      >
        {new Date(it.scheduledFor * 1000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })} {it.caption || it.kind}
      </div>
    );
  }
}

function toLocalInput(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
