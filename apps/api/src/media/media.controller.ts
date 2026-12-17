import { Body, Controller, Delete, Get, Param, Patch, Post, UseGuards } from "@nestjs/common";
import { JwtAuthGuard } from "../common/jwt-auth.guard";
import { CurrentUser } from "../common/current-user.decorator";
import type { AuthContext } from "../common/current-user";
import { MediaService } from "./media.service";
import { CreateUploadDto, FinalizeUploadDto, ImportUrlDto } from "./dto";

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

  @Post("imports")
  createImport(
    @CurrentUser() user: AuthContext,
    @Param("workspaceId") workspaceId: string,
    @Body() dto: ImportUrlDto,
  ) {
    return this.media.createImport(workspaceId, user.userId, dto.url);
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
