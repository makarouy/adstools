import { CanActivate, ExecutionContext, ForbiddenException, Injectable } from "@nestjs/common";
import type { Request } from "express";
import { PrismaService } from "../prisma/prisma.service";
import { SettingsService } from "../settings/settings.service";
import type { AuthContext } from "../common/current-user";

/**
 * Platform-admin gate. Runs AFTER JwtAuthGuard. Grants access when the user's
 * `isPlatformAdmin` flag is set, or their email is in the ADMIN_EMAILS env
 * allow-list (a convenience for bootstrapping the first operator). This is for
 * adstools operators and is independent of workspace roles.
 */
@Injectable()
export class AdminGuard implements CanActivate {
  constructor(
    private readonly prisma: PrismaService,
    private readonly settings: SettingsService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<Request & { user?: AuthContext }>();
    const ctx = req.user;
    if (!ctx) throw new ForbiddenException("Not authenticated");
    const user = await this.prisma.user.findUnique({ where: { id: ctx.userId } });
    const allow = (await this.settings.get("ADMIN_EMAILS"))
      .split(",")
      .map((e) => e.trim().toLowerCase())
      .filter(Boolean);
    const ok = Boolean(user?.isPlatformAdmin) || (user?.email ? allow.includes(user.email.toLowerCase()) : false);
    if (!ok) throw new ForbiddenException("Platform admin access required");
    return true;
  }
}
