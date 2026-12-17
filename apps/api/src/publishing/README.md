# Publishing

Creates posts with media + targets, enforces the monthly_posts entitlement,
writes one PublishJob per target with an idempotency key, and enqueues them on
the BullMQ "publishing" queue (delayed for scheduled posts). The worker performs
the actual provider calls. Endpoints: POST/GET /v1/workspaces/:id/posts.
