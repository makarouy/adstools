import { Body, Controller, Delete, Get, Param, Patch, Post, HttpCode, UseGuards } from "@nestjs/common";
import { JwtAuthGuard } from "../common/jwt-auth.guard";
import { CurrentUser } from "../common/current-user.decorator";
import type { AuthContext } from "../common/current-user";
import { MembersService } from "./members.service";
import { InviteDto, ChangeRoleDto, AcceptInviteDto } from "./dto";

@Controller()
@UseGuards(JwtAuthGuard)
export class MembersController {
  constructor(private readonly members: MembersService) {}

  @Get("workspaces/:workspaceId/members")
  listMembers(@CurrentUser() u: AuthContext, @Param("workspaceId") ws: string) {
    return this.members.listMembers(ws, u.userId);
  }

  @Get("workspaces/:workspaceId/invites")
  listInvites(@CurrentUser() u: AuthContext, @Param("workspaceId") ws: string) {
    return this.members.listInvites(ws, u.userId);
  }

  @Post("workspaces/:workspaceId/invites")
  invite(@CurrentUser() u: AuthContext, @Param("workspaceId") ws: string, @Body() dto: InviteDto) {
    return this.members.invite(ws, u.userId, dto.email, dto.role);
  }

  @Post("workspaces/:workspaceId/invites/:inviteId/revoke")
  @HttpCode(200)
  revoke(@CurrentUser() u: AuthContext, @Param("workspaceId") ws: string, @Param("inviteId") id: string) {
    return this.members.revokeInvite(ws, u.userId, id);
  }

  @Patch("workspaces/:workspaceId/members/:userId")
  changeRole(@CurrentUser() u: AuthContext, @Param("workspaceId") ws: string, @Param("userId") target: string, @Body() dto: ChangeRoleDto) {
    return this.members.changeRole(ws, u.userId, target, dto.role);
  }

  @Delete("workspaces/:workspaceId/members/:userId")
  remove(@CurrentUser() u: AuthContext, @Param("workspaceId") ws: string, @Param("userId") target: string) {
    return this.members.removeMember(ws, u.userId, target);
  }

  @Post("invites/accept")
  @HttpCode(200)
  accept(@CurrentUser() u: AuthContext, @Body() dto: AcceptInviteDto) {
    return this.members.acceptInvite(u.userId, dto.token);
  }
}
