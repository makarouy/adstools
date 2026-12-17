import { Body, Controller, Get, Param, Patch, Post, Query, UseGuards } from "@nestjs/common";
import { JwtAuthGuard } from "../common/jwt-auth.guard";
import { CurrentUser } from "../common/current-user.decorator";
import type { AuthContext } from "../common/current-user";
import { CalendarService } from "./calendar.service";
import { CalendarQueryDto, RescheduleDto } from "./dto";

@Controller("workspaces/:workspaceId/calendar")
@UseGuards(JwtAuthGuard)
export class CalendarController {
  constructor(private readonly calendar: CalendarService) {}

  @Get()
  get(
    @CurrentUser() user: AuthContext,
    @Param("workspaceId") workspaceId: string,
    @Query() q: CalendarQueryDto,
  ) {
    return this.calendar.getCalendar(workspaceId, user.userId, q.from, q.to);
  }

  @Patch("posts/:postId/schedule")
  reschedule(
    @CurrentUser() user: AuthContext,
    @Param("workspaceId") workspaceId: string,
    @Param("postId") postId: string,
    @Body() dto: RescheduleDto,
  ) {
    return this.calendar.reschedule(workspaceId, user.userId, postId, dto.scheduledAt);
  }

  @Post("posts/:postId/cancel")
  cancel(
    @CurrentUser() user: AuthContext,
    @Param("workspaceId") workspaceId: string,
    @Param("postId") postId: string,
  ) {
    return this.calendar.cancel(workspaceId, user.userId, postId);
  }
}
