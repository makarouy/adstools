import { createParamDecorator, ExecutionContext } from "@nestjs/common";
import type { Request } from "express";
import type { AuthContext } from "./current-user";

/** Injects the authenticated user attached by JwtAuthGuard. */
export const CurrentUser = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): AuthContext => {
    const req = ctx.switchToHttp().getRequest<Request & { user?: AuthContext }>();
    if (!req.user) throw new Error("CurrentUser used without JwtAuthGuard");
    return req.user;
  },
);
