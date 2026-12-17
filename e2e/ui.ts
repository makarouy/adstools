/**
 * Browser check: signs in through the real login form, opens every page, and
 * flags anything a user would see go wrong — uncaught page errors, failed API
 * calls (5xx, 401, or 404 "route not found"), and error banners on screen.
 * Runs after e2e/run.ts on the same stack, so the admin account and test data exist.
 *
 *   E2E_BASE=http://adstools.test tsx e2e/ui.ts
 */
import { chromium, type Page } from "playwright";

const BASE = (process.env.E2E_BASE ?? "http://adstools.test").replace(/\/$/, "");
const EMAIL = process.env.E2E_ADMIN_EMAIL ?? "e2e-admin@example.com";
const PASSWORD = "E2e-password-123!";

function expectUi(ok: unknown, msg: string): void { if (!ok) throw new Error(msg); }

const PAGES = [
  "/dashboard", "/dashboard/create", "/dashboard/import", "/dashboard/calendar", "/dashboard/carousel", "/dashboard/media",
  "/dashboard/posts", "/dashboard/scheduled", "/dashboard/page-posts", "/dashboard/analytics", "/dashboard/reply", "/dashboard/accounts",
  "/dashboard/members", "/dashboard/billing", "/dashboard/security", "/admin",
];

// Errors that are the expected answer for this test data: the seeded social
// accounts have no real provider token, so provider-side calls must fail
// cleanly with this message rather than succeed.
const EXPECTED = [/missing access token/i, /reconnect (the|this) account/i];

type Problem = { page: string; what: string };
const problems: Problem[] = [];
const notes: Problem[] = [];

function watch(page: Page, current: () => string) {
  page.on("pageerror", (e) => problems.push({ page: current(), what: `page error: ${e.message}` }));
  page.on("console", (m) => {
    if (m.type() !== "error") return;
    const t = m.text();
    if (/failed to load resource/i.test(t)) return; // reported via "response" below
    problems.push({ page: current(), what: `console error: ${t}` });
  });
  page.on("response", async (r) => {
    const url = new URL(r.url());
    if (!url.pathname.startsWith("/v1/")) return;
    const st = r.status();
    if (st < 400) return;
    let body = "";
    try { body = (await r.text()).slice(0, 200); } catch { /* ignore */ }
    const entry = { page: current(), what: `${r.request().method()} ${url.pathname} → ${st} ${body}` };
    if (EXPECTED.some((re) => re.test(body))) notes.push(entry);
    else if (st >= 500 || st === 401 || (st === 404 && /Cannot (GET|POST|PUT|PATCH|DELETE)/.test(body))) problems.push(entry);
    else notes.push(entry);
  });
}

async function visibleErrors(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const out: string[] = [];
    document.querySelectorAll<HTMLElement>(".err, [style*='255, 128, 151'], [style*='#ff8097']").forEach((el) => {
      // A status verdict (e.g. "Can't publish" for an account with no token) is
      // expected content, not an error — those carry data-status.
      if (el.closest("[data-status]")) return;
      const t = el.innerText.trim();
      if (t && el.offsetParent !== null) out.push(t);
    });
    return out;
  });
}

async function main() {
  const browser = await chromium.launch();
  const page = await browser.newPage();
  let current = "/login";
  watch(page, () => current);

  // Sign in through the form.
  await page.goto(`${BASE}/login`);
  await page.getByLabel("Email").fill(EMAIL);
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Sign in" }).click();
  try {
    await page.waitForURL(/\/dashboard/, { timeout: 20_000 });
  } catch {
    const shown = await visibleErrors(page);
    throw new Error(`login form did not reach the dashboard. On screen: ${shown.join(" | ") || "(no error shown)"}`);
  }
  console.log(`  ok   signed in through the login form → ${new URL(page.url()).pathname}`);

  for (const path of PAGES) {
    current = path;
    await page.goto(`${BASE}${path}`);
    await page.waitForLoadState("networkidle");
    await page.waitForTimeout(500);
    const banners = (await visibleErrors(page)).filter((t) => !EXPECTED.some((re) => re.test(t)));
    for (const b of banners) problems.push({ page: path, what: `error shown on screen: ${b}` });
    const stillLoading = await page.getByText("Loading…", { exact: true }).count();
    if (stillLoading) problems.push({ page: path, what: "still shows “Loading…” after the page settled" });
    const here = new URL(page.url()).pathname;
    if (here !== path) problems.push({ page: path, what: `redirected to ${here}` });
    console.log(`  ${problems.some((p) => p.page === path) ? "FAIL" : "ok  "} ${path}`);
  }

  // The Admin link only appears for admins.
  current = "/dashboard";
  await page.goto(`${BASE}/dashboard`);
  await page.waitForLoadState("networkidle");
  if (!(await page.getByRole("link", { name: "Admin" }).count())) {
    problems.push({ page: "/dashboard", what: "Admin link missing from the sidebar for an admin" });
  } else {
    console.log("  ok   Admin link shown in the sidebar");
  }

  // Add media panel (Carousel): upload from device, import by link, recent files.
  current = "/dashboard/carousel";
  await page.goto(`${BASE}/dashboard/carousel`);
  await page.waitForLoadState("networkidle");
  const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64");
  // A finished item's status reads "Completed" (Smart URL import status names).
  const ready = page.getByText("Completed", { exact: true });
  const waitReady = async (n: number, what: string) => {
    for (let i = 0; i < 60; i++) { if ((await ready.count()) >= n) return true; await page.waitForTimeout(1000); }
    problems.push({ page: current, what: `${what}: only ${await ready.count()} of ${n} items completed` });
    return false;
  };
  try {
    await page.getByRole("tab", { name: /Upload/ }).click();
    await page.locator('input[type="file"]').setInputFiles([
      { name: "slide-a.png", mimeType: "image/png", buffer: PNG },
      { name: "slide-b.png", mimeType: "image/png", buffer: PNG },
    ]);
    if (await waitReady(2, "upload from device")) console.log("  ok   Add media: 2 files uploaded from the device");
    await page.getByRole("tab", { name: /URLs/ }).click();
    await page.getByLabel(/Paste links/).fill("https://raw.githubusercontent.com/github/explore/main/topics/javascript/javascript.png");
    await page.getByRole("button", { name: /Check links/ }).click();
    // Checked and previewed first; nothing is imported until the user chooses Import —
    // unless this workspace already imported the same link, which is reused as is.
    const importAll = page.getByRole("button", { name: /Import all \(1\)/ });
    const reused = page.getByText("Already imported — reusing it");
    await Promise.race([importAll.waitFor({ timeout: 30_000 }), reused.waitFor({ timeout: 30_000 })]);
    const how = (await importAll.count()) ? "imported on Import all" : "already in the library, reused";
    if (await importAll.count()) await importAll.click();
    if (await waitReady(3, "import by link")) console.log(`  ok   Add media: link checked and previewed, then ${how}`);
    // An unsupported source offers the original-file fallback, which replaces it in place.
    await page.getByLabel(/Paste links/).fill("https://www.threads.net/@zuck/post/C9xyz12345");
    await page.getByRole("button", { name: /Check links/ }).click();
    // Threads has no file API: the row asks for the original file.
    await page.getByText("Original file unavailable", { exact: true }).waitFor({ timeout: 30_000 });
    await page.locator("label", { hasText: "Upload original file" }).locator('input[type="file"]').setInputFiles({ name: "original.png", mimeType: "image/png", buffer: PNG });
    if (await waitReady(4, "upload original for an unsupported link")) console.log("  ok   Add media: unsupported link → upload original file works");
    await page.getByRole("tab", { name: /Recent/ }).click();
    await page.getByRole("button", { pressed: true }).first().waitFor({ timeout: 10_000 });
    console.log("  ok   Add media: Recent shows the added files");
  } catch (e) {
    problems.push({ page: current, what: `Add media panel: ${(e as Error).message.split("\n")[0]}` });
  }

  // Create post → Video: several videos become separate native video posts.
  current = "/dashboard/create";
  try {
    const { readFileSync } = await import("node:fs");
    const { join } = await import("node:path");
    const mp4 = readFileSync(join(__dirname, "fixtures", "sample.mp4"));
    await page.goto(`${BASE}/dashboard/create`);
    await page.waitForLoadState("networkidle");
    await page.getByRole("radio", { name: "Videos", exact: true }).click();
    await page.locator('input[type="file"]').setInputFiles([
      { name: "clip-one.mp4", mimeType: "video/mp4", buffer: mp4 },
      { name: "clip-two.mp4", mimeType: "video/mp4", buffer: mp4 },
    ]);
    // Each video becomes its own post block, marked Ready once uploaded.
    const readyBlocks = page.locator(".block .pill.success");
    for (let i = 0; i < 60 && (await readyBlocks.count()) < 2; i++) await page.waitForTimeout(1000);
    expectUi((await readyBlocks.count()) === 2, `${await readyBlocks.count()} of 2 video blocks ready`);
    await page.getByLabel("E2E Page", { exact: true }).check();
    await page.getByText(/2\s*posts\s*×\s*1\s*Page/).waitFor({ timeout: 5_000 }).catch(() => undefined);
    const step = async (what: string, fn: () => Promise<unknown>) => {
      try { await fn(); } catch (e) {
        const shown = await page.locator(".err, .ok").allTextContents().catch(() => []);
        throw new Error(`${what}: ${(e as Error).message.split("\n")[0]}${shown.length ? ` — page says: ${shown.join(" | ").slice(0, 300)}` : ""}`);
      }
    };
    await page.getByRole("button", { name: "Post now" }).click();
    // E2E Page has no token, so its last permission check failed: the composer warns first,
    // and only a second, explicit click submits anyway.
    await step("permission warning", () => page.getByText(/The last permission check found problems for E2E Page/).waitFor({ timeout: 10_000 }));
    await page.getByRole("button", { name: "Post now" }).click();
    await step("sent confirmation", () => page.getByText(/Sent 2 posts to 1 Page/).waitFor({ timeout: 20_000 }));
    // Both posts show up in Posts with a per-Page result chip.
    await page.goto(`${BASE}/dashboard/posts`);
    await step("Posts list result", () => page.locator(".result-dot", { hasText: "E2E Page" }).first().waitFor({ timeout: 15_000 }));
    console.log("  ok   Create post: 2 videos → 2 separate video posts");
  } catch (e) {
    problems.push({ page: current, what: `multiple video posts: ${(e as Error).message.split("\n")[0]}` });
  }

  // Forgot-password page sends a request.
  current = "/reset-password";
  await page.goto(`${BASE}/reset-password`);
  await page.getByLabel("Email").fill(EMAIL);
  await page.getByRole("button", { name: "Send reset link" }).click();
  try {
    await page.getByText(/we've sent it a link/i).waitFor({ timeout: 10_000 });
    console.log("  ok   reset-password page sends the link");
  } catch {
    problems.push({ page: "/reset-password", what: "no confirmation after requesting a reset link" });
  }

  await browser.close();

  if (notes.length) {
    console.log("\nExpected / informational responses:");
    for (const n of notes) console.log(`  · [${n.page}] ${n.what}`);
  }
  if (problems.length) {
    console.log(`\n${problems.length} problem(s):`);
    for (const p of problems) console.log(`  - [${p.page}] ${p.what}`);
    process.exit(1);
  }
  console.log("\nAll pages load cleanly in a real browser.");
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
