-- CreateTable
CREATE TABLE "transport_warehouse_handovers" (
    "id" TEXT NOT NULL,
    "reference" TEXT NOT NULL,
    "booking_id" TEXT NOT NULL,
    "trip_id" TEXT NOT NULL,
    "shipment_id" TEXT,
    "provider_id" TEXT NOT NULL,
    "customer_id" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "status" TEXT NOT NULL,
    "state" JSONB NOT NULL,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "transport_warehouse_handovers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "transport_warehouse_events" (
    "id" TEXT NOT NULL,
    "handover_id" TEXT NOT NULL,
    "sequence" INTEGER NOT NULL,
    "event" JSONB NOT NULL,

    CONSTRAINT "transport_warehouse_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "transport_warehouse_receipts" (
    "id" TEXT NOT NULL,
    "handover_id" TEXT NOT NULL,
    "actor_id" TEXT NOT NULL,
    "operation" TEXT NOT NULL,
    "idempotency_key" TEXT NOT NULL,
    "receipt" JSONB NOT NULL,

    CONSTRAINT "transport_warehouse_receipts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "transport_warehouse_receivings" (
    "id" TEXT NOT NULL,
    "handover_id" TEXT NOT NULL,
    "warehouse_id" TEXT NOT NULL,
    "inspection_id" TEXT NOT NULL,
    "storage_location_id" TEXT NOT NULL,
    "received_quantity" DECIMAL(12,3) NOT NULL,
    "accepted_quantity" DECIMAL(12,3) NOT NULL,
    "rejected_quantity" DECIMAL(12,3) NOT NULL,
    "condition" TEXT NOT NULL,
    "record" JSONB NOT NULL,

    CONSTRAINT "transport_warehouse_receivings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "transport_warehouse_outbox" (
    "id" TEXT NOT NULL,
    "handover_id" TEXT NOT NULL,
    "sequence" INTEGER NOT NULL,
    "template" TEXT NOT NULL,
    "policy_version" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "transport_warehouse_outbox_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "transport_warehouse_handovers_reference_key" ON "transport_warehouse_handovers"("reference");

-- CreateIndex
CREATE UNIQUE INDEX "transport_warehouse_handovers_trip_id_key" ON "transport_warehouse_handovers"("trip_id");

-- CreateIndex
CREATE INDEX "transport_warehouse_handovers_provider_id_updated_at_idx" ON "transport_warehouse_handovers"("provider_id", "updated_at");

-- CreateIndex
CREATE UNIQUE INDEX "transport_warehouse_events_handover_id_sequence_key" ON "transport_warehouse_events"("handover_id", "sequence");

-- CreateIndex
CREATE UNIQUE INDEX "transport_warehouse_receipts_actor_id_operation_idempotency_key" ON "transport_warehouse_receipts"("actor_id", "operation", "idempotency_key");

-- CreateIndex
CREATE UNIQUE INDEX "transport_warehouse_receivings_inspection_id_key" ON "transport_warehouse_receivings"("inspection_id");

-- CreateIndex
CREATE UNIQUE INDEX "transport_warehouse_receivings_handover_id_warehouse_id_key" ON "transport_warehouse_receivings"("handover_id", "warehouse_id");

-- CreateIndex
CREATE UNIQUE INDEX "transport_warehouse_outbox_handover_id_sequence_template_key" ON "transport_warehouse_outbox"("handover_id", "sequence", "template");

-- AddForeignKey
ALTER TABLE "transport_warehouse_handovers" ADD CONSTRAINT "transport_warehouse_handovers_booking_id_fkey" FOREIGN KEY ("booking_id") REFERENCES "transport_booking_records"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "transport_warehouse_handovers" ADD CONSTRAINT "transport_warehouse_handovers_trip_id_fkey" FOREIGN KEY ("trip_id") REFERENCES "transport_trips"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "transport_warehouse_events" ADD CONSTRAINT "transport_warehouse_events_handover_id_fkey" FOREIGN KEY ("handover_id") REFERENCES "transport_warehouse_handovers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "transport_warehouse_receipts" ADD CONSTRAINT "transport_warehouse_receipts_handover_id_fkey" FOREIGN KEY ("handover_id") REFERENCES "transport_warehouse_handovers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "transport_warehouse_receivings" ADD CONSTRAINT "transport_warehouse_receivings_handover_id_fkey" FOREIGN KEY ("handover_id") REFERENCES "transport_warehouse_handovers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "transport_warehouse_outbox" ADD CONSTRAINT "transport_warehouse_outbox_handover_id_fkey" FOREIGN KEY ("handover_id") REFERENCES "transport_warehouse_handovers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
