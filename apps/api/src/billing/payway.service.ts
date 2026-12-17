import { BadRequestException, Injectable, Logger } from "@nestjs/common";
import { PLAN_CATALOG, paywayHash, verifyPaywayHash, PAYWAY_PURCHASE_FIELDS } from "@socialflow/shared";
import { randomToken } from "@socialflow/shared";
import { PrismaService } from "../prisma/prisma.service";
import { WorkspacesService } from "../workspaces/workspaces.service";
import { SettingsService } from "../settings/settings.service";
import { loadConfig } from "../config/configuration";

/**
 * ABA PayWay (Cambodia) checkout. Inert until PAYWAY_MERCHANT_ID / PAYWAY_API_KEY
 * are set. `createCheckout` returns the PayWay endpoint plus the signed form
 * fields the browser POSTs to PayWay (we never handle card data). PayWay calls
 * back (pushback) with a hash we verify before activating the plan.
 *
 * NOTE: the exact hashed field order depends on your PayWay API version — it is
 * declared in `PAYWAY_PURCHASE_FIELDS` (shared) so it can be aligned without
 * touching the signing logic.
 */
@Injectable()
export class PayWayService {
  private readonly logger = new Logger(PayWayService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly workspaces: WorkspacesService,
    private readonly settings: SettingsService,
  ) {}

  private async cfg() {
    const { payway, appUrl } = loadConfig();
    const [merchantId, apiKey] = await Promise.all([
      this.settings.get("PAYWAY_MERCHANT_ID"),
      this.settings.get("PAYWAY_API_KEY"),
    ]);
    if (!merchantId || !apiKey) {
      throw new BadRequestException("PayWay is not configured (set PAYWAY_MERCHANT_ID / PAYWAY_API_KEY)");
    }
    return { base: payway.base, appUrl, merchantId, apiKey };
  }

  private plan(planCode: string) {
    const plan = PLAN_CATALOG.find((p) => p.code === planCode);
    if (!plan) throw new BadRequestException(`Unknown plan ${planCode}`);
    return plan;
  }

  private reqTime(): string {
    // PayWay req_time format: YYYYMMDDHHmmss (UTC).
    return new Date().toISOString().replace(/[-:T]/g, "").slice(0, 14);
  }

  /** Build the signed purchase form. The browser POSTs `fields` to `endpoint`. */
  async createCheckout(workspaceId: string, userId: string, planCode: string) {
    await this.workspaces.requireMember(workspaceId, userId, "ADMIN");
    const cfg = await this.cfg();
    const plan = this.plan(planCode);
    const tranId = `sf_${workspaceId.slice(0, 8)}_${randomToken(6)}`;
    const fields: Record<string, string> = {
      req_time: this.reqTime(),
      merchant_id: cfg.merchantId,
      tran_id: tranId,
      amount: (plan.priceCents / 100).toFixed(2),
      items: "",
      shipping: "",
      type: "purchase",
      payment_option: "",
      currency: "USD",
      return_url: `${cfg.appUrl.replace(/\/$/, "")}/api/billing/payway/callback`,
      continue_success_url: `${cfg.appUrl.replace(/\/$/, "")}/dashboard/billing?payway=success`,
    };
    // Record the pending transaction so the callback can map it to a plan.
    await this.prisma.webhookEvent.create({
      data: { provider: "payway", eventId: tranId, eventType: "purchase_init", payload: { workspaceId, planCode } },
    }).catch(() => undefined);

    const hash = paywayHash(cfg.apiKey, fields, PAYWAY_PURCHASE_FIELDS);
    return { endpoint: `${cfg.base.replace(/\/$/, "")}/api/payment-gateway/v1/payments/purchase`, fields: { ...fields, hash } };
  }

  /** Handle a PayWay pushback: verify the hash, then activate the plan. */
  async handleCallback(body: Record<string, string>): Promise<{ received: true }> {
    const cfg = await this.cfg();
    const provided = body.hash ?? "";
    // Pushback is signed over tran_id + status (+ apv) per PayWay; verify both.
    const ok = verifyPaywayHash(cfg.apiKey, body, ["tran_id", "status"], provided);
    if (!ok) throw new BadRequestException("Invalid PayWay signature");
    const status = body.status;
    const tranId = body.tran_id;
    if (!tranId) throw new BadRequestException("Missing transaction id");
    // "0" is PayWay's success status.
    if (status !== "0") {
      this.logger.warn(`PayWay transaction ${tranId} not successful (status ${status})`);
      return { received: true };
    }
    const pending = await this.prisma.webhookEvent.findUnique({
      where: { provider_eventId: { provider: "payway", eventId: tranId } },
    });
    const meta = (pending?.payload ?? {}) as { workspaceId?: string; planCode?: string };
    if (meta.workspaceId && meta.planCode) {
      await this.activatePlan(meta.workspaceId, meta.planCode);
    }
    return { received: true };
  }

  private async activatePlan(workspaceId: string, planCode: string): Promise<void> {
    const plan = this.plan(planCode);
    for (const f of plan.features) {
      await this.prisma.entitlement.upsert({
        where: { workspaceId_featureKey: { workspaceId, featureKey: f.key } },
        create: { workspaceId, featureKey: f.key, limitValue: f.limit, enabled: f.limit === null || f.limit > 0 },
        update: { limitValue: f.limit, enabled: f.limit === null || f.limit > 0 },
      });
    }
    this.logger.log(`Activated plan ${planCode} for workspace ${workspaceId} via PayWay`);
  }
}
