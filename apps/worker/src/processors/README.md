# Processors

`publishing.processor.ts` consumes the "publishing" queue: loads the target,
decrypts the Page token, calls the provider adapter, and records
PublishingResult / PublishAttempt. Idempotent — a job that already succeeded is
a no-op, so retries never double-post. Rolls per-target outcomes up into the
post status.
