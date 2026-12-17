-- Persist Meta data-deletion callback confirmations.
CREATE TABLE "social_data_deletion_requests" (
    "id" UUID NOT NULL,
    "confirmation_code" TEXT NOT NULL,
    "completed_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "social_data_deletion_requests_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "social_data_deletion_requests_confirmation_code_key"
    ON "social_data_deletion_requests"("confirmation_code");
