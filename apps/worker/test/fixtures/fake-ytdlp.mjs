#!/usr/bin/env node
// A stand-in for yt-dlp in tests: no network. Behaviour is chosen by FAKE_YTDLP_MODE;
// every argv is appended (JSON) to FAKE_YTDLP_LOG so tests can assert the exact flags.
import { appendFileSync, copyFileSync } from "node:fs";
import { join } from "node:path";
const argv = process.argv.slice(2);
const mode = process.env.FAKE_YTDLP_MODE ?? "ok";
if (process.env.FAKE_YTDLP_LOG) appendFileSync(process.env.FAKE_YTDLP_LOG, JSON.stringify(argv) + "\n");
const url = argv[argv.length - 1];
const fail = (msg) => { process.stderr.write(`ERROR: [youtube] abc: ${msg}\n`); process.exit(1); };
if (mode === "private") fail("Private video. Sign in if you've been granted access to this video");
if (mode === "bot") fail("Sign in to confirm you’re not a bot. Use --cookies-from-browser or --cookies for the authentication.");
if (mode === "unavailable") fail("Video unavailable. This video has been removed by the uploader");
if (mode === "ratelimit") fail("Unable to download webpage: HTTP Error 429: Too Many Requests (caused by <HTTPError 429: Too Many Requests>) https://www.youtube.com/watch?v=abc&sig=SECRET");
if (argv.includes("--dump-single-json")) {
  if (mode === "playlist") { process.stdout.write(JSON.stringify({ _type: "playlist", id: "PL1", entries: [] })); process.exit(0); }
  process.stdout.write(JSON.stringify({
    id: "abc12345678", title: "Launch teaser", uploader: "Brand Channel", duration: 3, extractor_key: "Youtube",
    thumbnail: "https://i.ytimg.com/vi/abc/maxresdefault.jpg", live_status: mode === "live" ? "is_live" : "not_live",
    formats: [
      { format_id: "sb0", ext: "mhtml", vcodec: "none", acodec: "none" },
      { format_id: "137", ext: "mp4", vcodec: "avc1.640028", acodec: "none", width: 1920, height: 1080, fps: 30, tbr: 4400, filesize: 9000000 },
      { format_id: "248", ext: "webm", vcodec: "vp9", acodec: "none", width: 1920, height: 1080, fps: 30, tbr: 3000 },
      { format_id: "313", ext: "webm", vcodec: "vp9", acodec: "none", width: 3840, height: 2160, fps: 30, tbr: 18000, filesize_approx: 40000000 },
      { format_id: "140", ext: "m4a", vcodec: "none", acodec: "mp4a.40.2", tbr: 129 },
    ],
  }));
  process.exit(0);
}
// download
const f = argv[argv.indexOf("-f") + 1];
if (mode === "format" && f !== "bv*+ba/b") fail("Requested format is not available. Use --list-formats for a list of available formats");
const dir = argv[argv.indexOf("--paths") + 1];
const line = (b, t, sp, eta, st) => process.stdout.write(`SFPROG ${b} ${t} NA ${sp} ${eta} ${st}\n`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
line(0, 1000, "NA", "NA", "downloading");
line(500, 1000, 250000.5, 2, "downloading");
line(1000, 1000, 250000, 0, "finished");
line(100, 200, 50000, 1, "downloading"); // audio stream
line(200, 200, 50000, 0, "finished");
if (mode === "slow") { for (let i = 0; i < 600; i++) { line(i, 1000000, 1000, 999, "downloading"); await sleep(50); } }
copyFileSync(process.env.FAKE_YTDLP_SOURCE, join(dir, "media.mp4"));
process.stdout.write(`[Merger] Merging formats into "${join(dir, "media.mp4")}"\n`);
process.exit(0);
