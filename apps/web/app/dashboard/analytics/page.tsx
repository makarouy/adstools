"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { api, auth, ApiError } from "../../lib/api";
import { Shell } from "../shell";
import { EmptyState, PageHeader, Panel, StatStrip } from "../ui";

type Data = Awaited<ReturnType<typeof api.analytics>>;

const METRIC_LABELS: Record<string, string> = {
  impressions: "Impressions", reach: "Reach", views: "Views",
  likes: "Likes", comments: "Comments", shares: "Shares", saved: "Saves",
};
const label = (k: string) => METRIC_LABELS[k] ?? k.charAt(0).toUpperCase() + k.slice(1).replace(/_/g, " ");
const fmt = (n: number) => n.toLocaleString();

/** Tiny dependency-free sparkline. */
function Sparkline({ points }: { points: number[] }) {
  if (points.length < 2) return <div className="mini">not enough data</div>;
  const w = 240, h = 56, max = Math.max(...points, 1), min = Math.min(...points, 0);
  const xy = points.map((p, i) => [(i / (points.length - 1)) * w, h - 4 - ((p - min) / (max - min || 1)) * (h - 8)] as const);
  const d = xy.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(" ");
  return (
    <svg viewBox={`0 0 ${w} ${h}`} width="100%" height={h} preserveAspectRatio="none" style={{ display: "block", margin: "8px 0" }} aria-hidden="true">
      <polygon points={`0,${h} ${d} ${w},${h}`} fill="var(--feature)" opacity={0.12} />
      <polyline points={d} fill="none" stroke="var(--feature)" strokeWidth={2} vectorEffect="non-scaling-stroke" />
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
      <PageHeader title="Analytics" description="Reach, engagement and trends from each platform's official insights, as of the last refresh."
        actions={<button onClick={refresh} disabled={busy}>{busy ? "Refreshing…" : "Refresh from platforms"}</button>} />

      {note && <p className="ok">{note}</p>}
      {error && <p className="err">{error}</p>}

      {data && !data.analyticsEnabled && (
        <Panel title="Analytics is not in your plan">
          <EmptyState title="Upgrade to see insights" action={<button onClick={() => router.push("/dashboard/billing")}>See plans</button>}>
            Paid plans pull engagement numbers from each platform.
          </EmptyState>
        </Panel>
      )}

      {data && Object.keys(data.totals).length > 0 && (
        <StatStrip items={Object.entries(data.totals).map(([k, v]) => ({ label: label(k), value: fmt(v) }))} />
      )}

      {trends && trends.series.length > 0 && trends.days.length > 1 && (
        <Panel title={`Trends · last ${trends.days.length} days`}>
          <div className="trend-grid">
            {trends.series.map((s) => (
              <div key={s.metric} className="trend-card">
                <div className="trend-top"><span>{label(s.metric)}</span><strong>{fmt(s.points[s.points.length - 1]?.value ?? 0)}</strong></div>
                <Sparkline points={s.points.map((p) => p.value)} />
                <div className="cell-sub">{s.points[0]?.date} → {s.points[s.points.length - 1]?.date}</div>
              </div>
            ))}
          </div>
        </Panel>
      )}

      <Panel title="Posts" count={data?.rows.length} flush>
        {!data ? <p className="muted" style={{ padding: 18, margin: 0 }}>Loading…</p>
          : data.rows.length === 0 ? <EmptyState title="No published posts yet">Publish something, then refresh.</EmptyState>
          : (
            <div className="table-scroll">
              <table>
                <thead>
                  <tr>
                    <th>Post</th><th>Where</th>
                    {columns.map((c) => <th key={c} className="num">{label(c)}</th>)}
                    <th className="num">Updated</th>
                  </tr>
                </thead>
                <tbody>
                  {data.rows.map((r, i) => (
                    <tr key={r.postId + i}>
                      <td style={{ minWidth: 200 }}>{r.caption || <span className="muted">No caption</span>}</td>
                      <td><span className="cell-sub" style={{ marginTop: 0 }}>{r.provider.charAt(0) + r.provider.slice(1).toLowerCase()} · {r.profile}</span></td>
                      {columns.map((c) => <td key={c} className="num">{typeof r.metrics[c] === "number" ? fmt(r.metrics[c]!) : "—"}</td>)}
                      <td className="num mini" style={{ whiteSpace: "nowrap" }}>{r.fetchedAt ? new Date(r.fetchedAt).toLocaleDateString(undefined, { dateStyle: "medium" }) : "never"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
      </Panel>
      <p className="mini">Numbers come straight from each platform&apos;s official insights API at the last refresh. Recovered posts without a known media id are not included.</p>
    </Shell>
  );
}
