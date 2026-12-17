import { Module } from "@nestjs/common";
import { SocialService } from "./social.service";
import { AccountRemovalService } from "./account-removal.service";
import { SocialController } from "./social.controller";
import { WorkspacesModule } from "../workspaces/workspaces.module";
import { BillingModule } from "../billing/billing.module";

@Module({
  imports: [WorkspacesModule, BillingModule],
  providers: [SocialService, AccountRemovalService],
  controllers: [SocialController],
  exports: [SocialService],
})
export class SocialModule {}
