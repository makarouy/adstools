/**
 * Security of the media pipeline: ffprobe/ffmpeg are run with argument arrays
 * (execFile, no shell), so a file path full of shell syntax is just a path.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { makeThumbnail, mergeAudioVideo, probeMedia } from "../src/media-probe";

const HAVE_FFMPEG = (() => { try { execFileSync("ffmpeg", ["-version"], { stdio: "ignore" }); execFileSync("ffprobe", ["-version"], { stdio: "ignore" }); return true; } catch { return false; } })();
const FIXTURE = join(__dirname, "../../../e2e/fixtures/sample.mp4");

test("shell metacharacters in media paths are never executed by ffprobe/ffmpeg", { skip: !HAVE_FFMPEG && "ffmpeg not installed" }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "sfsec-"));
  const canary = join(dir, "PWNED");
  const cwd = process.cwd();
  process.chdir(dir); // a shell, if one ever ran, would `touch PWNED` here
  try {
    // A file whose name would run `touch PWNED` if it ever reached a shell.
    const evil = join(dir, "a$(touch PWNED);touch PWNED`touch PWNED`|touch PWNED&.mp4");
    copyFileSync(FIXTURE, evil);
    const probe = await probeMedia(evil);
    assert.ok(probe && probe.durationSec && probe.durationSec > 0, "the oddly named file is still probed as a normal path");
    await makeThumbnail(evil, join(dir, "t;touch PWNED.jpg"), probe!.durationSec);
    await mergeAudioVideo(evil, evil, join(dir, "m$(touch PWNED).mp4")).catch(() => undefined);
    assert.equal(existsSync(canary), false, "no shell command ran");
  } finally {
    process.chdir(cwd);
    rmSync(dir, { recursive: true, force: true });
  }
});
