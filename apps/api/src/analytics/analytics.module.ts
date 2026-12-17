import { Module } from "@nestjs/common";
import { AnalyticsService } from "./analytics.service";
import { AnalyticsController } from "./analytics.controller";
import { WorkspacesModule } from "../workspaces/workspaces.module";
import { BillingModule } from "../billing/billing.module";

@Module({
  imports: [WorkspacesModule, BillingModule],
  providers: [AnalyticsService],
  controllers: [AnalyticsController],
})
export class AnalyticsModule {}
