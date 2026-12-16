CREATE TYPE "transport_fleet_kind" AS ENUM ('VEHICLE', 'DRIVER');

CREATE TABLE "transport_fleet_records" (
    "id" TEXT NOT NULL,
    "kind" "transport_fleet_kind" NOT NULL,
    "provider_id" TEXT NOT NULL,
    "registration_number" TEXT,
    "version" INTEGER NOT NULL,
    "data" JSONB NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "transport_fleet_records_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "transport_fleet_records_registration_number_key"
    ON "transport_fleet_records"("registration_number");
CREATE UNIQUE INDEX "transport_fleet_records_provider_id_id_key"
    ON "transport_fleet_records"("provider_id", "id");
CREATE INDEX "transport_fleet_records_provider_id_kind_updated_at_idx"
    ON "transport_fleet_records"("provider_id", "kind", "updated_at");

CREATE TABLE "transport_fleet_audits" (
    "id" TEXT NOT NULL,
    "record_id" TEXT NOT NULL,
    "kind" "transport_fleet_kind" NOT NULL,
    "provider_id" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "previous_version" INTEGER NOT NULL,
    "version" INTEGER NOT NULL,
    "actor_kind" TEXT NOT NULL,
    "actor_id" TEXT NOT NULL,
    "authorization_revision" TEXT NOT NULL,
    "policy_version" TEXT NOT NULL,
    "record_snapshot" JSONB NOT NULL,
    "recorded_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "transport_fleet_audits_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "transport_fleet_audits_record_id_version_key"
    ON "transport_fleet_audits"("record_id", "version");
CREATE INDEX "transport_fleet_audits_provider_id_kind_recorded_at_idx"
    ON "transport_fleet_audits"("provider_id", "kind", "recorded_at");

CREATE TABLE "transport_fleet_receipts" (
    "id" TEXT NOT NULL,
    "actor_kind" TEXT NOT NULL,
    "actor_id" TEXT NOT NULL,
    "provider_id" TEXT NOT NULL,
    "operation" TEXT NOT NULL,
    "idempotency_key" TEXT NOT NULL,
    "canonical_request" JSONB NOT NULL,
    "result" JSONB NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "transport_fleet_receipts_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "transport_fleet_receipts_actor_kind_actor_id_provider_id_operation_idempotency_key_key"
    ON "transport_fleet_receipts"("actor_kind", "actor_id", "provider_id", "operation", "idempotency_key");

CREATE TABLE "transport_booking_records" (
    "id" TEXT NOT NULL,
    "reference" TEXT NOT NULL,
    "customer_id" TEXT NOT NULL,
    "provider_id" TEXT NOT NULL,
    "listing_id" TEXT NOT NULL,
    "request_id" TEXT,
    "version" INTEGER NOT NULL,
    "status" TEXT NOT NULL,
    "journey" JSONB NOT NULL,
    "price" JSONB,
    "reservation" JSONB,
    "trip" JSONB,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "transport_booking_records_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "transport_booking_records_reference_key"
    ON "transport_booking_records"("reference");
CREATE INDEX "transport_booking_records_customer_id_status_updated_at_idx"
    ON "transport_booking_records"("customer_id", "status", "updated_at");
CREATE INDEX "transport_booking_records_provider_id_status_updated_at_idx"
    ON "transport_booking_records"("provider_id", "status", "updated_at");

CREATE TABLE "transport_booking_audits" (
    "id" TEXT NOT NULL,
    "booking_id" TEXT NOT NULL,
    "sequence" INTEGER NOT NULL,
    "action" TEXT NOT NULL,
    "previous_status" TEXT,
    "resulting_status" TEXT NOT NULL,
    "trip_previous_status" TEXT,
    "trip_resulting_status" TEXT,
    "actor_kind" TEXT NOT NULL,
    "actor_id" TEXT NOT NULL,
    "authorization_revision" TEXT NOT NULL,
    "policy_version" TEXT NOT NULL,
    "reservation_id" TEXT,
    "vehicle_id" TEXT,
    "driver_id" TEXT,
    "reason" TEXT,
    "recorded_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "transport_booking_audits_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "transport_booking_audits_booking_id_sequence_key"
    ON "transport_booking_audits"("booking_id", "sequence");
CREATE INDEX "transport_booking_audits_booking_id_recorded_at_idx"
    ON "transport_booking_audits"("booking_id", "recorded_at");

CREATE TABLE "transport_booking_receipts" (
    "id" TEXT NOT NULL,
    "actor_kind" TEXT NOT NULL,
    "actor_id" TEXT NOT NULL,
    "operation" TEXT NOT NULL,
    "idempotency_key" TEXT NOT NULL,
    "canonical_request" JSONB NOT NULL,
    "result" JSONB NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "transport_booking_receipts_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "transport_booking_receipts_actor_kind_actor_id_operation_idempotency_key_key"
    ON "transport_booking_receipts"("actor_kind", "actor_id", "operation", "idempotency_key");

CREATE TABLE "transport_reservations" (
    "id" TEXT NOT NULL,
    "booking_id" TEXT NOT NULL,
    "vehicle_id" TEXT NOT NULL,
    "driver_id" TEXT NOT NULL,
    "starts_at" TIMESTAMP(3) NOT NULL,
    "ends_at" TIMESTAMP(3) NOT NULL,
    "expires_at" TIMESTAMP(3) NOT NULL,
    "released_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "transport_reservations_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "transport_reservations_booking_id_key"
    ON "transport_reservations"("booking_id");
CREATE INDEX "transport_reservations_vehicle_id_starts_at_ends_at_released_at_idx"
    ON "transport_reservations"("vehicle_id", "starts_at", "ends_at", "released_at");
CREATE INDEX "transport_reservations_driver_id_starts_at_ends_at_released_at_idx"
    ON "transport_reservations"("driver_id", "starts_at", "ends_at", "released_at");

CREATE TABLE "transport_trips" (
    "id" TEXT NOT NULL,
    "booking_id" TEXT NOT NULL,
    "reservation_id" TEXT NOT NULL,
    "vehicle_id" TEXT NOT NULL,
    "driver_id" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "transport_trips_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "transport_trips_booking_id_key"
    ON "transport_trips"("booking_id");
CREATE UNIQUE INDEX "transport_trips_reservation_id_key"
    ON "transport_trips"("reservation_id");
CREATE INDEX "transport_trips_driver_id_status_idx"
    ON "transport_trips"("driver_id", "status");
CREATE INDEX "transport_trips_vehicle_id_status_idx"
    ON "transport_trips"("vehicle_id", "status");

ALTER TABLE "transport_fleet_records"
    ADD CONSTRAINT "transport_fleet_records_provider_id_fkey"
    FOREIGN KEY ("provider_id") REFERENCES "provider_profiles"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "transport_fleet_audits"
    ADD CONSTRAINT "transport_fleet_audits_record_id_fkey"
    FOREIGN KEY ("record_id") REFERENCES "transport_fleet_records"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "transport_booking_records"
    ADD CONSTRAINT "transport_booking_records_customer_id_fkey"
    FOREIGN KEY ("customer_id") REFERENCES "user"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE,
    ADD CONSTRAINT "transport_booking_records_provider_id_fkey"
    FOREIGN KEY ("provider_id") REFERENCES "provider_profiles"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "transport_booking_audits"
    ADD CONSTRAINT "transport_booking_audits_booking_id_fkey"
    FOREIGN KEY ("booking_id") REFERENCES "transport_booking_records"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "transport_reservations"
    ADD CONSTRAINT "transport_reservations_booking_id_fkey"
    FOREIGN KEY ("booking_id") REFERENCES "transport_booking_records"("id")
    ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "transport_trips"
    ADD CONSTRAINT "transport_trips_booking_id_fkey"
    FOREIGN KEY ("booking_id") REFERENCES "transport_booking_records"("id")
    ON DELETE CASCADE ON UPDATE CASCADE;
