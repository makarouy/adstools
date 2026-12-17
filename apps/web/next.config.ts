import type { NextConfig } from "next";

// STATIC_EXPORT=1 (used by Dockerfile.web) builds the whole web app as static
// files in apps/web/out: every page is a client page, so no Node.js server is
// needed in production. `next dev` and a plain `next build` are unchanged.
const staticExport = process.env.STATIC_EXPORT === "1";

const nextConfig: NextConfig = staticExport
  ? { output: "export", trailingSlash: true, images: { unoptimized: true } }
  : {};

export default nextConfig;
