"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { api, auth, ApiError } from "../../lib/api";
import { Shell } from "../shell";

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

  return (
    <Shell active="billing">
      <div className="head">
        <div>
          <span className="eyebrow">WORKSPACE</span>
          <h1>Billing</h1>
        </div>
      </div>
      <p className="muted">
        Choose a payment method, then a plan. Each gateway activates once its keys are configured on the server.
      </p>
      <div style={{ display: "flex", gap: 8, alignItems: "center", margin: "8px 0 4px" }}>
        <span className="mini">Pay with:</span>
        <select value={gateway} onChange={(e) => setGateway(e.target.value)} style={{ width: "auto" }}>
          <option value="stripe">Stripe (card)</option>
          <option value="paypal">PayPal</option>
          <option value="payway">ABA PayWay</option>
        </select>
      </div>
      {error && <p className="err">{error}</p>}
      <div className="cards" style={{ gridTemplateColumns: "repeat(3,1fr)", marginTop: 10 }}>
        {plans.map((p) => (
          <article key={p.code} className="stat">
            <p style={{ textTransform: "uppercase", letterSpacing: ".1em" }}>{p.name}</p>
            <strong style={{ fontSize: 26 }}>{money(p.priceCents)}</strong>
            <ul className="mini" style={{ paddingLeft: 16, marginTop: 10 }}>
              {p.features.map((f) => (
                <li key={f.key}>
                  {f.key.replace(/_/g, " ")}: {f.limit === null ? "unlimited" : f.limit}
                </li>
              ))}
            </ul>
            {p.priceCents > 0 && (
              <button style={{ marginTop: 12 }} disabled={busy === p.code} onClick={() => upgrade(p.code)}>
                {busy === p.code ? "Starting…" : `Upgrade to ${p.name}`}
              </button>
            )}
          </article>
        ))}
      </div>
    </Shell>
  );
}
