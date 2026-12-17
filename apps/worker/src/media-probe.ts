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
