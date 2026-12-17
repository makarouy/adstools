import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import {
  facebook, instagram, youtube, tiktok, encryptSecret, decryptSecret, randomToken,
  OPTIONAL_SCOPES_SETTING, requestedScopes, scopeProviderFor, type ScopeProvider,
} from "@socialflow/shared";
import { PrismaService } from "../prisma/prisma.service";
import { WorkspacesService } from "../workspaces/workspaces.service";
import { EntitlementsService } from "../billing/entitlements.service";
import { SettingsService } from "../settings/settings.service";
import { loadConfig } from "../config/configuration";
import { providerCallbackUrls } from "./callback-urls";
import { facebookPageEligibility, instagramEligibility, tiktokEligibility, youtubeEligibility, type Eligibility, type MetaScopeView } from "./eligibility";

/**
 * OAuth state is a random browser-visible token. Only its SHA-256 hash is
 * stored in PostgreSQL, and callback consumption is atomic and one-time.
 */
@Injectable()
export class SocialService {
  private async createOAuthState(
    workspaceId: string,
    userId: string,
    opts: { accountId?: string; intent?: "connect" | "reconsent" } = {},
  ): Promise<string> {
    const state = randomToken(32);
    const tokenHash = createHash("sha256").update(state).digest("hex");
    const now = new Date();
    await this.prisma.socialOAuthState.deleteMany({ where: { expiresAt: { lt: now } } });
    await this.prisma.socialOAuthState.create({
      data: {
        tokenHash,
        workspaceId,
        userId,
        expiresAt: new Date(now.getTime() + 10 * 60 * 1000),
        accountId: opts.accountId ?? null,
        intent: opts.intent ?? "connect",
      },
    });
    return state;
  }

  private async consumeOAuthState(
    state: string,
  ): Promise<{ workspaceId: string; userId: string; accountId: string | null; intent: string }> {
    if (!state) throw new BadRequestException("Expired or invalid OAuth state");
    const tokenHash = createHash("sha256").update(state).digest("hex");
    const pending = await this.prisma.socialOAuthState.findUnique({ where: { tokenHash } });
    if (!pending || pending.expiresAt.getTime() <= Date.now()) {
      throw new BadRequestException("Expired or invalid OAuth state");
    }
    // Claim atomically: a callback can consume a state only once, even when
    // multiple API replicas receive the same provider redirect.
    const claimed = await this.prisma.socialOAuthState.updateMany({
      where: { id: pending.id, consumedAt: null, expiresAt: { gt: new Date() } },
      data: { consumedAt: new Date() },
    });
    if (claimed.count !== 1) throw new BadRequestException("Expired or invalid OAuth state");
    return {
      workspaceId: pending.workspaceId,
      userId: pending.userId,
      accountId: pending.accountId ?? null,
      intent: pending.intent ?? "connect",
    };
  }

  constructor(
    private readonly prisma: PrismaService,
    private readonly workspaces: WorkspacesService,
    private readonly entitlements: EntitlementsService,
    private readonly settings: SettingsService,
  ) {}

  /** Re-consent must not consume another account slot when the same provider identity reconnects. */
  private async assertNewSocialAccountWithinLimit(
    workspaceId: string,
    provider: "FACEBOOK" | "YOUTUBE" | "TIKTOK",
    providerUserId: string,
  ): Promise<void> {
    const existing = await this.prisma.socialAccount.findUnique({
      where: { provider_providerUserId_workspaceId: { provider, providerUserId, workspaceId } },
      select: { id: true },
    });
    if (existing) return;
    const activeCount = await this.prisma.socialAccount.count({
      where: { workspaceId, status: "ACTIVE" },
    });
    await this.entitlements.assertWithinCountLimit(workspaceId, "social_accounts", activeCount);
  }

  /** Required + operator-approved optional scopes for a provider (see oauth-scopes.ts). */
  private async scopesFor(provider: ScopeProvider): Promise<string[]> {
    const key = OPTIONAL_SCOPES_SETTING[provider];
    return requestedScopes(provider, key ? await this.settings.get(key) : "");
  }

  /** For a re-consent flow: the account being refreshed (must still be in the workspace). */
  private async reconsentTarget(pending: { workspaceId: string; accountId: string | null; intent: string }) {
    if (pending.intent !== "reconsent" || !pending.accountId) return null;
    const account = await this.prisma.socialAccount.findFirst({
      where: { id: pending.accountId, workspaceId: pending.workspaceId, status: { not: "REMOVED" } },
      select: { id: true, provider: true, providerUserId: true, displayName: true },
    });
    if (!account) throw new BadRequestException("The account you were refreshing no longer exists in this workspace. Nothing was changed.");
    return account;
  }

  /**
   * Re-consent must come back as the same provider identity; otherwise a
   * different account would silently replace or join this connection.
   * Throws before anything is written.
   */
  private assertSameIdentity(
    target: { providerUserId: string; displayName: string } | null,
    returnedIds: string[],
    providerName: string,
  ): void {
    if (!target || returnedIds.includes(target.providerUserId)) return;
    throw new BadRequestException(
      `You signed in to ${providerName} as a different account than "${target.displayName}". Nothing was changed. ` +
      `Sign in as that account to refresh its permissions, or use Connect to add the other account.`,
    );
  }

  /** Requested scopes the provider did NOT grant in this authorization. */
  private static stillMissing(requested: string[], granted: string[] | null): string[] {
    if (!granted) return [];
    return requested.filter((s) => !granted.includes(s));
  }

  /**
   * Start a permission re-consent for an existing account: re-asks for
   * declined/missing scopes (Meta auth_type=rerequest; Google consent prompt
   * with incremental scopes; TikTok re-authorization). The callback updates the
   * same account and profiles in place — ids, posts and history are kept.
   */
  async startReconsent(workspaceId: string, userId: string, accountId: string): Promise<string> {
    await this.workspaces.requireMember(workspaceId, userId, "ADMIN");
    const account = await this.prisma.socialAccount.findFirst({
      where: { id: accountId, workspaceId, status: { not: "REMOVED" } },
      select: { id: true, provider: true },
    });
    if (!account) throw new NotFoundException("Social account not found");
    const opts = { accountId: account.id, intent: "reconsent" as const };
    if (account.provider === "FACEBOOK" || account.provider === "INSTAGRAM") return this.startFacebookConnect(workspaceId, userId, opts);
    if (account.provider === "YOUTUBE") return this.startYouTubeConnect(workspaceId, userId, opts);
    if (account.provider === "TIKTOK") return this.startTikTokConnect(workspaceId, userId, opts);
    throw new BadRequestException("This provider doesn't support permission refresh.");
  }

  private redirectUri(): string {
    return providerCallbackUrls(loadConfig().apiUrl).facebookOAuth;
  }

  private googleRedirectUri(): string {
    return providerCallbackUrls(loadConfig().apiUrl).youtubeOAuth;
  }

  private tiktokRedirectUri(): string {
    return providerCallbackUrls(loadConfig().apiUrl).tiktokOAuth;
  }

  async startFacebookConnect(
    workspaceId: string,
    userId: string,
    opts: { accountId?: string; intent?: "connect" | "reconsent" } = {},
  ): Promise<string> {
    await this.workspaces.requireMember(workspaceId, userId, "ADMIN");
    const [appId, appSecret] = await Promise.all([this.settings.get("META_APP_ID"), this.settings.get("META_APP_SECRET")]);
    if (!appId || !appSecret) {
      throw new BadRequestException("Facebook integration is not configured");
    }
    const state = await this.createOAuthState(workspaceId, userId, opts);
    return facebook.getLoginUrl({
      appId,
      redirectUri: this.redirectUri(),
      state,
      scopes: await this.scopesFor("META"),
      // Without auth_type=rerequest Facebook won't show permissions the person declined before.
      rerequest: opts.intent === "reconsent",
    });
  }

  async handleFacebookCallback(code: string, state: string): Promise<{ workspaceId: string; reconsent?: { missing: string[] } }> {
    const pending = await this.consumeOAuthState(state);
    const target = await this.reconsentTarget(pending);
    const [appId, appSecret] = await Promise.all([this.settings.get("META_APP_ID"), this.settings.get("META_APP_SECRET")]);
    const short = await facebook.exchangeCodeForToken({
      appId,
      appSecret,
      redirectUri: this.redirectUri(),
      code,
    });
    const long = await facebook.exchangeForLongLivedToken({
      appId,
      appSecret,
      userToken: short.accessToken,
    });
    const me = await facebook.getMe(long.accessToken);
    this.assertSameIdentity(target, [me.id], "Facebook");
    const pages = await facebook.getPages(long.accessToken);
    const scopeInspection = await facebook.debugAccessToken({
      appId, appSecret, inputToken: long.accessToken,
    }).catch(() => null);
    const grantedScopes = scopeInspection?.scopes ?? [];
    const scopesCheckedAt = scopeInspection ? new Date() : null;
    if (!pages.length) {
      throw new BadRequestException(
        "No Facebook Pages were granted. Re-authorize and select at least one Page.",
      );
    }

    await this.assertNewSocialAccountWithinLimit(pending.workspaceId, "FACEBOOK", me.id);

    const key = loadConfig().tokenEncryptionKey;
    const expiresAt = long.expiresIn
      ? new Date(Date.now() + long.expiresIn * 1000)
      : null;

    await this.prisma.socialAccount.upsert({
      where: {
        provider_providerUserId_workspaceId: {
          provider: "FACEBOOK",
          providerUserId: me.id,
          workspaceId: pending.workspaceId,
        },
      },
      create: {
        workspaceId: pending.workspaceId,
        provider: "FACEBOOK",
        providerUserId: me.id,
        displayName: me.name,
        status: "ACTIVE",
        tokenCiphertext: encryptSecret(long.accessToken, key),
        tokenExpiresAt: expiresAt,
        providerScopes: grantedScopes,
        scopesCheckedAt,
        profiles: {
          create: pages.map((p) => ({
            providerProfileId: p.id,
            name: p.name,
            profileType: "page",
            // Page token encrypted individually; it is what the worker uses to publish.
            metadata: { tokenCiphertext: encryptSecret(p.accessToken, key), pageTasks: p.tasks },
          })),
        },
      },
      update: {
        displayName: me.name,
        status: "ACTIVE",
        tokenCiphertext: encryptSecret(long.accessToken, key),
        tokenExpiresAt: expiresAt,
        providerScopes: grantedScopes,
        scopesCheckedAt,
      },
    });

    // Refresh page profiles on reconnect (tokens rotate).
    const account = await this.prisma.socialAccount.findUnique({
      where: {
        provider_providerUserId_workspaceId: {
          provider: "FACEBOOK",
          providerUserId: me.id,
          workspaceId: pending.workspaceId,
        },
      },
    });
    if (account) {
      const existingMeta = await this.profileMetadataByProviderId(account.id);
      for (const p of pages) {
        await this.prisma.socialProfile.upsert({
          where: {
            socialAccountId_providerProfileId: {
              socialAccountId: account.id,
              providerProfileId: p.id,
            },
          },
          create: {
            socialAccountId: account.id,
            providerProfileId: p.id,
            name: p.name,
            profileType: "page",
            metadata: { tokenCiphertext: encryptSecret(p.accessToken, key), pageTasks: p.tasks },
          },
          update: {
            name: p.name,
            // Merge: keep other stored fields (e.g. eligibility snapshot); replace token + tasks.
            metadata: { ...(existingMeta.get(p.id) ?? {}), tokenCiphertext: encryptSecret(p.accessToken, key), pageTasks: p.tasks } as never,
          },
        });
      }
    }

    // Instagram: any Page with a linked IG professional account becomes an
    // INSTAGRAM social account whose profiles publish with that Page's token.
    const igPages = pages.filter((p) => p.instagram);
    if (igPages.length) {
      const igAccount = await this.prisma.socialAccount.upsert({
        where: {
          provider_providerUserId_workspaceId: {
            provider: "INSTAGRAM",
            providerUserId: me.id,
            workspaceId: pending.workspaceId,
          },
        },
        create: {
          workspaceId: pending.workspaceId,
          provider: "INSTAGRAM",
          providerUserId: me.id,
          displayName: `${me.name} (Instagram)`,
          status: "ACTIVE",
          tokenCiphertext: encryptSecret(long.accessToken, key),
          tokenExpiresAt: expiresAt,
          providerScopes: grantedScopes,
          scopesCheckedAt,
        },
        update: {
          status: "ACTIVE",
          tokenCiphertext: encryptSecret(long.accessToken, key),
          tokenExpiresAt: expiresAt,
          providerScopes: grantedScopes,
          scopesCheckedAt,
        },
      });
      const existingIgMeta = await this.profileMetadataByProviderId(igAccount.id);
      for (const p of igPages) {
        const ig = p.instagram!;
        await this.prisma.socialProfile.upsert({
          where: {
            socialAccountId_providerProfileId: {
              socialAccountId: igAccount.id,
              providerProfileId: ig.id,
            },
          },
          create: {
            socialAccountId: igAccount.id,
            providerProfileId: ig.id,
            name: `@${ig.username}`,
            profileType: "instagram",
            // IG content publishing uses the linked Page's access token.
            metadata: { tokenCiphertext: encryptSecret(p.accessToken, key), pageId: p.id, pageTasks: p.tasks },
          },
          update: {
            name: `@${ig.username}`,
            metadata: { ...(existingIgMeta.get(ig.id) ?? {}), tokenCiphertext: encryptSecret(p.accessToken, key), pageId: p.id, pageTasks: p.tasks } as never,
          },
        });
      }
    }

    if (target) {
      return { workspaceId: pending.workspaceId, reconsent: { missing: SocialService.stillMissing(await this.scopesFor("META"), scopeInspection ? grantedScopes : null) } };
    }
    return { workspaceId: pending.workspaceId };
  }

  /** providerProfileId → current metadata, so reconnects can merge rather than overwrite. */
  private async profileMetadataByProviderId(socialAccountId: string): Promise<Map<string, Record<string, unknown>>> {
    const rows = await this.prisma.socialProfile.findMany({
      where: { socialAccountId },
      select: { providerProfileId: true, metadata: true },
    });
    return new Map(rows.map((r) => [
      r.providerProfileId,
      r.metadata && typeof r.metadata === "object" && !Array.isArray(r.metadata) ? (r.metadata as Record<string, unknown>) : {},
    ]));
  }

  async handleMetaDeauthorization(signedRequest: string): Promise<{ success: true }> {
    const [encodedSignature, encodedPayload] = (signedRequest ?? "").split(".");
    if (!encodedSignature || !encodedPayload) {
      throw new BadRequestException("Invalid Meta deauthorization signature");
    }
    const appSecret = await this.settings.get("META_APP_SECRET");
    if (!appSecret) throw new BadRequestException("Meta integration is not configured");
    const signature = Buffer.from(encodedSignature, "base64url");
    const expected = createHmac("sha256", appSecret).update(encodedPayload).digest();
    if (signature.length !== expected.length || !timingSafeEqual(signature, expected)) {
      throw new BadRequestException("Invalid Meta deauthorization signature");
    }
    let payload: { algorithm?: string; user_id?: string };
    try {
      payload = JSON.parse(Buffer.from(encodedPayload, "base64url").toString("utf8")) as typeof payload;
    } catch {
      throw new BadRequestException("Invalid Meta deauthorization payload");
    }
    if (payload.algorithm !== "HMAC-SHA256" || !payload.user_id) {
      throw new BadRequestException("Unsupported Meta deauthorization payload");
    }

    const accounts = await this.prisma.socialAccount.findMany({
      where: {
        provider: { in: ["FACEBOOK", "INSTAGRAM"] },
        providerUserId: payload.user_id,
      },
      select: { id: true },
    });
    if (accounts.length) {
      const ids = accounts.map((account) => account.id);
      await this.prisma.$transaction([
        this.prisma.socialAccount.updateMany({
          where: { id: { in: ids } },
          data: { status: "REVOKED", tokenCiphertext: null, refreshCiphertext: null, tokenExpiresAt: null },
        }),
        this.prisma.socialProfile.updateMany({
          where: { socialAccountId: { in: ids } },
          data: { metadata: {} },
        }),
      ]);
    }
    return { success: true };
  }

  async handleMetaDataDeletion(signedRequest: string): Promise<{ url: string; confirmation_code: string }> {
    const [encodedSignature, encodedPayload] = (signedRequest ?? "").split(".");
    if (!encodedSignature || !encodedPayload) throw new BadRequestException("Invalid Meta data-deletion signature");
    const appSecret = await this.settings.get("META_APP_SECRET");
    if (!appSecret) throw new BadRequestException("Meta integration is not configured");
    const signature = Buffer.from(encodedSignature, "base64url");
    const expected = createHmac("sha256", appSecret).update(encodedPayload).digest();
    if (signature.length !== expected.length || !timingSafeEqual(signature, expected)) {
      throw new BadRequestException("Invalid Meta data-deletion signature");
    }
    let payload: { algorithm?: string; user_id?: string };
    try {
      payload = JSON.parse(Buffer.from(encodedPayload, "base64url").toString("utf8")) as typeof payload;
    } catch {
      throw new BadRequestException("Invalid Meta data-deletion payload");
    }
    if (payload.algorithm !== "HMAC-SHA256" || !payload.user_id) {
      throw new BadRequestException("Unsupported Meta data-deletion payload");
    }

    const accounts = await this.prisma.socialAccount.findMany({
      where: { provider: { in: ["FACEBOOK", "INSTAGRAM"] }, providerUserId: payload.user_id },
      select: { id: true },
    });
    const accountIds = accounts.map((account) => account.id);
    const profiles = accountIds.length
      ? await this.prisma.socialProfile.findMany({ where: { socialAccountId: { in: accountIds } }, select: { id: true } })
      : [];
    const profileIds = profiles.map((profile) => profile.id);
    const confirmationCode = randomToken(18);
    await this.prisma.$transaction(async (tx) => {
      if (profileIds.length) {
        // Remove provider-derived automation/comment records while retaining
        // SocialProfile rows referenced by historical PostTargets.
        await tx.autoReplyRule.deleteMany({ where: { socialProfileId: { in: profileIds } } });
        await tx.handledComment.deleteMany({ where: { socialProfileId: { in: profileIds } } });
        for (const profileId of profileIds) {
          await tx.socialProfile.update({
            where: { id: profileId },
            data: { name: "Deleted social profile", providerProfileId: `deleted_${randomToken(12)}`, metadata: {} },
          });
        }
      }
      for (const account of accounts) {
        await tx.socialAccount.update({
          where: { id: account.id },
          data: {
            providerUserId: `deleted_${randomToken(18)}`,
            displayName: "Deleted social account",
            status: "REVOKED",
            tokenCiphertext: null,
            refreshCiphertext: null,
            tokenExpiresAt: null,
          },
        });
      }
      await tx.socialDataDeletionRequest.create({ data: { confirmationCode } });
    });
    const statusUrl = `${providerCallbackUrls(loadConfig().apiUrl).metaDataDeletionStatus}?code=${encodeURIComponent(confirmationCode)}`;
    return { url: statusUrl, confirmation_code: confirmationCode };
  }

  async getMetaDataDeletionStatus(code: string): Promise<{ status: "completed" | "not_found"; completed_at?: string }> {
    if (!code) throw new BadRequestException("Confirmation code is required");
    const request = await this.prisma.socialDataDeletionRequest.findUnique({ where: { confirmationCode: code } });
    return request
      ? { status: "completed", completed_at: request.completedAt.toISOString() }
      : { status: "not_found" };
  }

  /* ------------------------ YouTube (Google OAuth) ------------------------ */

  async startYouTubeConnect(
    workspaceId: string,
    userId: string,
    opts: { accountId?: string; intent?: "connect" | "reconsent" } = {},
  ): Promise<string> {
    await this.workspaces.requireMember(workspaceId, userId, "ADMIN");
    const [clientId, clientSecret] = await Promise.all([this.settings.get("GOOGLE_CLIENT_ID"), this.settings.get("GOOGLE_CLIENT_SECRET")]);
    if (!clientId || !clientSecret) {
      throw new BadRequestException("YouTube integration is not configured");
    }
    const state = await this.createOAuthState(workspaceId, userId, opts);
    // prompt=consent + include_granted_scopes (set by getLoginUrl) re-show the
    // consent screen and keep previously granted scopes.
    return youtube.getLoginUrl({
      clientId,
      redirectUri: this.googleRedirectUri(),
      state,
      scopes: await this.scopesFor("YOUTUBE"),
    });
  }

  async handleYouTubeCallback(code: string, state: string): Promise<{ workspaceId: string; reconsent?: { missing: string[] } }> {
    const pending = await this.consumeOAuthState(state);
    const target = await this.reconsentTarget(pending);
    const [clientId, clientSecret] = await Promise.all([this.settings.get("GOOGLE_CLIENT_ID"), this.settings.get("GOOGLE_CLIENT_SECRET")]);
    const tokens = await youtube.exchangeCodeForToken({
      clientId,
      clientSecret,
      redirectUri: this.googleRedirectUri(),
      code,
    });
    if (!tokens.refreshToken) {
      // Without a refresh token the worker cannot publish later; force re-consent.
      throw new BadRequestException(
        "Google did not return a refresh token. Remove adstools from your Google account's third-party access and reconnect.",
      );
    }
    const channels = await youtube.getChannels(tokens.accessToken);
    if (!channels.length) {
      throw new BadRequestException("No YouTube channel is available on this Google account.");
    }

    this.assertSameIdentity(target, channels.map((c) => c.id), "Google / YouTube");
    // On re-consent keep the same account record (its channel id), even if Google lists another channel first.
    const primary = (target && channels.find((c) => c.id === target.providerUserId)) || channels[0]!;
    await this.assertNewSocialAccountWithinLimit(pending.workspaceId, "YOUTUBE", primary.id);

    const key = loadConfig().tokenEncryptionKey;
    const expiresAt = tokens.expiresIn ? new Date(Date.now() + tokens.expiresIn * 1000) : null;

    await this.prisma.socialAccount.upsert({
      where: {
        provider_providerUserId_workspaceId: {
          provider: "YOUTUBE",
          providerUserId: primary.id,
          workspaceId: pending.workspaceId,
        },
      },
      create: {
        workspaceId: pending.workspaceId,
        provider: "YOUTUBE",
        providerUserId: primary.id,
        displayName: primary.title,
        status: "ACTIVE",
        // The access token is short-lived; the refresh token is what the worker
        // uses to mint a fresh access token at publish time. Both encrypted.
        tokenCiphertext: encryptSecret(tokens.accessToken, key),
        refreshCiphertext: encryptSecret(tokens.refreshToken, key),
        tokenExpiresAt: expiresAt,
        providerScopes: tokens.scope?.split(/\s+/).filter(Boolean) ?? [],
        scopesCheckedAt: tokens.scope ? new Date() : null,
        profiles: {
          create: channels.map((c) => ({
            providerProfileId: c.id,
            name: c.title,
            profileType: "channel",
            // The worker reads the account's refresh token; nothing secret here.
            metadata: { channelId: c.id },
          })),
        },
      },
      update: {
        displayName: primary.title,
        status: "ACTIVE",
        tokenCiphertext: encryptSecret(tokens.accessToken, key),
        refreshCiphertext: encryptSecret(tokens.refreshToken, key),
        tokenExpiresAt: expiresAt,
        providerScopes: tokens.scope?.split(/\s+/).filter(Boolean) ?? [],
        scopesCheckedAt: tokens.scope ? new Date() : null,
      },
    });

    const account = await this.prisma.socialAccount.findUnique({
      where: {
        provider_providerUserId_workspaceId: {
          provider: "YOUTUBE",
          providerUserId: primary.id,
          workspaceId: pending.workspaceId,
        },
      },
    });
    if (account) {
      const ytMeta = await this.profileMetadataByProviderId(account.id);
      for (const c of channels) {
        await this.prisma.socialProfile.upsert({
          where: {
            socialAccountId_providerProfileId: { socialAccountId: account.id, providerProfileId: c.id },
          },
          create: {
            socialAccountId: account.id,
            providerProfileId: c.id,
            name: c.title,
            profileType: "channel",
            metadata: { channelId: c.id },
          },
          update: { name: c.title, metadata: { ...(ytMeta.get(c.id) ?? {}), channelId: c.id } as never },
        });
      }
    }

    if (target) {
      const granted = tokens.scope ? tokens.scope.split(/\s+/).filter(Boolean) : null;
      return { workspaceId: pending.workspaceId, reconsent: { missing: SocialService.stillMissing(await this.scopesFor("YOUTUBE"), granted) } };
    }
    return { workspaceId: pending.workspaceId };
  }

  /* ------------------------ TikTok (OAuth v2) ------------------------ */

  async startTikTokConnect(
    workspaceId: string,
    userId: string,
    opts: { accountId?: string; intent?: "connect" | "reconsent" } = {},
  ): Promise<string> {
    await this.workspaces.requireMember(workspaceId, userId, "ADMIN");
    const [clientKey, clientSecret] = await Promise.all([this.settings.get("TIKTOK_CLIENT_KEY"), this.settings.get("TIKTOK_CLIENT_SECRET")]);
    if (!clientKey || !clientSecret) {
      throw new BadRequestException("TikTok integration is not configured");
    }
    const state = await this.createOAuthState(workspaceId, userId, opts);
    return tiktok.getLoginUrl({ clientKey, redirectUri: this.tiktokRedirectUri(), state, scopes: await this.scopesFor("TIKTOK") });
  }

  async handleTikTokCallback(code: string, state: string): Promise<{ workspaceId: string; reconsent?: { missing: string[] } }> {
    const pending = await this.consumeOAuthState(state);
    const target = await this.reconsentTarget(pending);
    const [clientKey, clientSecret] = await Promise.all([this.settings.get("TIKTOK_CLIENT_KEY"), this.settings.get("TIKTOK_CLIENT_SECRET")]);
    const tokens = await tiktok.exchangeCodeForToken({
      clientKey,
      clientSecret,
      redirectUri: this.tiktokRedirectUri(),
      code,
    });
    if (!tokens.refreshToken) {
      throw new BadRequestException("TikTok did not return a refresh token. Reconnect and grant the video.publish scope.");
    }
    const creator = await tiktok.getCreatorInfo(tokens.accessToken);
    const openId = tokens.openId || creator.openId;
    if (!openId) throw new BadRequestException("TikTok did not return an account id.");
    this.assertSameIdentity(target, [openId], "TikTok");

    await this.assertNewSocialAccountWithinLimit(pending.workspaceId, "TIKTOK", openId);

    const key = loadConfig().tokenEncryptionKey;
    const expiresAt = tokens.expiresIn ? new Date(Date.now() + tokens.expiresIn * 1000) : null;

    await this.prisma.socialAccount.upsert({
      where: {
        provider_providerUserId_workspaceId: { provider: "TIKTOK", providerUserId: openId, workspaceId: pending.workspaceId },
      },
      create: {
        workspaceId: pending.workspaceId,
        provider: "TIKTOK",
        providerUserId: openId,
        displayName: creator.displayName,
        status: "ACTIVE",
        tokenCiphertext: encryptSecret(tokens.accessToken, key),
        refreshCiphertext: encryptSecret(tokens.refreshToken, key),
        tokenExpiresAt: expiresAt,
        providerScopes: tokens.scope?.split(",").map((scope) => scope.trim()).filter(Boolean) ?? [],
        scopesCheckedAt: tokens.scope ? new Date() : null,
        profiles: {
          create: [{ providerProfileId: openId, name: creator.displayName, profileType: "tiktok", metadata: { openId } }],
        },
      },
      update: {
        displayName: creator.displayName,
        status: "ACTIVE",
        tokenCiphertext: encryptSecret(tokens.accessToken, key),
        refreshCiphertext: encryptSecret(tokens.refreshToken, key),
        tokenExpiresAt: expiresAt,
        providerScopes: tokens.scope?.split(",").map((scope) => scope.trim()).filter(Boolean) ?? [],
        scopesCheckedAt: tokens.scope ? new Date() : null,
      },
    });
    const account = await this.prisma.socialAccount.findUnique({
      where: { provider_providerUserId_workspaceId: { provider: "TIKTOK", providerUserId: openId, workspaceId: pending.workspaceId } },
    });
    if (account) {
      await this.prisma.socialProfile.upsert({
        where: { socialAccountId_providerProfileId: { socialAccountId: account.id, providerProfileId: openId } },
        create: { socialAccountId: account.id, providerProfileId: openId, name: creator.displayName, profileType: "tiktok", metadata: { openId } },
        update: { name: creator.displayName, metadata: { ...((await this.profileMetadataByProviderId(account.id)).get(openId) ?? {}), openId } as never },
      });
    }
    if (target) {
      const granted = tokens.scope ? tokens.scope.split(/[\s,]+/).filter(Boolean) : null;
      return { workspaceId: pending.workspaceId, reconsent: { missing: SocialService.stillMissing(await this.scopesFor("TIKTOK"), granted) } };
    }
    return { workspaceId: pending.workspaceId };
  }

  async getAccountDiagnostics(workspaceId: string, userId: string, accountId: string) {
    await this.workspaces.requireMember(workspaceId, userId, "VIEWER");
    const account = await this.prisma.socialAccount.findFirst({
      where: { id: accountId, workspaceId, status: { not: "REMOVED" } },
      select: {
        id: true, provider: true, status: true, providerUserId: true,
        tokenCiphertext: true, refreshCiphertext: true, providerScopes: true, scopesCheckedAt: true,
        profiles: { select: { id: true, name: true, providerProfileId: true, profileType: true, metadata: true } },
      },
    });
    if (!account) throw new NotFoundException("Social account not found");

    // Same scope list the login/re-consent flow requests (required + approved optional).
    const scopeProvider = scopeProviderFor(account.provider);
    const requested = scopeProvider ? await this.scopesFor(scopeProvider) : [];
    let declined: string[] = [];
    let granted = account.providerScopes;
    let checkedAt = account.scopesCheckedAt;
    let validity: "valid" | "invalid" | "unknown" = "unknown";
    let granularScopes: { scope: string; targetIds: string[] | null }[] = [];
    let diagnosticError: string | null = null;
    let youtubeRefresh: Promise<{ accessToken: string; scope?: string }> | null = null;
    let tiktokRefresh: Promise<{ accessToken: string; scope?: string }> | null = null;

    if (account.provider === "FACEBOOK" || account.provider === "INSTAGRAM") {
      const [appId, appSecret] = await Promise.all([
        this.settings.get("META_APP_ID"), this.settings.get("META_APP_SECRET"),
      ]);
      if (account.tokenCiphertext && appId && appSecret) {
        try {
          const token = decryptSecret(account.tokenCiphertext, loadConfig().tokenEncryptionKey);
          const debug = await facebook.debugAccessToken({ appId, appSecret, inputToken: token });
          granted = debug.scopes;
          granularScopes = debug.granularScopes;
          // Permissions the person explicitly declined need auth_type=rerequest to be asked again.
          declined = (await facebook.getUserPermissions(token).catch(() => []))
            .filter((p) => p.status === "declined")
            .map((p) => p.permission);
          checkedAt = new Date();
          validity = debug.isValid ? "valid" : "invalid";
          await this.prisma.socialAccount.update({
            where: { id: account.id },
            data: { providerScopes: granted, scopesCheckedAt: checkedAt },
          });
        } catch (error) {
          diagnosticError = error instanceof Error ? error.message : "Meta token inspection failed";
        }
      } else {
        diagnosticError = "Meta app credentials or stored user token are unavailable; live scope inspection cannot run.";
      }
    } else if (account.provider === "YOUTUBE") {
      // Google returns the granted scopes with every refresh — that is the live view.
      youtubeRefresh = this.refreshYouTubeForDiagnostics(account);
      const r = await youtubeRefresh.catch(() => null);
      if (r) {
        if (r.scope) {
          granted = r.scope.split(/\s+/).filter(Boolean);
          checkedAt = new Date();
          await this.prisma.socialAccount.update({ where: { id: account.id }, data: { providerScopes: granted, scopesCheckedAt: checkedAt } });
        } else {
          granted = account.providerScopes;
        }
        validity = "valid";
      } else {
        granted = account.providerScopes;
        validity = account.refreshCiphertext ? "unknown" : "invalid";
        diagnosticError = "Google token refresh failed; see the channel checks below.";
      }
    } else if (account.provider === "TIKTOK") {
      tiktokRefresh = this.refreshTikTokForDiagnostics(account);
      const r = await tiktokRefresh.catch(() => null);
      if (r?.scope) {
        granted = r.scope.split(/[,\s]+/).filter(Boolean);
        checkedAt = new Date();
        validity = "valid";
        await this.prisma.socialAccount.update({ where: { id: account.id }, data: { providerScopes: granted, scopesCheckedAt: checkedAt } });
      } else {
        granted = account.providerScopes;
        validity = r ? "valid" : account.refreshCiphertext ? "unknown" : "invalid";
        if (!r) diagnosticError = "TikTok token refresh failed; see the account checks below.";
      }
    }

    const required = requested;
    const missing = required.filter((scope) => !granted.includes(scope));
    const scopeView: MetaScopeView = { granted, granular: granularScopes, live: validity !== "unknown" && !diagnosticError };
    const key = loadConfig().tokenEncryptionKey;

    const profiles = await Promise.all(account.profiles.map(async (profile) => {
      const metadata = profile.metadata && typeof profile.metadata === "object" && !Array.isArray(profile.metadata)
        ? profile.metadata as Record<string, unknown>
        : {};
      const pageTasks = Array.isArray(metadata.pageTasks)
        ? metadata.pageTasks.filter((task): task is string => typeof task === "string")
        : null;
      let pageToken: string | null = null;
      if (typeof metadata.tokenCiphertext === "string") {
        try { pageToken = decryptSecret(metadata.tokenCiphertext, key); } catch { pageToken = null; }
      }
      const accountActive = account.status === "ACTIVE";
      let eligibility: Eligibility | null = null;
      if (account.provider === "INSTAGRAM") {
        eligibility = await instagramEligibility(
          {
            igUserId: profile.providerProfileId, igName: profile.name,
            pageId: typeof metadata.pageId === "string" ? metadata.pageId : null,
            pageToken, pageTasks, accountActive, scopes: scopeView,
          },
          { getPageInstagramAccount: facebook.getPageInstagramAccount, getPublishingLimit: instagram.getPublishingLimit },
        );
      } else if (account.provider === "FACEBOOK") {
        eligibility = await facebookPageEligibility(
          { pageId: profile.providerProfileId, pageName: profile.name, pageToken, pageTasks, accountActive, scopes: scopeView },
          { getPage: facebook.getPage },
        );
      } else if (account.provider === "YOUTUBE") {
        const last = await this.prisma.publishingResult.findFirst({
          where: { providerPostId: { not: null }, publishJob: { postTarget: { socialProfileId: profile.id } } },
          orderBy: { publishedAt: "desc" },
          select: { providerPostId: true, publishJob: { select: { postTarget: { select: { providerOptions: true } } } } },
        });
        const opts = last?.publishJob.postTarget.providerOptions as Record<string, unknown> | null | undefined;
        const refresh = youtubeRefresh;
        eligibility = await youtubeEligibility(
          {
            channelId: profile.providerProfileId,
            accountActive,
            hasRefreshToken: Boolean(account.refreshCiphertext),
            lastUpload: last?.providerPostId
              ? { videoId: last.providerPostId, requestedPrivacy: typeof opts?.youtubePrivacy === "string" ? opts.youtubePrivacy : "public" }
              : null,
          },
          {
            refresh: () => refresh ?? Promise.reject(new Error("YouTube is not configured")),
            getChannelStatus: youtube.getChannelStatus,
            getVideoStatuses: youtube.getVideoStatuses,
          },
        );
      } else if (account.provider === "TIKTOK") {
        const rejected = await this.prisma.publishJob.findFirst({
          where: { postTarget: { socialProfileId: profile.id }, lastError: { contains: "unaudited_client" } },
          orderBy: { createdAt: "desc" },
          select: { id: true, createdAt: true },
        });
        const published = rejected
          ? await this.prisma.publishingResult.findFirst({
            where: { providerPostId: { not: null }, publishedAt: { gt: rejected.createdAt }, publishJob: { postTarget: { socialProfileId: profile.id } } },
            select: { id: true },
          })
          : null;
        const refresh = tiktokRefresh;
        eligibility = await tiktokEligibility(
          {
            accountActive,
            hasRefreshToken: Boolean(account.refreshCiphertext),
            appAudited: /^(yes|true|1)$/i.test((await this.settings.get("TIKTOK_APP_AUDITED")) ?? ""),
            lastUnauditedRejection: Boolean(rejected && !published),
          },
          {
            refresh: () => refresh ?? Promise.reject(new Error("TikTok is not configured")),
            queryCreatorPostingInfo: tiktok.queryCreatorPostingInfo,
          },
        );
      }
      if (eligibility) await this.storeEligibilitySnapshot(profile.id, eligibility);
      return {
        id: profile.id,
        name: profile.name,
        type: profile.profileType,
        pageTasks,
        canCreateContent: pageTasks ? pageTasks.includes("CREATE_CONTENT") : null,
        metaTargetedScopes: granularScopes
          .filter((item) => item.targetIds?.includes(profile.providerProfileId))
          .map((item) => item.scope),
        metaScopesApplyingToAllTargets: granularScopes
          .filter((item) => !item.targetIds?.length)
          .map((item) => item.scope),
        eligibility,
      };
    }));

    return {
      accountId: account.id,
      provider: account.provider,
      connectionStatus: account.status,
      tokenValidity: validity,
      grantedScopes: granted,
      requiredScopes: required,
      missingScopes: missing,
      declinedScopes: declined.filter((scope) => required.includes(scope)),
      canReconsent: account.status === "ACTIVE" || Boolean(account.tokenCiphertext),
      scopesCheckedAt: checkedAt?.toISOString() ?? null,
      profiles,
      granularScopes,
      diagnosticError,
      note: account.provider === "FACEBOOK" || account.provider === "INSTAGRAM"
        ? "Meta scopes are inspected live through debug_token. Each profile's eligibility is checked live: Page token, linked Instagram professional account, per-account permission targets, and Instagram's content_publishing_limit endpoint. Page tasks come from the last connection's /me/accounts snapshot."
        : account.provider === "YOUTUBE"
          ? "YouTube scopes come live from Google's token refresh. Channel status (channels.list part=status) and the visibility of the last adstools upload (videos.list part=status) are checked live."
          : "TikTok scopes come live from the token refresh. Posting restrictions, privacy options and maximum duration come live from creator_info. Whether the app passed TikTok's audit can't be read from TikTok's API; it comes from the TIKTOK_APP_AUDITED setting and the last TikTok rejection.",
    };
  }

  /** Mint a fresh YouTube access token (stored like analytics does) and return Google's granted scopes. */
  private async refreshYouTubeForDiagnostics(account: { id: string; refreshCiphertext: string | null }): Promise<{ accessToken: string; scope?: string }> {
    if (!account.refreshCiphertext) throw new Error("No refresh token stored");
    const [clientId, clientSecret] = await Promise.all([this.settings.get("GOOGLE_CLIENT_ID"), this.settings.get("GOOGLE_CLIENT_SECRET")]);
    if (!clientId || !clientSecret) throw new Error("YouTube is not configured");
    const key = loadConfig().tokenEncryptionKey;
    const tokens = await youtube.refreshAccessToken({ clientId, clientSecret, refreshToken: decryptSecret(account.refreshCiphertext, key) });
    await this.prisma.socialAccount.update({
      where: { id: account.id },
      data: {
        tokenCiphertext: encryptSecret(tokens.accessToken, key),
        tokenExpiresAt: tokens.expiresIn ? new Date(Date.now() + tokens.expiresIn * 1000) : null,
      },
    });
    return { accessToken: tokens.accessToken, scope: tokens.scope };
  }

  /** Same token handling as analytics (TikTok rotates refresh tokens, so store both). */
  private async refreshTikTokForDiagnostics(account: { id: string; refreshCiphertext: string | null }): Promise<{ accessToken: string; scope?: string }> {
    if (!account.refreshCiphertext) throw new Error("No refresh token stored");
    const [clientKey, clientSecret] = await Promise.all([this.settings.get("TIKTOK_CLIENT_KEY"), this.settings.get("TIKTOK_CLIENT_SECRET")]);
    if (!clientKey || !clientSecret) throw new Error("TikTok is not configured");
    const key = loadConfig().tokenEncryptionKey;
    const tokens = await tiktok.refreshAccessToken({ clientKey, clientSecret, refreshToken: decryptSecret(account.refreshCiphertext, key) });
    await this.prisma.socialAccount.update({
      where: { id: account.id },
      data: {
        tokenCiphertext: encryptSecret(tokens.accessToken, key),
        refreshCiphertext: tokens.refreshToken ? encryptSecret(tokens.refreshToken, key) : undefined,
        tokenExpiresAt: tokens.expiresIn ? new Date(Date.now() + tokens.expiresIn * 1000) : null,
      },
    });
    return { accessToken: tokens.accessToken, scope: tokens.scope };
  }

  /**
   * Keep the latest eligibility result on the profile (merged into metadata,
   * never replacing tokens) so lists and the composer can warn without a
   * live provider call.
   */
  private async storeEligibilitySnapshot(profileId: string, e: Eligibility): Promise<void> {
    const current = await this.prisma.socialProfile.findUnique({ where: { id: profileId }, select: { metadata: true } });
    const meta = current?.metadata && typeof current.metadata === "object" && !Array.isArray(current.metadata)
      ? (current.metadata as Record<string, unknown>)
      : {};
    await this.prisma.socialProfile.update({
      where: { id: profileId },
      data: {
        metadata: {
          ...meta,
          eligibility: {
            canPublish: e.canPublish,
            checkedAt: e.checkedAt,
            problems: e.checks.filter((c) => c.blocking !== false && (c.status === "fail" || c.status === "unknown")).map((c) => `${c.label}: ${c.detail}`),
          },
        } as never,
      },
    });
  }

  async listProfiles(workspaceId: string, userId: string) {
    await this.workspaces.requireMember(workspaceId, userId, "VIEWER");
    const accounts = await this.prisma.socialAccount.findMany({
      where: { workspaceId, status: { not: "REMOVED" } },
      include: { profiles: true },
      orderBy: { createdAt: "asc" },
    });
    const now = Date.now();
    return accounts.map((a) => {
      const expiresAt = a.tokenExpiresAt?.getTime() ?? null;
      const active = a.status === "ACTIVE";
      const hasCredentials = Boolean(a.tokenCiphertext || a.refreshCiphertext);
      let health: "connected" | "inactive" | "credentials_missing" | "expired" | "access_expired_refreshable" | "expiring_soon" | "expiry_unknown" | "no_profiles";
      if (!active) health = "inactive";
      else if (!hasCredentials) health = "credentials_missing";
      else if (a.profiles.length === 0) health = "no_profiles";
      else if (expiresAt !== null && expiresAt <= now && a.refreshCiphertext) health = "access_expired_refreshable";
      else if (expiresAt !== null && expiresAt <= now) health = "expired";
      else if (expiresAt !== null && expiresAt <= now + 7 * 24 * 60 * 60 * 1000) health = "expiring_soon";
      else if (expiresAt === null) health = "expiry_unknown";
      else health = "connected";
      return {
        id: a.id,
        provider: a.provider,
        displayName: a.displayName,
        status: a.status,
        health,
        tokenExpiresAt: a.tokenExpiresAt?.toISOString() ?? null,
        profiles: a.profiles.map((p) => {
          const meta = p.metadata && typeof p.metadata === "object" && !Array.isArray(p.metadata) ? (p.metadata as Record<string, unknown>) : {};
          const e = meta.eligibility as { canPublish?: boolean | null; checkedAt?: string; problems?: string[] } | undefined;
          return {
            id: p.id,
            name: p.name,
            type: p.profileType,
            /** The Facebook Page ID (or Instagram / YouTube / TikTok id). Public; never a token. */
            providerProfileId: p.providerProfileId,
            eligibility: e ? { canPublish: e.canPublish ?? null, checkedAt: e.checkedAt ?? null, problems: e.problems ?? [] } : null,
          };
        }),
      };
    });
  }

  async disconnect(workspaceId: string, userId: string, accountId: string): Promise<void> {
    await this.workspaces.requireMember(workspaceId, userId, "ADMIN");
    const account = await this.prisma.socialAccount.findFirst({
      where: { id: accountId, workspaceId, status: { not: "REMOVED" } },
    });
    if (!account) throw new NotFoundException("Account not found");
    // Instagram profiles discovered through Facebook depend on the same
    // Page authorization. Disconnecting that Facebook identity revokes both.
    const related = await this.prisma.socialAccount.findMany({
      where: {
        workspaceId,
        status: { not: "REMOVED" },
        providerUserId: account.providerUserId,
        provider: account.provider === "FACEBOOK" ? { in: ["FACEBOOK", "INSTAGRAM"] } : account.provider,
      },
      select: { id: true },
    });
    const ids = related.map((item) => item.id);
    await this.prisma.$transaction([
      this.prisma.socialAccount.updateMany({
        where: { id: { in: ids } },
        data: { status: "REVOKED", tokenCiphertext: null, refreshCiphertext: null, tokenExpiresAt: null },
      }),
      this.prisma.socialProfile.updateMany({
        where: { socialAccountId: { in: ids } },
        data: { metadata: {} },
      }),
    ]);
  }
}
