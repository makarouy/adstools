import { Controller, Get, Param, Post, UseGuards } from "@nestjs/common";
import { JwtAuthGuard } from "../common/jwt-auth.guard";
import { CurrentUser } from "../common/current-user.decorator";
import type { AuthContext } from "../common/current-user";
import { ReconciliationService } from "./reconciliation.service";

/**
 * Admin-only reconciliation endpoints. Authorization (workspace ADMIN) and
 * workspace isolation are enforced in the service. There is intentionally NO
 * endpoint that re-sends media_publish.
 */
@Controller("workspaces/:workspaceId/reconciliation")
@UseGuards(JwtAuthGuard)
export class ReconciliationController {
  constructor(private readonly reconciliation: ReconciliationService) {}

  @Get("jobs")
  list(@CurrentUser() user: AuthContext, @Param("workspaceId") workspaceId: string) {
    return this.reconciliation.list(workspaceId, user.userId);
  }

  @Get("jobs/:jobId")
  get(
    @CurrentUser() user: AuthContext,
    @Param("workspaceId") workspaceId: string,
    @Param("jobId") jobId: string,
  ) {
    return this.reconciliation.get(workspaceId, user.userId, jobId);
  }

  /** Request a fresh provider status check; recovers only if Meta says PUBLISHED. */
  @Post("jobs/:jobId/recheck")
  recheck(
    @CurrentUser() user: AuthContext,
    @Param("workspaceId") workspaceId: string,
    @Param("jobId") jobId: string,
  ) {
    return this.reconciliation.recheck(workspaceId, user.userId, jobId);
  }
}
