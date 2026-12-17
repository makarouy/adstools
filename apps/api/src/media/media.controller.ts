import { Body, Controller, Delete, Get, Param, Patch, Post, Query, UseGuards } from "@nestjs/common";
import { Throttle } from "@nestjs/throttler";
import { JwtAuthGuard } from "../common/jwt-auth.guard";
import { CurrentUser } from "../common/current-user.decorator";
import type { AuthContext } from "../common/current-user";
import { MediaService } from "./media.service";
import { CreateUploadDto, FinalizeUploadDto, ImportUrlDto, ImportUrlsDto } from "./dto";

@Controller("workspaces/:workspaceId/media")
@UseGuards(JwtAuthGuard)
export class MediaController {
  constructor(private readonly media: MediaService) {}

  @Post("uploads")
  createUpload(
    @CurrentUser() user: AuthContext,
    @Param("workspaceId") workspaceId: string,
    @Body() dto: CreateUploadDto,
  ) {
    return this.media.createUpload(workspaceId, user.userId, dto);
  }

  @Post("finalize")
  finalize(
    @CurrentUser() user: AuthContext,
    @Param("workspaceId") workspaceId: string,
    @Body() dto: FinalizeUploadDto,
  ) {
    return this.media.finalize(workspaceId, user.userId, dto.mediaAssetId);
  }

  /** Detect and preview links (platform, what can be fetched, public metadata). */
  @Post("imports/preview")
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  previewImports(
    @CurrentUser() user: AuthContext,
    @Param("workspaceId") workspaceId: string,
    @Body() dto: ImportUrlsDto,
  ) {
    return this.media.previewImports(workspaceId, user.userId, dto.urls);
  }

  /** Import several links; per-link result. */
  @Post("imports/batch")
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  createImports(
    @CurrentUser() user: AuthContext,
    @Param("workspaceId") workspaceId: string,
    @Body() dto: ImportUrlsDto,
  ) {
    const formats = Object.fromEntries(Object.entries(dto.formats ?? {}).filter(([k, v]) => typeof k === "string" && typeof v === "string" && /^[\w.-]{1,64}$/.test(v)));
    return this.media.createImports(workspaceId, user.userId, dto.urls, formats, dto.rightsConfirmed === true);
  }

  /** Status of several imports: ?ids=a,b,c (max 50). */
  @Get("imports")
  getImports(
    @CurrentUser() user: AuthContext,
    @Param("workspaceId") workspaceId: string,
    @Query("ids") ids?: string,
  ) {
    return this.media.getImports(workspaceId, user.userId, String(ids ?? "").split(",").map((x) => x.trim()).filter(Boolean));
  }

  @Post("imports/:mediaAssetId/cancel")
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  cancelImport(
    @CurrentUser() user: AuthContext,
    @Param("workspaceId") workspaceId: string,
    @Param("mediaAssetId") mediaAssetId: string,
  ) {
    return this.media.cancelImport(workspaceId, user.userId, mediaAssetId);
  }

  @Post("imports/:mediaAssetId/retry")
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  retryImport(
    @CurrentUser() user: AuthContext,
    @Param("workspaceId") workspaceId: string,
    @Param("mediaAssetId") mediaAssetId: string,
  ) {
    return this.media.retryImport(workspaceId, user.userId, mediaAssetId);
  }

  @Post("imports")
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  createImport(
    @CurrentUser() user: AuthContext,
    @Param("workspaceId") workspaceId: string,
    @Body() dto: ImportUrlDto,
  ) {
    return this.media.createImport(workspaceId, user.userId, dto.url, dto.formatId, dto.rightsConfirmed === true);
  }

  @Get("imports/:mediaAssetId")
  getImport(
    @CurrentUser() user: AuthContext,
    @Param("workspaceId") workspaceId: string,
    @Param("mediaAssetId") mediaAssetId: string,
  ) {
    return this.media.getImport(workspaceId, user.userId, mediaAssetId);
  }

  @Get()
  list(@CurrentUser() user: AuthContext, @Param("workspaceId") workspaceId: string) {
    return this.media.list(workspaceId, user.userId);
  }

  @Patch(":id")
  rename(
    @CurrentUser() user: AuthContext,
    @Param("workspaceId") workspaceId: string,
    @Param("id") id: string,
    @Body() body: { fileName: string },
  ) {
    return this.media.rename(workspaceId, user.userId, id, body.fileName);
  }

  @Delete(":id")
  async remove(
    @CurrentUser() user: AuthContext,
    @Param("workspaceId") workspaceId: string,
    @Param("id") id: string,
  ): Promise<{ ok: true }> {
    await this.media.remove(workspaceId, user.userId, id);
    return { ok: true };
  }
}
