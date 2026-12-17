import { ForbiddenException, Injectable } from "@nestjs/common";
import type { FeatureKey } from "@socialflow/shared";
import { PrismaService } from "../prisma/prisma.service";

/**
 * Entitlement enforcement. Each workspace has entitlement rows seeded from its
 * plan; usage is counted per calendar month in UsageRecord. limitValue null
 * means unlimited.
 */
@Injectable()
export class EntitlementsService {
  constructor(private readonly prisma: PrismaService) {}

  private periodStart(): Date {
    const now = new Date();
    return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  }

  async limit(workspaceId: string, feature: FeatureKey): Promise<number | null> {
    const ent = await this.prisma.entitlement.findUnique({
      where: { workspaceId_featureKey: { workspaceId, featureKey: feature } },
    });
    if (!ent || !ent.enabled) return 0;
    return ent.limitValue ?? null;
  }

  /** Monthly usage count for metered features (e.g. monthly_posts). */
  async usageThisPeriod(workspaceId: string, feature: FeatureKey): Promise<number> {
    const agg = await this.prisma.usageRecord.aggregate({
      where: { workspaceId, featureKey: feature, periodStart: this.periodStart() },
      _sum: { quantity: true },
    });
    return agg._sum.quantity ?? 0;
  }

  /** Throw if adding `quantity` would exceed the plan limit for a metered feature. */
  async assertWithinMonthlyLimit(
    workspaceId: string,
    feature: FeatureKey,
    quantity = 1,
  ): Promise<void> {
    const limit = await this.limit(workspaceId, feature);
    if (limit === null) return; // unlimited
    const used = await this.usageThisPeriod(workspaceId, feature);
    if (used + quantity > limit) {
      throw new ForbiddenException(
        `Plan limit reached for ${feature} (${limit}/month). Upgrade to post more.`,
      );
    }
  }

  async recordUsage(
    workspaceId: string,
    feature: FeatureKey,
    quantity = 1,
  ): Promise<void> {
    await this.prisma.usageRecord.create({
      data: { workspaceId, featureKey: feature, quantity, periodStart: this.periodStart() },
    });
  }

  /** Throw if adding one more of a countable resource (accounts, members) exceeds the limit. */
  async assertWithinCountLimit(
    workspaceId: string,
    feature: FeatureKey,
    currentCount: number,
  ): Promise<void> {
    const limit = await this.limit(workspaceId, feature);
    if (limit === null) return;
    if (currentCount + 1 > limit) {
      throw new ForbiddenException(
        `Plan limit reached for ${feature} (${limit}). Upgrade to add more.`,
      );
    }
  }
}
