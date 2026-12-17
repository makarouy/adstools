"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { api, auth, ApiError, type AdCreationView, type AdsSetup } from "../../lib/api";
import { AddMedia, MediaRow, mediaBusy, startUpload, type MediaItem } from "../add-media";

/**
 * Carousel ad editor (Meta Marketing API). Cards come from the shared Add
 * media panel (paste links to import videos, upload, or reuse the library);
 * each card has its own headline, description, link and button. The ad is
 * created PAUSED in the chosen ad account — nothing is spent until someone
 * turns it on in Ads Manager.
 */
type CardText = { headline: string; description: string; link: string; cta: string };

export function CarouselAdEditor() {
  const ws = auth.workspace!;
  // "page_post": the carousel (with Follow / Like Page buttons) is published on the Page — no ad runs.
  // "ad": a PAUSED ad with website buttons, turned on later in Ads Manager.
  const [mode, setMode] = useState<"page_post" | "ad">("page_post");
  const [setup, setSetup] = useState<AdsSetup | null>(null);
  const [loadErr, setLoadErr] = useState<string | null>(null);
  const [accountId, setAccountId] = useState("");
  const [pageId, setPageId] = useState("");
  const [adAccountId, setAdAccountId] = useState("");
  const [slides, setSlides] = useState<MediaItem[]>([]);
  const [text, setText] = useState<Record<string, CardText>>({});
  const [name, setName] = useState("");
  const [primary, setPrimary] = useState("");
  const [link, setLink] = useState("https://");
  const [defaultCta, setDefaultCta] = useState("FOLLOW_PAGE");
  const [autoOrder, setAutoOrder] = useState(true);
  const [endCard, setEndCard] = useState(true);
  const [budget, setBudget] = useState("5");
  const [countries, setCountries] = useState("KH");
  const [ageMin, setAgeMin] = useState("18");
  const [ageMax, setAgeMax] = useState("65");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ t: "err" | "ok"; m: string } | null>(null);
  const [creation, setCreation] = useState<AdCreationView | null>(null);
  const dragFrom = useRef<number | null>(null);

  useEffect(() => {
    api.adsSetup(ws).then((s) => {
      setSetup(s);
      const a = s.accounts.find((x) => x.hasAdsPermission) ?? s.accounts[0];
      if (a) {
        setAccountId(a.socialAccountId);
        setPageId(a.pages[0]?.profileId ?? "");
        setAdAccountId(a.adAccounts?.find((x) => x.status === 1)?.id ?? "");
      }
    }).catch((e) => setLoadErr(e instanceof ApiError ? e.message : "Couldn't load ad settings"));
  }, [ws]);

  // New slides get default card text: their title as headline, the main link and button.
  useEffect(() => {
    setText((t) => {
      const next = { ...t };
      for (const s of slides) {
        if (!next[s.key]) next[s.key] = { headline: (s.label ?? "").replace(/^https?:\/\/\S+$/, "").slice(0, 40), description: "", link: link.length > 8 ? link : "", cta: defaultCta };
      }
      return next;
    });
  }, [slides, link, defaultCta]);

  // Poll the creation until Meta has the paused ad (or says why not).
  useEffect(() => {
    if (!creation || creation.status === "CREATED" || creation.status === "FAILED") return;
    const t = setInterval(() => { api.getAdCreation(ws, creation.id).then(setCreation).catch(() => undefined); }, 3000);
    return () => clearInterval(t);
  }, [creation, ws]);

  const account = setup?.accounts.find((a) => a.socialAccountId === accountId) ?? null;
  const adAccount = account?.adAccounts?.find((a) => a.id === adAccountId) ?? null;
  const page = account?.pages.find((p) => p.profileId === pageId) ?? null;
  const pagePost = mode === "page_post";
  const ctas = (pagePost ? setup?.pagePostCtas : setup?.ctas) ?? [];
  const ctaLabel = (type: string) => [...(setup?.pagePostCtas ?? []), ...(setup?.ctas ?? [])].find((c) => c.type === type)?.label ?? type;
  function switchMode(m: "page_post" | "ad") {
    setMode(m);
    const list = ((m === "page_post" ? setup?.pagePostCtas : setup?.ctas) ?? []).map((c) => c.type);
    const d = m === "page_post" ? "FOLLOW_PAGE" : "LEARN_MORE";
    setDefaultCta(d);
    setText((t) => Object.fromEntries(Object.entries(t).map(([k, c]) => [k, list.includes(c.cta) ? c : { ...c, cta: d }])));
    setCreation(null);
    setMsg(null);
  }
  const L = setup?.limits;
  const setCard = (key: string, patch: Partial<CardText>) => setText((t) => ({ ...t, [key]: { ...t[key]!, ...patch } }));
  const move = (from: number, to: number) => setSlides((xs) => { if (to < 0 || to >= xs.length) return xs; const c = [...xs]; const [s] = c.splice(from, 1); c.splice(to, 0, s!); return c; });

  const blocker = useMemo(() => {
    if (!setup) return null;
    if (setup.accounts.length === 0) return "Connect a Facebook account (Social accounts → Connect Facebook) first.";
    if (!setup.adsPermissionEnabled) return "Creating ads needs Meta's ads_management permission. An admin enables it in Admin → Integrations → Meta scopes (after Meta approves it for the app); then refresh the Facebook account's permissions.";
    if (account && !account.hasAdsPermission) return `"${account.name}" hasn't granted ads_management yet. Open Social accounts and refresh this account's permissions, then come back.`;
    if (account?.error) return account.error;
    if (account && account.adAccounts && account.adAccounts.length === 0) return `"${account.name}" has no ad accounts. Create one in Meta Business Suite, or connect the Facebook account that has one.`;
    return null;
  }, [setup, account]);

  async function create() {
    setMsg(null);
    if (blocker) return setMsg({ t: "err", m: blocker });
    if (!adAccount || !page) return setMsg({ t: "err", m: "Choose a Page and an ad account." });
    if (mediaBusy(slides)) return setMsg({ t: "err", m: "Wait for your files to finish importing or uploading." });
    if (slides.some((s) => s.status !== "ready" || !s.assetId)) return setMsg({ t: "err", m: "Remove the cards whose media couldn't be added (marked in red or yellow)." });
    setBusy(true);
    try {
      const r = await api.createCarouselAd(ws, {
        socialAccountId: accountId, pageProfileId: pageId, adAccountId,
        spec: {
          mode,
          name: name.trim() || `${pagePost ? "Page carousel" : "Carousel ad"} ${new Date().toLocaleDateString()}`,
          primaryText: primary, link, autoOrder, endCard,
          ...(pagePost ? {} : {
            dailyBudget: Number(budget), countries: countries.split(/[\s,]+/).map((c) => c.trim().toUpperCase()).filter(Boolean),
            ageMin: Number(ageMin), ageMax: Number(ageMax),
          }),
          cards: slides.map((s) => {
            const t = text[s.key]!;
            return { mediaAssetId: s.assetId!, headline: t.headline, description: t.description || undefined, link: t.link || link, cta: t.cta };
          }),
        },
      });
      setCreation(r);
      const doing = pagePost ? "Publishing the carousel on your Page…" : "Creating the paused ad in your ad account…";
      setMsg({ t: "ok", m: r.warnings.length ? `${doing} Note: ${r.warnings.join(" ")}` : doing });
    } catch (e) {
      setMsg({ t: "err", m: e instanceof ApiError ? e.message : pagePost ? "Couldn't publish the carousel" : "Couldn't create the ad" });
    } finally {
      setBusy(false);
    }
  }

  if (loadErr) return <p className="err">{loadErr}</p>;
  if (!setup) return <p className="muted">Loading ad accounts…</p>;
  const domain = (() => { try { return new URL(link).hostname.replace(/^www\./, ""); } catch { return ""; } })();
  const creating = creation && creation.status !== "CREATED" && creation.status !== "FAILED";

  return (
    <>
      <div className="segmented" role="radiogroup" aria-label="How to post the carousel" style={{ marginBottom: 12 }}>
        <button type="button" role="radio" aria-checked={pagePost} className={pagePost ? "on" : ""} onClick={() => switchMode("page_post")}>Publish to Page · no ad</button>
        <button type="button" role="radio" aria-checked={!pagePost} className={!pagePost ? "on" : ""} onClick={() => switchMode("ad")}>Paused ad · website buttons</button>
      </div>
      <div className="head" style={{ marginTop: 4 }}>
        <p className="mini" style={{ margin: 0, maxWidth: 640 }}>
          {pagePost
            ? <>Published straight to your Page as a normal post — no campaign or ad is created and nothing is spent. Buttons: <strong>Follow</strong> or <strong>Like Page</strong> (they always point to your own Page) or none. Meta builds the carousel in your ad account, then adstools publishes it; if Meta doesn't allow that, you'll see why and nothing is posted.</>
            : <>A Facebook carousel ad with a button on every card. It's created <strong>paused</strong> in your ad account: review it and turn it on in Ads Manager — nothing is spent before that.</>}
        </p>
        <button disabled={busy || !!creating || !!blocker} onClick={() => void create()}>
          {busy || creating ? (pagePost ? "Publishing…" : "Creating…") : pagePost ? "Publish to Page" : "Create paused ad"}
        </button>
      </div>
      {blocker && <p className="err" data-status="ads-blocker">{blocker}</p>}
      {msg && <p className={msg.t === "err" ? "err" : "ok"}>{msg.m}</p>}
      {creation && (
        <div className="import-bar" data-status={`ad-${creation.status.toLowerCase()}`} style={{ marginTop: 0, marginBottom: 14 }}>
          <span>
            <strong>{creation.name}</strong> ·{" "}
            {creation.status === "CREATED" ? <span style={{ color: "var(--success)" }}>{creation.mode === "page_post" ? "Published on the Page" : "Paused ad created"}</span>
              : creation.status === "FAILED" ? <span style={{ color: "var(--danger)" }}>Failed: {creation.error}</span>
                : <span style={{ color: "var(--accent-ink)" }}>{creation.step ?? "Queued"}{creation.error ? ` (retrying: ${creation.error})` : ""}</span>}
          </span>
          {creation.adsManagerUrl && <a className="mini-btn" href={creation.adsManagerUrl} target="_blank" rel="noreferrer">Open in Ads Manager</a>}
          {creation.postUrl && <a className="mini-btn" href={creation.postUrl} target="_blank" rel="noreferrer">View post</a>}
        </div>
      )}

      <div className="two">
        <div>
          <fieldset style={fs}><legend style={lg}>Account</legend>
            <div style={{ display: "grid", gap: 8, gridTemplateColumns: "repeat(auto-fit,minmax(180px,1fr))" }}>
              <label className="mini">Facebook account
                <select value={accountId} onChange={(e) => { const a = setup.accounts.find((x) => x.socialAccountId === e.target.value); setAccountId(e.target.value); setPageId(a?.pages[0]?.profileId ?? ""); setAdAccountId(a?.adAccounts?.find((x) => x.status === 1)?.id ?? ""); }} style={inp}>
                  {setup.accounts.map((a) => <option key={a.socialAccountId} value={a.socialAccountId}>{a.name}{a.hasAdsPermission ? "" : " (needs ads permission)"}</option>)}
                </select>
              </label>
              <label className="mini">Page (shown as the advertiser)
                <select value={pageId} onChange={(e) => setPageId(e.target.value)} style={inp}>
                  {(account?.pages ?? []).map((p) => <option key={p.profileId} value={p.profileId}>{p.name}</option>)}
                </select>
              </label>
              <label className="mini">{pagePost ? "Ad account (builds the carousel; nothing is spent)" : "Ad account"}
                <select value={adAccountId} onChange={(e) => setAdAccountId(e.target.value)} style={inp} disabled={!account?.adAccounts?.length}>
                  {(account?.adAccounts ?? []).map((a) => <option key={a.id} value={a.id} disabled={a.status !== 1}>{a.name} · {a.currency}{a.status !== 1 ? " (not active)" : ""}</option>)}
                </select>
              </label>
            </div>
          </fieldset>

          <div style={{ marginTop: 14 }}>
            <AddMedia items={slides} setItems={setSlides} accept="both" max={L?.maxCards ?? 10} showList={false} initialTab="urls" />
          </div>

          {slides.length === 0 ? (
            <p className="muted" style={{ marginTop: 14 }}>No cards yet. Paste video links, upload, or pick from Recent — 2 to 10 cards.</p>
          ) : (
            <div style={{ display: "grid", gap: 10, marginTop: 16 }}>
              <div className="mini">{slides.length} card{slides.length === 1 ? "" : "s"} · drag or use ↑ ↓ to reorder</div>
              {slides.map((s, i) => {
                const t = text[s.key] ?? { headline: "", description: "", link: "", cta: defaultCta };
                return (
                  <div key={s.key} style={{ border: "1px solid var(--border)", borderRadius: 12, padding: 8 }} data-status={`ad-card-${i + 1}`}>
                    <MediaRow item={s} index={i} count={slides.length}
                      onUp={() => move(i, i - 1)} onDown={() => move(i, i + 1)} onRemove={() => setSlides((xs) => xs.filter((_, j) => j !== i))}
                      onUploadOriginal={(f) => void startUpload(f, ws, setSlides, s.key)}
                      dragProps={{ draggable: true, onDragStart: () => { dragFrom.current = i; }, onDragOver: (e) => e.preventDefault(), onDrop: () => { if (dragFrom.current !== null) move(dragFrom.current, i); dragFrom.current = null; }, style: { cursor: "grab" } }} />
                    <div style={{ display: "grid", gap: 8, gridTemplateColumns: "repeat(auto-fit,minmax(200px,1fr))", padding: "8px 4px 2px" }}>
                      <label className="mini">Headline <span style={{ color: t.headline.length > (L?.headlineRecommended ?? 40) ? "var(--warn)" : undefined }}>({t.headline.length}/{L?.headlineRecommended ?? 40})</span>
                        <input value={t.headline} maxLength={L?.headlineMax ?? 255} onChange={(e) => setCard(s.key, { headline: e.target.value })} style={inp} placeholder="e.g. New spring collection" />
                      </label>
                      <label className="mini">Description (optional)
                        <input value={t.description} maxLength={L?.descriptionMax ?? 255} onChange={(e) => setCard(s.key, { description: e.target.value })} style={inp} placeholder="e.g. Free delivery" />
                      </label>
                      <label className="mini">Card link
                        <input value={t.link} onChange={(e) => setCard(s.key, { link: e.target.value })} style={inp} placeholder={link} />
                      </label>
                      <label className="mini">Button
                        <select value={t.cta} onChange={(e) => setCard(s.key, { cta: e.target.value })} style={inp}>
                          {ctas.map((c) => <option key={c.type} value={c.type}>{c.label} · {c.labelKm}</option>)}
                        </select>
                      </label>
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          <fieldset style={{ ...fs, marginTop: 16 }}><legend style={lg}>{pagePost ? "Post" : "Ad"}</legend>
            <div style={{ display: "grid", gap: 10 }}>
              {!pagePost && (
                <label className="mini">Ad name (for Ads Manager)
                  <input value={name} onChange={(e) => setName(e.target.value)} style={inp} placeholder="Spring launch — carousel" />
                </label>
              )}
              <label className="mini">{pagePost ? "Post text" : "Primary text"} <span style={{ color: primary.length > (L?.primaryTextRecommended ?? 125) ? "var(--warn)" : undefined }}>({primary.length}/{L?.primaryTextRecommended ?? 125} shown before "See more")</span>
                <textarea rows={3} value={primary} maxLength={L?.primaryTextMax ?? 2000} onChange={(e) => setPrimary(e.target.value)} style={inp} />
              </label>
              <div style={{ display: "grid", gap: 8, gridTemplateColumns: "2fr 1fr" }}>
                <label className="mini">Website link (end card and default for cards)
                  <input value={link} onChange={(e) => setLink(e.target.value)} style={inp} />
                </label>
                <label className="mini">Default button
                  <select value={defaultCta} onChange={(e) => { const v = e.target.value; setDefaultCta(v); setText((t) => Object.fromEntries(Object.entries(t).map(([k, c]) => [k, { ...c, cta: v }]))); }} style={inp}>
                    {ctas.map((c) => <option key={c.type} value={c.type}>{c.label}</option>)}
                  </select>
                </label>
              </div>
              <label className="mini" style={{ display: "flex", gap: 8, alignItems: "center" }}><input type="checkbox" checked={autoOrder} onChange={(e) => setAutoOrder(e.target.checked)} style={{ width: "auto" }} /> Show the best-performing cards first (Meta decides the order)</label>
              <label className="mini" style={{ display: "flex", gap: 8, alignItems: "center" }}><input type="checkbox" checked={endCard} onChange={(e) => setEndCard(e.target.checked)} style={{ width: "auto" }} /> Add a last card with your Page picture and "See more at {domain || "your site"}"</label>
            </div>
          </fieldset>

          {!pagePost && <fieldset style={{ ...fs, marginTop: 16 }}><legend style={lg}>Budget and audience</legend>
            <div style={{ display: "grid", gap: 8, gridTemplateColumns: "repeat(auto-fit,minmax(130px,1fr))" }}>
              <label className="mini">Daily budget ({adAccount?.currency ?? "—"})
                <input type="number" min="0.01" step="0.01" value={budget} onChange={(e) => setBudget(e.target.value)} style={inp} />
              </label>
              <label className="mini">Countries
                <input value={countries} onChange={(e) => setCountries(e.target.value)} style={inp} placeholder="KH, TH" />
              </label>
              <label className="mini">Age from
                <input type="number" min="18" max="65" value={ageMin} onChange={(e) => setAgeMin(e.target.value)} style={inp} />
              </label>
              <label className="mini">to
                <input type="number" min="18" max="65" value={ageMax} onChange={(e) => setAgeMax(e.target.value)} style={inp} />
              </label>
            </div>
            <p className="mini" style={{ marginBottom: 0 }}>Campaign goal: Traffic (link clicks to your website). Meta checks the minimum budget for your currency.</p>
          </fieldset>}
        </div>

        {/* Live preview: how the ad reads in the Facebook feed */}
        <div>
          <fieldset style={fs}><legend style={lg}>Live preview</legend>
            <div style={{ background: "#fff", color: "#050505", borderRadius: 10, padding: "12px 0 10px", fontFamily: "system-ui, sans-serif" }} data-status="ad-preview">
              <div style={{ display: "flex", gap: 8, alignItems: "center", padding: "0 12px" }}>
                <span style={{ width: 36, height: 36, borderRadius: "50%", background: "#1877f2", color: "#fff", display: "grid", placeItems: "center", fontWeight: 700 }}>{(page?.name ?? "P").slice(0, 1)}</span>
                <span style={{ lineHeight: 1.2 }}><strong style={{ fontSize: 14 }}>{page?.name ?? "Your Page"}</strong>{pagePost && <span style={{ color: "#1877f2", fontWeight: 600, fontSize: 13 }}> · Follow</span>}<br /><span style={{ fontSize: 12, color: "#65676b" }}>{pagePost ? "Just now" : "Sponsored"} · 🌐</span></span>
              </div>
              <p style={{ fontSize: 14, margin: "8px 12px", whiteSpace: "pre-wrap" }}>
                {primary ? (primary.length > 125 ? <>{primary.slice(0, 125)}… <span style={{ color: "#65676b" }}>See more</span></> : primary) : <span style={{ color: "#8a8d91" }}>Primary text appears here.</span>}
              </p>
              <div style={{ display: "flex", gap: 8, overflowX: "auto", padding: "0 12px 4px", scrollSnapType: "x mandatory" }}>
                {slides.length === 0 && <div style={{ ...cardBox, display: "grid", placeItems: "center", color: "#8a8d91", height: 300 }}>Cards appear here</div>}
                {slides.map((s) => {
                  const t = text[s.key];
                  return (
                    <div key={s.key} style={cardBox}>
                      <div style={{ width: "100%", aspectRatio: "1 / 1", background: "#e4e6eb", position: "relative", display: "grid", placeItems: "center" }}>
                        {s.previewUrl ? (s.type === "video" && s.previewUrl.startsWith("blob:")
                          ? <video src={s.previewUrl} muted loop autoPlay playsInline style={media} />
                          : <img src={s.previewUrl} alt="" style={media} />) : <span style={{ fontSize: 30 }}>{s.type === "video" ? "🎬" : "🖼️"}</span>}
                        {s.type === "video" && <span style={{ position: "absolute", left: 8, bottom: 8, background: "rgba(0,0,0,.6)", color: "#fff", borderRadius: 4, fontSize: 11, padding: "1px 6px" }}>▶ Video</span>}
                      </div>
                      <div style={{ display: "flex", gap: 6, alignItems: "center", padding: "8px 10px", background: "#f0f2f5", minHeight: 58 }}>
                        <div style={{ flex: 1, minWidth: 0 }}>
                          <div style={{ fontWeight: 600, fontSize: 14, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{t?.headline || "Headline"}</div>
                          {t?.description && <div style={{ fontSize: 12, color: "#65676b", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{t.description}</div>}
                        </div>
                        {t && t.cta !== "NO_BUTTON" && <span style={{ background: "#e4e6eb", borderRadius: 6, padding: "6px 10px", fontSize: 13, fontWeight: 600, whiteSpace: "nowrap" }}>{ctaLabel(t.cta)}</span>}
                      </div>
                    </div>
                  );
                })}
                {endCard && slides.length > 0 && (
                  <div style={{ ...cardBox, display: "grid", placeItems: "center", textAlign: "center", background: "#f0f2f5" }}>
                    <div>
                      <span style={{ width: 64, height: 64, borderRadius: "50%", background: "#1877f2", color: "#fff", display: "inline-grid", placeItems: "center", fontWeight: 700, fontSize: 26 }}>{(page?.name ?? "P").slice(0, 1)}</span>
                      <div style={{ fontWeight: 600, marginTop: 10 }}>See more at</div>
                      <div style={{ color: "#65676b", fontSize: 13 }}>{domain || "your site"}</div>
                    </div>
                  </div>
                )}
              </div>
            </div>
            <p className="mini" style={{ marginBottom: 0 }}>Approximate feed preview. Meta's own preview in Ads Manager is final.</p>
          </fieldset>
        </div>
      </div>
    </>
  );
}

const inp: React.CSSProperties = { padding: "9px 11px", borderRadius: 9, border: "1px solid var(--border-strong)", background: "var(--surface-2)", color: "var(--ink)", width: "100%", marginTop: 4 };
const fs: React.CSSProperties = { border: "1px solid var(--border)", borderRadius: 12, padding: 14, margin: 0 };
const lg: React.CSSProperties = { padding: "0 8px", fontWeight: 700 };
const cardBox: React.CSSProperties = { flex: "0 0 240px", width: 240, border: "1px solid #dadde1", borderRadius: 8, overflow: "hidden", background: "#fff", scrollSnapAlign: "start" };
const media: React.CSSProperties = { width: "100%", height: "100%", objectFit: "cover", position: "absolute", inset: 0 };
