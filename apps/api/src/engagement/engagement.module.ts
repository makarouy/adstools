import { Module } from "@nestjs/common";
import { EngagementService } from "./engagement.service";
import { EngagementController } from "./engagement.controller";
import { WorkspacesModule } from "../workspaces/workspaces.module";

@Module({
  imports: [WorkspacesModule],
  providers: [EngagementService],
  controllers: [EngagementController],
})
export class EngagementModule {}
