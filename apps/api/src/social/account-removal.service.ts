import {
  BadRequestException,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from "@nestjs/common";
import { createHash } from "node:crypto";
import { PrismaService } from "../prisma/prisma.service";
import { WorkspacesService } from "../workspaces/workspaces.service";
import { MailService } from "../mail/mail.service";
import { randomToken } from "@socialflow/shared";

const REMOVAL_TTL_MS = 60 * 60 * 1000; // 1 hour
/** Post targets that would be orphaned if their account disappeared. */
const OPEN_TARGET = ["PENDING", "SCHEDULED", "PROCESSING"] as const;

const sha = (token: string) => createHash("sha256").update(token).digest("hex");

/**
 * Removing a connected social account, in two steps:
 *  1. a workspace ADMIN asks; a single-use link (only its hash is stored) is
 *     emailed to that admin; nothing changes yet;
 *  2. the link is confirmed: tokens, auto-reply rules and handled-comment
 *     records go; profiles with no post history are deleted; profiles that
 *     historical posts point at keep only their row (name) so history stays
 *     readable. The account is hidden everywhere (status REMOVED) or deleted
 *     outright when nothing points at it. Posts on the platforms are untouched.
 */
@Injectable()
export class AccountRemovalService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly workspaces: WorkspacesService,
    private readonly mail: MailService,
  ) {}

  /** Same grouping as disconnect: a Facebook login also carries its Instagram accounts. */
  private async relatedAccounts(workspaceId: string, account: { provider: string; providerUserId: string }) {
    return this.prisma.socialAccount.findMany({
      where: {
        workspaceId,
        status: { not: "REMOVED" },
        providerUserId: account.providerUserId,
        provider: account.provider === "FACEBOOK" ? { in: ["FACEBOOK", "INSTAGRAM"] } : (account.provider as never),
      },
      select: { id: true, displayName: true, provider: true },
    });
  }

  private async assertNothingScheduled(accountIds: string[]) {
    const open = await this.prisma.postTarget.count({
      where: { socialProfile: { socialAccountId: { in: accountIds } }, status: { in: [...OPEN_TARGET] } },
    });
    if (open > 0) {
      throw new BadRequestException(
        `${open} scheduled or in-progress post${open === 1 ? "" : "s"} still go${open === 1 ? "es" : ""} to this account. Cancel or move ${open === 1 ? "it" : "them"} in the Calendar first.`,
      );
    }
  }

  async requestRemoval(workspaceId: string, userId: string, accountId: string): Promise<{ sentTo: string; accounts: string[] }> {
    await this.workspaces.requireMember(workspaceId, userId, "ADMIN");
    const account = await this.prisma.socialAccount.findFirst({
      where: { id: accountId, workspaceId, status: { not: "REMOVED" } },
    });
    if (!account) throw new NotFoundException("Account not found");
    const related = await this.relatedAccounts(workspaceId, account);
    await this.assertNothingScheduled(related.map((a) => a.id));

    const user = await this.prisma.user.findUnique({ where: { id: userId }, select: { email: true } });
    if (!user) throw new NotFoundException("User not found");

    // One live link per account: older unused links stop working.
    await this.prisma.verificationToken.updateMany({
      where: { userId, purpose: "SOCIAL_ACCOUNT_REMOVAL", subjectId: account.id, usedAt: null },
      data: { usedAt: new Date() },
    });
    const token = randomToken(32);
    const row = await this.prisma.verificationToken.create({
      data: { userId, purpose: "SOCIAL_ACCOUNT_REMOVAL", subjectId: account.id, tokenHash: sha(token), expiresAt: new Date(Date.now() + REMOVAL_TTL_MS) },
    });
    const sent = await this.mail.sendSocialAccountRemoval(user.email, token, account.displayName);
    if (!sent) {
      await this.prisma.verificationToken.delete({ where: { id: row.id } }).catch(() => undefined);
      throw new ServiceUnavailableException(
        "The confirmation email couldn't be sent, so nothing was removed. A platform admin can set up email in Admin → Integrations (SMTP).",
      );
    }
    await this.prisma.auditLog
      .create({ data: { workspaceId, actorId: userId, action: "social.account.removal_requested", resource: "social_account", resourceId: account.id, metadata: { provider: account.provider } } })
      .catch(() => undefined);
    return { sentTo: user.email, accounts: related.map((a) => a.displayName) };
  }

  /** Who and what a link is for, without acting on it (the confirm page shows this). */
  async describe(token: string): Promise<{ accountName: string; provider: string; expiresAt: string }> {
    const { account, record } = await this.load(token);
    return { accountName: account.displayName, provider: account.provider, expiresAt: record.expiresAt.toISOString() };
  }

  private async load(token: string) {
    const record = await this.prisma.verificationToken.findUnique({ where: { tokenHash: sha(token) } });
    if (!record || record.purpose !== "SOCIAL_ACCOUNT_REMOVAL" || !record.subjectId || record.usedAt || record.expiresAt < new Date()) {
      throw new BadRequestException("This link is invalid, already used or expired. Ask for a new one from Social accounts.");
    }
    const account = await this.prisma.socialAccount.findFirst({ where: { id: record.subjectId, status: { not: "REMOVED" } } });
    if (!account) throw new BadRequestException("This account was already removed.");
    return { record, account };
  }

  async confirmRemoval(token: string): Promise<{ removed: string[]; keptForHistory: number }> {
    const { record, account } = await this.load(token);
    // The person must still be an admin of that workspace when confirming.
    await this.workspaces.requireMember(account.workspaceId, record.userId, "ADMIN");
    const related = await this.relatedAccounts(account.workspaceId, account);
    const ids = related.map((a) => a.id);
    await this.assertNothingScheduled(ids);

    const profiles = await this.prisma.socialProfile.findMany({ where: { socialAccountId: { in: ids } }, select: { id: true, socialAccountId: true } });
    const profileIds = profiles.map((p) => p.id);
    const withHistory = new Set(
      (await this.prisma.postTarget.findMany({ where: { socialProfileId: { in: profileIds } }, select: { socialProfileId: true }, distinct: ["socialProfileId"] }))
        .map((t) => t.socialProfileId),
    );
    const keepProfiles = profileIds.filter((id) => withHistory.has(id));
    const dropProfiles = profileIds.filter((id) => !withHistory.has(id));
    const accountsKept = new Set(profiles.filter((p) => withHistory.has(p.id)).map((p) => p.socialAccountId));

    await this.prisma.$transaction(async (tx) => {
      // Single use, even if two tabs confirm at once.
      const used = await tx.verificationToken.updateMany({ where: { id: record.id, usedAt: null }, data: { usedAt: new Date() } });
      if (used.count !== 1) throw new BadRequestException("This link was already used.");
      if (profileIds.length) {
        await tx.autoReplyRule.deleteMany({ where: { socialProfileId: { in: profileIds } } });
        await tx.handledComment.deleteMany({ where: { socialProfileId: { in: profileIds } } });
      }
      if (keepProfiles.length) await tx.socialProfile.updateMany({ where: { id: { in: keepProfiles } }, data: { metadata: {} } });
      if (dropProfiles.length) await tx.socialProfile.deleteMany({ where: { id: { in: dropProfiles } } });
      for (const id of ids) {
        if (accountsKept.has(id)) {
          await tx.socialAccount.update({
            where: { id },
            data: {
              status: "REMOVED",
              // Free the provider identity so connecting it again starts a fresh account.
              providerUserId: `removed_${randomToken(12)}`,
              tokenCiphertext: null,
              refreshCiphertext: null,
              tokenExpiresAt: null,
              providerScopes: [],
              scopesCheckedAt: null,
            },
          });
        } else {
          await tx.socialAccount.delete({ where: { id } });
        }
      }
      await tx.auditLog.create({
        data: {
          workspaceId: account.workspaceId, actorId: record.userId, action: "social.account.removed", resource: "social_account", resourceId: account.id,
          metadata: { accounts: ids.length, profilesDeleted: dropProfiles.length, profilesKeptForHistory: keepProfiles.length },
        },
      });
    });
    return { removed: related.map((a) => a.displayName), keptForHistory: keepProfiles.length };
  }
}
