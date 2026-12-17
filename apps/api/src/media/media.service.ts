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
    await this.queue.enqueueImport({ mediaAssetId: asset.id });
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

  /** Mark an asset READY after the browser's PUT succeeded. */
  async finalize(workspaceId: string, userId: string, mediaAssetId: string) {
    await this.workspaces.requireMember(workspaceId, userId, "EDITOR");
    const asset = await this.prisma.mediaAsset.findFirst({
      where: { id: mediaAssetId, workspaceId },
    });
    if (!asset) throw new NotFoundException("Media not found");
    if (asset.status === "DELETED") {
      throw new BadRequestException("Media was deleted");
    }
    const updated = await this.prisma.mediaAsset.update({
      where: { id: asset.id },
      data: { status: "READY" },
    });
    return { id: updated.id, status: updated.status };
  }
}

/** Public URL of a stored object (same rule the worker uses for providers). */
function publicMediaUrl(objectKey: string): string {
  const encoded = objectKey.split("/").map(encodeURIComponent).join("/");
  const base = process.env.MEDIA_PUBLIC_BASE_URL;
  if (base) return `${base.replace(/\/$/, "")}/${encoded}`;
  const endpoint = (process.env.S3_ENDPOINT ?? "http://localhost:9000").replace(/\/$/, "");
  return `${endpoint}/${process.env.S3_BUCKET ?? "socialflow"}/${encoded}`;
}
