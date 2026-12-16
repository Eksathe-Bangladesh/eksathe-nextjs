CREATE TYPE "transport_driver_association_status" AS ENUM ('PENDING', 'ACTIVE', 'REVOKED');

CREATE TABLE "transport_driver_associations" (
  "id" TEXT NOT NULL,
  "provider_id" TEXT NOT NULL,
  "user_id" TEXT NOT NULL,
  "driver_record_id" TEXT NOT NULL,
  "status" "transport_driver_association_status" NOT NULL,
  "version" INTEGER NOT NULL,
  "active_at" TIMESTAMP(3),
  "revoked_at" TIMESTAMP(3),
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "transport_driver_associations_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "transport_driver_associations_provider_id_driver_record_id_key"
  ON "transport_driver_associations"("provider_id", "driver_record_id");
CREATE UNIQUE INDEX "transport_driver_associations_provider_id_user_id_key"
  ON "transport_driver_associations"("provider_id", "user_id");
CREATE UNIQUE INDEX "transport_driver_associations_user_id_key"
  ON "transport_driver_associations"("user_id");
CREATE INDEX "transport_driver_associations_provider_id_status_updated_at_idx"
  ON "transport_driver_associations"("provider_id", "status", "updated_at");

CREATE TABLE "transport_driver_association_audits" (
  "id" TEXT NOT NULL,
  "association_id" TEXT NOT NULL,
  "sequence" INTEGER NOT NULL,
  "action" TEXT NOT NULL,
  "previous_status" "transport_driver_association_status",
  "resulting_status" "transport_driver_association_status" NOT NULL,
  "previous_version" INTEGER NOT NULL,
  "version" INTEGER NOT NULL,
  "actor_kind" TEXT NOT NULL,
  "actor_id" TEXT NOT NULL,
  "authorization_revision" TEXT NOT NULL,
  "policy_version" TEXT NOT NULL,
  "reason" TEXT,
  "recorded_at" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "transport_driver_association_audits_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "transport_driver_association_audits_association_id_sequence_key"
  ON "transport_driver_association_audits"("association_id", "sequence");

CREATE TABLE "transport_driver_association_receipts" (
  "id" TEXT NOT NULL,
  "actor_kind" TEXT NOT NULL,
  "actor_id" TEXT NOT NULL,
  "provider_id" TEXT NOT NULL,
  "operation" TEXT NOT NULL,
  "idempotency_key" TEXT NOT NULL,
  "canonical_request" TEXT NOT NULL,
  "result" JSONB NOT NULL,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "association_id" TEXT NOT NULL,
  CONSTRAINT "transport_driver_association_receipts_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "transport_driver_association_receipts_actor_kind_actor_id_provider_id_operation_idempotency_key_key"
  ON "transport_driver_association_receipts"("actor_kind", "actor_id", "provider_id", "operation", "idempotency_key");

CREATE TABLE "transport_service_areas" (
  "id" TEXT NOT NULL,
  "provider_id" TEXT NOT NULL,
  "district" TEXT NOT NULL,
  "upazila" TEXT,
  "active" BOOLEAN NOT NULL,
  "version" INTEGER NOT NULL,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "transport_service_areas_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "transport_service_areas_provider_id_district_upazila_key"
  ON "transport_service_areas"("provider_id", "district", "upazila");
CREATE INDEX "transport_service_areas_provider_id_active_district_idx"
  ON "transport_service_areas"("provider_id", "active", "district");

CREATE TABLE "transport_service_area_audits" (
  "id" TEXT NOT NULL,
  "service_area_id" TEXT NOT NULL,
  "sequence" INTEGER NOT NULL,
  "action" TEXT NOT NULL,
  "previous_active" BOOLEAN NOT NULL,
  "resulting_active" BOOLEAN NOT NULL,
  "previous_version" INTEGER NOT NULL,
  "version" INTEGER NOT NULL,
  "actor_kind" TEXT NOT NULL,
  "actor_id" TEXT NOT NULL,
  "authorization_revision" TEXT NOT NULL,
  "policy_version" TEXT NOT NULL,
  "recorded_at" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "transport_service_area_audits_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "transport_service_area_audits_service_area_id_sequence_key"
  ON "transport_service_area_audits"("service_area_id", "sequence");

CREATE TABLE "transport_vehicle_service_areas" (
  "id" TEXT NOT NULL,
  "provider_id" TEXT NOT NULL,
  "vehicle_id" TEXT NOT NULL,
  "district" TEXT NOT NULL,
  "upazila" TEXT,
  "active" BOOLEAN NOT NULL,
  "version" INTEGER NOT NULL,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "transport_vehicle_service_areas_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "transport_vehicle_service_areas_provider_id_vehicle_id_district_upazila_key"
  ON "transport_vehicle_service_areas"("provider_id", "vehicle_id", "district", "upazila");
CREATE INDEX "transport_vehicle_service_areas_provider_id_vehicle_id_active_district_idx"
  ON "transport_vehicle_service_areas"("provider_id", "vehicle_id", "active", "district");

CREATE TABLE "transport_vehicle_service_area_audits" (
  "id" TEXT NOT NULL,
  "service_area_id" TEXT NOT NULL,
  "sequence" INTEGER NOT NULL,
  "action" TEXT NOT NULL,
  "previous_active" BOOLEAN NOT NULL,
  "resulting_active" BOOLEAN NOT NULL,
  "previous_version" INTEGER NOT NULL,
  "version" INTEGER NOT NULL,
  "actor_kind" TEXT NOT NULL,
  "actor_id" TEXT NOT NULL,
  "authorization_revision" TEXT NOT NULL,
  "policy_version" TEXT NOT NULL,
  "recorded_at" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "transport_vehicle_service_area_audits_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "transport_vehicle_service_area_audits_service_area_id_sequence_key"
  ON "transport_vehicle_service_area_audits"("service_area_id", "sequence");

ALTER TABLE "transport_driver_associations"
  ADD CONSTRAINT "transport_driver_associations_provider_id_fkey"
    FOREIGN KEY ("provider_id") REFERENCES "provider_profiles"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "transport_driver_associations_user_id_fkey"
    FOREIGN KEY ("user_id") REFERENCES "user"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "transport_driver_associations_driver_record_id_fkey"
    FOREIGN KEY ("driver_record_id") REFERENCES "transport_fleet_records"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "transport_driver_association_audits"
  ADD CONSTRAINT "transport_driver_association_audits_association_id_fkey"
    FOREIGN KEY ("association_id") REFERENCES "transport_driver_associations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "transport_driver_association_receipts"
  ADD CONSTRAINT "transport_driver_association_receipts_association_id_fkey"
    FOREIGN KEY ("association_id") REFERENCES "transport_driver_associations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "transport_service_areas"
  ADD CONSTRAINT "transport_service_areas_provider_id_fkey"
    FOREIGN KEY ("provider_id") REFERENCES "provider_profiles"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "transport_service_area_audits"
  ADD CONSTRAINT "transport_service_area_audits_service_area_id_fkey"
    FOREIGN KEY ("service_area_id") REFERENCES "transport_service_areas"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "transport_vehicle_service_areas"
  ADD CONSTRAINT "transport_vehicle_service_areas_provider_id_fkey"
    FOREIGN KEY ("provider_id") REFERENCES "provider_profiles"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "transport_vehicle_service_areas_vehicle_id_fkey"
    FOREIGN KEY ("vehicle_id") REFERENCES "transport_fleet_records"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "transport_vehicle_service_area_audits"
  ADD CONSTRAINT "transport_vehicle_service_area_audits_service_area_id_fkey"
    FOREIGN KEY ("service_area_id") REFERENCES "transport_vehicle_service_areas"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
