"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { api, auth, ApiError } from "../../lib/api";
import { Shell } from "../shell";

type Data = Awaited<ReturnType<typeof api.analytics>>;

const METRIC_LABELS: Record<string, string> = {
  impressions: "Impressions", reach: "Reach", views: "Views",
  likes: "Likes", comments: "Comments", shares: "Shares", saved: "Saves",
};
const label = (k: string) => METRIC_LABELS[k] ?? k;
const fmt = (n: number) => n.toLocaleString();

/** Tiny dependency-free sparkline. */
function Sparkline({ points }: { points: number[] }) {
  if (points.length < 2) return <div className="mini">not enough data</div>;
  const w = 160, h = 36, max = Math.max(...points, 1), min = Math.min(...points, 0);
  const span = max - min || 1;
  const d = points
    .map((v, i) => `${(i / (points.length - 1)) * w},${h - ((v - min) / span) * h}`)
    .join(" ");
  return (
    <svg viewBox={`0 0 ${w} ${h}`} width="100%" height={h} style={{ display: "block", margin: "6px 0" }}>
      <polyline points={d} fill="none" stroke="var(--feature)" strokeWidth={2} />
    </svg>
  );
}

export default function AnalyticsPage() {
  const router = useRouter();
  const [data, setData] = useState<Data | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);

  const [trends, setTrends] = useState<Awaited<ReturnType<typeof api.analyticsTrends>> | null>(null);
  const load = useCallback(async () => {
    setError(null);
    try {
      setData(await api.analytics(auth.workspace!));
      setTrends(await api.analyticsTrends(auth.workspace!).catch(() => null));
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Failed to load analytics");
    }
  }, []);

  useEffect(() => {
    if (!auth.access || !auth.workspace) { router.push("/login"); return; }
    load();
  }, [router, load]);

  async function refresh() {
    setBusy(true); setError(null); setNote(null);
    try {
      const r = await api.refreshAnalytics(auth.workspace!);
      setNote(`Refreshed ${r.refreshed} post(s)${r.failed ? `, ${r.failed} could not be fetched` : ""}.`);
      await load();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Refresh failed");
    } finally {
      setBusy(false);
    }
  }

  // Which metric columns to show: the union of keys present across rows.
  const columns = useMemo(() => {
    const keys = new Set<string>();
    (data?.rows ?? []).forEach((r) => Object.keys(r.metrics).forEach((k) => keys.add(k)));
    return [...keys];
  }, [data]);

  return (
    <Shell active="analytics">
      <div className="head">
        <div className="ph-text"><h1>Analytics</h1><p>Reach, engagement and trends from each platform's official insights.</p></div>
        <button onClick={refresh} disabled={busy} style={{ width: "auto" }}>
          {busy ? "Refreshing…" : "Refresh from platforms"}
        </button>
      </div>

      {note && <p className="muted">{note}</p>}
      {error && <p className="err">{error}</p>}

      {data && !data.analyticsEnabled && (
        <article className="empty"><h2>Analytics is not in your plan</h2>
          <p className="muted">Upgrade to pull engagement metrics from the platforms.</p></article>
      )}

      {data && Object.keys(data.totals).length > 0 && (
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(130px, 1fr))", gap: 12, marginBottom: 20 }}>
          {Object.entries(data.totals).map(([k, v]) => (
            <div key={k} style={{ border: "1px solid var(--border)", borderRadius: 10, padding: "12px 14px" }}>
              <div className="mini">{label(k)}</div>
              <div style={{ fontSize: 24, fontWeight: 700 }}>{fmt(v)}</div>
            </div>
          ))}
        </div>
      )}

      {trends && trends.series.length > 0 && trends.days.length > 1 && (
        <div style={{ marginBottom: 20 }}>
          <h2 style={{ fontSize: 16 }}>Trends (last {trends.days.length} days)</h2>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))", gap: 12 }}>
            {trends.series.map((s) => (
              <div key={s.metric} style={{ border: "1px solid var(--border)", borderRadius: 10, padding: 12 }}>
                <div className="mini">{label(s.metric)}</div>
                <Sparkline points={s.points.map((p) => p.value)} />
                <div className="mini">{s.points[0]?.date} → {s.points[s.points.length - 1]?.date}</div>
              </div>
            ))}
          </div>
        </div>
      )}

      {!data ? (
        <p className="muted">Loading…</p>
      ) : data.rows.length === 0 ? (
        <p className="muted">No published posts yet. Publish something, then refresh.</p>
      ) : (
        <div style={{ overflowX: "auto" }}>
          <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 14 }}>
            <thead>
              <tr>
                <th style={{ textAlign: "left", padding: "8px 10px" }}>Post</th>
                <th style={{ textAlign: "left", padding: "8px 10px" }}>Where</th>
                {columns.map((c) => <th key={c} style={{ textAlign: "right", padding: "8px 10px" }}>{label(c)}</th>)}
                <th style={{ textAlign: "right", padding: "8px 10px" }}>Updated</th>
              </tr>
            </thead>
            <tbody>
              {data.rows.map((r, i) => (
                <tr key={r.postId + i} style={{ borderTop: "1px solid var(--border)" }}>
                  <td style={{ padding: "8px 10px" }}>{r.caption || <span className="muted">No caption</span>}</td>
                  <td style={{ padding: "8px 10px" }} className="mini">{r.provider} · {r.profile}</td>
                  {columns.map((c) => (
                    <td key={c} style={{ padding: "8px 10px", textAlign: "right" }}>
                      {typeof r.metrics[c] === "number" ? fmt(r.metrics[c]!) : "—"}
                    </td>
                  ))}
                  <td style={{ padding: "8px 10px", textAlign: "right" }} className="mini">
                    {r.fetchedAt ? new Date(r.fetchedAt).toLocaleString() : "never"}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <p className="mini" style={{ marginTop: 16 }}>
        Numbers come straight from each platform&apos;s official insights API at the last refresh. Recovered
        posts without a known media id are not included.
      </p>
    </Shell>
  );
}
