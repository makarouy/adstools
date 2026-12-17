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

const PAGES = [
  "/dashboard", "/dashboard/create", "/dashboard/calendar", "/dashboard/carousel", "/dashboard/media",
  "/dashboard/posts", "/dashboard/analytics", "/dashboard/reply", "/dashboard/accounts",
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
