import { BadRequestException, Injectable, NotFoundException } from "@nestjs/common";
import type { AdCreation, Prisma } from "@socialflow/database";
import {
  CAROUSEL_AD_CTAS, CAROUSEL_AD_LIMITS, PAGE_POST_CTAS, approvedOptionalScopes, carouselAdWarnings, decryptSecret, validateCarouselAdSpec, type CarouselAdSpec,
} from "@socialflow/shared";
import { PrismaService } from "../prisma/prisma.service";
import { WorkspacesService } from "../workspaces/workspaces.service";
import { QueueService } from "../queue/queue.service";
import { SettingsService } from "../settings/settings.service";
import type { CreateCarouselAdDto } from "./dto";

export interface AdAccountView { id: string; name: string; currency: string; status: number }

/** Lists what the Marketing API needs to know: a Meta call made with the user's own token. */
export type GraphGet = (path: string, params: Record<string, string>, token: string) => Promise<any>;

const graphGet: GraphGet = async (path, params, token) => {
  const u = new URL(`https://graph.facebook.com/${process.env.FB_API_VERSION ?? "v26.0"}/${path}`);
  for (const [k, v] of Object.entries(params)) u.searchParams.set(k, v);
  const res = await fetch(u, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(15_000), redirect: "error" });
  const body = (await res.json().catch(() => null)) as { error?: { message?: string; code?: number } } | null;
  if (!res.ok || !body || body.error) throw Object.assign(new Error(body?.error?.message ?? `Meta HTTP ${res.status}`), { code: body?.error?.code });
  return body;
};

@Injectable()
export class AdsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly workspaces: WorkspacesService,
    private readonly queue: QueueService,
    private readonly settings: SettingsService,
  ) {}

  /** Test seam. */
  graph: GraphGet = graphGet;

  /**
   * What the carousel-ad editor needs: buttons, limits, and per connected
   * Facebook account whether it can create ads, its Pages and ad accounts.
   */
  async setup(workspaceId: string, userId: string) {
    await this.workspaces.requireMember(workspaceId, userId, "EDITOR");
    const enabledByAdmin = approvedOptionalScopes("META", await this.settings.get("META_OPTIONAL_SCOPES")).includes("ads_management");
    const accounts = await this.prisma.socialAccount.findMany({
      where: { workspaceId, provider: "FACEBOOK", status: "ACTIVE" },
      include: { profiles: true },
      orderBy: { createdAt: "asc" },
    });
    return {
      ctas: CAROUSEL_AD_CTAS,
      pagePostCtas: PAGE_POST_CTAS,
      limits: CAROUSEL_AD_LIMITS,
      adsPermissionEnabled: enabledByAdmin,
      accounts: await Promise.all(accounts.map(async (a) => {
        const hasAdsPermission = a.providerScopes.includes("ads_management");
        let adAccounts: AdAccountView[] | null = null;
        let error: string | null = null;
        if (hasAdsPermission && a.tokenCiphertext) {
          try {
            adAccounts = await this.adAccounts(decryptSecret(a.tokenCiphertext));
          } catch (e) {
            error = `Couldn't list ad accounts: ${e instanceof Error ? e.message.slice(0, 200) : "Meta error"}`;
          }
        }
        return {
          socialAccountId: a.id,
          name: a.displayName,
          hasAdsPermission,
          pages: a.profiles.map((p) => ({ profileId: p.id, pageId: p.providerProfileId, name: p.name })),
          adAccounts,
          error,
        };
      })),
    };
  }

  private async adAccounts(token: string): Promise<AdAccountView[]> {
    const r = await this.graph("me/adaccounts", { fields: "id,name,currency,account_status", limit: "100" }, token);
    return ((r.data ?? []) as { id: string; name?: string; currency?: string; account_status?: number }[]).map((x) => ({
      id: x.id, name: x.name ?? x.id, currency: x.currency ?? "USD", status: x.account_status ?? 0,
    }));
  }

  /** Validate everything we can before queueing; the worker creates the paused ad. */
  async createCarouselAd(workspaceId: string, userId: string, dto: CreateCarouselAdDto) {
    const pagePost = dto.spec.mode === "page_post";
    // A paused ad can spend money once turned on: admins only. A Page post is like any post: editors.
    await this.workspaces.requireMember(workspaceId, userId, pagePost ? "EDITOR" : "ADMIN");
    const spec: CarouselAdSpec = {
      ...dto.spec,
      mode: pagePost ? "page_post" : "ad",
      name: (dto.spec.name ?? "").trim(),
      countries: pagePost ? [] : [...new Set((dto.spec.countries ?? []).map((c) => c.toUpperCase()))],
      ...(pagePost ? { dailyBudget: 0, ageMin: 0, ageMax: 0 } : {}),
      cards: dto.spec.cards.map((c) => ({ ...c, headline: c.headline.trim(), description: c.description?.trim() || undefined })),
    };
    const errors = validateCarouselAdSpec(spec);
    if (errors.length) throw new BadRequestException(errors.join(" "));

    const account = await this.prisma.socialAccount.findFirst({
      where: { id: dto.socialAccountId, workspaceId, provider: "FACEBOOK", status: "ACTIVE" },
      include: { profiles: true },
    });
    if (!account?.tokenCiphertext) throw new NotFoundException("Facebook account not found in this workspace.");
    if (!account.providerScopes.includes("ads_management")) {
      throw new BadRequestException("This Facebook account hasn't granted ads_management. An admin enables it in Admin → Integrations → Meta scopes; then refresh the account's permissions in Social accounts.");
    }
    const page = account.profiles.find((p) => p.id === dto.pageProfileId);
    if (!page) throw new BadRequestException("Choose a Facebook Page of this account.");
    const adAccounts = await this.adAccounts(decryptSecret(account.tokenCiphertext)).catch((e) => {
      throw new BadRequestException(`Couldn't check your ad accounts with Meta: ${e instanceof Error ? e.message.slice(0, 200) : "error"}`);
    });
    const adAccount = adAccounts.find((x) => x.id === dto.adAccountId);
    if (!adAccount) throw new BadRequestException("This Facebook account has no access to that ad account.");
    if (adAccount.status !== 1) throw new BadRequestException(`The ad account "${adAccount.name}" isn't active (Meta status ${adAccount.status}). Fix it in Ads Manager first.`);

    const ids = [...new Set(spec.cards.map((c) => c.mediaAssetId))];
    const assets = await this.prisma.mediaAsset.findMany({ where: { id: { in: ids }, workspaceId } });
    for (const [i, c] of spec.cards.entries()) {
      const a = assets.find((x) => x.id === c.mediaAssetId);
      if (!a) throw new BadRequestException(`Card ${i + 1}: that file isn't in this workspace's media library.`);
      if (a.status !== "READY" || !a.objectKey) throw new BadRequestException(`Card ${i + 1}: "${a.fileName}" isn't ready yet.`);
      if (!a.mimeType.startsWith("image/") && !a.mimeType.startsWith("video/")) throw new BadRequestException(`Card ${i + 1}: only images and videos can be used.`);
    }

    const row = await this.prisma.adCreation.create({
      data: {
        workspaceId, createdById: userId, socialAccountId: account.id, pageId: page.providerProfileId, adAccountId: adAccount.id,
        status: "QUEUED", step: "queued", spec: spec as unknown as Prisma.InputJsonValue,
      },
    });
    await this.prisma.auditLog.create({
      data: { workspaceId, actorId: userId, action: pagePost ? "ads.carousel.page_post" : "ads.carousel.create", resource: "ad_creation", resourceId: row.id, metadata: { adAccountId: adAccount.id, pageId: page.providerProfileId, cards: spec.cards.length, dailyBudget: spec.dailyBudget, currency: adAccount.currency } },
    }).catch(() => undefined);
    await this.queue.enqueueAdCreation(row.id);
    return { ...this.view(row), warnings: carouselAdWarnings(spec), currency: adAccount.currency };
  }

  async get(workspaceId: string, userId: string, id: string) {
    await this.workspaces.requireMember(workspaceId, userId, "VIEWER");
    const row = await this.prisma.adCreation.findFirst({ where: { id, workspaceId } });
    if (!row) throw new NotFoundException("Ad not found");
    return this.view(row);
  }

  async list(workspaceId: string, userId: string) {
    await this.workspaces.requireMember(workspaceId, userId, "VIEWER");
    const rows = await this.prisma.adCreation.findMany({ where: { workspaceId }, orderBy: { createdAt: "desc" }, take: 20 });
    return { items: rows.map((r) => this.view(r)) };
  }

  view(r: AdCreation) {
    const result = (r.result ?? {}) as { adId?: string; campaignId?: string; adSetId?: string; creativeId?: string; adsManagerUrl?: string; postId?: string; postUrl?: string };
    const spec = r.spec as unknown as CarouselAdSpec;
    return {
      id: r.id, status: r.status, step: r.step, error: r.error, name: spec.name || "Page carousel", cards: spec.cards.length,
      adAccountId: r.adAccountId, pageId: r.pageId,
      adId: result.adId ?? null, campaignId: result.campaignId ?? null, adSetId: result.adSetId ?? null, creativeId: result.creativeId ?? null,
      adsManagerUrl: r.status === "CREATED" ? result.adsManagerUrl ?? null : null,
      mode: spec.mode ?? "ad",
      postId: result.postId ?? null,
      postUrl: r.status === "CREATED" ? result.postUrl ?? null : null,
      createdAt: r.createdAt,
    };
  }
}
