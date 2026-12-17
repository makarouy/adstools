import { execFile } from "node:child_process";
import { open } from "node:fs/promises";

/**
 * Duration in seconds of an MP4/MOV (ISO-BMFF) file, read from moov/mvhd by
 * walking box headers — the `mdat` payload is skipped, so this is cheap even
 * for multi-GB files. Returns null when the file isn't ISO-BMFF or has no mvhd.
 */
export async function mp4DurationSec(path: string): Promise<number | null> {
  const fh = await open(path, "r");
  try {
    const size = (await fh.stat()).size;
    const read = async (pos: number, len: number) => {
      const buf = Buffer.alloc(len);
      const { bytesRead } = await fh.read(buf, 0, len, pos);
      return buf.subarray(0, bytesRead);
    };
    // Walk boxes inside [start, end); descend into moov to find mvhd.
    const walk = async (start: number, end: number, depth: number): Promise<number | null> => {
      let pos = start;
      while (pos + 8 <= end) {
        const h = await read(pos, 16);
        if (h.length < 8) return null;
        let boxSize = h.readUInt32BE(0);
        const type = h.toString("latin1", 4, 8);
        let header = 8;
        if (boxSize === 1) {
          if (h.length < 16) return null;
          boxSize = Number(h.readBigUInt64BE(8));
          header = 16;
        } else if (boxSize === 0) {
          boxSize = end - pos;
        }
        if (boxSize < header) return null;
        if (type === "moov" && depth === 0) return walk(pos + header, pos + boxSize, 1);
        if (type === "mvhd") {
          const body = await read(pos + header, 32);
          const version = body[0];
          if (version === 1) {
            const timescale = body.readUInt32BE(20);
            const duration = Number(body.readBigUInt64BE(24));
            return timescale ? duration / timescale : null;
          }
          const timescale = body.readUInt32BE(12);
          const duration = body.readUInt32BE(16);
          return timescale ? duration / timescale : null;
        }
        pos += boxSize;
      }
      return null;
    };
    const d = await walk(0, size, 0);
    return d !== null && Number.isFinite(d) && d > 0 ? Math.round(d * 10) / 10 : null;
  } finally {
    await fh.close();
  }
}


export interface MediaProbe {
  durationSec: number | null;
  width: number | null;
  height: number | null;
  videoCodec: string | null;
  audioCodec: string | null;
}

function run(cmd: string, args: string[], timeoutMs: number): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024, windowsHide: true }, (err, stdout) => (err ? reject(err) : resolve(stdout)));
  });
}

/**
 * Duration, resolution and codecs via ffprobe (reads headers only). Returns null
 * if ffprobe isn't installed or can't parse the file — callers fall back to the
 * built-in MP4 parser. Nothing is invented: absent values stay null.
 */
export async function probeMedia(path: string): Promise<MediaProbe | null> {
  try {
    const out = await run(process.env.FFPROBE_PATH ?? "ffprobe", [
      "-v", "error", "-print_format", "json", "-show_format", "-show_streams", path,
    ], 30_000);
    const j = JSON.parse(out) as { format?: { duration?: string }; streams?: { codec_type?: string; codec_name?: string; width?: number; height?: number; duration?: string }[] };
    const v = j.streams?.find((s) => s.codec_type === "video");
    const a = j.streams?.find((s) => s.codec_type === "audio");
    const d = Number(j.format?.duration ?? v?.duration);
    return {
      durationSec: Number.isFinite(d) && d > 0 ? Math.round(d * 10) / 10 : null,
      width: v?.width ?? null,
      height: v?.height ?? null,
      videoCodec: v?.codec_name ?? null,
      audioCodec: a?.codec_name ?? null,
    };
  } catch {
    return null;
  }
}

/**
 * A JPEG poster frame (640 px wide) from our own stored copy of the video, at
 * 1 s or the first frame for shorter clips. Returns false if ffmpeg is missing
 * or fails; the import still succeeds without a thumbnail.
 */
export async function makeThumbnail(path: string, outPath: string, durationSec: number | null): Promise<boolean> {
  const at = durationSec && durationSec > 2 ? "1" : "0";
  try {
    await run(process.env.FFMPEG_PATH ?? "ffmpeg", [
      "-v", "error", "-y", "-ss", at, "-i", path, "-frames:v", "1", "-vf", "scale='min(640,iw)':-2", "-q:v", "4", outPath,
    ], 60_000);
    return true;
  } catch {
    return false;
  }
}

/**
 * Combine a video-only and an audio-only file into one MP4 without re-encoding
 * (stream copy). Inputs are local files we downloaded; ffmpeg gets no URLs, so
 * it can't be pointed at the network. Arguments are an array (no shell).
 */
export async function mergeAudioVideo(videoPath: string, audioPath: string, outPath: string): Promise<void> {
  await run(process.env.FFMPEG_PATH ?? "ffmpeg", [
    "-v", "error", "-y", "-i", videoPath, "-i", audioPath, "-map", "0:v:0", "-map", "1:a:0", "-c", "copy", "-movflags", "+faststart", "-f", "mp4", outPath,
  ], 10 * 60_000);
}

/**
 * Convert a local video to H.264/AAC MP4 (for "MP4 up to 1080p" when the
 * platform only had VP9/AV1). Scales down to 1080p, keeps aspect ratio.
 * Arguments are an array (no shell); input is a local file we produced.
 */
export async function convertToH264Mp4(inPath: string, outPath: string): Promise<void> {
  await run(process.env.FFMPEG_PATH ?? "ffmpeg", [
    "-v", "error", "-y", "-i", inPath,
    "-map", "0:v:0", "-map", "0:a:0?",
    "-vf", "scale='if(gt(ih,1080),-2,iw)':'if(gt(ih,1080),1080,ih)'",
    "-c:v", "libx264", "-preset", process.env.IMPORT_X264_PRESET ?? "veryfast", "-crf", "21", "-pix_fmt", "yuv420p",
    "-c:a", "aac", "-b:a", "160k",
    "-movflags", "+faststart", "-f", "mp4", outPath,
  ], Number(process.env.IMPORT_TRANSCODE_TIMEOUT_MS ?? 60 * 60_000));
}
