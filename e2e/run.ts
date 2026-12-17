/**
 * End-to-end smoke test against a running stack (see the docker-stack CI job).
 *
 * It drives the web app's own API client (apps/web/app/lib/api.ts), so every
 * request uses the exact path and body the UI buttons send. Each step is
 * independent: a failure is recorded and the run continues, then the process
 * exits non-zero if anything failed.
 *
 *   E2E_BASE=http://adstools.test COMPOSE="docker compose -f ... -f ..." tsx e2e/run.ts
 */
import { execSync } from "node:child_process";
import { totp } from "../packages/shared/src/totp";

const BASE = (process.env.E2E_BASE ?? "http://adstools.test").replace(/\/$/, "");
const COMPOSE = process.env.COMPOSE ?? "docker compose";
const ADMIN_EMAIL = process.env.E2E_ADMIN_EMAIL ?? "e2e-admin@example.com";
const PASSWORD = "E2e-password-123!";

// --- browser globals the client expects -------------------------------------
const store = new Map<string, string>();
const g = globalThis as Record<string, unknown>;
g.window = globalThis;
g.localStorage = {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => void store.set(k, String(v)),
  removeItem: (k: string) => void store.delete(k),
  clear: () => store.clear(),
};
g.location = { pathname: "/dashboard", href: "/dashboard" };
process.env.NEXT_PUBLIC_API_URL = `${BASE}/v1`;

type Client = typeof import("../apps/web/app/lib/api");
let c!: Client;

// --- tiny runner -------------------------------------------------------------
const results: { name: string; ok: boolean; detail: string }[] = [];
async function step(name: string, fn: () => Promise<string | void>): Promise<void> {
  try {
    const detail = (await fn()) ?? "";
    results.push({ name, ok: true, detail });
    console.log(`  ok   ${name}${detail ? "  — " + detail : ""}`);
  } catch (e) {
    const detail = e instanceof Error ? e.message : String(e);
    results.push({ name, ok: false, detail });
    console.log(`  FAIL ${name}  — ${detail}`);
  }
}
function expect(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(msg);
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
function sql(q: string): string {
  const oneLine = q.replace(/\s+/g, " ").trim();
  return execSync(`${COMPOSE} exec -T postgres psql -U "\${POSTGRES_USER:-socialflow}" -d "\${POSTGRES_DB:-socialflow}" -tAc ${JSON.stringify(oneLine)}`, {
    encoding: "utf8",
    shell: "/bin/bash",
  }).trim();
}
async function raw(path: string, init: RequestInit = {}, token?: string | null): Promise<Response> {
  const headers = new Headers(init.headers);
  if (init.body) headers.set("Content-Type", "application/json");
  if (token) headers.set("Authorization", `Bearer ${token}`);
  return fetch(`${BASE}/v1${path}`, { ...init, headers });
}
function notServerError(e: unknown): string {
  const m = e instanceof Error ? e.message : String(e);
  expect(!/internal server error|request failed \(5\d\d\)/i.test(m), `server error: ${m}`);
  return m;
}

// 1x1 transparent PNG
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
  "base64",
);

async function main() {
  c = await import("../apps/web/app/lib/api");
  const { api, auth } = c;
  let ws = "";
  let fbProfile = "";
  let igProfile = "";
  let scheduledPostId = "";
  let mediaId = "";

  console.log(`E2E against ${BASE}\n`);

  // --- reachability ----------------------------------------------------------
  await step("API health", async () => {
    const r = await raw("/health");
    expect(r.ok, `status ${r.status}`);
    return (await r.json()).status;
  });
  for (const page of ["/", "/login", "/dashboard", "/dashboard/accounts", "/dashboard/create", "/dashboard/calendar",
    "/dashboard/media", "/dashboard/posts", "/dashboard/scheduled", "/dashboard/page-posts", "/dashboard/analytics", "/dashboard/reply", "/dashboard/members",
    "/dashboard/billing", "/dashboard/carousel", "/dashboard/security", "/admin", "/invite",
    "/verify-email", "/reset-password"]) {
    await step(`web page ${page}`, async () => {
      const r = await fetch(`${BASE}${page}`);
      expect(r.status === 200, `status ${r.status}`);
    });
  }

  // --- auth ------------------------------------------------------------------
  await step("register admin user", async () => {
    auth.save(await api.register({ name: "E2E Admin", email: ADMIN_EMAIL, password: PASSWORD }));
    expect(auth.access, "no access token");
  });
  await step("login", async () => {
    auth.save(await api.login({ email: ADMIN_EMAIL, password: PASSWORD }));
  });
  await step("workspace exists or is created", async () => {
    let list = await api.listWorkspaces();
    if (!list.length) {
      await api.createWorkspace("E2E Workspace");
      list = await api.listWorkspaces();
    }
    expect(list.length >= 1, "no workspace");
    ws = list[0]!.id;
    auth.workspace = ws;
    return `${list.length} workspace(s)`;
  });
  await step("admin: put the workspace on the Business plan", async () => {
    const r = await api.adminSetWorkspacePlan(ws, "business");
    expect(r.plan === "business", JSON.stringify(r));
    const listed = (await api.adminWorkspaces()).find((w) => w.id === ws);
    expect(listed?.plan === "business", `admin list shows plan ${listed?.plan}`);
  });
  await step("admin link check: admin sees it", async () => {
    expect(await api.isAdmin(), "isAdmin() returned false for the admin");
  });
  await step("expired access token is renewed automatically", async () => {
    localStorage.setItem("sf_access", "expired.token.value");
    const list = await api.listWorkspaces();
    expect(list.length >= 1, "no workspaces after refresh");
    expect(auth.access !== "expired.token.value", "token was not replaced");
  });
  await step("account status (/auth/me)", async () => {
    const me = await api.me();
    expect(me.email === ADMIN_EMAIL, `me.email = ${me.email}`);
    expect(!me.twoFactorEnabled, "2FA unexpectedly on");
  });
  await step("2FA: turn on, sign-in needs a code, turn off", async () => {
    const { secret } = await api.twoFactorSetup();
    const on = await api.twoFactorEnable(totp(secret));
    expect(on.backupCodes.length > 0, "no backup codes returned");
    expect((await api.me()).twoFactorEnabled, "/auth/me doesn't show 2FA on");
    try {
      await api.login({ email: ADMIN_EMAIL, password: PASSWORD });
      throw new Error("signed in without a two-factor code");
    } catch (e) {
      expect(/two-factor code required/i.test(String((e as Error).message)), `unexpected: ${(e as Error).message}`);
    }
    auth.save(await api.login({ email: ADMIN_EMAIL, password: PASSWORD, totp: totp(secret) }));
    auth.save(await api.login({ email: ADMIN_EMAIL, password: PASSWORD, totp: on.backupCodes[0]! }));
    await api.twoFactorDisable(totp(secret));
    expect(!(await api.me()).twoFactorEnabled, "2FA still on after disable");
    return `${on.backupCodes.length} backup codes; code + backup-code sign-in both work`;
  });
  await step("password reset request", async () => void (await api.forgotPassword(ADMIN_EMAIL)));

  // --- media storage -----------------------------------------------------------
  let publicUrl = "";
  await step("media: presigned upload to storage", async () => {
    const up = await api.createUpload(ws, { fileName: "e2e.png", mimeType: "image/png", sizeBytes: PNG.length });
    mediaId = up.mediaAssetId;
    await c.uploadToStorage(up.uploadUrl, new File([PNG], "e2e.png", { type: "image/png" }));
    const u = new URL(up.uploadUrl);
    publicUrl = `${u.origin}${u.pathname}`;
    return publicUrl;
  });
  await step("media: finalize marks READY", async () => {
    expect(mediaId, "no media id");
    const f = await api.finalizeUpload(ws, mediaId);
    expect(f.status === "READY", `status ${f.status}`);
  });
  await step("media: listed in library", async () => {
    const list = await api.listMedia(ws);
    expect(list.some((m) => m.id === mediaId && m.status === "READY"), "uploaded file not listed as READY");
  });
  await step("media: public URL serves the file", async () => {
    expect(publicUrl, "no url");
    const r = await fetch(publicUrl);
    expect(r.ok, `status ${r.status}`);
    const body = Buffer.from(await r.arrayBuffer());
    expect(body.equals(PNG), "downloaded bytes differ");
  });
  await step("media: bucket listing is not public", async () => {
    const bucketRoot = publicUrl.split("/").slice(0, 4).join("/") + "/";
    const r = await fetch(bucketRoot);
    expect(r.status === 403, `expected 403, got ${r.status}`);
  });
  await step("media: import from URL (worker → storage), stored intact", async () => {
    const src = "https://raw.githubusercontent.com/github/explore/main/topics/javascript/javascript.png";
    const original = Buffer.from(await (await fetch(src)).arrayBuffer());
    const imp = await api.createImport(ws, src);
    let last = "";
    for (let i = 0; i < 45; i++) {
      const s = await api.getImport(ws, imp.mediaAssetId);
      last = s.status;
      if (s.status === "READY") {
        expect(Number(s.sizeBytes) === original.length, `recorded ${s.sizeBytes} bytes, original is ${original.length}`);
        const stored = Buffer.from(await (await fetch(`${BASE}/adstools-media/workspaces/${ws}/imports/${imp.mediaAssetId}.png`)).arrayBuffer());
        expect(stored.equals(original), `stored file differs (${stored.length} vs ${original.length} bytes)`);
        return `${original.length} bytes, identical`;
      }
      if (s.status === "FAILED") throw new Error(`import failed: ${s.error}`);
      await sleep(2000);
    }
    throw new Error(`import did not finish in 90s (last status ${last})`);
  });

  // --- direct video import (real files → real storage) -------------------------------
  const FIXTURES = process.env.E2E_FIXTURE_BASE;
  const importedVideos: string[] = [];
  if (FIXTURES) {
    for (const [file, mime, duration] of [["sample.mp4", "video/mp4", 3], ["sample.mov", "video/quicktime", 2], ["sample.webm", "video/webm", 2]] as const) {
      await step(`video import: direct ${file.split(".")[1]!.toUpperCase()} → real file in storage`, async () => {
        const src = `${FIXTURES}/${file}`;
        const original = Buffer.from(await (await fetch(src)).arrayBuffer());
        const imp = await api.createImport(ws, src);
        for (let i = 0; i < 45; i++) {
          const st = await api.getImport(ws, imp.mediaAssetId);
          if (st.status === "READY") {
            expect(st.mimeType === mime, `type ${st.mimeType}`);
            expect(st.sizeBytes === original.length, `size ${st.sizeBytes} vs ${original.length}`);
            expect(st.durationSec === (duration ?? null), `duration ${st.durationSec}`);
            const stored = Buffer.from(await (await fetch(st.url!)).arrayBuffer());
            expect(stored.equals(original), "stored file differs from the source");
            // ffprobe in the worker image: real resolution; ffmpeg poster frame stored next to the file.
            expect(st.width === 320 && st.height === 240, `resolution ${st.width}x${st.height}`);
            expect(!!st.thumbnail, "no generated thumbnail");
            const thumb = await fetch(st.thumbnail!);
            const thumbBytes = Buffer.from(await thumb.arrayBuffer());
            expect(thumb.ok && thumbBytes[0] === 0xff && thumbBytes[1] === 0xd8, `thumbnail not a JPEG (HTTP ${thumb.status})`);
            importedVideos.push(imp.mediaAssetId);
            return `${st.format} · ${st.durationSec ?? "?"} s · ${st.width}x${st.height} · ${st.sizeBytes} bytes, identical; poster frame ${thumbBytes.length} bytes`;
          }
          if (st.status === "FAILED" || st.status === "UNSUPPORTED_SOURCE") throw new Error(`${st.status}: ${st.error}`);
          await sleep(2000);
        }
        throw new Error("import did not finish in 90s");
      });
    }
  }
  for (const [name, url, reason] of [
    ["TikTok", "https://www.tiktok.com/@scout2015/video/6718335390845095173", /TikTok's APIs don't provide video files/],
    ["Threads", "https://www.threads.net/@zuck/post/C9xyz12345", /Threads accounts can't be connected/],
    ["CapCut", "https://www.capcut.com/template-detail/7200000000000000000", /CapCut has no public API/],
  ] as const) {
    await step(`video import: ${name} → UNSUPPORTED_SOURCE with reason, nothing downloaded`, async () => {
      const imp = await api.createImport(ws, url);
      for (let i = 0; i < 20; i++) {
        const st = await api.getImport(ws, imp.mediaAssetId);
        if (st.status === "UNSUPPORTED_SOURCE") {
          expect(reason.test(st.error ?? ""), `reason: ${st.error}`);
          expect(st.url === null, "an unsupported source must not have a stored file");
          expect(st.importStatus === "original_required", `importStatus ${st.importStatus}, expected original_required`);
          return;
        }
        if (st.status === "READY") throw new Error("a social link was downloaded");
        if (st.status === "FAILED") throw new Error(`FAILED: ${st.error}`);
        await sleep(1500);
      }
      throw new Error("did not resolve in 30s");
    });
  }

  // YouTube/Facebook go through the media extractor (yt-dlp), which needs the user's rights
  // confirmation. CI never downloads real third-party videos: only the refusal is exercised here;
  // the extractor pipeline is covered by worker tests with a fake yt-dlp.
  for (const url of ["https://www.youtube.com/watch?v=jNQXAC9IVRw", "https://www.facebook.com/watch/?v=1234567890123"]) {
    await step(`video import: ${new URL(url).hostname} without rights confirmation → refused, nothing queued`, async () => {
      try {
        await api.createImport(ws, url);
        throw new Error("imported without rights confirmation");
      } catch (e) {
        expect(/own this video or have the owner's permission/.test((e as Error).message), (e as Error).message);
      }
    });
  }

  // --- carousel ads: setup lists the buttons; nothing is created without a Facebook account with ads_management
  await step("carousel ads: setup lists Meta's buttons; creating without a connected ad-capable account is refused", async () => {
    const s = await api.adsSetup(ws);
    expect(s.ctas.some((c) => c.type === "SHOP_NOW") && s.ctas.some((c) => c.type === "LEARN_MORE"), JSON.stringify(s.ctas.map((c) => c.type)));
    expect(s.limits.maxCards === 10, JSON.stringify(s.limits));
    try {
      await api.createCarouselAd(ws, {
        socialAccountId: "00000000-0000-4000-8000-000000000001", pageProfileId: "00000000-0000-4000-8000-000000000002", adAccountId: "act_1",
        spec: { name: "e2e", primaryText: "x", link: "https://example.com", autoOrder: true, endCard: true, dailyBudget: 5, countries: ["KH"], ageMin: 18, ageMax: 65,
          cards: [{ mediaAssetId: "00000000-0000-4000-8000-000000000003", headline: "a", link: "https://example.com", cta: "SHOP_NOW" }, { mediaAssetId: "00000000-0000-4000-8000-000000000004", headline: "b", link: "https://example.com", cta: "LEARN_MORE" }] },
      });
      throw new Error("an ad was accepted without a Facebook account");
    } catch (e) {
      expect(/Facebook account not found/.test((e as Error).message), (e as Error).message);
    }
    return `${s.ctas.length} buttons; ${s.accounts.length} Facebook account(s)`;
  });

  // --- smart URL import: preview, duplicates, batch status, retry rules ----------------
  await step("smart import: preview detects platforms and normalizes links; private hosts rejected", async () => {
    const direct = FIXTURES ? `${FIXTURES}/sample.mp4` : "https://example.com/clip.mp4";
    const r = await api.previewImports(ws, ["https://youtu.be/jNQXAC9IVRw?si=share", direct, "http://127.0.0.1/x.mp4", "https://www.capcut.com/t/Zs8abc", "https://drive.google.com/file/d/FILEID/view"]);
    const [yt, d, priv, cc, drive] = r.items as any[];
    expect(yt.valid && yt.platform === "youtube" && yt.access === "extractor" && yt.requiresRightsConfirmation, JSON.stringify(yt));
    expect(yt.formats.map((f: { id: string }) => f.id).join() === "mp4-1080,best" && yt.defaultFormatId === "mp4-1080", JSON.stringify(yt.formats));
    expect(yt.normalizedUrl === "https://www.youtube.com/watch?v=jNQXAC9IVRw", yt.normalizedUrl);
    expect(d.valid && d.kind === "direct" && d.mediaType === "video", JSON.stringify(d));
    if (FIXTURES && importedVideos.length) expect(d.existing?.status === "READY", `existing: ${JSON.stringify(d.existing)}`);
    expect(!priv.valid, "a loopback link must be rejected");
    expect(cc.platform === "capcut" && cc.access === "original_file", JSON.stringify(cc));
    expect(drive.cloud === "google_drive" && drive.access === "download", JSON.stringify(drive));
    return `YouTube oEmbed title: ${yt.title ?? "(not available)"}`;
  });
  if (FIXTURES && importedVideos.length) {
    await step("smart import: the same file link again (another form) reuses the existing import", async () => {
      const r = await api.createImports(ws, [`${FIXTURES}/sample.mp4#again`]);
      const it = r.items[0] as any;
      expect(it.ok && it.duplicate && it.mediaAssetId === importedVideos[0], JSON.stringify(it));
    });
    await step("smart import: batch status + retry only for failed imports", async () => {
      const st = await api.getImports(ws, importedVideos);
      expect(st.items.length === importedVideos.length && st.items.every((v) => v.importStatus === "completed"), JSON.stringify(st.items.map((v) => v.importStatus)));
      try {
        await api.retryImport(ws, importedVideos[0]!);
        throw new Error("a completed import was retried");
      } catch (e) {
        expect(/can't be retried/.test((e as Error).message), (e as Error).message);
      }
    });
  }
  await step("smart import: a private/missing file link fails at once with the reason (no retries)", async () => {
    const r = await api.createImports(ws, ["https://raw.githubusercontent.com/github/explore/main/does-not-exist-adstools.mp4"]);
    const it = r.items[0] as any;
    expect(it.ok, JSON.stringify(it));
    for (let i = 0; i < 20; i++) {
      const v = await api.getImport(ws, it.mediaAssetId);
      if (v.importStatus === "failed") {
        expect(/HTTP 404|doesn't exist/.test(v.error ?? ""), `error: ${v.error}`);
        expect(v.canRetry, "a failed import offers Retry");
        return v.error!;
      }
      if (v.importStatus === "completed") throw new Error("a missing file was imported");
      await sleep(1500);
    }
    throw new Error("did not fail within 30s (it should not wait for BullMQ retries)");
  });

  // --- seed connected accounts (OAuth needs real provider apps) -------------------
  await step("seed Facebook + Instagram test accounts", async () => {
    for (const [prov, pid, name, type] of [["FACEBOOK", "e2e-page", "E2E Page", "page"], ["INSTAGRAM", "e2e-ig", "E2E Instagram", "instagram"]]) {
      sql(`WITH a AS (INSERT INTO social_accounts (id, workspace_id, provider, provider_user_id, display_name, status, updated_at)
           VALUES (gen_random_uuid(), '${ws}', '${prov}', 'e2e-user', 'E2E ${prov}', 'ACTIVE', now()) RETURNING id)
           INSERT INTO social_profiles (id, social_account_id, provider_profile_id, name, profile_type)
           SELECT gen_random_uuid(), a.id, '${pid}', '${name}', '${type}' FROM a`);
    }
    const accts = await api.listAccounts(ws);
    fbProfile = accts.find((a) => a.provider === "FACEBOOK")?.profiles[0]?.id ?? "";
    igProfile = accts.find((a) => a.provider === "INSTAGRAM")?.profiles[0]?.id ?? "";
    expect(fbProfile && igProfile, `profiles missing: ${JSON.stringify(accts)}`);
    return `${accts.length} accounts listed`;
  });

  // --- account diagnostics & publishing eligibility ---------------------------------
  await step("diagnostics: Instagram/Facebook eligibility explains why it can't publish", async () => {
    const accts = await api.listAccounts(ws);
    for (const prov of ["INSTAGRAM", "FACEBOOK"]) {
      const a = accts.find((x) => x.provider === prov)!;
      const d = await api.accountDiagnostics(ws, a.id);
      const e = d.profiles[0]?.eligibility;
      expect(e, `${prov}: no eligibility returned`);
      expect(e!.canPublish === false, `${prov}: canPublish ${e!.canPublish} for an account without tokens`);
      expect(e!.checks.some((c) => c.status === "fail" && c.fix), `${prov}: no failing check with a fix`);
    }
    const after = (await api.listAccounts(ws)).find((x) => x.provider === "INSTAGRAM")!;
    expect(after.profiles[0]?.eligibility?.canPublish === false, "eligibility snapshot not stored on the profile");
    return "both report can't publish, with reasons and fixes; snapshot stored";
  });

  await step("diagnostics: YouTube/TikTok without a refresh token can't publish and say to reconnect", async () => {
    for (const [prov, pid, name, type] of [["YOUTUBE", "UCe2e", "E2E Channel", "channel"], ["TIKTOK", "e2e-tt", "E2E TikTok", "tiktok"]]) {
      sql(`WITH a AS (INSERT INTO social_accounts (id, workspace_id, provider, provider_user_id, display_name, status, updated_at)
           VALUES (gen_random_uuid(), '${ws}', '${prov}', 'e2e-${prov.toLowerCase()}', 'E2E ${prov}', 'ACTIVE', now()) RETURNING id)
           INSERT INTO social_profiles (id, social_account_id, provider_profile_id, name, profile_type)
           SELECT gen_random_uuid(), a.id, '${pid}', '${name}', '${type}' FROM a`);
      const a = (await api.listAccounts(ws)).find((x) => x.provider === prov)!;
      const d = await api.accountDiagnostics(ws, a.id);
      const e = d.profiles[0]?.eligibility;
      expect(e?.canPublish === false, `${prov}: canPublish ${e?.canPublish}`);
      const c = e!.checks.find((x) => x.id === "connection");
      expect(c?.status === "fail" && /reconnect/i.test(c.fix ?? ""), `${prov}: ${JSON.stringify(c)}`);
    }
    return "connection check fails with a reconnect fix for both";
  });

  // --- bad input is a client error, never a 500 ---------------------------------------
  await step("malformed ids are rejected with 400, not 500", async () => {
    try {
      await api.createPost(ws, { kind: "text", socialProfileIds: ["not-a-uuid"], caption: "x" });
      throw new Error("accepted a malformed id");
    } catch (e) {
      notServerError(e);
    }
    const r = await raw(`/workspaces/${ws}/posts/not-a-uuid`, {}, auth.access);
    expect(r.status === 400 || r.status === 404, `GET bad post id → ${r.status}`);
  });

  // --- native video post rules ------------------------------------------------------
  if (importedVideos.length >= 2) {
    await step("video post: exactly one video file per post (several → rejected)", async () => {
      try {
        await api.createPost(ws, { kind: "video", socialProfileIds: [fbProfile], caption: "x", mediaAssetIds: importedVideos.slice(0, 2) });
        throw new Error("accepted two videos in one video post");
      } catch (e) {
        expect(/exactly one/i.test((e as Error).message), (e as Error).message);
      }
    });
    await step("video post: an image is not accepted as a video", async () => {
      try {
        await api.createPost(ws, { kind: "video", socialProfileIds: [fbProfile], caption: "x", mediaAssetIds: [mediaId] });
        throw new Error("accepted an image as a video");
      } catch (e) {
        // Rejected either by format preflight or by the one-video rule.
        expect(/exactly one|does not accept image/i.test((e as Error).message), (e as Error).message);
      }
    });
    await step("video post: one imported video → scheduled native video post", async () => {
      const at = Math.floor(Date.now() / 1000) + 86400;
      const p = await api.createPost(ws, { kind: "video", socialProfileIds: [fbProfile], caption: "e2e native video", mediaAssetIds: [importedVideos[0]!], scheduledAt: at });
      expect(p.status === "SCHEDULED", `status ${p.status}`);
    });
  }

  // --- posts, scheduling, calendar -------------------------------------------------
  await step("create draft post", async () => {
    const p = await api.createPost(ws, { kind: "text", socialProfileIds: [fbProfile], caption: "e2e draft", draft: true });
    expect(p.status === "DRAFT", `status ${p.status}`);
  });
  await step("create scheduled Instagram post with media", async () => {
    const at = Math.floor(Date.now() / 1000) + 86400;
    const p = await api.createPost(ws, { kind: "photos", socialProfileIds: [igProfile], caption: "e2e scheduled", mediaAssetIds: [mediaId], scheduledAt: at });
    expect(p.status === "SCHEDULED", `status ${p.status}`);
    scheduledPostId = p.id;
  });
  await step("calendar lists the scheduled post", async () => {
    const now = Math.floor(Date.now() / 1000);
    const cal = await api.calendar(ws, now, now + 7 * 86400);
    expect(cal.items.some((i) => i.postId === scheduledPostId), "post not on calendar");
  });
  await step("calendar reschedule", async () => {
    const at = Math.floor(Date.now() / 1000) + 2 * 86400;
    const r = await api.rescheduleCalendarPost(ws, scheduledPostId, at);
    expect(r.scheduledAt === at, `scheduledAt ${r.scheduledAt}`);
  });
  await step("calendar cancel", async () => {
    const r = await api.cancelCalendarPost(ws, scheduledPostId);
    expect(r.status === "CANCELED", `status ${r.status}`);
  });
  let immediateId = "";
  await step("publish-now post is processed by the worker", async () => {
    const p = await api.createPost(ws, { kind: "text", socialProfileIds: [fbProfile], caption: "e2e publish now" });
    immediateId = p.id;
    // The seeded account has no provider token, so the worker must record a
    // clean failure (not crash, not fake success).
    for (let i = 0; i < 30; i++) {
      const post = (await api.listPosts(ws)).find((x) => x.id === immediateId);
      if (post && ["FAILED", "PUBLISHED", "PARTIALLY_PUBLISHED"].includes(post.status)) {
        expect(post.status === "FAILED", `unexpected status ${post.status}`);
        return "worker marked it FAILED (no provider token), as expected";
      }
      await sleep(2000);
    }
    throw new Error("worker did not process the job within 60s");
  });
  await step("worker is still running", async () => {
    const out = execSync(`${COMPOSE} ps --status running --services`, { encoding: "utf8", shell: "/bin/bash" });
    expect(out.split("\n").includes("worker"), `running services: ${out.trim()}`);
  });
  await step("posts list", async () => {
    const list = await api.listPosts(ws);
    expect(list.length >= 3, `only ${list.length} posts`);
    return `${list.length} posts`;
  });

  // --- analytics -------------------------------------------------------------------
  await step("analytics overview", async () => void (await api.analytics(ws)));
  await step("analytics trends", async () => void (await api.analyticsTrends(ws)));
  await step("analytics refresh", async () => {
    try {
      const r = await api.refreshAnalytics(ws);
      return `refreshed ${r.refreshed}, failed ${r.failed}`;
    } catch (e) {
      return `refused cleanly: ${notServerError(e)}`;
    }
  });

  // --- auto-reply rules --------------------------------------------------------------
  await step("auto-reply rule create / toggle / delete", async () => {
    await api.createRule(ws, { socialProfileId: fbProfile, replyText: "Thanks!", keywords: ["price"], delaySeconds: 0 });
    const rules = await api.listRules(ws);
    expect(rules.length === 1, `${rules.length} rules`);
    await api.toggleRule(ws, rules[0]!.id);
    const after = await api.listRules(ws);
    expect(after[0]!.enabled !== rules[0]!.enabled, "toggle had no effect");
    await api.deleteRule(ws, rules[0]!.id);
    expect((await api.listRules(ws)).length === 0, "rule not deleted");
  });

  // --- members ------------------------------------------------------------------------
  await step("members: list, invite, revoke", async () => {
    const members = await api.listMembers(ws);
    expect(members.some((m) => m.isOwner), "no owner listed");
    const inv = await api.invite(ws, "e2e-member@example.com", "EDITOR");
    expect((await api.listInvites(ws)).some((i) => i.id === inv.id), "invite not listed");
    await api.revokeInvite(ws, inv.id);
    expect(!(await api.listInvites(ws)).some((i) => i.id === inv.id), "invite not revoked");
  });

  // --- billing ------------------------------------------------------------------------
  await step("billing: plans", async () => {
    const plans = await api.plans();
    expect(plans.length > 0, "no plans");
    return plans.map((p) => p.code).join(", ");
  });
  for (const gw of ["stripe", "paypal", "payway"]) {
    await step(`billing: ${gw} checkout without keys fails cleanly`, async () => {
      const plans = await api.plans();
      const paid = plans.find((p) => p.priceCents > 0) ?? plans[0]!;
      try {
        await api.checkoutWith(ws, paid.code, gw);
        return "checkout created";
      } catch (e) {
        return notServerError(e);
      }
    });
  }

  // --- admin ----------------------------------------------------------------------------
  await step("admin overview", async () => {
    const o = await api.adminOverview();
    return `${o.totals.users} users, ${o.totals.posts} posts`;
  });
  await step("admin users / workspaces / reconciliation", async () => {
    await api.adminUsers();
    await api.adminWorkspaces();
    await api.adminReconciliation();
  });
  await step("admin settings save → OAuth connect uses them", async () => {
    await api.adminSettingsSave({ META_APP_ID: "1234567890", META_APP_SECRET: "s", GOOGLE_CLIENT_ID: "g-client", GOOGLE_CLIENT_SECRET: "s", TIKTOK_CLIENT_KEY: "tt-key", TIKTOK_CLIENT_SECRET: "s" });
    const st = await api.adminSettings();
    expect(st.find((s) => s.key === "META_APP_ID")?.configured, "setting not saved");
    expect(!st.some((s) => s.secret && s.value), "a secret value was returned to the browser");
    const fb = await api.connectFacebook(ws);
    expect(fb.authorizeUrl.includes("client_id=1234567890"), fb.authorizeUrl);
    const yt = await api.connectYouTube(ws);
    expect(yt.authorizeUrl.includes("g-client"), yt.authorizeUrl);
    const tt = await api.connectTikTok(ws);
    expect(tt.authorizeUrl.includes("tt-key"), tt.authorizeUrl);
    // Permission re-consent on an existing account: Meta must re-ask declined permissions.
    const fbAcct = (await api.listAccounts(ws)).find((a) => a.provider === "FACEBOOK")!;
    const rc = new URL((await api.reconsentAccount(ws, fbAcct.id)).authorizeUrl);
    expect(rc.searchParams.get("auth_type") === "rerequest", `reconsent URL: ${rc}`);
    expect((rc.searchParams.get("scope") ?? "").includes("instagram_content_publish"), "required scope missing from reconsent");
    await api.adminSettingsSave({ META_APP_ID: "", META_APP_SECRET: "", GOOGLE_CLIENT_ID: "", GOOGLE_CLIENT_SECRET: "", TIKTOK_CLIENT_KEY: "", TIKTOK_CLIENT_SECRET: "" });
  });

  await step("readiness: database, Redis, storage and worker heartbeat are all up", async () => {
    const r = await raw("/health/ready");
    const body = (await r.json()) as { ready: boolean; checks: Record<string, { ok: boolean; detail?: string }> };
    expect(r.status === 200 && body.ready, `ready → ${r.status} ${JSON.stringify(body)}`);
    expect(Object.values(body.checks).every((c) => c.detail === undefined), "public readiness must not expose error details");
  });
  await step("admin deployment: callback URLs match what OAuth sends; readiness detail", async () => {
    const d = await api.adminDeployment();
    const fb = d.callbacks.find((c) => c.url.endsWith("/facebook/callback"));
    expect(fb?.url === `${BASE}/v1/social/facebook/callback`, JSON.stringify(d.callbacks));
    expect(d.callbacks.length === 5, `${d.callbacks.length} callbacks`);
    expect(d.readiness.ready, JSON.stringify(d.readiness));
    return `${d.callbacks.length} callback URLs; worker ${d.readiness.checks.worker.detail}`;
  });
  await step("admin storage check: probe uploaded, fetched anonymously via the public media URL, deleted", async () => {
    const c = await api.adminStorageCheck();
    expect(c.upload.ok, `upload: ${JSON.stringify(c.upload)}`);
    expect(c.publicFetch.ok && c.publicFetch.bytesMatch, `public fetch: ${JSON.stringify(c.publicFetch)}`);
    expect(c.cleanup.ok, `cleanup: ${JSON.stringify(c.cleanup)}`);
    // CI serves plain HTTP on a .test host, which providers can't reach — the check must say so.
    expect(c.warnings.some((w) => /HTTPS/.test(w)), `warnings: ${c.warnings.join(" | ")}`);
    return `public URL ${c.publicUrl} → HTTP ${c.publicFetch.status}`;
  });
  await step("parked TikTok publish: admin recheck → queue → worker status check; never re-published or failed", async () => {
    // A TikTok publish whose result was unclear: TikTok gave publish_id PUBX, then we lost the answer.
    const jobId = sql(`WITH p AS (INSERT INTO posts (id, workspace_id, created_by_id, caption, status, updated_at)
        VALUES (gen_random_uuid(), '${ws}', (SELECT owner_id FROM workspaces WHERE id = '${ws}'), 'e2e parked', 'PROCESSING', now()) RETURNING id),
      t AS (INSERT INTO post_targets (id, post_id, social_profile_id, provider_options, status)
        SELECT gen_random_uuid(), p.id, sp.id, '{"kind":"video"}'::jsonb, 'PROCESSING' FROM p, social_profiles sp WHERE sp.provider_profile_id = 'e2e-tt' RETURNING id)
      INSERT INTO publish_jobs (id, post_target_id, status, idempotency_key, phase, phase_at, provider_container_id, updated_at)
        SELECT gen_random_uuid(), t.id, 'NEEDS_RECONCILIATION', 'pt_e2e_parked', 'tt_publish_started', now(), 'PUBX', now() FROM t RETURNING id`).split("\n")[0]!;
    expect(/^[0-9a-f-]{36}$/.test(jobId), `seed: ${jobId}`);
    const r = await api.adminReconciliationRecheck(jobId);
    expect(r.providerStatus === "CHECK_QUEUED", JSON.stringify(r));
    // The worker can't reach TikTok here (no token), so the check fails — and the job must stay parked.
    for (let i = 0; i < 20; i++) {
      const row = sql(`SELECT status || '|' || coalesce(phase,'') || '|' || coalesce(provider_container_id,'') || '|' || coalesce(last_error,'') FROM publish_jobs WHERE id = '${jobId}'`);
      const [status, phase, container, lastError] = row.split("|");
      if (lastError && /check again/.test(lastError)) {
        expect(status === "NEEDS_RECONCILIATION" && phase === "tt_publish_started" && container === "PUBX", row);
        expect(sql(`SELECT count(*) FROM publishing_results WHERE publish_job_id = '${jobId}'`) === "0", "a result was recorded");
        return `worker ran the check and kept it parked: ${lastError.slice(0, 80)}`;
      }
      await sleep(1000);
    }
    throw new Error(`worker never processed the queued check: ${sql(`SELECT status || ' ' || coalesce(last_error,'') FROM publish_jobs WHERE id = '${jobId}'`)}`);
  });
  await step("test alert without a webhook explains what's missing", async () => {
    const r = await api.adminTestAlert();
    expect(!r.sent && /ALERT_WEBHOOK_URL/.test(r.error ?? ""), JSON.stringify(r));
  });

  // --- a second, non-admin user ------------------------------------------------------------
  await step("non-admin user is refused admin access", async () => {
    const t = await api.register({ name: "E2E User", email: "e2e-user2@example.com", password: PASSWORD });
    const r = await raw("/admin/overview", {}, t.accessToken);
    expect(r.status === 403, `expected 403, got ${r.status}`);
    const access = await raw("/admin/access", {}, t.accessToken);
    expect(access.status === 403, `admin link check for non-admin → ${access.status}`);
    const dep = await raw("/admin/deployment/storage-check", { method: "POST" }, t.accessToken);
    expect(dep.status === 403, `storage check for non-admin → ${dep.status}`);
  });

  // --- email: SMTP settings, verification, password reset, invite (needs Mailpit) -----------
  const MAILPIT = process.env.E2E_MAILPIT_URL;
  if (MAILPIT) {
    type MpMsg = { ID: string; Subject: string; To: { Address: string }[] };
    const inbox = async (to: string, subject: RegExp): Promise<string> => {
      for (let i = 0; i < 20; i++) {
        const list = (await (await fetch(`${MAILPIT}/api/v1/messages`)).json()) as { messages: MpMsg[] };
        const m = list.messages.find((x) => subject.test(x.Subject) && x.To.some((t) => t.Address.toLowerCase() === to.toLowerCase()));
        if (m) return ((await (await fetch(`${MAILPIT}/api/v1/message/${m.ID}`)).json()) as { Text: string }).Text;
        await sleep(1000);
      }
      throw new Error(`no email "${subject}" to ${to}`);
    };
    const tokenIn = (text: string, path: string) => {
      const m = text.match(new RegExp(`${path}\\?token=([^\\s)]+)`));
      expect(m, `no ${path} link in: ${text}`);
      return decodeURIComponent(m![1]!);
    };
    const adminTokens = { accessToken: auth.access!, refreshToken: localStorage.getItem("sf_refresh")! };
    const USER = "e2e-mail@example.com";

    await step("email: SMTP settings + test email arrives", async () => {
      await api.adminSettingsSave({ SMTP_HOST: "mailpit", SMTP_PORT: "1025", MAIL_FROM: "adstools <no-reply@adstools.test>" });
      const r = await api.adminTestEmail(ADMIN_EMAIL);
      expect(r.sent, `test email not sent: ${r.error}`);
      await inbox(ADMIN_EMAIL, /adstools test email/i);
    });
    await step("email: sign-up confirmation link verifies the address", async () => {
      auth.save(await api.register({ name: "Mail User", email: USER, password: PASSWORD }));
      const token = tokenIn(await inbox(USER, /verify/i), "/verify-email");
      await api.verifyEmail(token);
      expect((await api.me()).emailVerified, "address still unconfirmed");
    });
    await step("email: password reset link sets a new password", async () => {
      await api.forgotPassword(USER);
      const token = tokenIn(await inbox(USER, /reset/i), "/reset-password");
      await api.resetPassword(token, "New-password-456!");
      auth.save(await api.login({ email: USER, password: "New-password-456!" }));
    });
    await step("email: invite link adds the user to the workspace", async () => {
      auth.save(adminTokens);
      await api.invite(ws, USER, "EDITOR");
      const token = tokenIn(await inbox(USER, /invited/i), "/invite");
      auth.save(await api.login({ email: USER, password: "New-password-456!" }));
      const r = await api.acceptInvite(token);
      expect(r.workspaceId === ws, `joined ${r.workspaceId}`);
      auth.save(adminTokens);
      expect((await api.listMembers(ws)).some((m) => m.email === USER), "user not listed as a member");
    });
    auth.save(adminTokens);

    // --- removing a connected account (confirmed by an emailed link) -------------
    const seedAccount = (prov: string, puid: string, name: string, profiles: [string, string][], token: string | null = null) =>
      sql(`WITH a AS (INSERT INTO social_accounts (id, workspace_id, provider, provider_user_id, display_name, status, token_ciphertext, updated_at)
             VALUES (gen_random_uuid(), '${ws}', '${prov}', '${puid}', '${name}', 'ACTIVE', ${token ? `'${token}'` : "NULL"}, now()) RETURNING id),
           pr AS (INSERT INTO social_profiles (id, social_account_id, provider_profile_id, name, profile_type)
             SELECT gen_random_uuid(), a.id, v.pid, v.pname, 'channel' FROM a, (VALUES ${profiles.map(([pid, pname]) => `('${pid}', '${pname}')`).join(", ")}) AS v(pid, pname) RETURNING id)
           SELECT id FROM a`).split("\n")[0]!;
    const targetFor = (profilePid: string, status: string) =>
      sql(`WITH p AS (INSERT INTO posts (id, workspace_id, created_by_id, caption, status, updated_at)
             VALUES (gen_random_uuid(), '${ws}', (SELECT owner_id FROM workspaces WHERE id = '${ws}'), 'e2e removal ${status}', '${status}', now()) RETURNING id)
           INSERT INTO post_targets (id, post_id, social_profile_id, status)
             SELECT gen_random_uuid(), p.id, sp.id, '${status}' FROM p, social_profiles sp WHERE sp.provider_profile_id = '${profilePid}' RETURNING id`).split("\n")[0]!;

    await step("remove account: scheduled posts block it, no email sent", async () => {
      const id = seedAccount("TIKTOK", "e2e-rm-busy", "E2E Busy TikTok", [["e2e-rm-busy-p", "Busy profile"]]);
      const busy = targetFor("e2e-rm-busy-p", "SCHEDULED");
      const r = await raw(`/social/workspaces/${ws}/accounts/${id}/removal`, { method: "POST" }, auth.access);
      const body = (await r.json()) as { message?: string };
      expect(r.status === 400 && /scheduled/.test(body.message ?? ""), `→ ${r.status} ${JSON.stringify(body)}`);
      expect(sql(`SELECT count(*) FROM verification_tokens WHERE subject_id = '${id}'`) === "0", "a link was created anyway");
      // Leave no scheduled test post behind for the later steps.
      sql(`UPDATE posts SET status = 'CANCELED' WHERE id = (SELECT post_id FROM post_targets WHERE id = '${busy}')`);
      sql(`UPDATE post_targets SET status = 'CANCELED' WHERE id = '${busy}'`);
      return body.message!;
    });

    await step("remove account: emailed link → confirm → gone; post history kept; link single-use", async () => {
      // A placeholder credential, removed right away below; nothing ever decrypts it.
      const id = seedAccount("YOUTUBE", "e2e-rm-yt", "E2E Removable Channel", [["e2e-rm-hist", "Channel with history"], ["e2e-rm-new", "Channel without posts"]], "e2e-placeholder");
      const targetId = targetFor("e2e-rm-hist", "PUBLISHED");
      const asked = await api.requestAccountRemoval(ws, id);
      expect(asked.sentTo.toLowerCase() === ADMIN_EMAIL.toLowerCase(), `sent to ${asked.sentTo}`);
      expect((await api.listAccounts(ws)).some((a) => a.id === id), "removed before the link was confirmed");
      const token = tokenIn(await inbox(ADMIN_EMAIL, /Confirm removing E2E Removable Channel/), "/confirm-account-removal");
      expect(sql(`SELECT count(*) FROM verification_tokens WHERE token_hash = '${token}'`) === "0", "raw token stored");
      const d = await api.describeAccountRemoval(token);
      expect(d.accountName === "E2E Removable Channel" && d.provider === "YOUTUBE", JSON.stringify(d));
      const done = await api.confirmAccountRemoval(token);
      expect(done.keptForHistory === 1, JSON.stringify(done));
      expect(!(await api.listAccounts(ws)).some((a) => a.id === id), "still listed after removal");
      const row = sql(`SELECT status || '|' || coalesce(token_ciphertext, 'null') || '|' || provider_user_id FROM social_accounts WHERE id = '${id}'`);
      expect(/^REMOVED\|null\|removed_/.test(row), `account row: ${row}`);
      expect(sql(`SELECT count(*) FROM social_profiles WHERE provider_profile_id = 'e2e-rm-new'`) === "0", "unused profile kept");
      expect(sql(`SELECT count(*) FROM social_profiles WHERE provider_profile_id = 'e2e-rm-hist'`) === "1", "profile with history deleted");
      expect(sql(`SELECT count(*) FROM post_targets WHERE id = '${targetId}'`) === "1", "post history deleted");
      const again = await raw("/social/account-removal/confirm", { method: "POST", body: JSON.stringify({ token }) });
      expect(again.status === 400, `second use → ${again.status}`);
      return "removed after confirm; 1 profile kept for history, 1 deleted; second use refused";
    });
  } else {
    console.log("  skip email checks (E2E_MAILPIT_URL not set)");
  }

  // --- cleanup ------------------------------------------------------------------------------
  await step("media delete", async () => {
    await api.deleteMedia(ws, mediaId);
    expect(!(await api.listMedia(ws)).some((m) => m.id === mediaId && m.status !== "DELETED"), "still listed");
  });
  await step("logout revokes the refresh token", async () => {
    const refreshToken = localStorage.getItem("sf_refresh");
    const r = await raw("/auth/logout", { method: "POST", body: JSON.stringify({ refreshToken }) }, auth.access);
    expect(r.status < 300, `logout status ${r.status}`);
    const again = await raw("/auth/refresh", { method: "POST", body: JSON.stringify({ refreshToken }) });
    expect(again.status === 401, `refresh after logout: ${again.status}`);
  });

  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} passed`);
  if (failed.length) {
    console.log("\nFailures:");
    for (const f of failed) console.log(`  - ${f.name}: ${f.detail}`);
    process.exit(1);
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
