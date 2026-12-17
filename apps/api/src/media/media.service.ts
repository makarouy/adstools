import { BadRequestException, Injectable, NotFoundException } from "@nestjs/common";
import { randomToken, classifyUrl, parseHttpUrl, isForbiddenHostname } from "@socialflow/shared";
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
  ) {}

  /** Start importing a video from a URL (direct, cloud, or social). */
  async createImport(workspaceId: string, userId: string, rawUrl: string) {
    await this.workspaces.requireMember(workspaceId, userId, "EDITOR");
    const u = parseHttpUrl(rawUrl);
    if (!u) throw new BadRequestException("Enter a valid http(s) link.");
    if (isForbiddenHostname(u.hostname)) {
      throw new BadRequestException("That host is not allowed.");
    }
    const c = classifyUrl(rawUrl);
    const sourceMap = { direct: "URL_DIRECT", cloud: "URL_CLOUD", social: "URL_SOCIAL", generic: "URL_DIRECT", invalid: "URL_DIRECT" } as const;
    const fileName = decodeURIComponent(u.pathname.split("/").filter(Boolean).pop() ?? "imported-video");
    const asset = await this.prisma.mediaAsset.create({
      data: {
        workspaceId,
        fileName: fileName.slice(0, 200),
        mimeType: "video/unknown",
        sizeBytes: BigInt(0),
        status: "PROCESSING",
        source: sourceMap[c.kind],
        sourceUrl: rawUrl,
      },
    });
    try {
      await this.queue.enqueueImport({ mediaAssetId: asset.id });
    } catch (error) {
      const message = error instanceof Error ? error.message : "Could not queue media import";
      await this.prisma.mediaAsset.update({
        where: { id: asset.id },
        data: { status: "FAILED", importError: `Could not start import: ${message}` },
      });
      throw error;
    }
    return {
      mediaAssetId: asset.id,
      kind: c.kind,
      platform: c.platform ?? null,
      cloud: c.cloud ?? null,
      label: c.label,
      downloadable: c.downloadable,
      reason: c.reason ?? null,
    };
  }

  /** Poll an import's status for the UI. */
  async getImport(workspaceId: string, userId: string, mediaAssetId: string) {
    await this.workspaces.requireMember(workspaceId, userId, "VIEWER");
    const a = await this.prisma.mediaAsset.findFirst({ where: { id: mediaAssetId, workspaceId } });
    if (!a) throw new NotFoundException("Import not found");
    const meta = (a.metadata ?? {}) as {
      title?: string; thumbnail?: string; author?: string; platform?: string; kind?: string;
      durationSec?: number; format?: string; authorizedVia?: string;
    };
    return {
      id: a.id,
      status: a.status,
      fileName: a.fileName,
      mimeType: a.mimeType,
      sizeBytes: Number(a.sizeBytes),
      error: a.importError,
      title: meta.title ?? null,
      thumbnail: meta.thumbnail ?? null,
      author: meta.author ?? null,
      platform: meta.platform ?? null,
      sourceKind: meta.kind ?? null,
      durationSec: meta.durationSec ?? null,
      format: meta.format ?? null,
      authorizedVia: meta.authorizedVia ?? null,
      url: a.status === "READY" && a.objectKey ? publicMediaUrl(a.objectKey) : null,
    };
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
  const encoded = objectKey.split("/").map(encodeURIComponent).join("/");
  const base = process.env.MEDIA_PUBLIC_BASE_URL;
  // A configured CDN is intentionally public. Otherwise the bucket stays
  // private and the browser receives a scoped, short-lived signed GET URL.
  if (base) return `${base.replace(/\/$/, "")}/${encoded}`;
  return presign(s3ConfigFromEnv(), "GET", objectKey, 60 * 60);
}
