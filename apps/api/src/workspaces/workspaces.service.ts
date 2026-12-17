import {
  ForbiddenException,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import type { WorkspaceRole } from "@socialflow/database";
import { PrismaService } from "../prisma/prisma.service";
import { PLAN_CATALOG } from "@socialflow/shared";

function slugify(name: string): string {
  const base = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
  return base || "workspace";
}

// Minimum role required, ordered from most to least privileged.
const ROLE_RANK: Record<WorkspaceRole, number> = {
  OWNER: 5,
  ADMIN: 4,
  EDITOR: 3,
  ANALYST: 2,
  VIEWER: 1,
};

@Injectable()
export class WorkspacesService {
  constructor(private readonly prisma: PrismaService) {}

  async create(userId: string, name: string) {
    let slug = slugify(name);
    // Ensure slug uniqueness without leaking other workspaces.
    for (let i = 0; ; i++) {
      const candidate = i === 0 ? slug : `${slug}-${i}`;
      const taken = await this.prisma.workspace.findUnique({
        where: { slug: candidate },
      });
      if (!taken) {
        slug = candidate;
        break;
      }
    }
    const freePlan = PLAN_CATALOG.find((p) => p.code === "free");
    return this.prisma.$transaction(async (tx) => {
      const workspace = await tx.workspace.create({
        data: {
          name: name.trim(),
          slug,
          ownerId: userId,
          members: { create: { userId, role: "OWNER" } },
        },
      });
      // Seed entitlements from the free plan so limits apply immediately.
      if (freePlan) {
        await tx.entitlement.createMany({
          data: freePlan.features.map((f) => ({
            workspaceId: workspace.id,
            featureKey: f.key,
            limitValue: f.limit,
            enabled: f.limit === null || f.limit > 0,
          })),
        });
      }
      return workspace;
    });
  }

  async listForUser(userId: string) {
    const memberships = await this.prisma.workspaceMember.findMany({
      where: { userId },
      include: { workspace: true },
      orderBy: { createdAt: "asc" },
    });
    return memberships.map((m) => ({
      id: m.workspace.id,
      name: m.workspace.name,
      slug: m.workspace.slug,
      role: m.role,
    }));
  }

  /** Authorize a user for a workspace at or above the required role. Returns the membership. */
  async requireMember(
    workspaceId: string,
    userId: string,
    minRole: WorkspaceRole = "VIEWER",
  ) {
    const membership = await this.prisma.workspaceMember.findUnique({
      where: { workspaceId_userId: { workspaceId, userId } },
    });
    if (!membership) {
      throw new NotFoundException("Workspace not found");
    }
    if (ROLE_RANK[membership.role] < ROLE_RANK[minRole]) {
      throw new ForbiddenException("Insufficient workspace role");
    }
    return membership;
  }
}
