import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Post,
  Query,
  UseGuards,
} from "@nestjs/common";
import { JwtAuthGuard } from "../common/jwt-auth.guard";
import { CurrentUser } from "../common/current-user.decorator";
import type { AuthContext } from "../common/current-user";
import { EngagementService } from "./engagement.service";
import { CreateRuleDto, ReplyDto } from "./dto";

@Controller("workspaces/:workspaceId/engagement")
@UseGuards(JwtAuthGuard)
export class EngagementController {
  constructor(private readonly engagement: EngagementService) {}

  @Get("rules")
  listRules(@CurrentUser() u: AuthContext, @Param("workspaceId") w: string) {
    return this.engagement.listRules(w, u.userId);
  }

  @Post("rules")
  createRule(
    @CurrentUser() u: AuthContext,
    @Param("workspaceId") w: string,
    @Body() dto: CreateRuleDto,
  ) {
    return this.engagement.createRule(w, u.userId, dto);
  }

  @Post("rules/:ruleId/toggle")
  toggle(
    @CurrentUser() u: AuthContext,
    @Param("workspaceId") w: string,
    @Param("ruleId") ruleId: string,
  ) {
    return this.engagement.toggleRule(w, u.userId, ruleId);
  }

  @Delete("rules/:ruleId")
  async remove(
    @CurrentUser() u: AuthContext,
    @Param("workspaceId") w: string,
    @Param("ruleId") ruleId: string,
  ): Promise<{ ok: true }> {
    await this.engagement.deleteRule(w, u.userId, ruleId);
    return { ok: true };
  }

  @Get("comments")
  comments(
    @CurrentUser() u: AuthContext,
    @Param("workspaceId") w: string,
    @Query("profileId") profileId: string,
  ) {
    return this.engagement.listComments(w, u.userId, profileId);
  }

  @Post("reply")
  reply(
    @CurrentUser() u: AuthContext,
    @Param("workspaceId") w: string,
    @Body() dto: ReplyDto,
  ) {
    return this.engagement.reply(w, u.userId, dto);
  }
}
