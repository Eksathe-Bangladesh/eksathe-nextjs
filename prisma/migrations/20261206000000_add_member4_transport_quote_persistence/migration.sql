CREATE TABLE "transport_quote_records" (
    "id" TEXT NOT NULL,
    "booking_id" TEXT NOT NULL,
    "customer_id" TEXT NOT NULL,
    "provider_id" TEXT,
    "goods_category" TEXT NOT NULL,
    "vehicle_category" TEXT NOT NULL,
    "distance_km" TEXT NOT NULL,
    "weight_kg" TEXT NOT NULL,
    "policy_version" TEXT NOT NULL,
    "policy_revision" TEXT NOT NULL,
    "calculation_revision" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "status" TEXT NOT NULL,
    "requested_at" TIMESTAMP(3) NOT NULL,
    "expires_at" TIMESTAMP(3) NOT NULL,
    "estimate" JSONB,
    "provider_proposal" JSONB,
    "approved_proposal" JSONB,
    "accepted_snapshot" JSONB,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "transport_quote_records_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "transport_quote_records_booking_id_status_updated_at_idx"
    ON "transport_quote_records"("booking_id", "status", "updated_at");
CREATE INDEX "transport_quote_records_customer_id_status_updated_at_idx"
    ON "transport_quote_records"("customer_id", "status", "updated_at");
CREATE INDEX "transport_quote_records_provider_id_status_updated_at_idx"
    ON "transport_quote_records"("provider_id", "status", "updated_at");
CREATE UNIQUE INDEX "transport_quote_records_one_accepted_per_booking_key"
    ON "transport_quote_records"("booking_id")
    WHERE "status" = 'ACCEPTED';

CREATE TABLE "transport_quote_audits" (
    "id" TEXT NOT NULL,
    "quote_id" TEXT NOT NULL,
    "sequence" INTEGER NOT NULL,
    "action" TEXT NOT NULL,
    "previous_status" TEXT,
    "resulting_status" TEXT NOT NULL,
    "actor_id" TEXT NOT NULL,
    "audience" TEXT NOT NULL,
    "policy_revision" TEXT NOT NULL,
    "authorization_revision" TEXT NOT NULL,
    "reason" TEXT,
    "recorded_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "transport_quote_audits_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "transport_quote_audits_quote_id_sequence_key"
    ON "transport_quote_audits"("quote_id", "sequence");
CREATE INDEX "transport_quote_audits_quote_id_recorded_at_idx"
    ON "transport_quote_audits"("quote_id", "recorded_at");

CREATE TABLE "transport_quote_receipts" (
    "id" TEXT NOT NULL,
    "actor_id" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "idempotency_key" TEXT NOT NULL,
    "canonical_payload" TEXT NOT NULL,
    "result" JSONB NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "transport_quote_receipts_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "transport_quote_receipts_actor_id_action_idempotency_key_key"
    ON "transport_quote_receipts"("actor_id", "action", "idempotency_key");

ALTER TABLE "transport_quote_records"
    ADD CONSTRAINT "transport_quote_records_booking_id_fkey"
    FOREIGN KEY ("booking_id") REFERENCES "transport_booking_records"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE,
    ADD CONSTRAINT "transport_quote_records_customer_id_fkey"
    FOREIGN KEY ("customer_id") REFERENCES "user"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE,
    ADD CONSTRAINT "transport_quote_records_provider_id_fkey"
    FOREIGN KEY ("provider_id") REFERENCES "provider_profiles"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "transport_quote_audits"
    ADD CONSTRAINT "transport_quote_audits_quote_id_fkey"
    FOREIGN KEY ("quote_id") REFERENCES "transport_quote_records"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;
