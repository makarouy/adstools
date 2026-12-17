import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from "@nestjs/common";
import { randomToken } from "@socialflow/shared";
import { createHash } from "node:crypto";
import { PrismaService } from "../prisma/prisma.service";
import { WorkspacesService } from "../workspaces/workspaces.service";
import { EntitlementsService } from "../billing/entitlements.service";
import { MailService } from "../mail/mail.service";

const INVITE_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days
const ROLES = new Set(["ADMIN", "EDITOR", "ANALYST", "VIEWER"]); // OWNER is not assignable via invite

/**
 * Workspace membership + invitations. Invites carry a hashed token emailed to
 * the recipient; accepting creates a membership at the invited role. The
 * workspace owner is protected (cannot be demoted or removed), and seat count
 * is capped by the `team_members` entitlement.
 */
@Injectable()
export class MembersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly workspaces: WorkspacesService,
    private readonly entitlements: EntitlementsService,
    private readonly mail: MailService,
  ) {}

  private sha(t: string): string {
    return createHash("sha256").update(t).digest("hex");
  }

  async listMembers(workspaceId: string, userId: string) {
    await this.workspaces.requireMember(workspaceId, userId, "VIEWER");
    const ws = await this.prisma.workspace.findUnique({ where: { id: workspaceId } });
    const members = await this.prisma.workspaceMember.findMany({
      where: { workspaceId },
      include: { user: { select: { id: true, name: true, email: true } } },
      orderBy: { createdAt: "asc" },
    });
    return members.map((m) => ({
      userId: m.user.id,
      name: m.user.name,
      email: m.user.email,
      role: m.role,
      isOwner: ws?.ownerId === m.user.id,
    }));
  }

  async listInvites(workspaceId: string, userId: string) {
    await this.workspaces.requireMember(workspaceId, userId, "ADMIN");
    const invites = await this.prisma.workspaceInvite.findMany({
      where: { workspaceId, acceptedAt: null, revokedAt: null },
      orderBy: { createdAt: "desc" },
    });
    return invites.map((i) => ({ id: i.id, email: i.email, role: i.role, expiresAt: i.expiresAt, createdAt: i.createdAt }));
  }

  async invite(workspaceId: string, userId: string, email: string, role: string) {
    await this.workspaces.requireMember(workspaceId, userId, "ADMIN");
    const normalized = email.toLowerCase().trim();
    if (!ROLES.has(role)) throw new BadRequestException("Invalid role");

    // Seat limit: existing members + pending invites + this one.
    const [memberCount, pending] = await Promise.all([
      this.prisma.workspaceMember.count({ where: { workspaceId } }),
      this.prisma.workspaceInvite.count({ where: { workspaceId, acceptedAt: null, revokedAt: null } }),
    ]);
    await this.entitlements.assertWithinCountLimit(workspaceId, "team_members", memberCount + pending);

    // If already a member, nothing to do.
    const existingUser = await this.prisma.user.findUnique({ where: { email: normalized } });
    if (existingUser) {
      const already = await this.prisma.workspaceMember.findUnique({
        where: { workspaceId_userId: { workspaceId, userId: existingUser.id } },
      });
      if (already) throw new BadRequestException("That person is already a member.");
    }

    const token = randomToken(32);
    const invite = await this.prisma.workspaceInvite.create({
      data: {
        workspaceId,
        email: normalized,
        role: role as never,
        tokenHash: this.sha(token),
        invitedById: userId,
        expiresAt: new Date(Date.now() + INVITE_TTL_MS),
      },
    });
    await this.mail.sendWorkspaceInvite(normalized, token);
    return { id: invite.id, email: normalized, role };
  }

  async revokeInvite(workspaceId: string, userId: string, inviteId: string) {
    await this.workspaces.requireMember(workspaceId, userId, "ADMIN");
    const invite = await this.prisma.workspaceInvite.findFirst({ where: { id: inviteId, workspaceId } });
    if (!invite) throw new NotFoundException("Invite not found");
    await this.prisma.workspaceInvite.update({ where: { id: invite.id }, data: { revokedAt: new Date() } });
    return { revoked: true };
  }

  /** Accept an invite as the logged-in user → creates (or keeps) a membership. */
  async acceptInvite(userId: string, token: string) {
    const invite = await this.prisma.workspaceInvite.findUnique({ where: { tokenHash: this.sha(token) } });
    if (!invite || invite.acceptedAt || invite.revokedAt || invite.expiresAt < new Date()) {
      throw new BadRequestException("This invitation is invalid or has expired.");
    }
    const existing = await this.prisma.workspaceMember.findUnique({
      where: { workspaceId_userId: { workspaceId: invite.workspaceId, userId } },
    });
    if (!existing) {
      await this.entitlements.assertWithinCountLimit(
        invite.workspaceId,
        "team_members",
        await this.prisma.workspaceMember.count({ where: { workspaceId: invite.workspaceId } }),
      );
      await this.prisma.workspaceMember.create({
        data: { workspaceId: invite.workspaceId, userId, role: invite.role },
      });
    }
    await this.prisma.workspaceInvite.update({ where: { id: invite.id }, data: { acceptedAt: new Date() } });
    return { workspaceId: invite.workspaceId, role: invite.role };
  }

  async changeRole(workspaceId: string, actorId: string, targetUserId: string, role: string) {
    await this.workspaces.requireMember(workspaceId, actorId, "ADMIN");
    if (!ROLES.has(role)) throw new BadRequestException("Invalid role");
    const ws = await this.prisma.workspace.findUnique({ where: { id: workspaceId } });
    if (ws?.ownerId === targetUserId) throw new BadRequestException("The workspace owner's role can't be changed.");
    const member = await this.prisma.workspaceMember.findUnique({
      where: { workspaceId_userId: { workspaceId, userId: targetUserId } },
    });
    if (!member) throw new NotFoundException("Member not found");
    await this.prisma.workspaceMember.update({
      where: { workspaceId_userId: { workspaceId, userId: targetUserId } },
      data: { role: role as never },
    });
    return { userId: targetUserId, role };
  }

  async removeMember(workspaceId: string, actorId: string, targetUserId: string) {
    await this.workspaces.requireMember(workspaceId, actorId, "ADMIN");
    const ws = await this.prisma.workspace.findUnique({ where: { id: workspaceId } });
    if (ws?.ownerId === targetUserId) throw new BadRequestException("The workspace owner can't be removed.");
    const member = await this.prisma.workspaceMember.findUnique({
      where: { workspaceId_userId: { workspaceId, userId: targetUserId } },
    });
    if (!member) throw new NotFoundException("Member not found");
    await this.prisma.workspaceMember.delete({ where: { workspaceId_userId: { workspaceId, userId: targetUserId } } });
    return { removed: true };
  }
}
