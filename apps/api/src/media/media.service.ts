import { BadRequestException, HttpException, HttpStatus, Injectable, NotFoundException } from "@nestjs/common";
import type { MediaAsset, Prisma } from "@socialflow/database";
import {
  randomToken, classifyUrl, parseHttpUrl, isForbiddenHostname, mediaPublicUrl,
  normalizeImportUrl, oembedEndpoint, parseOembed, type SocialPlatform,
} from "@socialflow/shared";
import { SettingsService } from "../settings/settings.service";
import { PrismaService } from "../prisma/prisma.service";
import { WorkspacesService } from "../workspaces/workspaces.service";
import { presign, s3ConfigFromEnv } from "./s3";
import type { CreateUploadDto } from "./dto";
import { QueueService } from "../queue/queue.service";

@Injectable()
export class MediaService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly workspaces: WorkspacesService,
    private readonly queue: QueueService,
    private readonly settings?: SettingsService,
  ) {}

  /**
   * Detect and preview links before importing: platform, what can be fetched,
   * and public metadata where the platform offers it (YouTube/TikTok oEmbed,
   * Meta oEmbed when the Meta app is configured and approved for it). No request
   * is made to a user-supplied host here — only to the platforms' fixed oEmbed
   * endpoints — so preview can't be used to probe internal addresses.
   */
  async previewImports(workspaceId: string, userId: string, rawUrls: string[]) {
    await this.workspaces.requireMember(workspaceId, userId, "EDITOR");
    const urls = this.limitBatch(rawUrls);
    const appToken = await this.metaAppToken();
    return {
      items: await Promise.all(urls.map(async (input) => {
        const normalizedUrl = normalizeImportUrl(input);
        const u = normalizedUrl ? parseHttpUrl(normalizedUrl) : null;
        if (!normalizedUrl || !u) return { input, valid: false, error: "Not a valid http(s) link." };
        if (isForbiddenHostname(u.hostname)) return { input, valid: false, error: "That host is not allowed." };
        const c = classifyUrl(normalizedUrl);
        const existing = await this.findExisting(workspaceId, normalizedUrl, input);
        const meta = c.platform ? await this.oembed(c.platform, normalizedUrl, appToken) : null;
        return {
          input,
          valid: true,
          normalizedUrl,
          kind: c.kind,
          platform: c.platform ?? null,
          cloud: c.cloud ?? null,
          mediaType: c.mediaType,
          access: c.access,
          label: c.label,
          reason: c.reason ?? null,
          title: meta?.title ?? (c.kind === "direct" || c.kind === "cloud" ? fileNameFromUrl(u) : null),
          thumbnail: meta?.thumbnail ?? null,
          author: meta?.author ?? null,
          existing: existing ? { mediaAssetId: existing.id, status: existing.status } : null,
        };
      })),
    };
  }

  /** Import several links; each succeeds or fails on its own. */
  async createImports(workspaceId: string, userId: string, rawUrls: string[]) {
    await this.workspaces.requireMember(workspaceId, userId, "EDITOR");
    const urls = this.limitBatch(rawUrls);
    const items = [];
    for (const input of urls) {
      try {
        items.push({ input, ok: true as const, ...(await this.createImport(workspaceId, userId, input)) });
      } catch (err) {
        items.push({ input, ok: false as const, error: err instanceof Error ? err.message : "Import failed" });
      }
    }
    return { items };
  }

  /** Start importing a video or image from a URL (direct, cloud, or social). */
  async createImport(workspaceId: string, userId: string, rawUrl: string) {
    await this.workspaces.requireMember(workspaceId, userId, "EDITOR");
    const normalized = normalizeImportUrl(String(rawUrl ?? ""));
    const u = normalized ? parseHttpUrl(normalized) : null;
    if (!normalized || !u) throw new BadRequestException("Enter a valid http(s) link.");
    if (isForbiddenHostname(u.hostname)) {
      throw new BadRequestException("That host is not allowed.");
    }
    const c = classifyUrl(normalized);
    const summary = {
      kind: c.kind,
      platform: c.platform ?? null,
      cloud: c.cloud ?? null,
      label: c.label,
      downloadable: c.downloadable,
      reason: c.reason ?? null,
      access: c.access,
    };

    // The same link already imported (or importing) in this workspace: reuse it.
    const existing = await this.findExisting(workspaceId, normalized, rawUrl);
    if (existing) return { mediaAssetId: existing.id, duplicate: true, ...summary };

    await this.assertImportQuota(workspaceId);
    const sourceMap = { direct: "URL_DIRECT", cloud: "URL_CLOUD", social: "URL_SOCIAL", generic: "URL_DIRECT", invalid: "URL_DIRECT" } as const;
    const fileName = fileNameFromUrl(u) ?? (c.mediaType === "image" ? "imported-image" : "imported-video");
    const jobId = `import_${randomToken(8)}`;
    const asset = await this.prisma.mediaAsset.create({
      data: {
        workspaceId,
        fileName: fileName.slice(0, 200),
        mimeType: c.mediaType === "image" ? "image/unknown" : "video/unknown",
        sizeBytes: BigInt(0),
        status: "PROCESSING",
        source: sourceMap[c.kind],
        sourceUrl: normalized,
        metadata: { stage: "queued", jobId, retries: 0, ...(normalized !== rawUrl ? { inputUrl: String(rawUrl).slice(0, 2048) } : {}) },
      },
    });
    await this.enqueue(asset.id, jobId);
    return { mediaAssetId: asset.id, duplicate: false, ...summary };
  }

  /** Try a failed import again (or a Facebook/Instagram one after connecting the account). At most MAX_RETRIES times. */
  async retryImport(workspaceId: string, userId: string, mediaAssetId: string) {
    await this.workspaces.requireMember(workspaceId, userId, "EDITOR");
    const a = await this.prisma.mediaAsset.findFirst({ where: { id: mediaAssetId, workspaceId } });
    if (!a || !a.sourceUrl) throw new NotFoundException("Import not found");
    const meta = asMeta(a.metadata);
    const retryable = a.status === "FAILED" || (a.status === "UNSUPPORTED_SOURCE" && meta.needs === "permission");
    if (!retryable) {
      throw new BadRequestException(a.status === "UNSUPPORTED_SOURCE"
        ? "This platform doesn't provide the file. Upload the original file instead."
        : `This import is ${a.status.toLowerCase()} and can't be retried.`);
    }
    const retries = Number(meta.retries ?? 0);
    if (retries >= MAX_RETRIES) throw new BadRequestException(`Already retried ${MAX_RETRIES} times. Upload the original file instead.`);
    await this.assertImportQuota(workspaceId);
    const jobId = `import_${randomToken(8)}`;
    const claimed = await this.prisma.mediaAsset.updateMany({
      where: { id: a.id, workspaceId, status: a.status },
      data: {
        status: "PROCESSING",
        importError: null,
        metadata: { ...meta, stage: "queued", jobId, retries: retries + 1, needs: null, progress: null } as Prisma.InputJsonValue,
      },
    });
    if (claimed.count !== 1) throw new BadRequestException("This import changed; refresh and try again.");
    await this.enqueue(a.id, jobId);
    return this.getImport(workspaceId, userId, a.id);
  }

  /** Poll an import's status for the UI. */
  async getImport(workspaceId: string, userId: string, mediaAssetId: string) {
    await this.workspaces.requireMember(workspaceId, userId, "VIEWER");
    const a = await this.prisma.mediaAsset.findFirst({ where: { id: mediaAssetId, workspaceId } });
    if (!a) throw new NotFoundException("Import not found");
    return importView(a);
  }

  /** Poll several imports at once (one request per refresh instead of one per link). */
  async getImports(workspaceId: string, userId: string, ids: string[]) {
    await this.workspaces.requireMember(workspaceId, userId, "VIEWER");
    const wanted = [...new Set(ids.filter((id) => UUID_RE.test(id)))].slice(0, 50);
    if (!wanted.length) return { items: [] };
    const rows = await this.prisma.mediaAsset.findMany({ where: { id: { in: wanted }, workspaceId } });
    const byId = new Map(rows.map((r) => [r.id, r]));
    return { items: wanted.flatMap((id) => (byId.has(id) ? [importView(byId.get(id)!)] : [])) };
  }

  /* ---------------- import helpers ---------------- */

  private limitBatch(raw: unknown): string[] {
    if (!Array.isArray(raw)) throw new BadRequestException("urls must be a list of links.");
    const urls = [...new Set(raw.map((x) => String(x ?? "").trim()).filter(Boolean))];
    if (!urls.length) throw new BadRequestException("Add at least one link.");
    if (urls.length > MAX_BATCH) throw new BadRequestException(`At most ${MAX_BATCH} links at a time.`);
    if (urls.some((x) => x.length > 2048)) throw new BadRequestException("A link is longer than 2048 characters.");
    return urls;
  }

  private async findExisting(workspaceId: string, normalized: string, raw: string) {
    return this.prisma.mediaAsset.findFirst({
      where: { workspaceId, sourceUrl: { in: [...new Set([normalized, String(raw)])] }, status: { in: ["PROCESSING", "READY"] } },
      orderBy: { createdAt: "desc" },
      select: { id: true, status: true },
    });
  }

  /** Per-workspace limits so one workspace can't flood the import workers. */
  private async assertImportQuota(workspaceId: string): Promise<void> {
    const maxActive = Number(process.env.IMPORT_MAX_ACTIVE ?? 10);
    const perDay = Number(process.env.IMPORT_DAILY_LIMIT ?? 200);
    const [active, today] = await Promise.all([
      this.prisma.mediaAsset.count({ where: { workspaceId, status: "PROCESSING", sourceUrl: { not: null } } }),
      this.prisma.mediaAsset.count({ where: { workspaceId, sourceUrl: { not: null }, createdAt: { gte: new Date(Date.now() - 86_400_000) } } }),
    ]);
    if (active >= maxActive) {
      throw new HttpException(`${active} imports are already running in this workspace. Wait for some to finish (limit ${maxActive}).`, HttpStatus.TOO_MANY_REQUESTS);
    }
    if (today >= perDay) {
      throw new HttpException(`This workspace reached its limit of ${perDay} link imports in 24 hours. Upload files directly, or try later.`, HttpStatus.TOO_MANY_REQUESTS);
    }
  }

  private async enqueue(mediaAssetId: string, jobId: string): Promise<void> {
    try {
      await this.queue.enqueueImport({ mediaAssetId }, jobId);
    } catch (error) {
      const message = error instanceof Error ? error.message : "Could not queue media import";
      await this.prisma.mediaAsset.update({
        where: { id: mediaAssetId },
        data: { status: "FAILED", importError: `Could not start import: ${message}` },
      });
      throw error;
    }
  }

  private async metaAppToken(): Promise<string | undefined> {
    if (!this.settings) return undefined;
    const [id, secret] = await Promise.all([this.settings.get("META_APP_ID"), this.settings.get("META_APP_SECRET")]);
    return id && secret ? `${id}|${secret}` : undefined;
  }

  /** Public oEmbed metadata from the platform's fixed endpoint; null when unavailable. */
  private async oembed(platform: SocialPlatform, url: string, appToken?: string) {
    const oe = oembedEndpoint(platform, url, appToken);
    if (!oe || oe.needsToken) return null;
    try {
      const res = await fetch(oe.endpoint, { signal: AbortSignal.timeout(6000), headers: { Accept: "application/json" } });
      if (!res.ok) return null;
      const text = await res.text();
      if (text.length > 200_000) return null;
      return parseOembed(JSON.parse(text));
    } catch {
      return null;
    }
  }

  /** The media library: everything in the workspace, newest first. */
  async list(workspaceId: string, userId: string) {
    await this.workspaces.requireMember(workspaceId, userId, "VIEWER");
    const assets = await this.prisma.mediaAsset.findMany({
      where: { workspaceId, status: { not: "DELETED" } },
      orderBy: { createdAt: "desc" },
      take: 200,
    });
    return assets.map((a) => {
      const meta = (a.metadata ?? {}) as { thumbnail?: string; durationSec?: number };
      return {
        id: a.id,
        fileName: a.fileName,
        mimeType: a.mimeType,
        sizeBytes: Number(a.sizeBytes),
        status: a.status,
        source: a.source,
        thumbnail: meta.thumbnail ?? null,
        url: a.status === "READY" && a.objectKey ? publicMediaUrl(a.objectKey) : null,
        durationSec: meta.durationSec ?? null,
        error: a.importError,
        createdAt: a.createdAt,
      };
    });
  }

  async rename(workspaceId: string, userId: string, id: string, fileName: string) {
    await this.workspaces.requireMember(workspaceId, userId, "EDITOR");
    const a = await this.prisma.mediaAsset.findFirst({ where: { id, workspaceId } });
    if (!a) throw new NotFoundException("Media not found");
    return this.prisma.mediaAsset.update({ where: { id: a.id }, data: { fileName: fileName.slice(0, 200) } });
  }

  async remove(workspaceId: string, userId: string, id: string): Promise<void> {
    await this.workspaces.requireMember(workspaceId, userId, "EDITOR");
    await this.prisma.mediaAsset.updateMany({ where: { id, workspaceId }, data: { status: "DELETED" } });
  }

  /** Issue a presigned PUT URL and a pending MediaAsset row. */
  async createUpload(workspaceId: string, userId: string, dto: CreateUploadDto) {
    await this.workspaces.requireMember(workspaceId, userId, "EDITOR");
    const cfg = s3ConfigFromEnv();
    const ext = dto.fileName.includes(".") ? dto.fileName.split(".").pop() : "bin";
    const objectKey = `workspaces/${workspaceId}/${randomToken(12)}.${ext}`;
    const asset = await this.prisma.mediaAsset.create({
      data: {
        workspaceId,
        fileName: dto.fileName,
        objectKey,
        mimeType: dto.mimeType,
        sizeBytes: BigInt(dto.sizeBytes),
        status: "UPLOADING",
      },
    });
    return {
      mediaAssetId: asset.id,
      uploadUrl: presign(cfg, "PUT", objectKey, 900),
      method: "PUT",
    };
  }

  /** Verify the uploaded object and its file signature before marking it READY. */
  async finalize(workspaceId: string, userId: string, mediaAssetId: string) {
    await this.workspaces.requireMember(workspaceId, userId, "EDITOR");
    const asset = await this.prisma.mediaAsset.findFirst({
      where: { id: mediaAssetId, workspaceId },
    });
    if (!asset) throw new NotFoundException("Media not found");
    if (asset.status === "DELETED") throw new BadRequestException("Media was deleted");
    if (asset.status === "READY") return { id: asset.id, status: asset.status };
    if (asset.status !== "UPLOADING" || !asset.objectKey) {
      throw new BadRequestException("Media is not awaiting upload finalization");
    }

    const cfg = s3ConfigFromEnv();
    let head: Response;
    try {
      head = await fetch(presign(cfg, "HEAD", asset.objectKey, 60), {
        method: "HEAD",
        signal: AbortSignal.timeout(15_000),
      });
    } catch {
      throw new BadRequestException("Could not verify the uploaded file in object storage");
    }
    if (!head.ok) throw new BadRequestException("Uploaded file was not found in object storage");

    const actualSize = Number(head.headers.get("content-length"));
    if (!Number.isSafeInteger(actualSize) || actualSize !== Number(asset.sizeBytes)) {
      throw new BadRequestException("Uploaded file size does not match the declared size");
    }

    // Content-Type metadata is client-controlled. Inspect the first bytes instead
    // so a renamed image/video cannot pass validation based on its filename.
    let sample: Uint8Array;
    try {
      const response = await fetch(presign(cfg, "GET", asset.objectKey, 60), {
        headers: { Range: "bytes=0-31" },
        signal: AbortSignal.timeout(15_000),
      });
      if (!response.ok || !response.body) {
        throw new Error("Unable to read object bytes");
      }
      const reader = response.body.getReader();
      const chunks: Uint8Array[] = [];
      let total = 0;
      while (total < 32) {
        const part = await reader.read();
        if (part.done) break;
        chunks.push(part.value);
        total += part.value.byteLength;
      }
      await reader.cancel().catch(() => undefined);
      sample = new Uint8Array(Math.min(total, 32));
      let offset = 0;
      for (const chunk of chunks) {
        const take = Math.min(chunk.byteLength, sample.byteLength - offset);
        sample.set(chunk.subarray(0, take), offset);
        offset += take;
        if (offset >= sample.byteLength) break;
      }
    } catch {
      throw new BadRequestException("Could not inspect the uploaded file contents");
    }

    const starts = (bytes: number[]) => bytes.every((byte, index) => sample[index] === byte);
    const ascii = (start: number, length: number) =>
      String.fromCharCode(...sample.subarray(start, start + length));
    const isJpeg = starts([0xff, 0xd8, 0xff]);
    const isPng = starts([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const isGif = ascii(0, 6) === "GIF87a" || ascii(0, 6) === "GIF89a";
    const isIsoBmff = ascii(4, 4) === "ftyp";
    const isQuickTime = isIsoBmff && ascii(8, 4) === "qt  ";
    const isWebm = starts([0x1a, 0x45, 0xdf, 0xa3]);
    const signatureMatches =
      (asset.mimeType === "image/jpeg" && isJpeg) ||
      (asset.mimeType === "image/png" && isPng) ||
      (asset.mimeType === "image/gif" && isGif) ||
      (asset.mimeType === "video/mp4" && isIsoBmff && !isQuickTime) ||
      (asset.mimeType === "video/quicktime" && isQuickTime) ||
      (asset.mimeType === "video/webm" && isWebm);
    if (!signatureMatches) {
      throw new BadRequestException("Uploaded file content does not match its declared media type");
    }

    const result = await this.prisma.mediaAsset.updateMany({
      where: { id: asset.id, workspaceId, status: "UPLOADING" },
      data: { status: "READY" },
    });
    if (result.count !== 1) {
      throw new BadRequestException("Media upload state changed; refresh the media library");
    }
    return { id: asset.id, status: "READY" };
  }
}

/** Public URL of a stored object (same rule the worker uses for providers). */
function publicMediaUrl(objectKey: string): string {
  return mediaPublicUrl(objectKey);
}

const MAX_BATCH = 20;
const MAX_RETRIES = 5;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type ImportMeta = {
  title?: string; thumbnail?: string; author?: string; platform?: string; kind?: string; durationSec?: number;
  format?: string; authorizedVia?: string; stage?: string; progress?: { bytes: number; total: number | null } | null;
  needs?: "permission" | "original_file" | null; retries?: number; jobId?: string; duplicateOf?: { id: string; fileName: string } | null;
  width?: number; height?: number;
};
const asMeta = (m: unknown): ImportMeta & Record<string, unknown> => (m && typeof m === "object" && !Array.isArray(m) ? m as ImportMeta & Record<string, unknown> : {});

/**
 * The UI's per-link state:
 * importing (fetching bytes) → processing (verifying, storing) → completed;
 * or original_required / permission_required / failed.
 */
export function importStatus(status: string, meta: ImportMeta): "importing" | "processing" | "completed" | "original_required" | "permission_required" | "failed" {
  if (status === "READY") return "completed";
  if (status === "UNSUPPORTED_SOURCE" || status === "PREVIEW_ONLY") return meta.needs === "permission" ? "permission_required" : "original_required";
  if (status === "PROCESSING" || status === "UPLOADING") return meta.stage === "verifying" || meta.stage === "uploading" ? "processing" : "importing";
  return "failed";
}

function importView(a: MediaAsset) {
  const meta = asMeta(a.metadata);
  const p = meta.progress;
  return {
    id: a.id,
    status: a.status,
    importStatus: importStatus(a.status, meta),
    stage: meta.stage ?? null,
    progress: p && typeof p.bytes === "number" ? { bytes: p.bytes, total: p.total ?? null, percent: p.total ? Math.min(100, Math.round((p.bytes / p.total) * 100)) : null } : null,
    fileName: a.fileName,
    mimeType: a.mimeType,
    sizeBytes: Number(a.sizeBytes),
    error: a.importError,
    title: meta.title ?? null,
    thumbnail: meta.thumbnail ?? null,
    author: meta.author ?? null,
    platform: meta.platform ?? null,
    sourceKind: meta.kind ?? null,
    sourceUrl: a.sourceUrl,
    durationSec: meta.durationSec ?? null,
    format: meta.format ?? null,
    authorizedVia: meta.authorizedVia ?? null,
    needs: meta.needs ?? null,
    retries: Number(meta.retries ?? 0),
    canRetry: (a.status === "FAILED" || (a.status === "UNSUPPORTED_SOURCE" && meta.needs === "permission")) && Number(meta.retries ?? 0) < MAX_RETRIES,
    duplicateOf: meta.duplicateOf ?? null,
    url: a.status === "READY" && a.objectKey ? publicMediaUrl(a.objectKey) : null,
  };
}

/** Last path segment as a file name, if it looks like one. */
function fileNameFromUrl(u: URL): string | null {
  try {
    const last = decodeURIComponent(u.pathname.split("/").filter(Boolean).pop() ?? "");
    return /\.[a-z0-9]{2,5}$/i.test(last) ? last.replace(/[^\w.\- ]/g, "_").slice(0, 200) : null;
  } catch {
    return null;
  }
}
