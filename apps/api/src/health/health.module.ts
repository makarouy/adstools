import { Controller, Get, Module, Res } from "@nestjs/common";
import type { Response } from "express";
import { OpsModule } from "../ops/ops.module";
import { OpsService } from "../ops/ops.service";

@Controller("health")
class HealthController {
  constructor(private readonly ops: OpsService) {}

  /** Liveness: the API process answers. Used by the container healthcheck. */
  @Get()
  check() {
    return { status: "ok", service: "socialflow-api", timestamp: new Date().toISOString() };
  }

  /** Readiness: database, Redis, storage and a live worker. 503 if any is down — point uptime monitoring here. */
  @Get("ready")
  async ready(@Res({ passthrough: true }) res: Response) {
    const r = await this.ops.readiness();
    if (!r.ready) res.status(503);
    // Public endpoint: report up/down only. Error details are in Admin → Deployment.
    const checks = Object.fromEntries(Object.entries(r.checks).map(([k, c]) => [k, { ok: c.ok }]));
    return { ready: r.ready, checks, timestamp: r.timestamp };
  }
}

@Module({ imports: [OpsModule], controllers: [HealthController] })
export class HealthModule {}
