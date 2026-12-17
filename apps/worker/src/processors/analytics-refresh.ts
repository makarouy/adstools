import type { PrismaClient } from "@socialflow/database";
import { decryptSecret, encryptSecret, facebook, instagram, youtube, tiktok } from "@socialflow/shared";
import { setting } from "../settings";

/**
 * Periodic analytics refresh: for every workspace whose `analytics` entitlement
 * is enabled, pull fresh metrics for each published target from the official
 * insights APIs and store a snapshot. Mirrors the API AnalyticsService but runs
 * on a worker timer. Per-target failures are swallowed so one bad target does
 * not stop the pass. Values are stored verbatim — never fabricated.
 */
export async function runAnalyticsRefreshPass(prisma: PrismaClient): Promise<{ refreshed: number }> {
  const ents = await prisma.entitlement.findMany({
    where: { featureKey: "analytics", enabled: true, OR: [{ limitValue: null }, { limitValue: { gt: 0 } }] },
    select: { workspaceId: true },
  });
  const workspaceIds = [...new Set(ents.map((e) => e.workspaceId))];
  if (!workspaceIds.length) return { refreshed: 0 };

  const targets = await prisma.postTarget.findMany({
    where: { post: { workspaceId: { in: workspaceIds } }, status: "PUBLISHED" },
    include: {
      job: { include: { result: true } },
      socialProfile: { include: { socialAccount: true } },
    },
    take: 2000,
  });

  let refreshed = 0;
  for (const t of targets as any[]) {
    try {
      const provider = t.socialProfile.socialAccount.provider;
      const insightsId = insightsIdFor(provider, t);
      if (!insightsId) continue;
      const metrics = await fetchMetrics(prisma, provider, insightsId, t);
      await prisma.postMetric.create({ data: { postTargetId: t.id, provider, providerPostId: insightsId, metrics } });
      refreshed++;
    } catch {
      /* skip this target this pass */
    }
  }
  return { refreshed };
}

function insightsIdFor(provider: string, target: any): string | null {
  if (provider === "TIKTOK") return ((target.job?.result?.responseMetadata ?? {}) as { tiktokPostId?: string }).tiktokPostId ?? null;
  return target.job?.result?.providerPostId ?? null;
}

function profileToken(profile: any): string {
  const meta = (profile.metadata ?? {}) as { tokenCiphertext?: string };
  if (!meta.tokenCiphertext) throw new Error("no token");
  return decryptSecret(meta.tokenCiphertext);
}

async function fetchMetrics(prisma: PrismaClient, provider: string, insightsId: string, target: any): Promise<Record<string, number>> {
  const profile = target.socialProfile;
  const account = profile.socialAccount;
  if (provider === "FACEBOOK") return { ...(await facebook.getPostInsights(insightsId, profileToken(profile))) };
  if (provider === "INSTAGRAM") return { ...(await instagram.getMediaInsights(insightsId, profileToken(profile))) };
  if (provider === "YOUTUBE") return { ...(await youtube.getVideoStats(insightsId, await oauthToken(prisma, account, "youtube"))) };
  if (provider === "TIKTOK") return { ...(await tiktok.getVideoStats(await oauthToken(prisma, account, "tiktok"), insightsId)) };
  throw new Error(`unsupported ${provider}`);
}

async function oauthToken(prisma: PrismaClient, account: any, kind: "youtube" | "tiktok"): Promise<string> {
  if (!account.refreshCiphertext) throw new Error("no refresh token");
  const refreshToken = decryptSecret(account.refreshCiphertext);
  const tokens =
    kind === "youtube"
      ? await youtube.refreshAccessToken({
          clientId: await setting(prisma, "GOOGLE_CLIENT_ID"),
          clientSecret: await setting(prisma, "GOOGLE_CLIENT_SECRET"),
          refreshToken,
        })
      : await tiktok.refreshAccessToken({
          clientKey: await setting(prisma, "TIKTOK_CLIENT_KEY"),
          clientSecret: await setting(prisma, "TIKTOK_CLIENT_SECRET"),
          refreshToken,
        });
  await prisma.socialAccount.update({
    where: { id: account.id },
    data: {
      tokenCiphertext: encryptSecret(tokens.accessToken),
      refreshCiphertext: tokens.refreshToken ? encryptSecret(tokens.refreshToken) : undefined,
      tokenExpiresAt: tokens.expiresIn ? new Date(Date.now() + tokens.expiresIn * 1000) : null,
    },
  });
  return tokens.accessToken;
}
