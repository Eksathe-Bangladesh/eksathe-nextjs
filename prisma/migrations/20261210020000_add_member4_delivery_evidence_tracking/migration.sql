CREATE TYPE "transport_evidence_kind" AS ENUM ('PICKUP', 'OTP', 'SIGNATURE', 'PHOTO', 'CONFIRMATION');
CREATE TYPE "transport_evidence_status" AS ENUM ('PENDING', 'VERIFIED', 'CONSUMED', 'REVOKED', 'EXPIRED');

CREATE TABLE "transport_evidence" (
  "id" TEXT NOT NULL,
  "booking_id" TEXT NOT NULL,
  "trip_id" TEXT NOT NULL,
  "provider_id" TEXT NOT NULL,
  "driver_record_id" TEXT,
  "customer_id" TEXT NOT NULL,
  "submitter_id" TEXT NOT NULL,
  "kind" "transport_evidence_kind" NOT NULL,
  "status" "transport_evidence_status" NOT NULL,
  "ownership_reference" TEXT NOT NULL,
  "storage_key" TEXT,
  "otp_hash" TEXT,
  "expires_at" TIMESTAMP(3),
  "retry_count" INTEGER NOT NULL DEFAULT 0,
  "max_retries" INTEGER NOT NULL DEFAULT 0,
  "verified_at" TIMESTAMP(3),
  "consumed_at" TIMESTAMP(3),
  "consumed_purpose" TEXT,
  "version" INTEGER NOT NULL,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "transport_evidence_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "transport_evidence_booking_id_kind_ownership_reference_key"
  ON "transport_evidence"("booking_id", "kind", "ownership_reference");
CREATE INDEX "transport_evidence_trip_id_status_created_at_idx"
  ON "transport_evidence"("trip_id", "status", "created_at");
CREATE INDEX "transport_evidence_provider_id_status_created_at_idx"
  ON "transport_evidence"("provider_id", "status", "created_at");
CREATE INDEX "transport_evidence_customer_id_status_created_at_idx"
  ON "transport_evidence"("customer_id", "status", "created_at");
CREATE INDEX "transport_evidence_submitter_id_status_created_at_idx"
  ON "transport_evidence"("submitter_id", "status", "created_at");

CREATE TABLE "transport_evidence_audits" (
  "id" TEXT NOT NULL,
  "evidence_id" TEXT NOT NULL,
  "sequence" INTEGER NOT NULL,
  "action" TEXT NOT NULL,
  "previous_status" "transport_evidence_status",
  "resulting_status" "transport_evidence_status" NOT NULL,
  "previous_version" INTEGER NOT NULL,
  "version" INTEGER NOT NULL,
  "actor_kind" TEXT NOT NULL,
  "actor_id" TEXT NOT NULL,
  "authorization_revision" TEXT NOT NULL,
  "policy_version" TEXT NOT NULL,
  "recorded_at" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "transport_evidence_audits_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "transport_evidence_audits_evidence_id_sequence_key"
  ON "transport_evidence_audits"("evidence_id", "sequence");

CREATE TABLE "transport_evidence_receipts" (
  "id" TEXT NOT NULL,
  "evidence_id" TEXT NOT NULL,
  "actor_kind" TEXT NOT NULL,
  "actor_id" TEXT NOT NULL,
  "operation" TEXT NOT NULL,
  "idempotency_key" TEXT NOT NULL,
  "canonical_request" TEXT NOT NULL,
  "result" JSONB NOT NULL,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "transport_evidence_receipts_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "transport_evidence_receipts_actor_kind_actor_id_operation_idempotency_key_key"
  ON "transport_evidence_receipts"("actor_kind", "actor_id", "operation", "idempotency_key");

CREATE TABLE "transport_tracking_events" (
  "id" TEXT NOT NULL,
  "booking_id" TEXT NOT NULL,
  "trip_id" TEXT NOT NULL,
  "provider_id" TEXT NOT NULL,
  "customer_id" TEXT NOT NULL,
  "sequence" INTEGER NOT NULL,
  "status" TEXT NOT NULL,
  "previous_status" TEXT,
  "visibility" TEXT NOT NULL,
  "actor_kind" TEXT NOT NULL,
  "actor_id" TEXT NOT NULL,
  "event_at" TIMESTAMP(3) NOT NULL,
  "recorded_at" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "transport_tracking_events_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "transport_tracking_events_trip_id_sequence_key"
  ON "transport_tracking_events"("trip_id", "sequence");
CREATE INDEX "transport_tracking_events_booking_id_recorded_at_idx"
  ON "transport_tracking_events"("booking_id", "recorded_at");
CREATE INDEX "transport_tracking_events_provider_id_status_recorded_at_idx"
  ON "transport_tracking_events"("provider_id", "status", "recorded_at");

CREATE TABLE "transport_tracking_receipts" (
  "id" TEXT NOT NULL,
  "trip_id" TEXT NOT NULL,
  "actor_kind" TEXT NOT NULL,
  "actor_id" TEXT NOT NULL,
  "operation" TEXT NOT NULL,
  "idempotency_key" TEXT NOT NULL,
  "canonical_request" TEXT NOT NULL,
  "result" JSONB NOT NULL,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "transport_tracking_receipts_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "transport_tracking_receipts_actor_kind_actor_id_operation_idempotency_key_key"
  ON "transport_tracking_receipts"("actor_kind", "actor_id", "operation", "idempotency_key");
CREATE INDEX "transport_tracking_receipts_trip_id_operation_created_at_idx"
  ON "transport_tracking_receipts"("trip_id", "operation", "created_at");

ALTER TABLE "transport_evidence"
  ADD CONSTRAINT "transport_evidence_booking_id_fkey"
    FOREIGN KEY ("booking_id") REFERENCES "transport_booking_records"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "transport_evidence_trip_id_fkey"
    FOREIGN KEY ("trip_id") REFERENCES "transport_trips"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "transport_evidence_provider_id_fkey"
    FOREIGN KEY ("provider_id") REFERENCES "provider_profiles"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "transport_evidence_driver_record_id_fkey"
    FOREIGN KEY ("driver_record_id") REFERENCES "transport_fleet_records"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "transport_evidence_customer_id_fkey"
    FOREIGN KEY ("customer_id") REFERENCES "user"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "transport_evidence_submitter_id_fkey"
    FOREIGN KEY ("submitter_id") REFERENCES "user"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "transport_evidence_audits"
  ADD CONSTRAINT "transport_evidence_audits_evidence_id_fkey"
    FOREIGN KEY ("evidence_id") REFERENCES "transport_evidence"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "transport_evidence_receipts"
  ADD CONSTRAINT "transport_evidence_receipts_evidence_id_fkey"
    FOREIGN KEY ("evidence_id") REFERENCES "transport_evidence"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "transport_tracking_events"
  ADD CONSTRAINT "transport_tracking_events_booking_id_fkey"
    FOREIGN KEY ("booking_id") REFERENCES "transport_booking_records"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "transport_tracking_events_trip_id_fkey"
    FOREIGN KEY ("trip_id") REFERENCES "transport_trips"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "transport_tracking_events_provider_id_fkey"
    FOREIGN KEY ("provider_id") REFERENCES "provider_profiles"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "transport_tracking_events_customer_id_fkey"
    FOREIGN KEY ("customer_id") REFERENCES "user"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "transport_tracking_receipts"
  ADD CONSTRAINT "transport_tracking_receipts_trip_id_fkey"
    FOREIGN KEY ("trip_id") REFERENCES "transport_trips"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
