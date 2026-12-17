import { Module } from "@nestjs/common";
import { AdminService } from "./admin.service";
import { AdminController } from "./admin.controller";
import { AdminGuard } from "./admin.guard";
import { ReconciliationModule } from "../reconciliation/reconciliation.module";
import { OpsModule } from "../ops/ops.module";

@Module({
  imports: [ReconciliationModule, OpsModule],
  providers: [AdminService, AdminGuard],
  controllers: [AdminController],
})
export class AdminModule {}
