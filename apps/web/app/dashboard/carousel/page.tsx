"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { api, auth, ApiError } from "../../lib/api";
import { Shell } from "../shell";
import { AddMedia, MediaRow, mediaBusy, readyIds, startUpload, type MediaItem } from "../add-media";
import { CarouselAdEditor } from "./ad-editor";

/**
 * Carousel Editor. Slides are ordered MediaAssets (images/videos) stored via
 * PostMedia; the backend enforces each platform's real API limits before it
 * queues anything. Mirror of the shared capability table for instant feedback.
 */
const CAP: Record<string, { min: number; max: number; image: boolean; video: boolean; mixed: boolean; note: string }> = {
  facebook: { min: 2, max: 10, image: true, video: false, mixed: false, note: "Up to 10 photos. Videos and buttons: use the \"Carousel ad\" tab." },
  instagram: { min: 2, max: 10, image: true, video: true, mixed: true, note: "2–10 items, photos and videos can be mixed." },
  tiktok: { min: 2, max: 35, image: true, video: false, mixed: false, note: "Photo carousel only (2–35 images)." },
  youtube: { min: 0, max: 0, image: false, video: false, mixed: false, note: "YouTube has no carousel." },
  x: { min: 2, max: 4, image: true, video: false, mixed: false, note: "Up to 4 images." },
};
const PUBLISHABLE = new Set(["facebook", "instagram"]); // adapters wired today

function validate(platform: string, types: string[]): string[] {
  const cap = CAP[platform];
  if (!cap) return [`${platform} is not supported.`];
  const errs: string[] = [];
  if (cap.max === 0) return [`${platform} does not support carousels.`];
  if (types.length < cap.min) errs.push(`needs at least ${cap.min} slides`);
  if (types.length > cap.max) errs.push(`allows at most ${cap.max} slides`);
  const img = types.includes("image"), vid = types.includes("video");
  if (vid && !cap.video) errs.push(platform === "facebook" ? "no organic video carousel on Facebook — post each video as its own video post (Create post → Video)" : "supports images only");
  if (img && vid && !cap.mixed) errs.push("can't mix images and videos");
  return errs;
}

export default function CarouselPage() {
  const router = useRouter();
  // "Post" publishes an organic carousel; "Carousel ad" creates a paused ad with buttons in an ad account.
  const [mode, setMode] = useState<"post" | "ad">("post");
  useEffect(() => { if (new URLSearchParams(window.location.search).get("mode") === "ad") setMode("ad"); }, []);
  const [profiles, setProfiles] = useState<{ id: string; name: string; platform: string }[]>([]);
  const [targets, setTargets] = useState<Set<string>>(new Set());
  const [slides, setSlides] = useState<MediaItem[]>([]);
  const [caption, setCaption] = useState("");
  const [hashtag, setHashtag] = useState("");
  const [schedule, setSchedule] = useState(false);
  const [when, setWhen] = useState("");
  const [busy, setBusy] = useState("");
  const [msg, setMsg] = useState<{ t: "err" | "ok"; m: string } | null>(null);
  const dragFrom = useRef<number | null>(null);

  useEffect(() => {
    if (!auth.access || !auth.workspace) { router.push("/login"); return; }
    api.listAccounts(auth.workspace).then((accts) => {
      const ps = accts.flatMap((a) => a.profiles.map((p) => ({ id: p.id, name: p.name, platform: a.provider.toLowerCase() })));
      setProfiles(ps);
      if (ps[0]) setTargets(new Set([ps[0].id]));
    });
  }, [router]);

  const selectedPlatforms = useMemo(
    () => [...new Set(profiles.filter((p) => targets.has(p.id)).map((p) => p.platform))],
    [profiles, targets],
  );
  const types = slides.map((s) => s.type);
  const perPlatform = selectedPlatforms.map((pl) => ({ pl, errors: validate(pl, types), publishable: PUBLISHABLE.has(pl) }));

  const move = (from: number, to: number) => setSlides((xs) => { if (to < 0 || to >= xs.length) return xs; const c = [...xs]; const [s] = c.splice(from, 1); c.splice(to, 0, s!); return c; });
  const remove = (i: number) => setSlides((xs) => xs.filter((_, j) => j !== i));
  /* ---- submit ---- */
  async function go(draft: boolean) {
    setMsg(null);
    if (targets.size === 0) return setMsg({ t: "err", m: "Choose at least one account." });
    if (slides.length < 2) return setMsg({ t: "err", m: "A carousel needs at least 2 slides." });
    if (mediaBusy(slides)) return setMsg({ t: "err", m: "Wait for your files to finish uploading." });
    if (slides.some((x) => x.status !== "ready")) return setMsg({ t: "err", m: "Remove the slides that couldn't be added (marked in red or yellow)." });
    const blocking = perPlatform.filter((p) => !p.publishable || p.errors.length);
    if (!draft && blocking.length) return setMsg({ t: "err", m: `Fix: ${blocking.map((b) => `${b.pl} (${b.publishable ? b.errors.join(", ") : "not connected"})`).join("; ")}` });
    if (schedule && (!when || new Date(when).getTime() < Date.now() + 10 * 60000)) return setMsg({ t: "err", m: "Pick a time at least 10 minutes ahead." });
    setBusy(draft ? "draft" : "publish");
    try {
      const ids = readyIds(slides); // already uploaded, in slide order
      const body: Record<string, unknown> = {
        kind: "carousel", socialProfileIds: [...targets], caption: caption || undefined, mediaAssetIds: ids, draft,
      };
      if (!draft && schedule) body.scheduledAt = Math.floor(new Date(when).getTime() / 1000);
      const r = await api.createPost(auth.workspace!, body);
      setMsg({ t: "ok", m: draft ? "Saved as draft." : `Queued carousel to ${r.targets} account(s) — status ${r.status}.` });
      if (!draft) { setSlides([]); setCaption(""); }
    } catch (e) { setMsg({ t: "err", m: e instanceof ApiError ? e.message : "Could not save the carousel" }); }
    finally { setBusy(""); }
  }

  const tabs = (
    <div role="tablist" aria-label="Carousel type" style={{ display: "flex", gap: 6, margin: "4px 0 14px" }}>
      {([["post", "Post (photos / Instagram mix)"], ["ad", "Carousel with buttons"]] as const).map(([m, label]) => (
        <button key={m} role="tab" type="button" aria-selected={mode === m} className={mode === m ? undefined : "ghost"}
          onClick={() => { setMode(m); router.replace(m === "ad" ? "/dashboard/carousel?mode=ad" : "/dashboard/carousel"); }}>{label}</button>
      ))}
    </div>
  );
  if (mode === "ad") {
    return (
      <Shell active="carousel">
        <div className="head"><div className="ph-text"><h1>Carousel editor</h1><p>Swipeable posts: photo carousels for Pages and Instagram, or cards with Follow / Like Page buttons.</p></div></div>
        {tabs}
        <CarouselAdEditor />
      </Shell>
    );
  }

  return (
    <Shell active="carousel">
      <div className="head">
        <div className="ph-text"><h1>Carousel editor</h1><p>Swipeable posts: photo carousels for Pages and Instagram, or cards with Follow / Like Page buttons.</p></div>
        <div style={{ display: "flex", gap: 8 }}>
          <button className="ghost" disabled={!!busy} onClick={() => go(true)}>{busy === "draft" ? "Saving…" : "Save draft"}</button>
          <button disabled={!!busy} onClick={() => go(false)}>{busy === "publish" ? "Publishing…" : schedule ? "Schedule" : "Publish"}</button>
        </div>
      </div>

      {tabs}
      {msg && <p className={msg.t === "err" ? "err" : "ok"}>{msg.m}</p>}

      <div className="two">
        <div>
          <AddMedia items={slides} setItems={setSlides} accept="both" max={35} showList={false} />

          {/* slides (drag to reorder) */}
          {slides.length === 0 ? (
            <p className="muted" style={{ marginTop: 14 }}>No slides yet. Add at least 2 photos or videos above.</p>
          ) : (
            <div style={{ display: "grid", gap: 8, marginTop: 16 }}>
              <div className="mini">{slides.length} slide{slides.length === 1 ? "" : "s"} · drag or use ↑ ↓ to reorder</div>
              {slides.map((s, i) => (
                <MediaRow key={s.key} item={s} index={i} count={slides.length}
                  onUp={() => move(i, i - 1)} onDown={() => move(i, i + 1)} onRemove={() => remove(i)}
                  onUploadOriginal={(f) => void startUpload(f, auth.workspace!, setSlides, s.key)}
                  dragProps={{
                    draggable: true,
                    onDragStart: () => { dragFrom.current = i; },
                    onDragOver: (e) => e.preventDefault(),
                    onDrop: () => { if (dragFrom.current !== null) move(dragFrom.current, i); dragFrom.current = null; },
                    style: { cursor: "grab" },
                  }} />
              ))}
            </div>
          )}

          {/* caption + hashtags */}
          <div className="field" style={{ marginTop: 18 }}>
            <label>Caption</label>
            <textarea rows={3} value={caption} onChange={(e) => setCaption(e.target.value)} style={inp} />
          </div>
          <div style={{ display: "flex", gap: 8, marginTop: 8 }}>
            <input value={hashtag} onChange={(e) => setHashtag(e.target.value)} placeholder="Add a hashtag" style={inp}
              onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); const t = hashtag.trim().replace(/^#/, ""); if (t) setCaption((c) => `${c}${c && !c.endsWith(" ") ? " " : ""}#${t} `); setHashtag(""); } }} />
            <button type="button" style={{ background: "var(--surface-3)", color: "var(--ink)" }} onClick={() => { const t = hashtag.trim().replace(/^#/, ""); if (t) setCaption((c) => `${c}${c && !c.endsWith(" ") ? " " : ""}#${t} `); setHashtag(""); }}>Add #</button>
          </div>
        </div>

        {/* right: targets, validation, preview, schedule */}
        <div style={{ display: "grid", gap: 16 }}>
          <fieldset style={fs}><legend style={lg}>Publish to</legend>
            <div style={{ display: "grid", gap: 6 }}>
              {profiles.map((p) => (
                <label key={p.id} style={{ display: "flex", gap: 9, alignItems: "center", fontWeight: 400 }}>
                  <input type="checkbox" checked={targets.has(p.id)} onChange={() => setTargets((t) => { const n = new Set(t); n.has(p.id) ? n.delete(p.id) : n.add(p.id); return n; })} style={{ width: 17, height: 17 }} />
                  {p.name} <span className="mini">· {p.platform}</span>
                </label>
              ))}
              {profiles.length === 0 && <span className="mini">Connect an account first.</span>}
            </div>
          </fieldset>

          <fieldset style={fs}><legend style={lg}>Platform check</legend>
            {perPlatform.length === 0 ? <span className="mini">Pick accounts to validate.</span> : perPlatform.map((p) => (
              <div key={p.pl} style={{ marginBottom: 8 }}>
                <div style={{ fontWeight: 600, textTransform: "capitalize" }}>{p.pl} {!p.publishable ? <span className="mini" style={{ color: "var(--warn)" }}>· not connected yet</span> : p.errors.length ? <span className="mini" style={{ color: slides.length === 0 ? "var(--muted)" : "var(--danger)" }}>· {p.errors.join(", ")}</span> : <span className="mini" style={{ color: "var(--success)" }}>· ok</span>}</div>
                <div className="mini">{CAP[p.pl]?.note}</div>
              </div>
            ))}
          </fieldset>

          <fieldset style={fs}><legend style={lg}>Live preview</legend>
            <div style={{ display: "flex", gap: 6, overflowX: "auto", padding: 4 }}>
              {slides.length === 0 ? <span className="mini">Slides appear here.</span> : slides.map((s) => (
                <div key={s.key} style={{ flex: "0 0 96px" }}>
                  <div style={{ width: 96, height: 96, borderRadius: 8, overflow: "hidden", background: "var(--surface-2)", display: "grid", placeItems: "center" }}>
                    {s.previewUrl ? (s.type === "video" && s.previewUrl.startsWith("blob:") ? <video src={s.previewUrl} muted style={{ width: "100%", height: "100%", objectFit: "cover" }} /> : <img src={s.previewUrl} alt="" style={{ width: "100%", height: "100%", objectFit: "cover" }} />) : <span>{s.type === "video" ? "🎬" : "🖼️"}</span>}
                  </div>
                </div>
              ))}
            </div>
            {caption && <p style={{ marginTop: 8, whiteSpace: "pre-wrap" }}>{caption}</p>}
          </fieldset>

          <fieldset style={fs}><legend style={lg}>When</legend>
            <label style={{ fontWeight: 400 }}><input type="radio" checked={!schedule} onChange={() => setSchedule(false)} /> Publish now</label>{" "}
            <label style={{ fontWeight: 400 }}><input type="radio" checked={schedule} onChange={() => setSchedule(true)} /> Schedule</label>
            {schedule && <input type="datetime-local" value={when} onChange={(e) => setWhen(e.target.value)} style={{ ...inp, marginTop: 8 }} />}
          </fieldset>
        </div>
      </div>

    </Shell>
  );
}

const inp: React.CSSProperties = { padding: "10px 12px", borderRadius: 9, border: "1px solid var(--border-strong)", background: "var(--surface-2)", color: "var(--ink)", width: "100%" };
const fs: React.CSSProperties = { border: "1px solid var(--border)", borderRadius: 12, padding: 14, margin: 0 };
const lg: React.CSSProperties = { padding: "0 8px", fontWeight: 700 };
