import { BadRequestException, Body, Controller, Get, Param, Post, Put, UseGuards } from "@nestjs/common";
import { MailService } from "../mail/mail.service";
import { JwtAuthGuard } from "../common/jwt-auth.guard";
import { CurrentUser } from "../common/current-user.decorator";
import type { AuthContext } from "../common/current-user";
import { AdminGuard } from "./admin.guard";
import { AdminService } from "./admin.service";
import { ReconciliationService } from "../reconciliation/reconciliation.service";
import { SettingsService } from "../settings/settings.service";
import { OpsService } from "../ops/ops.service";

// Platform-operator endpoints. JwtAuthGuard authenticates; AdminGuard authorizes.
@Controller("admin")
@UseGuards(JwtAuthGuard, AdminGuard)
export class AdminController {
  constructor(
    private readonly admin: AdminService,
    private readonly reconciliation: ReconciliationService,
    private readonly settings: SettingsService,
    private readonly mail: MailService,
    private readonly ops: OpsService,
  ) {}

  /* ----- deployment checks ----- */

  /** Callback URLs to register, provider credentials, queue backlog, readiness with details. */
  @Get("deployment")
  async deployment() {
    const [info, readiness] = await Promise.all([this.ops.deployment(), this.ops.readiness()]);
    return { ...info, readiness };
  }

  /** Upload a probe, fetch it anonymously via the public media URL, delete it. */
  @Post("deployment/storage-check")
  storageCheck() {
    return this.ops.storageCheck();
  }

  @Post("deployment/test-alert")
  testAlert() {
    return this.ops.testAlert();
  }

  /* ----- integration settings ----- */

  @Get("settings")
  settingsStatus() {
    return this.settings.status();
  }

  @Put("settings")
  async settingsUpdate(@Body() body: Record<string, string>) {
    await this.settings.setMany(body ?? {});
    return this.settings.status();
  }

  /** 200 for platform admins, 403 otherwise (used to show the Admin link). */
  @Get("access")
  access() {
    return { admin: true };
  }

  /** Send a test message with the current SMTP settings; returns the real error if it fails. */
  @Post("settings/test-email")
  testEmail(@Body() body: { to?: string }) {
    const to = String(body?.to ?? "").trim();
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(to)) throw new BadRequestException("Enter a valid email address");
    return this.mail.sendTest(to);
  }

  @Get("overview")
  overview() {
    return this.admin.overview();
  }

  @Get("users")
  users() {
    return this.admin.listUsers();
  }

  @Get("workspaces")
  workspaces() {
    return this.admin.listWorkspaces();
  }

  @Put("workspaces/:workspaceId/plan")
  setPlan(@Param("workspaceId") workspaceId: string, @Body() body: { planCode?: string }) {
    return this.admin.setWorkspacePlan(workspaceId, String(body?.planCode ?? ""));
  }

  /* ----- fleet-wide reconciliation (platform admin) ----- */

  @Get("reconciliation")
  reconciliationList() {
    return this.reconciliation.listAll();
  }

  @Get("reconciliation/:jobId")
  reconciliationGet(@Param("jobId") jobId: string) {
    return this.reconciliation.getAny(jobId);
  }

  @Post("reconciliation/:jobId/recheck")
  reconciliationRecheck(@CurrentUser() user: AuthContext, @Param("jobId") jobId: string) {
    return this.reconciliation.recheckAny(jobId, user.userId);
  }
}
