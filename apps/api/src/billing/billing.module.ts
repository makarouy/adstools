import { Module } from "@nestjs/common";
import { EntitlementsService } from "./entitlements.service";
import { StripeService } from "./stripe.service";
import { PayPalService } from "./paypal.service";
import { PayWayService } from "./payway.service";
import { BillingController } from "./billing.controller";
import { WorkspacesModule } from "../workspaces/workspaces.module";

@Module({
  imports: [WorkspacesModule],
  providers: [EntitlementsService, StripeService, PayPalService, PayWayService],
  controllers: [BillingController],
  exports: [EntitlementsService],
})
export class BillingModule {}
