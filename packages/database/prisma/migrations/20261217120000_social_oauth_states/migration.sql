-- Persist one-time OAuth state so callbacks can land on any API replica.
-- Only SHA-256 hashes of the browser-visible state values are stored.
CREATE TABLE "social_oauth_states" (
    "id" UUID NOT NULL,
    "token_hash" TEXT NOT NULL,
    "workspace_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "expires_at" TIMESTAMP(3) NOT NULL,
    "consumed_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "social_oauth_states_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "social_oauth_states_token_hash_key"
    ON "social_oauth_states"("token_hash");

CREATE INDEX "social_oauth_states_expires_at_idx"
    ON "social_oauth_states"("expires_at");

CREATE INDEX "social_oauth_states_workspace_id_user_id_idx"
    ON "social_oauth_states"("workspace_id", "user_id");
