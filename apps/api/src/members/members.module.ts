import { Module } from "@nestjs/common";
import { MembersService } from "./members.service";
import { MembersController } from "./members.controller";
import { WorkspacesModule } from "../workspaces/workspaces.module";
import { BillingModule } from "../billing/billing.module";

@Module({
  imports: [WorkspacesModule, BillingModule],
  providers: [MembersService],
  controllers: [MembersController],
})
export class MembersModule {}
