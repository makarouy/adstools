import { BadRequestException, Injectable, NotFoundException } from "@nestjs/common";
import { PLAN_CATALOG } from "@socialflow/shared";
import { PrismaService } from "../prisma/prisma.service";

/**
 * Platform operator views: fleet-wide counts, revenue, and publishing-queue
 * health. Read-only aggregates; no tenant data is modified. Authorization is
 * enforced by AdminGuard on the controller.
 */
@Injectable()
export class AdminService {
  constructor(private readonly prisma: PrismaService) {}

  async overview() {
    const [users, workspaces, posts, paidAgg, jobGroups, recentFailures, needsRecon] = await Promise.all([
      this.prisma.user.count(),
      this.prisma.workspace.count(),
      this.prisma.post.count(),
      this.prisma.payment.aggregate({ where: { status: "SUCCEEDED" }, _sum: { amountCents: true }, _count: true }),
      this.prisma.publishJob.groupBy({ by: ["status"], _count: { _all: true } }),
      this.prisma.publishJob.findMany({
        where: { status: "FAILED" },
        orderBy: { createdAt: "desc" },
        take: 10,
        select: { id: true, lastError: true, createdAt: true },
      }),
      this.prisma.publishJob.count({ where: { status: "NEEDS_RECONCILIATION" } }),
    ]);

    const queue: Record<string, number> = {};
    for (const g of jobGroups as { status: string; _count: { _all: number } }[]) {
      queue[g.status] = g._count._all;
    }

    return {
      totals: {
        users,
        workspaces,
        posts,
        payingCustomers: paidAgg._count ?? 0,
        revenueCents: paidAgg._sum?.amountCents ?? 0,
      },
      queue,
      needsReconciliation: needsRecon,
      recentFailures: recentFailures.map((f) => ({ id: f.id, error: f.lastError, at: f.createdAt })),
    };
  }

  async listUsers(limit = 50) {
    const users = await this.prisma.user.findMany({
      orderBy: { createdAt: "desc" },
      take: Math.min(limit, 200),
      select: {
        id: true, name: true, email: true, status: true, isPlatformAdmin: true,
        emailVerifiedAt: true, twoFactorEnabledAt: true, createdAt: true,
        _count: { select: { memberships: true } },
      },
    });
    return users.map((u) => ({
      id: u.id, name: u.name, email: u.email, status: u.status,
      isPlatformAdmin: u.isPlatformAdmin,
      emailVerified: !!u.emailVerifiedAt,
      twoFactor: !!u.twoFactorEnabledAt,
      workspaces: u._count.memberships,
      createdAt: u.createdAt,
    }));
  }

  async listWorkspaces(limit = 50) {
    const ws = await this.prisma.workspace.findMany({
      orderBy: { createdAt: "desc" },
      take: Math.min(limit, 200),
      select: {
        id: true, name: true, slug: true, createdAt: true,
        entitlements: { select: { featureKey: true, limitValue: true, enabled: true } },
        _count: { select: { members: true, posts: true, socialAccounts: true } },
      },
    });
    return ws.map((w) => ({
      id: w.id, name: w.name, slug: w.slug, createdAt: w.createdAt,
      members: w._count.members, posts: w._count.posts, accounts: w._count.socialAccounts,
      plan: this.planOf(w.entitlements),
    }));
  }

  /** Which catalog plan a workspace's entitlements match, or "custom". */
  private planOf(ents: { featureKey: string; limitValue: number | null; enabled: boolean }[]): string {
    const have = new Map(ents.map((e) => [e.featureKey, e.enabled ? e.limitValue : 0]));
    const match = PLAN_CATALOG.find((p) =>
      p.features.every((f) => have.has(f.key) && have.get(f.key) === (f.limit === null || f.limit > 0 ? f.limit : 0)),
    );
    return match?.code ?? "custom";
  }

  /**
   * Put a workspace on a catalog plan without a payment (comp / owner's own
   * workspace / manual invoice). Applies the plan's entitlements exactly like a
   * successful checkout does.
   */
  async setWorkspacePlan(workspaceId: string, planCode: string) {
    const plan = PLAN_CATALOG.find((p) => p.code === planCode);
    if (!plan) throw new BadRequestException(`Unknown plan: ${planCode}`);
    const ws = await this.prisma.workspace.findUnique({ where: { id: workspaceId } });
    if (!ws) throw new NotFoundException("Workspace not found");
    await this.prisma.$transaction(
      plan.features.map((f) =>
        this.prisma.entitlement.upsert({
          where: { workspaceId_featureKey: { workspaceId, featureKey: f.key } },
          create: { workspaceId, featureKey: f.key, limitValue: f.limit, enabled: f.limit === null || f.limit > 0 },
          update: { limitValue: f.limit, enabled: f.limit === null || f.limit > 0 },
        }),
      ),
    );
    return { workspaceId, plan: plan.code };
  }
}
