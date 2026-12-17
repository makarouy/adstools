import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
} from "@nestjs/common";
import Stripe from "stripe";
import type { Prisma } from "@socialflow/database";
import { PLAN_CATALOG } from "@socialflow/shared";
import { PrismaService } from "../prisma/prisma.service";
import { WorkspacesService } from "../workspaces/workspaces.service";
import { SettingsService } from "../settings/settings.service";
import { loadConfig } from "../config/configuration";

/**
 * Stripe integration. Code-complete, but inert until STRIPE_SECRET_KEY and
 * STRIPE_WEBHOOK_SECRET are set and a webhook endpoint is registered in the
 * Stripe dashboard pointing at POST /v1/billing/webhook/stripe. Price IDs for
 * each plan come from STRIPE_PRICE_<CODE> env vars (e.g. STRIPE_PRICE_PRO).
 */
@Injectable()
export class StripeService {
  private readonly logger = new Logger(StripeService.name);
  // Lazily built from the current STRIPE_SECRET_KEY setting (DB or env), rebuilt
  // when the key changes, so admins can configure Stripe without a restart.
  private stripeClient: Stripe | null = null;
  private stripeKey = "";

  constructor(
    private readonly prisma: PrismaService,
    private readonly workspaces: WorkspacesService,
    private readonly settings: SettingsService,
  ) {}

  private async client(): Promise<Stripe> {
    const key = await this.settings.get("STRIPE_SECRET_KEY");
    if (!key) throw new BadRequestException("Billing is not configured (set STRIPE_SECRET_KEY)");
    if (!this.stripeClient || key !== this.stripeKey) {
      this.stripeClient = new Stripe(key, { apiVersion: "2025-02-24.acacia" });
      this.stripeKey = key;
    }
    return this.stripeClient;
  }

  private priceId(planCode: string): string {
    const id = process.env[`STRIPE_PRICE_${planCode.toUpperCase()}`];
    if (!id) throw new BadRequestException(`No Stripe price configured for plan ${planCode}`);
    return id;
  }

  listPlans() {
    return PLAN_CATALOG.map((p) => ({
      code: p.code,
      name: p.name,
      priceCents: p.priceCents,
      interval: p.interval,
      features: p.features,
    }));
  }

  /** Create a Checkout session for a workspace to subscribe to a plan. */
  async createCheckout(
    workspaceId: string,
    userId: string,
    planCode: string,
  ): Promise<{ url: string }> {
    await this.workspaces.requireMember(workspaceId, userId, "OWNER");
    const plan = PLAN_CATALOG.find((p) => p.code === planCode);
    if (!plan || plan.priceCents === 0) throw new BadRequestException("Choose a paid plan");
    const cfg = loadConfig();
    const session = await (await this.client()).checkout.sessions.create({
      mode: "subscription",
      line_items: [{ price: this.priceId(planCode), quantity: 1 }],
      success_url: `${cfg.appUrl}/dashboard/billing?status=success`,
      cancel_url: `${cfg.appUrl}/dashboard/billing?status=cancel`,
      client_reference_id: workspaceId,
      metadata: { workspaceId, planCode },
    });
    if (!session.url) throw new BadRequestException("Stripe did not return a checkout URL");
    return { url: session.url };
  }

  /** Billing portal so a customer can manage or cancel their subscription. */
  async createPortal(workspaceId: string, userId: string): Promise<{ url: string }> {
    await this.workspaces.requireMember(workspaceId, userId, "OWNER");
    const sub = await this.prisma.subscription.findFirst({
      where: { workspaceId, provider: "stripe" },
      orderBy: { createdAt: "desc" },
    });
    if (!sub?.providerCustomerId) throw new NotFoundException("No Stripe customer for this workspace");
    const session = await (await this.client()).billingPortal.sessions.create({
      customer: sub.providerCustomerId,
      return_url: `${loadConfig().appUrl}/dashboard/billing`,
    });
    return { url: session.url };
  }

  /** Verify and handle a Stripe webhook. Body must be the raw request bytes. */
  async handleWebhook(rawBody: Buffer, signature: string): Promise<void> {
    const webhookSecret = await this.settings.get("STRIPE_WEBHOOK_SECRET");
    if (!webhookSecret) {
      throw new BadRequestException("Stripe webhook is not configured");
    }
    const stripe = await this.client();
    let event: Stripe.Event;
    try {
      event = stripe.webhooks.constructEvent(rawBody, signature, webhookSecret);
    } catch (err) {
      throw new BadRequestException(
        `Invalid webhook signature: ${err instanceof Error ? err.message : "error"}`,
      );
    }

    // Idempotency: ignore events we have already processed.
    const seen = await this.prisma.webhookEvent.findUnique({
      where: { provider_eventId: { provider: "stripe", eventId: event.id } },
    });
    if (seen?.processedAt) return;
    await this.prisma.webhookEvent.upsert({
      where: { provider_eventId: { provider: "stripe", eventId: event.id } },
      create: { provider: "stripe", eventId: event.id, eventType: event.type, payload: event as unknown as Prisma.InputJsonValue },
      update: {},
    });

    try {
      switch (event.type) {
        case "checkout.session.completed":
          await this.onCheckoutCompleted(event.data.object);
          break;
        case "customer.subscription.updated":
        case "customer.subscription.deleted":
          await this.onSubscriptionChange(event.data.object);
          break;
        case "invoice.payment_succeeded":
        case "invoice.payment_failed":
          await this.onInvoice(event.data.object, event.type);
          break;
        default:
          this.logger.debug(`Unhandled Stripe event ${event.type}`);
      }
      await this.prisma.webhookEvent.update({
        where: { provider_eventId: { provider: "stripe", eventId: event.id } },
        data: { processedAt: new Date() },
      });
    } catch (err) {
      this.logger.error(`Failed handling ${event.type}`, err as Error);
      throw err; // let Stripe retry
    }
  }

  private async onCheckoutCompleted(session: Stripe.Checkout.Session): Promise<void> {
    const workspaceId = session.metadata?.workspaceId ?? session.client_reference_id;
    const planCode = session.metadata?.planCode;
    if (!workspaceId || !planCode) return;
    const plan = await this.prisma.plan.findUnique({ where: { code: planCode } });
    if (!plan) return;
    await this.prisma.subscription.create({
      data: {
        workspaceId,
        planId: plan.id,
        status: "ACTIVE",
        provider: "stripe",
        providerCustomerId: typeof session.customer === "string" ? session.customer : null,
        providerSubscriptionId:
          typeof session.subscription === "string" ? session.subscription : null,
      },
    });
    await this.syncEntitlements(workspaceId, planCode);
  }

  private async onSubscriptionChange(sub: Stripe.Subscription): Promise<void> {
    const record = await this.prisma.subscription.findFirst({
      where: { providerSubscriptionId: sub.id },
    });
    if (!record) return;
    // current_period_end has moved between subscription and item across API
    // versions; read it defensively from both locations.
    const periodEnd =
      (sub as unknown as { current_period_end?: number }).current_period_end ??
      (sub.items.data[0] as unknown as { current_period_end?: number } | undefined)
        ?.current_period_end;
    const status =
      sub.status === "active" || sub.status === "trialing"
        ? "ACTIVE"
        : sub.status === "past_due"
          ? "PAST_DUE"
          : sub.status === "canceled"
            ? "CANCELED"
            : "INCOMPLETE";
    await this.prisma.subscription.update({
      where: { id: record.id },
      data: {
        status,
        cancelAtPeriodEnd: sub.cancel_at_period_end,
        currentPeriodEnd: periodEnd ? new Date(periodEnd * 1000) : null,
      },
    });
    // On cancellation, drop the workspace back to the free plan's limits.
    if (status === "CANCELED") await this.syncEntitlements(record.workspaceId, "free");
  }

  private async onInvoice(
    invoice: Stripe.Invoice,
    type: string,
  ): Promise<void> {
    const subId = (invoice as unknown as { subscription?: string }).subscription;
    if (typeof subId !== "string") return;
    const record = await this.prisma.subscription.findFirst({
      where: { providerSubscriptionId: subId },
    });
    if (!record) return;
    await this.prisma.payment.create({
      data: {
        subscriptionId: record.id,
        provider: "stripe",
        providerPaymentId: invoice.id,
        amountCents: invoice.amount_paid ?? invoice.amount_due ?? 0,
        currency: (invoice.currency ?? "usd").toUpperCase(),
        status: type === "invoice.payment_succeeded" ? "SUCCEEDED" : "FAILED",
      },
    });
  }

  /** Point a workspace's entitlements at a plan's limits. */
  private async syncEntitlements(workspaceId: string, planCode: string): Promise<void> {
    const plan = PLAN_CATALOG.find((p) => p.code === planCode);
    if (!plan) return;
    for (const f of plan.features) {
      await this.prisma.entitlement.upsert({
        where: { workspaceId_featureKey: { workspaceId, featureKey: f.key } },
        create: {
          workspaceId,
          featureKey: f.key,
          limitValue: f.limit,
          enabled: f.limit === null || f.limit > 0,
        },
        update: { limitValue: f.limit, enabled: f.limit === null || f.limit > 0 },
      });
    }
  }
}
