import {
  BadRequestException,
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
import { AccountRemovalService } from "./account-removal.service";
import { loadConfig } from "../config/configuration";

@Controller("social")
export class SocialController {
  constructor(
    private readonly social: SocialService,
    private readonly removal: AccountRemovalService,
  ) {}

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
      const result = await this.social.handleFacebookCallback(code, state);
      res.redirect(callbackRedirect(web, result));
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
      const result = await this.social.handleYouTubeCallback(code, state);
      res.redirect(callbackRedirect(web, result));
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
      const result = await this.social.handleTikTokCallback(code, state);
      res.redirect(callbackRedirect(web, result));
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

  /** Re-ask for missing/declined permissions on an existing account (same identity required). */
  @Post("workspaces/:workspaceId/accounts/:accountId/reconsent")
  @UseGuards(JwtAuthGuard)
  async reconsent(
    @CurrentUser() user: AuthContext,
    @Param("workspaceId") workspaceId: string,
    @Param("accountId") accountId: string,
  ) {
    return { authorizeUrl: await this.social.startReconsent(workspaceId, user.userId, accountId) };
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

  /** Step 1 of removing an account: emails a confirmation link to the admin who asked. */
  @Post("workspaces/:workspaceId/accounts/:accountId/removal")
  @UseGuards(JwtAuthGuard)
  requestRemoval(
    @CurrentUser() user: AuthContext,
    @Param("workspaceId") workspaceId: string,
    @Param("accountId") accountId: string,
  ) {
    return this.removal.requestRemoval(workspaceId, user.userId, accountId);
  }

  /** What a removal link is for (read-only; the page asks for a click before acting). */
  @Post("account-removal/describe")
  describeRemoval(@Body("token") token: string) {
    if (typeof token !== "string" || !token) throw new BadRequestException("Missing token");
    return this.removal.describe(token);
  }

  /** Step 2: the emailed link, confirmed with a click. */
  @Post("account-removal/confirm")
  confirmRemoval(@Body("token") token: string) {
    if (typeof token !== "string" || !token) throw new BadRequestException("Missing token");
    return this.removal.confirmRemoval(token);
  }
}

/** Where the browser lands after an OAuth callback (connect or permission re-consent). */
function callbackRedirect(web: string, r: { workspaceId: string; reconsent?: { missing: string[] } }): string {
  const q = new URLSearchParams({ workspace: r.workspaceId });
  if (r.reconsent) {
    q.set("reconsent", r.reconsent.missing.length ? "partial" : "ok");
    if (r.reconsent.missing.length) q.set("missing", r.reconsent.missing.join(","));
  } else {
    q.set("connected", "1");
  }
  return `${web}/dashboard/accounts?${q}`;
}
