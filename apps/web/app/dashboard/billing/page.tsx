"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { api, auth, ApiError } from "../../lib/api";
import { Shell } from "../shell";
import { PageHeader, Panel } from "../ui";

type Plan = Awaited<ReturnType<typeof api.plans>>[number];

export default function BillingPage() {
  const router = useRouter();
  const [plans, setPlans] = useState<Plan[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState("");

  useEffect(() => {
    if (!auth.access || !auth.workspace) {
      router.push("/login");
      return;
    }
    api.plans().then(setPlans).catch(() => undefined);
  }, [router]);

  const [gateway, setGateway] = useState("stripe");

  async function upgrade(code: string) {
    setError(null);
    setBusy(code);
    try {
      if (gateway === "stripe") {
        const r = await api.checkout(auth.workspace!, code);
        if (r.url) window.location.href = r.url;
        return;
      }
      const r = await api.checkoutWith(auth.workspace!, code, gateway);
      if (r.url) {
        window.location.href = r.url; // PayPal approval link
      } else if (r.endpoint && r.fields) {
        // PayWay: POST the signed fields to its hosted checkout.
        const form = document.createElement("form");
        form.method = "POST";
        form.action = r.endpoint;
        Object.entries(r.fields).forEach(([k, v]) => {
          const input = document.createElement("input");
          input.type = "hidden"; input.name = k; input.value = String(v);
          form.appendChild(input);
        });
        document.body.appendChild(form);
        form.submit();
      }
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Checkout failed");
    } finally {
      setBusy("");
    }
  }

  const money = (c: number) => (c === 0 ? "Free" : `$${(c / 100).toFixed(0)}/mo`);

  const FEATURE: Record<string, string> = {
    social_accounts: "Social accounts", monthly_posts: "Posts per month", team_members: "Team members",
    ai_credits: "AI credits", analytics: "Analytics",
  };
  const show = (key: string, limit: number | null) =>
    key === "analytics" ? (limit ? "Included" : "Not included") : limit === null ? "Unlimited" : limit.toLocaleString();
  return (
    <Shell active="billing">
      <PageHeader title="Billing" description="Compare plans and upgrade. Each payment method works once its keys are set on the server." />
      {error && <p className="err">{error}</p>}
      <Panel title="Plans" count={plans.length}
        tools={<>
          <label className="mini" htmlFor="gateway" style={{ margin: 0 }}>Pay with</label>
          <select id="gateway" value={gateway} onChange={(e) => setGateway(e.target.value)} style={{ width: "auto" }}>
            <option value="stripe">Stripe (card)</option>
            <option value="paypal">PayPal</option>
            <option value="payway">ABA PayWay</option>
          </select>
        </>}>
        <div className="plan-grid">
          {plans.map((p, i) => (
            <article key={p.code} className={`plan-card ${i === 1 ? "featured" : ""}`}>
              <div className="plan-top">
                <h3>{p.name}</h3>
                {i === 1 && <span className="pill info">Most popular</span>}
              </div>
              <div className="plan-price">{money(p.priceCents)}</div>
              <ul className="plan-list">
                {p.features.map((f) => (
                  <li key={f.key}><span>{FEATURE[f.key] ?? f.key.replace(/_/g, " ")}</span><strong>{show(f.key, f.limit)}</strong></li>
                ))}
              </ul>
              {p.priceCents > 0 ? (
                <button className={i === 1 ? "" : "ghost"} disabled={busy === p.code} onClick={() => upgrade(p.code)}>
                  {busy === p.code ? "Starting…" : `Upgrade to ${p.name}`}
                </button>
              ) : <button className="ghost" disabled>Free forever</button>}
            </article>
          ))}
        </div>
      </Panel>
    </Shell>
  );
}
