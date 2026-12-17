import { Module } from "@nestjs/common";
import { PublishingService } from "./publishing.service";
import { PublishingController } from "./publishing.controller";
import { WorkspacesModule } from "../workspaces/workspaces.module";
import { BillingModule } from "../billing/billing.module";

@Module({
  imports: [WorkspacesModule, BillingModule],
  providers: [PublishingService],
  controllers: [PublishingController],
})
export class PublishingModule {}
