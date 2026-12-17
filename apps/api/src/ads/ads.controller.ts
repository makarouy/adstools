import { Body, Controller, Get, Param, Post, UseGuards } from "@nestjs/common";
import { Throttle } from "@nestjs/throttler";
import { JwtAuthGuard } from "../common/jwt-auth.guard";
import { CurrentUser } from "../common/current-user.decorator";
import type { AuthContext } from "../common/current-user";
import { AdsService } from "./ads.service";
import { CreateCarouselAdDto } from "./dto";

@Controller("workspaces/:workspaceId/ads")
@UseGuards(JwtAuthGuard)
export class AdsController {
  constructor(private readonly ads: AdsService) {}

  /** Buttons, limits, and the Facebook accounts / Pages / ad accounts that can create ads. */
  @Get("setup")
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  setup(@CurrentUser() user: AuthContext, @Param("workspaceId") workspaceId: string) {
    return this.ads.setup(workspaceId, user.userId);
  }

  /** Create a carousel ad (campaign, ad set, creative, ad) as PAUSED in a Meta ad account. */
  @Post("carousel")
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  create(@CurrentUser() user: AuthContext, @Param("workspaceId") workspaceId: string, @Body() dto: CreateCarouselAdDto) {
    return this.ads.createCarouselAd(workspaceId, user.userId, dto);
  }

  @Get("creations")
  list(@CurrentUser() user: AuthContext, @Param("workspaceId") workspaceId: string) {
    return this.ads.list(workspaceId, user.userId);
  }

  @Get("creations/:id")
  get(@CurrentUser() user: AuthContext, @Param("workspaceId") workspaceId: string, @Param("id") id: string) {
    return this.ads.get(workspaceId, user.userId, id);
  }
}
