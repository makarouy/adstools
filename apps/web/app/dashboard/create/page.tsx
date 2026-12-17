"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { api, auth, ApiError } from "../../lib/api";
import { Shell } from "../shell";
import { AddMedia, mediaBusy, mediaDetails, readyIds, type MediaItem } from "../add-media";

type Account = Awaited<ReturnType<typeof api.listAccounts>>[number];
const KINDS = ["text", "photos", "video", "reel", "story", "carousel"] as const;
type Kind = (typeof KINDS)[number];
const KIND_LABEL: Record<Kind, string> = {
  text: "Text / link",
  photos: "Photos",
  video: "Video",
  reel: "Reel",
  story: "Story",
  carousel: "Carousel",
};
const CTAS = ["", "LEARN_MORE", "SHOP_NOW", "SIGN_UP", "CONTACT_US", "BOOK_TRAVEL", "DOWNLOAD"];
type Card = { link: string; picture: string; title: string };

export default function CreatePage() {
  const router = useRouter();
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [kind, setKind] = useState<Kind>("text");
  const [targetKinds, setTargetKinds] = useState<Record<string, Kind>>({});
  const [carouselMode, setCarouselMode] = useState<"media" | "link">("media");
  const [caption, setCaption] = useState("");
  const [title, setTitle] = useState("");
  const [youtubePrivacy, setYoutubePrivacy] = useState<"public" | "unlisted" | "private">("public");
  const [link, setLink] = useState("");
  const [cta, setCta] = useState("");
  const [firstComment, setFirstComment] = useState("");
  const [media, setMedia] = useState<MediaItem[]>([]);
  // Per-video publish time when several videos become separate posts ("" = use the main setting).
  const [videoTimes, setVideoTimes] = useState<Record<string, string>>({});
  const [cards, setCards] = useState<Card[]>([
    { link: "", picture: "", title: "" },
    { link: "", picture: "", title: "" },
  ]);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [schedule, setSchedule] = useState(false);
  const [when, setWhen] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // Profiles the user chose to publish to despite a failed eligibility check (explicit second click).
  const [overrideBlocked, setOverrideBlocked] = useState("");

  useEffect(() => {
    if (!auth.access || !auth.workspace) {
      router.push("/login");
      return;
    }
    api.listAccounts(auth.workspace).then(setAccounts).catch(() => undefined);
    // Arriving from "Import from links": attach those media, in that order.
    const ids = (new URLSearchParams(window.location.search).get("media") ?? "").split(",").filter((x) => /^[0-9a-f-]{36}$/i.test(x)).slice(0, 20);
    if (ids.length) {
      api.listMedia(auth.workspace).then((all) => {
        const byId = new Map(all.filter((a) => a.status === "READY").map((a) => [a.id, a]));
        const picked: MediaItem[] = ids.flatMap((id, i) => {
          const a = byId.get(id);
          if (!a) return [];
          const type = a.mimeType.startsWith("image") ? "image" : "video";
          return [{ key: `pre${i}_${id}`, label: a.fileName, type, status: "ready", assetId: a.id, previewUrl: a.thumbnail ?? (type === "image" ? a.url ?? undefined : undefined), sizeBytes: a.sizeBytes, durationSec: a.durationSec } as MediaItem];
        });
        if (!picked.length) return;
        const videos = picked.filter((m) => m.type === "video").length;
        setKind(videos === 0 ? "photos" : videos === picked.length ? "video" : "carousel");
        setMedia(picked);
      }).catch(() => undefined);
    }
  }, [router]);

  const profiles = accounts.flatMap((a) =>
    a.profiles.map((p) => ({ id: p.id, name: p.name, account: a.displayName, provider: a.provider, eligibility: p.eligibility })),
  );
  const selectedProfiles = profiles.filter((p) => selected.has(p.id));
  const supportsKind = (provider: string, selectedKind: Kind) => {
    if (selectedKind === "text") return provider === "FACEBOOK";
    if (selectedKind === "carousel") return provider === "FACEBOOK" || provider === "INSTAGRAM";
    if (selectedKind === "photos") return provider === "FACEBOOK" || provider === "INSTAGRAM";
    if (selectedKind === "story") return provider === "FACEBOOK" || provider === "INSTAGRAM";
    return ["FACEBOOK", "INSTAGRAM", "TIKTOK", "YOUTUBE"].includes(provider);
  };
  const effectiveKind = (profileId: string) => targetKinds[profileId] ?? kind;
  const incompatibleProfiles = selectedProfiles.filter((p) => !supportsKind(p.provider, effectiveKind(p.id)) || (effectiveKind(p.id) === "carousel" && carouselMode === "link" && p.provider !== "FACEBOOK"));
  const mediaCarousel = kind === "carousel" && carouselMode === "media";
  const activeKinds = selectedProfiles.map((p) => effectiveKind(p.id));
  const hasStoryTarget = activeKinds.includes("story");
  const hasCaptionTarget = selectedProfiles.length ? activeKinds.some((targetKind) => targetKind !== "story") : kind !== "story";
  const hasPhotoTarget = activeKinds.includes("photos");
  const needsTitle = (selectedProfiles.length ? activeKinds : [kind]).some((targetKind) => targetKind === "video" || targetKind === "reel");
  const needsMedia = (selectedProfiles.length ? activeKinds : [kind]).some((k) =>
    k === "photos" || k === "video" || k === "reel" || k === "story" || (k === "carousel" && carouselMode === "media"),
  );
  const single = activeKinds.includes("reel") || hasStoryTarget || (!selectedProfiles.length && (kind === "reel" || kind === "story"));
  const multiVideo = kind === "video" && media.length > 1;

  function toggle(id: string) {
    const next = new Set(selected);
    next.has(id) ? next.delete(id) : next.add(id);
    setSelected(next);
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setResult(null);
    if (selected.size === 0) return setError("Choose at least one Page.");
    // The last eligibility check (Social accounts → Check permissions) found a blocking problem: say so before submitting.
    const blocked = selectedProfiles.filter((p) => p.eligibility?.canPublish === false);
    const blockedKey = blocked.map((p) => p.id).sort().join(",");
    if (blocked.length && overrideBlocked !== blockedKey) {
      setOverrideBlocked(blockedKey);
      return setError(`The last permission check found problems for ${blocked.map((p) => `${p.name} (${p.eligibility!.problems[0] ?? "see Social accounts"})`).join("; ")}. Fix them in Social accounts → Check permissions and publishing eligibility, or unselect them. If you've fixed it since, submit again to try anyway.`);
    }
    if (incompatibleProfiles.length) {
      return setError(`${kind} is not available for: ${incompatibleProfiles.map((p) => `${p.name} (${p.provider})`).join(", ")}. Remove those targets or choose a compatible format.`);
    }
    if (kind === "text" && !caption.trim() && !link.trim())
      return setError("Write a caption or add a link.");
    if (selectedProfiles.some((profile) => profile.provider === "YOUTUBE") && activeKinds.some((targetKind) => targetKind === "video" || targetKind === "reel") && !title.trim())
      return setError("YouTube videos require a title.");
    if (needsMedia && mediaBusy(media)) return setError("Wait for your files to finish uploading.");
    const mediaIds = readyIds(media);
    if (needsMedia && mediaIds.length === 0) return setError(mediaCarousel ? "Add at least 2 carousel media items first." : `Add ${kind === "photos" ? "photos" : kind === "story" ? "a photo or video" : "a video"} first.`);
    if (kind === "carousel" && carouselMode === "link" && cards.some((c) => !c.link || !c.picture))
      return setError("Each carousel card needs a link and an image link.");
    if (mediaCarousel && media.filter((m) => m.status === "ready").length < 2)
      return setError("A media carousel needs at least 2 ready photos or videos.");
    if (mediaCarousel && selectedProfiles.some((p) => p.provider === "FACEBOOK") && media.some((m) => m.type === "video"))
      return setError("Facebook media carousels support photos only. Remove videos or select Instagram only.");
    if (kind === "video" && media.some((m) => m.status !== "ready")) {
      return setError("Remove the videos that couldn't be added (or upload their original files) before publishing.");
    }
    const tooSoon = (v: string) => !v || new Date(v).getTime() < Date.now() + 10 * 60000;
    if (schedule) {
      if (hasStoryTarget || kind === "story") return setError("Stories cannot be scheduled. Remove Story targets or publish now.");
      if (tooSoon(when) && !(multiVideo && media.every((m) => videoTimes[m.key])))
        return setError("Pick a time at least 10 minutes ahead.");
    }
    if (multiVideo && media.some((m) => videoTimes[m.key] && tooSoon(videoTimes[m.key]!)))
      return setError("Each video's time must be at least 10 minutes ahead.");

    // Several videos → one native video post per video, each with its own time.
    if (multiVideo) {
      setBusy(true);
      const made: string[] = [];
      const failed: string[] = [];
      for (const m of media) {
        const t = videoTimes[m.key] || (schedule ? when : "");
        try {
          await api.createPost(auth.workspace!, {
            kind: "video",
            socialProfileIds: [...selected],
            targetKinds: Object.fromEntries(selectedProfiles.filter((p) => targetKinds[p.id] && targetKinds[p.id] !== "video").map((p) => [p.id, targetKinds[p.id]])),
            caption: caption || undefined,
            title: title || undefined,
            ...(selectedProfiles.some((p) => p.provider === "YOUTUBE") ? { youtubePrivacy } : {}),
            mediaAssetIds: [m.assetId],
            ...(t ? { scheduledAt: Math.floor(new Date(t).getTime() / 1000) } : {}),
          });
          made.push(m.label);
        } catch (err) {
          failed.push(`${m.label}: ${err instanceof ApiError ? err.message : "failed"}`);
        }
      }
      setBusy(false);
      if (made.length) setResult(`Created ${made.length} separate video post${made.length === 1 ? "" : "s"}.`);
      if (failed.length) setError(`Not created — ${failed.join("; ")}`);
      else { setMedia([]); setVideoTimes({}); setCaption(""); setTitle(""); }
      return;
    }
    setBusy(true);
    try {
      const body: Record<string, unknown> = {
        kind,
        socialProfileIds: [...selected],
        targetKinds: Object.fromEntries(selectedProfiles.filter((p) => targetKinds[p.id] && targetKinds[p.id] !== kind).map((p) => [p.id, targetKinds[p.id]])),
        caption: caption || undefined,
        title: title || undefined,
      };
      if (kind === "text") {
        body.link = link || undefined;
        if (link && cta) body.cta = cta;
      }
      if (needsMedia) body.mediaAssetIds = mediaIds;
      if (selectedProfiles.some((p) => p.provider === "YOUTUBE")) body.youtubePrivacy = youtubePrivacy;
      if (kind === "carousel" && carouselMode === "link") body.cards = cards;
      if (!schedule && firstComment) body.firstComment = firstComment;
      if (schedule) body.scheduledAt = Math.floor(new Date(when).getTime() / 1000);

      const r = await api.createPost(auth.workspace!, body);
      setResult(`Queued to ${r.targets} page(s). Status: ${r.status}.`);
      setCaption("");
      setLink("");
      setTitle("");
      setFirstComment("");
      setMedia([]);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not create the post");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Shell active="create">
      <div className="head">
        <div className="ph-text"><h1>Create post</h1><p>Choose a post type, add text and media, pick the accounts, then publish now or schedule.</p></div>
      </div>

      {profiles.length === 0 ? (
        <article className="empty">
          <h2>No Pages yet</h2>
          <p className="muted">Connect a Facebook account first, then publish.</p>
          <button onClick={() => router.push("/dashboard/accounts")}>Connect an account</button>
        </article>
      ) : (
        <form onSubmit={submit} style={{ display: "grid", gap: 18, maxWidth: 760 }}>
          <div className="segmented" role="radiogroup" aria-label="Post type" style={{ flexWrap: "wrap", justifySelf: "start" }}>
            {KINDS.map((k) => (
              <button
                key={k}
                type="button"
                role="radio"
                aria-checked={kind === k}
                className={kind === k ? "on" : ""}
                disabled={selectedProfiles.length > 0 && selectedProfiles.some((p) => !supportsKind(p.provider, k))}
                title={selectedProfiles.length > 0 && selectedProfiles.some((p) => !supportsKind(p.provider, k)) ? "Not supported by one or more selected platforms" : undefined}
                onClick={() => {
                  setKind(k);
                  setTargetKinds({});
                  setMedia([]);
                }}
              >
                {KIND_LABEL[k]}
              </button>
            ))}
          </div>

          {selectedProfiles.some((p) => p.provider === "TIKTOK") && (
            <p className="mini">TikTok posts are currently set to SELF_ONLY by the adapter. Public visibility requires the app to receive the relevant TikTok approval; SocialFlow does not override that restriction.</p>
          )}

          {selectedProfiles.some((p) => p.provider === "YOUTUBE") && (
            <L label="YouTube visibility">
              <select value={youtubePrivacy} onChange={(e) => setYoutubePrivacy(e.target.value as typeof youtubePrivacy)} style={inp}>
                <option value="public">Public</option>
                <option value="unlisted">Unlisted</option>
                <option value="private">Private</option>
              </select>
              <span className="mini">This setting applies to selected YouTube channels. Scheduled videos are kept private until their publish time.</span>
            </L>
          )}

          {needsTitle && (
            <L label="Title">
              <input value={title} onChange={(e) => setTitle(e.target.value)} style={inp} />
            </L>
          )}

          {hasCaptionTarget && (
            <L label="Caption">
              <textarea rows={4} value={caption} onChange={(e) => setCaption(e.target.value)} style={inp} />
            </L>
          )}
          {hasCaptionTarget && hasStoryTarget && (
            <p className="mini">Caption applies to non-Story targets only; Story targets publish without a caption.</p>
          )}

          {kind === "text" && (
            <>
              <L label="Link (optional)">
                <input type="url" value={link} onChange={(e) => setLink(e.target.value)} placeholder="https://" style={inp} />
              </L>
              {link && (
                <L label="Button">
                  <select value={cta} onChange={(e) => setCta(e.target.value)} style={inp}>
                    {CTAS.map((c) => (
                      <option key={c} value={c}>
                        {c ? c.replace("_", " ").toLowerCase() : "No button"}
                      </option>
                    ))}
                  </select>
                </L>
              )}
            </>
          )}

          {kind === "carousel" && (
            <fieldset style={{ border: "1px solid var(--border)", borderRadius: 12, padding: 14 }}>
              <legend style={{ padding: "0 8px" }}>Carousel type</legend>
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                <button type="button" onClick={() => { setCarouselMode("media"); setMedia([]); }} style={{ background: carouselMode === "media" ? "var(--accent)" : "var(--surface-3)" }}>Media Carousel</button>
                <button type="button" onClick={() => { setCarouselMode("link"); setMedia([]); }} style={{ background: carouselMode === "link" ? "var(--accent)" : "var(--surface-3)" }}>Link Carousel</button>
                <a href="/dashboard/carousel?mode=ad" className="mini-btn" style={{ alignSelf: "center" }}>Carousel ad with buttons (videos too) →</a>
              </div>
              <p className="mini">Media Carousel: ordered photos/videos for Instagram; Facebook supports photos only. Link Carousel: Facebook link cards with external image URLs. Buttons (Shop now, Learn more…) and video cards on Facebook are only possible as an ad, created in your ad account.</p>
            </fieldset>
          )}

          {needsMedia && (
            <AddMedia
              items={media}
              setItems={setMedia}
              accept={kind === "video" || kind === "reel" ? "video" : mediaCarousel && selectedProfiles.some((p) => p.provider === "FACEBOOK") ? "image" : (kind === "photos" || hasPhotoTarget) ? "image" : "both"}
              max={kind === "video" ? 20 : single ? 1 : 10}
            />
          )}

          {multiVideo && (
            <fieldset style={{ border: "1px solid var(--border)", borderRadius: 12, padding: 16 }}>
              <legend style={{ padding: "0 8px" }}>Separate video posts</legend>
              <p className="mini" style={{ marginTop: 0 }}>
                Each video is published as its own native video post (Facebook has no organic multi-video post). Leave a time empty to use the setting below.
              </p>
              <div style={{ display: "grid", gap: 8 }}>
                {media.map((m, i) => (
                  <div key={m.key} style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
                    <span style={{ flex: "1 1 220px", minWidth: 0, overflowWrap: "anywhere" }}>
                      {i + 1}. {m.label} <span className="mini">{mediaDetails(m)}</span>
                    </span>
                    <input type="datetime-local" aria-label={`Publish time for ${m.label}`} value={videoTimes[m.key] ?? ""}
                      onChange={(e) => setVideoTimes((t) => ({ ...t, [m.key]: e.target.value }))} style={{ ...inp, width: "auto" }} />
                  </div>
                ))}
              </div>
            </fieldset>
          )}

          {kind === "carousel" && carouselMode === "link" &&
            cards.map((c, i) => (
              <fieldset key={i} style={{ border: "1px solid var(--border)", borderRadius: 12, padding: 14, display: "grid", gap: 8 }}>
                <legend style={{ padding: "0 8px" }}>Card {i + 1}</legend>
                <input placeholder="Card link https://" value={c.link} onChange={(e) => editCard(i, "link", e.target.value)} style={inp} />
                <input placeholder="Image link https://" value={c.picture} onChange={(e) => editCard(i, "picture", e.target.value)} style={inp} />
                <input placeholder="Card title (optional)" value={c.title} onChange={(e) => editCard(i, "title", e.target.value)} style={inp} />
              </fieldset>
            ))}
          {kind === "carousel" && carouselMode === "link" && cards.length < 5 && (
            <button type="button" onClick={() => setCards([...cards, { link: "", picture: "", title: "" }])} style={{ background: "var(--surface-3)", color: "var(--ink)", justifySelf: "start" }}>
              Add card
            </button>
          )}

          {kind !== "story" && !hasStoryTarget && (
            <L label="First comment (optional)">
              <input value={firstComment} onChange={(e) => setFirstComment(e.target.value)} style={inp} />
            </L>
          )}

          {selectedProfiles.length > 0 && (
            <p className="mini">
              Selected platforms: {selectedProfiles.map((p) => p.provider).filter((v, i, a) => a.indexOf(v) === i).join(", ")}.
              {incompatibleProfiles.length > 0 ? ` Current format is incompatible with ${incompatibleProfiles.length} selected target(s).` : " Current format is supported by all selected platforms."}
              {" "}Text and link-card carousel are Facebook-only; media carousel supports Facebook (photos) and Instagram (photos/videos); photo posts and stories support Facebook/Instagram; video posts support all four connected platforms.
            </p>
          )}

          {(kind === "photos" || kind === "story") && selectedProfiles.length > 0 && (
            <fieldset style={{ border: "1px solid var(--border)", borderRadius: 12, padding: 16 }}>
              <legend style={{ padding: "0 8px" }}>Photo / Story format per platform</legend>
              <p className="mini" style={{ marginTop: 0 }}>Choose Photos or Story independently for each Facebook or Instagram target. Stories are single-media and publish immediately.</p>
              <div style={{ display: "grid", gap: 10 }}>
                {selectedProfiles.map((p) => (
                  <label key={p.id} style={{ display: "grid", gridTemplateColumns: "1fr 150px", gap: 12, alignItems: "center", fontWeight: 400 }}>
                    <span>{p.name} <span className="mini">· {p.provider}</span></span>
                    <select value={effectiveKind(p.id)} onChange={(e) => setTargetKinds((current) => ({ ...current, [p.id]: e.target.value as Kind }))} style={inp}>
                      {(["photos", "story"] as Kind[]).filter((option) => supportsKind(p.provider, option)).map((option) => <option key={option} value={option}>{KIND_LABEL[option]}</option>)}
                    </select>
                  </label>
                ))}
              </div>
            </fieldset>
          )}

          {(kind === "video" || kind === "reel") && selectedProfiles.length > 0 && (
            <fieldset style={{ border: "1px solid var(--border)", borderRadius: 12, padding: 16 }}>
              <legend style={{ padding: "0 8px" }}>Format per platform</legend>
              <p className="mini" style={{ marginTop: 0 }}>Choose Video or Reel independently for each selected target. The uploaded video and caption are shared.</p>
              <div style={{ display: "grid", gap: 10 }}>
                {selectedProfiles.map((p) => (
                  <label key={p.id} style={{ display: "grid", gridTemplateColumns: "1fr 150px", gap: 12, alignItems: "center", fontWeight: 400 }}>
                    <span>{p.name} <span className="mini">· {p.provider}</span></span>
                    <select value={effectiveKind(p.id)} onChange={(e) => setTargetKinds((current) => ({ ...current, [p.id]: e.target.value as Kind }))} style={inp}>
                      {(["video", "reel"] as Kind[]).filter((option) => supportsKind(p.provider, option)).map((option) => <option key={option} value={option}>{KIND_LABEL[option]}</option>)}
                    </select>
                  </label>
                ))}
              </div>
            </fieldset>
          )}
          <section aria-label="Post preview" style={{ border: "1px solid var(--border)", borderRadius: 14, padding: 16, display: "grid", gap: 10 }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
              <strong>Content preview</strong>
              <span className="mini">Approximate preview · final layout is controlled by each platform</span>
            </div>
            <div className="mini">
              {selectedProfiles.length
                ? selectedProfiles.map((p) => `${p.name}: ${KIND_LABEL[effectiveKind(p.id)]}`).join(" · ")
                : KIND_LABEL[kind]}
            </div>
            {caption && <p style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere", margin: 0 }}>{caption}</p>}
            {title && <strong>{title}</strong>}
            {link && <a href={link} target="_blank" rel="noreferrer">{link}</a>}
            {media.length > 0 && (
              <div style={{ display: "grid", gridTemplateColumns: `repeat(${Math.min(media.length, 3)}, minmax(0, 1fr))`, gap: 8 }}>
                {media.map((m) => (
                  <div key={m.key} style={{ minWidth: 0, aspectRatio: "1 / 1", borderRadius: 8, overflow: "hidden", background: "var(--surface-3)", display: "grid", placeItems: "center" }}>
                    {m.previewUrl && m.type === "image" ? <img src={m.previewUrl} alt={m.label} style={{ width: "100%", height: "100%", objectFit: "cover" }} />
                      : m.previewUrl && m.type === "video" ? <video src={m.previewUrl} controls muted style={{ width: "100%", height: "100%", objectFit: "cover" }} />
                      : <span>{m.type === "image" ? "🖼" : "🎬"} {m.label}</span>}
                  </div>
                ))}
              </div>
            )}
            {!caption && !title && !link && media.length === 0 && <p className="mini" style={{ margin: 0 }}>Your caption, link and media preview will appear here.</p>}
          </section>

          <fieldset style={{ border: "1px solid var(--border)", borderRadius: 12, padding: 16 }}>
            <legend style={{ padding: "0 8px" }}>Post to</legend>
            <div style={{ display: "grid", gap: 8 }}>
              {profiles.map((p) => (
                <label key={p.id} style={{ display: "flex", gap: 10, alignItems: "center", fontWeight: 400 }}>
                  <input type="checkbox" checked={selected.has(p.id)} onChange={() => toggle(p.id)} style={{ width: 18, height: 18 }} />
                  {p.name} <span style={{ color: "var(--muted)" }}>· {p.account}</span>
                  {p.eligibility?.canPublish === false && (
                    <span data-status="eligibility" className="mini" style={{ color: "var(--warn)" }} title={p.eligibility.problems.join("\n")}>· can't publish — check Social accounts</span>
                  )}
                </label>
              ))}
            </div>
          </fieldset>

          {kind !== "story" && !hasStoryTarget && (
            <div style={{ display: "flex", gap: 18, alignItems: "center", flexWrap: "wrap" }}>
              <label style={{ fontWeight: 400 }}>
                <input type="radio" checked={!schedule} onChange={() => setSchedule(false)} /> Publish now
              </label>
              <label style={{ fontWeight: 400 }}>
                <input type="radio" checked={schedule} onChange={() => setSchedule(true)} /> Schedule
              </label>
              {schedule && (
                <input type="datetime-local" value={when} onChange={(e) => setWhen(e.target.value)} style={{ ...inp, width: "auto" }} />
              )}
            </div>
          )}

          {error && <p className="err">{error}</p>}
          {result && <p className="ok">{result}</p>}
          <button disabled={busy}>
            {busy ? "Publishing…" : multiVideo ? `Create ${media.length} video posts` : schedule ? "Schedule" : "Publish"}
          </button>
        </form>
      )}
    </Shell>
  );

  function editCard(i: number, field: keyof Card, value: string) {
    setCards((cs) => cs.map((c, j) => (j === i ? { ...c, [field]: value } : c)));
  }
}

function L(props: { label: string; children: React.ReactNode }) {
  return (
    <label style={{ display: "grid", gap: 6, fontWeight: 600 }}>
      {props.label}
      {props.children}
    </label>
  );
}

const inp: React.CSSProperties = {
  padding: "11px 12px",
  borderRadius: 9,
  border: "1px solid var(--border-strong)",
  background: "var(--surface-2)",
  color: "var(--ink)",
  fontSize: 15,
  width: "100%",
};
