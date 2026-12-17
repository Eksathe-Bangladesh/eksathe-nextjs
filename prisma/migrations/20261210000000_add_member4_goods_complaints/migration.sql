CREATE TABLE "transport_goods_complaints" (
    "id" TEXT NOT NULL,
    "reference" TEXT NOT NULL,
    "complainant_id" TEXT NOT NULL,
    "category" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "references" JSONB NOT NULL,
    "version" INTEGER NOT NULL,
    "status" TEXT NOT NULL,
    "policy_version" TEXT NOT NULL,
    "duplicate_key" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "transport_goods_complaints_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "transport_goods_complaints_reference_key"
    ON "transport_goods_complaints"("reference");
CREATE UNIQUE INDEX "transport_goods_complaints_duplicate_key_key"
    ON "transport_goods_complaints"("duplicate_key");
CREATE INDEX "transport_goods_complaints_complainant_id_status_updated_at_idx"
    ON "transport_goods_complaints"("complainant_id", "status", "updated_at");

CREATE TABLE "transport_goods_complaint_audits" (
    "id" TEXT NOT NULL,
    "complaint_id" TEXT NOT NULL,
    "sequence" INTEGER NOT NULL,
    "kind" TEXT NOT NULL,
    "actor_kind" TEXT NOT NULL,
    "actor_id" TEXT NOT NULL,
    "authorization_revision" TEXT NOT NULL,
    "policy_version" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "occurred_at" TIMESTAMP(3) NOT NULL,
    "recorded_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "transport_goods_complaint_audits_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "transport_goods_complaint_audits_complaint_id_sequence_key"
    ON "transport_goods_complaint_audits"("complaint_id", "sequence");
CREATE INDEX "transport_goods_complaint_audits_complaint_id_recorded_at_idx"
    ON "transport_goods_complaint_audits"("complaint_id", "recorded_at");

CREATE TABLE "transport_goods_complaint_receipts" (
    "id" TEXT NOT NULL,
    "actor_kind" TEXT NOT NULL,
    "actor_id" TEXT NOT NULL,
    "operation" TEXT NOT NULL,
    "idempotency_key" TEXT NOT NULL,
    "canonical_request" TEXT NOT NULL,
    "complaint_id" TEXT NOT NULL,
    "result_version" INTEGER NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "transport_goods_complaint_receipts_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "transport_goods_complaint_receipts_actor_kind_actor_id_operation_idempotency_key_key"
    ON "transport_goods_complaint_receipts"("actor_kind", "actor_id", "operation", "idempotency_key");
CREATE INDEX "transport_goods_complaint_receipts_complaint_id_operation_created_at_idx"
    ON "transport_goods_complaint_receipts"("complaint_id", "operation", "created_at");

ALTER TABLE "transport_goods_complaints"
    ADD CONSTRAINT "transport_goods_complaints_complainant_id_fkey"
    FOREIGN KEY ("complainant_id") REFERENCES "user"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "transport_goods_complaint_audits"
    ADD CONSTRAINT "transport_goods_complaint_audits_complaint_id_fkey"
    FOREIGN KEY ("complaint_id") REFERENCES "transport_goods_complaints"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "transport_goods_complaint_receipts"
    ADD CONSTRAINT "transport_goods_complaint_receipts_complaint_id_fkey"
    FOREIGN KEY ("complaint_id") REFERENCES "transport_goods_complaints"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;
