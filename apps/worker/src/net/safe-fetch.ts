import http from "node:http";
import https from "node:https";
import { lookup as dnsLookup } from "node:dns/promises";
import { isIP } from "node:net";
import { Writable } from "node:stream";
import { pipeline } from "node:stream/promises";
import {
  parseHttpUrl,
  isForbiddenHostname,
  isPrivateIp,
  MAX_IMPORT_BYTES,
} from "@socialflow/shared";

/**
 * SSRF-hardened HTTP downloader.
 *
 * Defenses:
 *  - only http/https, no credentials in the URL;
 *  - reject obviously-internal hostnames before any DNS;
 *  - resolve every A/AAAA record and reject if ANY is private/reserved;
 *  - pin the connection to a validated IP via a custom `lookup`, so a second
 *    DNS answer (rebinding) cannot swap in a private address after the check;
 *  - follow redirects manually, re-validating each hop (max 5);
 *  - cap the response size while streaming and enforce an allowed Content-Type.
 */

export class UnsafeUrlError extends Error {}
export class DownloadError extends Error {
  constructor(message: string, readonly httpStatus?: number, readonly contentType?: string) {
    super(message);
  }
}

const MAX_REDIRECTS = 5;

/**
 * A `lookup` for http(s).request that always answers with the pre-validated
 * IP. Node >= 20 calls lookup with `{ all: true }` (happy-eyeballs) and then
 * expects an array of addresses, so answer in whichever form was asked for.
 */
function pinnedLookup(ip: string) {
  const family = isIP(ip) === 6 ? 6 : 4;
  return (
    _hostname: string,
    options: { all?: boolean } | number | undefined,
    cb: (err: NodeJS.ErrnoException | null, address: string | { address: string; family: number }[], family?: number) => void,
  ) => {
    if (typeof options === "object" && options?.all) cb(null, [{ address: ip, family }]);
    else cb(null, ip, family);
  };
}

type Lookup = (hostname: string) => Promise<{ address: string; family: number }[]>;
const systemLookup: Lookup = (h) => dnsLookup(h, { all: true });

/** Resolve a hostname and refuse it if ANY address is private/reserved; returns the IP to pin. */
export async function resolveAndValidate(hostname: string, lookup: Lookup = systemLookup): Promise<string> {
  if (isForbiddenHostname(hostname)) {
    throw new UnsafeUrlError(`Host not allowed: ${hostname}`);
  }
  // Literal IP hosts: validate directly.
  if (/^\d+\.\d+\.\d+\.\d+$/.test(hostname) || hostname.includes(":")) {
    if (isPrivateIp(hostname)) throw new UnsafeUrlError(`Private address: ${hostname}`);
    return hostname;
  }
  let records: { address: string; family: number }[];
  try {
    records = await lookup(hostname);
  } catch {
    throw new UnsafeUrlError(`Cannot resolve host: ${hostname}`);
  }
  if (!records.length) throw new UnsafeUrlError(`No DNS records for ${hostname}`);
  for (const r of records) {
    if (isPrivateIp(r.address)) {
      throw new UnsafeUrlError(`Host resolves to a private address: ${hostname}`);
    }
  }
  return records[0]!.address; // pin the first validated IP
}

export interface FetchResult {
  contentType: string;
  contentLength: number | null;
  bytesWritten: number;
  finalUrl: string;
}

/**
 * Stream a validated remote resource into `sink`, enforcing size and
 * Content-Type. `allowedTypes` is matched as a prefix list (e.g. "video/").
 */
export async function safeDownload(
  rawUrl: string,
  sink: Writable,
  opts: {
    maxBytes?: number;
    allowedTypePrefixes?: string[];
    onProgress?: (bytes: number, total: number | null) => void;
    /**
     * Test seam only: replace DNS and the HTTP call so redirect/SSRF handling can
     * be exercised without the network. Every hop still goes through
     * parseHttpUrl + resolveAndValidate exactly as in production.
     */
    io?: { lookup?: Lookup; request?: (u: URL, pinnedIp: string) => Promise<http.IncomingMessage> };
  } = {},
): Promise<FetchResult> {
  const maxBytes = opts.maxBytes ?? MAX_IMPORT_BYTES;
  const allow = opts.allowedTypePrefixes ?? ["video/", "application/octet-stream"];
  let current = rawUrl;

  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const u = parseHttpUrl(current);
    if (!u) throw new UnsafeUrlError(`Invalid URL: ${current}`);
    const pinnedIp = await resolveAndValidate(u.hostname, opts.io?.lookup);
    const lib = u.protocol === "https:" ? https : http;

    const res = opts.io?.request ? await opts.io.request(u, pinnedIp) : await new Promise<http.IncomingMessage>((resolve, reject) => {
      const req = lib.request(
        u,
        {
          method: "GET",
          // Pin to the validated IP; keep SNI/Host as the hostname.
          lookup: pinnedLookup(pinnedIp) as never,
          servername: u.protocol === "https:" ? u.hostname : undefined,
          headers: { "User-Agent": "adstools-Importer/1.0", Accept: "*/*" },
          signal: AbortSignal.timeout(120_000),
        },
        resolve,
      );
      req.on("error", reject);
      req.end();
    });

    const status = res.statusCode ?? 0;
    // Redirect: validate the next hop too.
    if (status >= 300 && status < 400 && res.headers.location) {
      res.resume(); // drain
      current = new URL(res.headers.location, u).toString();
      continue;
    }
    if (status !== 200) {
      res.resume();
      throw new DownloadError(`Remote returned HTTP ${status}`, status);
    }

    const contentType = (res.headers["content-type"] ?? "").split(";")[0]!.trim().toLowerCase();
    if (contentType && !allow.some((p) => contentType.startsWith(p))) {
      res.resume();
      throw new DownloadError(`Unsupported content type: ${contentType || "unknown"}`, status, contentType);
    }
    const declared = res.headers["content-length"] ? Number(res.headers["content-length"]) : null;
    if (declared !== null && declared > maxBytes) {
      res.resume();
      throw new DownloadError(`File too large (${declared} bytes)`);
    }

    // Stream with a running size cap.
    let bytes = 0;
    const meter = new Writable({
      write(chunk: Buffer, _enc, cb) {
        bytes += chunk.length;
        opts.onProgress?.(bytes, declared);
        if (bytes > maxBytes) {
          cb(new DownloadError(`File exceeds ${maxBytes} bytes`));
          return;
        }
        sink.write(chunk) ? cb() : sink.once("drain", cb);
      },
    });
    await pipeline(res, meter);
    // Wait until the sink has flushed everything (for a file: written to disk)
    // before the caller measures or re-reads it.
    await new Promise<void>((resolve, reject) => {
      sink.once("error", reject);
      sink.end(() => resolve());
    });
    return { contentType: contentType || "application/octet-stream", contentLength: declared, bytesWritten: bytes, finalUrl: current };
  }
  throw new DownloadError("Too many redirects");
}

/**
 * SSRF-safe GET of a small text body (oEmbed JSON, platform API JSON, DASH
 * manifests). Same DNS pinning as downloads; no redirects followed; 1 MB cap.
 * Header values are never logged.
 */
export async function safeFetchText(rawUrl: string, headers: Record<string, string> = {}, accept = "application/json"): Promise<string> {
  const u = parseHttpUrl(rawUrl);
  if (!u) throw new UnsafeUrlError(`Invalid URL: ${rawUrl}`);
  const pinnedIp = await resolveAndValidate(u.hostname);
  const lib = u.protocol === "https:" ? https : http;
  return new Promise<string>((resolve, reject) => {
    const req = lib.request(
      u,
      {
        method: "GET",
        lookup: pinnedLookup(pinnedIp) as never,
        servername: u.protocol === "https:" ? u.hostname : undefined,
        headers: { "User-Agent": "adstools-Importer/1.0 (+https://tools.adsadviser.com)", Accept: accept, ...headers },
        signal: AbortSignal.timeout(20_000),
      },
      (res) => {
        if ((res.statusCode ?? 0) !== 200) {
          res.resume();
          reject(new DownloadError(`Remote returned HTTP ${res.statusCode}`, res.statusCode));
          return;
        }
        let data = "";
        let size = 0;
        res.on("data", (c: Buffer) => {
          size += c.length;
          if (size > 1_000_000) {
            req.destroy();
            reject(new DownloadError("Response too large"));
            return;
          }
          data += c.toString("utf8");
        });
        res.on("end", () => resolve(data));
        res.on("error", reject);
      },
    );
    req.on("error", reject);
    req.end();
  });
}

/** SSRF-safe JSON GET (oEmbed, platform APIs). */
export async function safeFetchJson(rawUrl: string, headers: Record<string, string> = {}): Promise<unknown> {
  return JSON.parse(await safeFetchText(rawUrl, headers));
}

/** Read ONE redirect Location from a (short) link without following it or reading a body. */
export async function safeRedirectLocation(rawUrl: string): Promise<string | null> {
  const u = parseHttpUrl(rawUrl);
  if (!u) throw new UnsafeUrlError(`Invalid URL: ${rawUrl}`);
  const pinnedIp = await resolveAndValidate(u.hostname);
  const lib = u.protocol === "https:" ? https : http;
  return new Promise<string | null>((resolve, reject) => {
    const req = lib.request(u, {
      method: "GET",
      lookup: pinnedLookup(pinnedIp) as never,
      servername: u.protocol === "https:" ? u.hostname : undefined,
      headers: { "User-Agent": "adstools-Importer/1.0 (+https://tools.adsadviser.com)" },
      signal: AbortSignal.timeout(10_000),
    }, (res) => {
      res.resume();
      const loc = res.headers.location;
      resolve((res.statusCode ?? 0) >= 300 && (res.statusCode ?? 0) < 400 && loc ? new URL(loc, u).toString() : null);
    });
    req.on("error", reject);
    req.end();
  });
}
