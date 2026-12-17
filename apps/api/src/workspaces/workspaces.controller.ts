import { Body, Controller, Get, Post, UseGuards } from "@nestjs/common";
import { JwtAuthGuard } from "../common/jwt-auth.guard";
import { CurrentUser } from "../common/current-user.decorator";
import type { AuthContext } from "../common/current-user";
import { WorkspacesService } from "./workspaces.service";
import { CreateWorkspaceDto } from "./dto";

@Controller("workspaces")
@UseGuards(JwtAuthGuard)
export class WorkspacesController {
  constructor(private readonly workspaces: WorkspacesService) {}

  @Get()
  list(@CurrentUser() user: AuthContext) {
    return this.workspaces.listForUser(user.userId);
  }

  @Post()
  create(@CurrentUser() user: AuthContext, @Body() dto: CreateWorkspaceDto) {
    return this.workspaces.create(user.userId, dto.name);
  }
}
