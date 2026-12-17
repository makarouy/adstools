import {
  Body,
  Controller,
  Get,
  Headers,
  Param,
  Post,
  Query,
  Req,
  UseGuards,
} from "@nestjs/common";
import type { RawBodyRequest } from "@nestjs/common";
import type { Request } from "express";
import { JwtAuthGuard } from "../common/jwt-auth.guard";
import { CurrentUser } from "../common/current-user.decorator";
import type { AuthContext } from "../common/current-user";
import { StripeService } from "./stripe.service";
import { PayPalService } from "./paypal.service";
import { PayWayService } from "./payway.service";

@Controller("billing")
export class BillingController {
  constructor(
    private readonly stripe: StripeService,
    private readonly paypal: PayPalService,
    private readonly payway: PayWayService,
  ) {}

  @Get("plans")
  plans() {
    return this.stripe.listPlans();
  }

  @Post("workspaces/:workspaceId/checkout")
  @UseGuards(JwtAuthGuard)
  checkout(
    @CurrentUser() user: AuthContext,
    @Param("workspaceId") workspaceId: string,
    @Body() body: { planCode: string },
    @Query("gateway") gateway?: string,
  ) {
    if (gateway === "paypal") return this.paypal.createCheckout(workspaceId, user.userId, body.planCode);
    if (gateway === "payway") return this.payway.createCheckout(workspaceId, user.userId, body.planCode);
    return this.stripe.createCheckout(workspaceId, user.userId, body.planCode);
  }

  // PayPal: capture an approved order on return and activate the plan.
  @Post("workspaces/:workspaceId/paypal/capture")
  @UseGuards(JwtAuthGuard)
  paypalCapture(
    @CurrentUser() user: AuthContext,
    @Param("workspaceId") workspaceId: string,
    @Body() body: { orderId: string },
  ) {
    return this.paypal.captureOrder(workspaceId, user.userId, body.orderId);
  }

  // PayWay pushback (server-to-server). No auth guard: authenticity is the hash.
  @Post("webhook/payway")
  paywayCallback(@Body() body: Record<string, string>) {
    return this.payway.handleCallback(body);
  }

  @Post("workspaces/:workspaceId/portal")
  @UseGuards(JwtAuthGuard)
  portal(
    @CurrentUser() user: AuthContext,
    @Param("workspaceId") workspaceId: string,
  ) {
    return this.stripe.createPortal(workspaceId, user.userId);
  }

  // Stripe webhook. No auth guard: authenticity is the signed payload.
  // Requires the raw request body (enabled via rawBody in main.ts).
  @Post("webhook/stripe")
  async webhook(
    @Req() req: RawBodyRequest<Request>,
    @Headers("stripe-signature") signature: string,
  ): Promise<{ received: true }> {
    await this.stripe.handleWebhook(req.rawBody ?? Buffer.alloc(0), signature ?? "");
    return { received: true };
  }
}
