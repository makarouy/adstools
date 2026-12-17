import { Injectable } from "@nestjs/common";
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
        _count: { select: { members: true, posts: true, socialAccounts: true } },
      },
    });
    return ws.map((w) => ({
      id: w.id, name: w.name, slug: w.slug, createdAt: w.createdAt,
      members: w._count.members, posts: w._count.posts, accounts: w._count.socialAccounts,
    }));
  }
}
