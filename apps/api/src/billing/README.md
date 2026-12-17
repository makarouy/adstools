# Billing & entitlements

Plan catalogue in `@socialflow/shared` (PLAN_CATALOG), seeded via `pnpm db:seed`.
Per-workspace Entitlement rows cap features; UsageRecord meters monthly usage.
EntitlementsService enforces count limits (accounts) and monthly limits (posts).

TODO: Stripe / PayPal / ABA PayWay adapters, webhook verification + idempotency
(WebhookEvent), subscription lifecycle → entitlement sync.
