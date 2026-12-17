import { BadRequestException, Injectable, Logger, NotFoundException } from "@nestjs/common";
import { PLAN_CATALOG } from "@socialflow/shared";
import { PrismaService } from "../prisma/prisma.service";
import { WorkspacesService } from "../workspaces/workspaces.service";
import { SettingsService } from "../settings/settings.service";
import { loadConfig } from "../config/configuration";

/**
 * PayPal checkout via the official Orders v2 API. Inert until PAYPAL_CLIENT_ID /
 * PAYPAL_CLIENT_SECRET are set. Creates an order and returns the approve link;
 * on return, the order is captured and the workspace's plan is activated. No
 * card data ever touches this server.
 */
@Injectable()
export class PayPalService {
  private readonly logger = new Logger(PayPalService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly workspaces: WorkspacesService,
    private readonly settings: SettingsService,
  ) {}

  private async cfg() {
    const { paypal, appUrl } = loadConfig();
    const [clientId, clientSecret] = await Promise.all([
      this.settings.get("PAYPAL_CLIENT_ID"),
      this.settings.get("PAYPAL_CLIENT_SECRET"),
    ]);
    if (!clientId || !clientSecret) {
      throw new BadRequestException("PayPal is not configured (set PAYPAL_CLIENT_ID / PAYPAL_CLIENT_SECRET)");
    }
    return { base: paypal.base, appUrl, clientId, clientSecret };
  }

  private plan(planCode: string) {
    const plan = PLAN_CATALOG.find((p) => p.code === planCode);
    if (!plan) throw new BadRequestException(`Unknown plan ${planCode}`);
    return plan;
  }

  private async accessToken(): Promise<string> {
    const { base, clientId, clientSecret } = await this.cfg();
    const basic = Buffer.from(`${clientId}:${clientSecret}`).toString("base64");
    const res = await fetch(`${base}/v1/oauth2/token`, {
      method: "POST",
      headers: { Authorization: `Basic ${basic}`, "Content-Type": "application/x-www-form-urlencoded" },
      body: "grant_type=client_credentials",
      signal: AbortSignal.timeout(30_000),
    });
    const body = (await res.json().catch(() => null)) as { access_token?: string } | null;
    if (!res.ok || !body?.access_token) throw new BadRequestException("PayPal auth failed");
    return body.access_token;
  }

  /** Create a one-time order for a plan; returns the PayPal approval URL. */
  async createCheckout(workspaceId: string, userId: string, planCode: string) {
    await this.workspaces.requireMember(workspaceId, userId, "ADMIN");
    const cfg = await this.cfg();
    const plan = this.plan(planCode);
    const token = await this.accessToken();
    const res = await fetch(`${cfg.base}/v2/checkout/orders`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        intent: "CAPTURE",
        purchase_units: [{
          custom_id: `${workspaceId}:${plan.code}`,
          description: `adstools ${plan.name}`,
          amount: { currency_code: "USD", value: (plan.priceCents / 100).toFixed(2) },
        }],
        application_context: {
          return_url: `${cfg.appUrl}/dashboard/billing?paypal=return`,
          cancel_url: `${cfg.appUrl}/dashboard/billing?paypal=cancel`,
        },
      }),
      signal: AbortSignal.timeout(30_000),
    });
    const body = (await res.json().catch(() => null)) as { id?: string; links?: { rel: string; href: string }[] } | null;
    if (!res.ok || !body?.id) throw new BadRequestException("Could not create a PayPal order");
    const approve = body.links?.find((l) => l.rel === "approve")?.href;
    if (!approve) throw new BadRequestException("PayPal did not return an approval link");
    return { url: approve, orderId: body.id };
  }

  /** Capture an approved order and activate the plan. Called on return. */
  async captureOrder(workspaceId: string, userId: string, orderId: string) {
    await this.workspaces.requireMember(workspaceId, userId, "ADMIN");
    const cfg = await this.cfg();
    const token = await this.accessToken();
    const res = await fetch(`${cfg.base}/v2/checkout/orders/${encodeURIComponent(orderId)}/capture`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      signal: AbortSignal.timeout(30_000),
    });
    const body = (await res.json().catch(() => null)) as {
      status?: string; purchase_units?: { custom_id?: string }[];
    } | null;
    if (!res.ok || body?.status !== "COMPLETED") throw new BadRequestException("PayPal capture did not complete");
    const customId = body.purchase_units?.[0]?.custom_id ?? "";
    const [capturedWs, planCode] = customId.split(":");
    if (capturedWs !== workspaceId || !planCode) throw new BadRequestException("PayPal order does not match this workspace");
    await this.activatePlan(workspaceId, planCode);
    return { activated: true, plan: planCode };
  }

  /** Apply a plan's entitlements to the workspace (shared with PayWay). */
  async activatePlan(workspaceId: string, planCode: string): Promise<void> {
    const plan = this.plan(planCode);
    const ws = await this.prisma.workspace.findUnique({ where: { id: workspaceId } });
    if (!ws) throw new NotFoundException("Workspace not found");
    for (const f of plan.features) {
      await this.prisma.entitlement.upsert({
        where: { workspaceId_featureKey: { workspaceId, featureKey: f.key } },
        create: { workspaceId, featureKey: f.key, limitValue: f.limit, enabled: f.limit === null || f.limit > 0 },
        update: { limitValue: f.limit, enabled: f.limit === null || f.limit > 0 },
      });
    }
    this.logger.log(`Activated plan ${planCode} for workspace ${workspaceId} via PayPal`);
  }
}
