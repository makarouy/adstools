import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import { decryptSecret, facebook } from "@socialflow/shared";
import { PrismaService } from "../prisma/prisma.service";
import { WorkspacesService } from "../workspaces/workspaces.service";
import type { CreateRuleDto, ReplyDto } from "./dto";

@Injectable()
export class EngagementService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly workspaces: WorkspacesService,
  ) {}

  private async pageToken(workspaceId: string, profileId: string) {
    const profile = await this.prisma.socialProfile.findFirst({
      where: { id: profileId, socialAccount: { workspaceId } },
      include: { socialAccount: true },
    });
    if (!profile) throw new NotFoundException("Page not found");
    const meta = (profile.metadata ?? {}) as { tokenCiphertext?: string };
    if (!meta.tokenCiphertext) throw new BadRequestException("Reconnect this account");
    return { profile, token: decryptSecret(meta.tokenCiphertext) };
  }

  async listRules(workspaceId: string, userId: string) {
    await this.workspaces.requireMember(workspaceId, userId, "VIEWER");
    const rules = await this.prisma.autoReplyRule.findMany({
      where: { workspaceId },
      include: { socialProfile: true },
      orderBy: { createdAt: "desc" },
    });
    return rules.map((r) => ({
      id: r.id,
      page: r.socialProfile.name,
      keywords: r.keywords,
      replyText: r.replyText,
      mentionAuthor: r.mentionAuthor,
      delaySeconds: r.delaySeconds,
      enabled: r.enabled,
      replyCount: r.replyCount,
      lastError: r.lastError,
    }));
  }

  async createRule(workspaceId: string, userId: string, dto: CreateRuleDto) {
    await this.workspaces.requireMember(workspaceId, userId, "EDITOR");
    const profile = await this.prisma.socialProfile.findFirst({
      where: { id: dto.socialProfileId, socialAccount: { workspaceId, status: { not: "REMOVED" } } },
    });
    if (!profile) throw new BadRequestException("Page not in this workspace");
    const count = await this.prisma.autoReplyRule.count({ where: { workspaceId } });
    if (count >= 50) throw new BadRequestException("Rule limit reached (50)");
    return this.prisma.autoReplyRule.create({
      data: {
        workspaceId,
        socialProfileId: dto.socialProfileId,
        replyText: dto.replyText.trim(),
        keywords: (dto.keywords ?? []).map((k) => k.trim()).filter(Boolean),
        mentionAuthor: dto.mentionAuthor ?? false,
        delaySeconds: dto.delaySeconds ?? 60,
      },
    });
  }

  async toggleRule(workspaceId: string, userId: string, ruleId: string) {
    await this.workspaces.requireMember(workspaceId, userId, "EDITOR");
    const rule = await this.prisma.autoReplyRule.findFirst({
      where: { id: ruleId, workspaceId },
    });
    if (!rule) throw new NotFoundException("Rule not found");
    return this.prisma.autoReplyRule.update({
      where: { id: rule.id },
      data: { enabled: !rule.enabled, lastError: null, since: rule.enabled ? rule.since : new Date() },
    });
  }

  async deleteRule(workspaceId: string, userId: string, ruleId: string): Promise<void> {
    await this.workspaces.requireMember(workspaceId, userId, "EDITOR");
    await this.prisma.autoReplyRule.deleteMany({ where: { id: ruleId, workspaceId } });
  }

  async listComments(workspaceId: string, userId: string, profileId: string) {
    await this.workspaces.requireMember(workspaceId, userId, "VIEWER");
    const { profile, token } = await this.pageToken(workspaceId, profileId);
    const comments = await facebook.recentComments(profile.providerProfileId, token);
    return comments.map((c) => ({
      id: c.id,
      message: c.message,
      author: c.fromName ?? "Unknown",
      createdTime: c.createdTime,
    }));
  }

  async reply(workspaceId: string, userId: string, dto: ReplyDto) {
    await this.workspaces.requireMember(workspaceId, userId, "EDITOR");
    const { token } = await this.pageToken(workspaceId, dto.socialProfileId);
    const r = await facebook.comment(dto.commentId, dto.message.trim(), token);
    return { id: r.id };
  }
}
