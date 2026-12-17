import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Post,
  Query,
  Res,
  UseGuards,
} from "@nestjs/common";
import type { Response } from "express";
import { JwtAuthGuard } from "../common/jwt-auth.guard";
import { CurrentUser } from "../common/current-user.decorator";
import type { AuthContext } from "../common/current-user";
import { SocialService } from "./social.service";
import { loadConfig } from "../config/configuration";

@Controller("social")
export class SocialController {
  constructor(private readonly social: SocialService) {}

  @Get("workspaces/:workspaceId/accounts")
  @UseGuards(JwtAuthGuard)
  list(
    @CurrentUser() user: AuthContext,
    @Param("workspaceId") workspaceId: string,
  ) {
    return this.social.listProfiles(workspaceId, user.userId);
  }

  @Post("workspaces/:workspaceId/facebook/connect")
  @UseGuards(JwtAuthGuard)
  async connect(
    @CurrentUser() user: AuthContext,
    @Param("workspaceId") workspaceId: string,
  ) {
    const url = await this.social.startFacebookConnect(workspaceId, user.userId);
    return { authorizeUrl: url };
  }

  // OAuth redirect target. No JwtAuthGuard: identity comes from the signed state.
  @Get("facebook/callback")
  async callback(
    @Query("code") code: string,
    @Query("state") state: string,
    @Res() res: Response,
  ): Promise<void> {
    const web = loadConfig().appUrl;
    try {
      const { workspaceId } = await this.social.handleFacebookCallback(code, state);
      res.redirect(`${web}/dashboard/accounts?connected=1&workspace=${workspaceId}`);
    } catch (err) {
      const message = err instanceof Error ? err.message : "Connection failed";
      res.redirect(`${web}/dashboard/accounts?error=${encodeURIComponent(message)}`);
    }
  }

  @Post("workspaces/:workspaceId/youtube/connect")
  @UseGuards(JwtAuthGuard)
  async connectYouTube(
    @CurrentUser() user: AuthContext,
    @Param("workspaceId") workspaceId: string,
  ) {
    const url = await this.social.startYouTubeConnect(workspaceId, user.userId);
    return { authorizeUrl: url };
  }

  // Google OAuth redirect target. Identity comes from the signed state.
  @Get("youtube/callback")
  async youtubeCallback(
    @Query("code") code: string,
    @Query("state") state: string,
    @Res() res: Response,
  ): Promise<void> {
    const web = loadConfig().appUrl;
    try {
      const { workspaceId } = await this.social.handleYouTubeCallback(code, state);
      res.redirect(`${web}/dashboard/accounts?connected=1&workspace=${workspaceId}`);
    } catch (err) {
      const message = err instanceof Error ? err.message : "Connection failed";
      res.redirect(`${web}/dashboard/accounts?error=${encodeURIComponent(message)}`);
    }
  }

  @Post("workspaces/:workspaceId/tiktok/connect")
  @UseGuards(JwtAuthGuard)
  async connectTikTok(
    @CurrentUser() user: AuthContext,
    @Param("workspaceId") workspaceId: string,
  ) {
    const url = await this.social.startTikTokConnect(workspaceId, user.userId);
    return { authorizeUrl: url };
  }

  // TikTok OAuth redirect target. Identity comes from the signed state.
  @Get("tiktok/callback")
  async tiktokCallback(
    @Query("code") code: string,
    @Query("state") state: string,
    @Res() res: Response,
  ): Promise<void> {
    const web = loadConfig().appUrl;
    try {
      const { workspaceId } = await this.social.handleTikTokCallback(code, state);
      res.redirect(`${web}/dashboard/accounts?connected=1&workspace=${workspaceId}`);
    } catch (err) {
      const message = err instanceof Error ? err.message : "Connection failed";
      res.redirect(`${web}/dashboard/accounts?error=${encodeURIComponent(message)}`);
    }
  }

  @Post("meta/deauthorize")
  async metaDeauthorize(
    @Body("signed_request") signedRequest: string,
  ): Promise<{ success: true }> {
    return this.social.handleMetaDeauthorization(signedRequest);
  }

  @Post("meta/data-deletion")
  async metaDataDeletion(
    @Body("signed_request") signedRequest: string,
  ): Promise<{ url: string; confirmation_code: string }> {
    return this.social.handleMetaDataDeletion(signedRequest);
  }

  @Get("meta/data-deletion/status")
  async metaDataDeletionStatus(
    @Query("code") code: string,
  ): Promise<{ status: "completed" | "not_found"; completed_at?: string }> {
    return this.social.getMetaDataDeletionStatus(code);
  }

  @Get("workspaces/:workspaceId/accounts/:accountId/diagnostics")
  @UseGuards(JwtAuthGuard)
  diagnostics(
    @CurrentUser() user: AuthContext,
    @Param("workspaceId") workspaceId: string,
    @Param("accountId") accountId: string,
  ) {
    return this.social.getAccountDiagnostics(workspaceId, user.userId, accountId);
  }

  @Delete("workspaces/:workspaceId/accounts/:accountId")
  @UseGuards(JwtAuthGuard)
  async disconnect(
    @CurrentUser() user: AuthContext,
    @Param("workspaceId") workspaceId: string,
    @Param("accountId") accountId: string,
  ): Promise<{ ok: true }> {
    await this.social.disconnect(workspaceId, user.userId, accountId);
    return { ok: true };
  }
}
