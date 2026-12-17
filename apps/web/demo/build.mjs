// Builds the self-contained demo (apps/web/demo/dist/index.html): the real pages,
// a hash router in place of Next's, and an in-browser sample backend.
// Run: node apps/web/demo/build.mjs   (or: pnpm --filter @socialflow/web demo:build)
import { createRequire } from "node:module";
import { readFileSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "../../..");
const require = createRequire(join(root, "package.json"));
const esbuild = require(require.resolve("esbuild", { paths: [dirname(require.resolve("tsx/package.json"))] }));

// Plans and admin settings keys come from the real sources, so the demo shows what the app has.
const shared = readFileSync(join(root, "packages/shared/src/index.ts"), "utf8");
const plans = new Function(`return ${shared.slice(shared.indexOf("export const PLAN_CATALOG"), shared.indexOf("];", shared.indexOf("export const PLAN_CATALOG")) + 1).replace(/^export const PLAN_CATALOG[^=]*=/, "")}`)();
const settingsSrc = readFileSync(join(root, "apps/api/src/settings/settings.service.ts"), "utf8");
const settings = [...settingsSrc.matchAll(/\{ key: "([A-Z0-9_]+)", group: "([^"]+)", secret: (true|false) \}/g)].map((m) => ({ key: m[1], group: m[2], secret: m[3] === "true" }));

const out = await esbuild.build({
  entryPoints: [join(here, "entry.tsx")],
  bundle: true, write: false, minify: true, format: "iife", target: "es2020", jsx: "automatic", outdir: "out",
  loader: { ".svg": "dataurl", ".png": "dataurl" },
  alias: { "next/navigation": join(here, "navigation.ts") },
  define: {
    "process.env.NEXT_PUBLIC_API_URL": JSON.stringify("https://demo.adstools.invalid/v1"),
    "process.env.NODE_ENV": JSON.stringify("production"),
    __DEMO_PLANS__: JSON.stringify(plans),
    __DEMO_SETTINGS__: JSON.stringify(settings),
  },
  nodePaths: [join(root, "apps/web/node_modules"), join(root, "node_modules")],
  banner: { js: "var process = globalThis.process || { env: {} };" },
  logLevel: "warning",
});
const js = out.outputFiles.find((f) => f.path.endsWith(".js")).text;
const css = out.outputFiles.find((f) => f.path.endsWith(".css"))?.text ?? "";
const html = `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>adstools demo</title>
<link rel="icon" type="image/svg+xml" href="data:image/svg+xml;base64,${Buffer.from(readFileSync(new URL("../app/icon.svg", import.meta.url))).toString("base64")}">
<meta name="claude:search" content="Interactive demo of adstools, a social media publishing workspace: create posts, import videos from links, carousel ads with buttons, calendar, analytics, auto-reply, team and admin pages. It runs on sample data in the browser and looks like the real dark-themed app.">
<link rel="preconnect" href="https://fonts.googleapis.com"><link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Plus+Jakarta+Sans:wght@400;500;600;700;800&family=Kantumruy+Pro:wght@400;500;600;700&display=swap">
<script>try{var t=localStorage.getItem("sf_theme");if(t==="light"||t==="dark")document.documentElement.dataset.theme=t}catch(e){}</script>
<style>${css.replace(/<\/style/gi, "<\\/style")}</style></head>
<body><div id="root"><p style="font:16px system-ui;color:#9cabc7;padding:24px">Loading the adstools demo…</p></div>
<script>${js.replace(/<\/script/gi, "<\\/script")}</script></body></html>`;
mkdirSync(join(here, "dist"), { recursive: true });
writeFileSync(join(here, "dist/index.html"), html);
console.log(`demo: ${(html.length / 1e6).toFixed(2)} MB → ${join(here, "dist/index.html")}; ${settings.length} settings, ${plans.length} plans`);
