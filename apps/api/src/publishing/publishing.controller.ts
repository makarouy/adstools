import { Body, Controller, Get, Param, Patch, Post, Query, UseGuards } from "@nestjs/common";
import { JwtAuthGuard } from "../common/jwt-auth.guard";
import { CurrentUser } from "../common/current-user.decorator";
import type { AuthContext } from "../common/current-user";
import { PublishingService, type PostListFilter } from "./publishing.service";
import { CreatePostDto, PublishDraftDto, UpdatePostDto } from "./dto";

@Controller("workspaces/:workspaceId")
@UseGuards(JwtAuthGuard)
export class PublishingController {
  constructor(private readonly publishing: PublishingService) {}

  @Post("posts")
  create(
    @CurrentUser() user: AuthContext,
    @Param("workspaceId") workspaceId: string,
    @Body() dto: CreatePostDto,
  ) {
    return this.publishing.createPost(workspaceId, user.userId, dto);
  }

  /** Filters: q, profileId, kind, status (comma list), from/to (unix s), before (ISO), limit. */
  @Get("posts")
  list(@CurrentUser() user: AuthContext, @Param("workspaceId") workspaceId: string, @Query() filter: PostListFilter) {
    const pick = (v: unknown) => (typeof v === "string" ? v : undefined);
    return this.publishing.listPosts(workspaceId, user.userId, {
      q: pick(filter.q), profileId: pick(filter.profileId), kind: pick(filter.kind), status: pick(filter.status),
      from: pick(filter.from), to: pick(filter.to), before: pick(filter.before), limit: pick(filter.limit),
    });
  }

  @Patch("posts/:postId")
  update(@CurrentUser() user: AuthContext, @Param("workspaceId") workspaceId: string, @Param("postId") postId: string, @Body() dto: UpdatePostDto) {
    return this.publishing.updatePost(workspaceId, user.userId, postId, dto);
  }

  @Post("posts/:postId/publish")
  publishDraft(@CurrentUser() user: AuthContext, @Param("workspaceId") workspaceId: string, @Param("postId") postId: string, @Body() dto: PublishDraftDto) {
    return this.publishing.publishDraft(workspaceId, user.userId, postId, dto.scheduledAt);
  }

  @Post("posts/:postId/duplicate")
  duplicate(@CurrentUser() user: AuthContext, @Param("workspaceId") workspaceId: string, @Param("postId") postId: string) {
    return this.publishing.duplicate(workspaceId, user.userId, postId);
  }

  /** Re-send only the Pages that failed cleanly; never one Facebook may already have. */
  @Post("posts/:postId/retry")
  retry(@CurrentUser() user: AuthContext, @Param("workspaceId") workspaceId: string, @Param("postId") postId: string) {
    return this.publishing.retryFailed(workspaceId, user.userId, postId);
  }

  @Get("posts/:postId")
  get(
    @CurrentUser() user: AuthContext,
    @Param("workspaceId") workspaceId: string,
    @Param("postId") postId: string,
  ) {
    return this.publishing.getPost(workspaceId, user.userId, postId);
  }

  // Provider-side management: list/delete posts that live on Facebook.
  @Get("profiles/:profileId/provider-posts")
  providerPosts(
    @CurrentUser() user: AuthContext,
    @Param("workspaceId") workspaceId: string,
    @Param("profileId") profileId: string,
    @Query("type") type: "published" | "scheduled",
    @Query("after") after?: string,
  ) {
    return this.publishing.listProviderPosts(
      workspaceId,
      user.userId,
      profileId,
      type === "scheduled" ? "scheduled" : "published",
      after,
    );
  }

  @Post("profiles/:profileId/provider-posts/delete")
  deleteProviderPosts(
    @CurrentUser() user: AuthContext,
    @Param("workspaceId") workspaceId: string,
    @Param("profileId") profileId: string,
    @Body() body: { postIds: string[] },
  ) {
    return this.publishing.deleteProviderPosts(
      workspaceId,
      user.userId,
      profileId,
      Array.isArray(body.postIds) ? body.postIds : [],
    );
  }
}
