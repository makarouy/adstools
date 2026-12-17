import { CanActivate, ExecutionContext, Injectable, UnauthorizedException } from "@nestjs/common";
import type { Request } from "express";
import { verifyJwt } from "@socialflow/shared";
import { loadConfig } from "../config/configuration";
import type { AuthContext } from "./current-user";

@Injectable()
export class JwtAuthGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const req = context.switchToHttp().getRequest<Request & { user?: AuthContext }>();
    const header = req.headers.authorization;
    if (!header?.startsWith("Bearer ")) {
      throw new UnauthorizedException("Missing bearer token");
    }
    try {
      const claims = verifyJwt(header.slice(7), loadConfig().jwtAccessSecret);
      req.user = { userId: claims.sub, email: String(claims.email ?? "") };
      return true;
    } catch {
      throw new UnauthorizedException("Invalid or expired token");
    }
  }
}
