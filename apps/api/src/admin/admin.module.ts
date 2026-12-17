import { Module } from "@nestjs/common";
import { AdminService } from "./admin.service";
import { AdminController } from "./admin.controller";
import { AdminGuard } from "./admin.guard";
import { ReconciliationModule } from "../reconciliation/reconciliation.module";

@Module({
  imports: [ReconciliationModule],
  providers: [AdminService, AdminGuard],
  controllers: [AdminController],
})
export class AdminModule {}
