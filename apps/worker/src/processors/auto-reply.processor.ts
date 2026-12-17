import { PrismaClient } from "@socialflow/database";
import { decryptSecret, facebook } from "@socialflow/shared";

const MAX_REPLIES_PER_RUN_PER_RULE = 10;

/**
 * One pass over all enabled auto-reply rules. For each rule, fetch recent
 * comments on its Page and reply once to any new comment that matches, unless
 * it was already handled (HandledComment dedupes across runs, so retries and
 * overlapping passes never double-reply). Designed to be called on a schedule.
 */
export async function runAutoReplyPass(prisma: PrismaClient): Promise<void> {
  const rules = await prisma.autoReplyRule.findMany({
    where: { enabled: true },
    include: { socialProfile: { include: { socialAccount: true } } },
  });

  // Group rules by Page so we fetch each Page's comments once.
  const byProfile = new Map<string, typeof rules>();
  for (const rule of rules) {
    const list = byProfile.get(rule.socialProfileId) ?? [];
    list.push(rule);
    byProfile.set(rule.socialProfileId, list);
  }

  for (const [profileId, profileRules] of byProfile) {
    const profile = profileRules[0]!.socialProfile;
    if (profile.socialAccount.provider !== "FACEBOOK") continue;
    const meta = (profile.metadata ?? {}) as { tokenCiphertext?: string };
    if (!meta.tokenCiphertext) continue;

    let comments;
    try {
      const token = decryptSecret(meta.tokenCiphertext);
      comments = await facebook.recentComments(profile.providerProfileId, token);
      await prisma.autoReplyRule.updateMany({
        where: { id: { in: profileRules.map((r) => r.id) } },
        data: { lastError: null },
      });

      const sent: Record<string, number> = {};
      for (const c of comments.reverse()) {
        if (c.fromId && c.fromId === profile.providerProfileId) continue; // skip the Page's own
        // Already handled?
        const already = await prisma.handledComment.findUnique({
          where: {
            socialProfileId_providerCommentId: {
              socialProfileId: profileId,
              providerCommentId: c.id,
            },
          },
        });
        if (already) continue;

        const text = c.message.toLowerCase();
        const rule = profileRules.find(
          (r) =>
            c.createdTime >= r.since.getTime() &&
            Date.now() >= c.createdTime + r.delaySeconds * 1000 &&
            (r.keywords.length === 0 ||
              r.keywords.some((k) => text.includes(k.toLowerCase()))),
        );
        if (!rule) continue;
        if ((sent[rule.id] ?? 0) >= MAX_REPLIES_PER_RUN_PER_RULE) continue;

        // Claim the comment first so a crash mid-reply can't double-send.
        try {
          await prisma.handledComment.create({
            data: { socialProfileId: profileId, providerCommentId: c.id },
          });
        } catch {
          continue; // unique violation: another pass handled it
        }

        const token2 = decryptSecret(meta.tokenCiphertext);
        const message =
          rule.mentionAuthor && c.fromId ? `@[${c.fromId}] ${rule.replyText}` : rule.replyText;
        await facebook.comment(c.id, message, token2);
        sent[rule.id] = (sent[rule.id] ?? 0) + 1;
        await prisma.autoReplyRule.update({
          where: { id: rule.id },
          data: { replyCount: { increment: 1 } },
        });
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : "Auto-reply failed";
      await prisma.autoReplyRule.updateMany({
        where: { id: { in: profileRules.map((r) => r.id) } },
        data: { lastError: message },
      });
    }
  }
}
