import { Body, Controller, Get, Param, Post, Query, UseGuards } from "@nestjs/common";
import { JwtAuthGuard } from "../common/jwt-auth.guard";
import { CurrentUser } from "../common/current-user.decorator";
import type { AuthContext } from "../common/current-user";
import { PublishingService } from "./publishing.service";
import { CreatePostDto } from "./dto";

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

  @Get("posts")
  list(@CurrentUser() user: AuthContext, @Param("workspaceId") workspaceId: string) {
    return this.publishing.listPosts(workspaceId, user.userId);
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
