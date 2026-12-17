import { Controller, Get, Param, Post, UseGuards } from "@nestjs/common";
import { JwtAuthGuard } from "../common/jwt-auth.guard";
import { CurrentUser } from "../common/current-user.decorator";
import type { AuthContext } from "../common/current-user";
import { AnalyticsService } from "./analytics.service";

@Controller("workspaces/:workspaceId/analytics")
@UseGuards(JwtAuthGuard)
export class AnalyticsController {
  constructor(private readonly analytics: AnalyticsService) {}

  @Get()
  summary(@CurrentUser() user: AuthContext, @Param("workspaceId") workspaceId: string) {
    return this.analytics.summary(workspaceId, user.userId);
  }

  @Get("trends")
  trends(@CurrentUser() user: AuthContext, @Param("workspaceId") workspaceId: string) {
    return this.analytics.trends(workspaceId, user.userId);
  }

  @Post("refresh")
  refresh(@CurrentUser() user: AuthContext, @Param("workspaceId") workspaceId: string) {
    return this.analytics.refresh(workspaceId, user.userId);
  }
}
