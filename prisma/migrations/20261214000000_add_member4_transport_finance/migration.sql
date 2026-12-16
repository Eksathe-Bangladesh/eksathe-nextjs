-- CreateTable
CREATE TABLE "transport_payment_records" (
    "id" TEXT NOT NULL,
    "booking_id" TEXT NOT NULL,
    "quote_id" TEXT NOT NULL,
    "customer_id" TEXT NOT NULL,
    "provider_id" TEXT NOT NULL,
    "payment_reference" TEXT NOT NULL,
    "method_code" TEXT NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'BDT',
    "amount" DECIMAL(12,2) NOT NULL,
    "status" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "transaction_id" TEXT,
    "verified_at" TIMESTAMP(3),
    "accepted_snapshot" JSONB NOT NULL,
    "record" JSONB NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "transport_payment_records_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "transport_payment_transactions" (
    "id" TEXT NOT NULL,
    "payment_id" TEXT NOT NULL,
    "adapter" TEXT NOT NULL,
    "reference" TEXT NOT NULL,
    "checkout_url" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "transport_payment_transactions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "transport_financial_verifications" (
    "id" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "resource_id" TEXT NOT NULL,
    "adapter" TEXT NOT NULL,
    "reference" TEXT NOT NULL,
    "verification_reference" TEXT NOT NULL,
    "amount" DECIMAL(12,2) NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'BDT',
    "status" TEXT NOT NULL,
    "verified_at" TIMESTAMP(3) NOT NULL,
    "evidence" JSONB NOT NULL,

    CONSTRAINT "transport_financial_verifications_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "transport_finance_audits" (
    "id" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "resource_id" TEXT NOT NULL,
    "sequence" INTEGER NOT NULL,
    "actor_id" TEXT NOT NULL,
    "event" JSONB NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "transport_finance_audits_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "transport_financial_receipts" (
    "id" TEXT NOT NULL,
    "scope" TEXT NOT NULL,
    "canonical" TEXT NOT NULL,
    "result" JSONB NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "transport_financial_receipts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "transport_cod_collection_records" (
    "id" TEXT NOT NULL,
    "booking_id" TEXT NOT NULL,
    "quote_id" TEXT NOT NULL,
    "trip_id" TEXT NOT NULL,
    "customer_id" TEXT NOT NULL,
    "provider_id" TEXT NOT NULL,
    "collector_id" TEXT NOT NULL,
    "collection_reference" TEXT NOT NULL,
    "expected_amount" DECIMAL(12,2) NOT NULL,
    "collected_amount" DECIMAL(12,2) NOT NULL,
    "commission_amount" DECIMAL(12,2) NOT NULL,
    "provider_payable" DECIMAL(12,2) NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'BDT',
    "status" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "accepted_snapshot" JSONB NOT NULL,
    "record" JSONB NOT NULL,
    "collected_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "transport_cod_collection_records_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "transport_provider_settlements" (
    "id" TEXT NOT NULL,
    "provider_id" TEXT NOT NULL,
    "reference" TEXT NOT NULL,
    "period_start" TIMESTAMP(3) NOT NULL,
    "period_end" TIMESTAMP(3) NOT NULL,
    "amount" DECIMAL(12,2) NOT NULL,
    "amount_settled" DECIMAL(12,2) NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'BDT',
    "status" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "record" JSONB NOT NULL,

    CONSTRAINT "transport_provider_settlements_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "transport_settlement_allocations" (
    "id" TEXT NOT NULL,
    "settlement_id" TEXT NOT NULL,
    "collection_id" TEXT NOT NULL,

    CONSTRAINT "transport_settlement_allocations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "transport_finance_ledger" (
    "id" TEXT NOT NULL,
    "booking_id" TEXT NOT NULL,
    "provider_id" TEXT NOT NULL,
    "source_key" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "amount" DECIMAL(12,2) NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'BDT',
    "reference" TEXT NOT NULL,
    "policy_revision" TEXT NOT NULL,
    "policy_snapshot" JSONB,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "transport_finance_ledger_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "transport_finance_reconciliations" (
    "id" TEXT NOT NULL,
    "booking_id" TEXT NOT NULL,
    "actor_id" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "snapshot" JSONB NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "transport_finance_reconciliations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "transport_finance_discrepancies" (
    "id" TEXT NOT NULL,
    "booking_id" TEXT NOT NULL,
    "reconciliation_id" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "reason" TEXT NOT NULL,
    "resolved_at" TIMESTAMP(3),

    CONSTRAINT "transport_finance_discrepancies_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "transport_refund_records" (
    "id" TEXT NOT NULL,
    "payment_id" TEXT NOT NULL,
    "reference" TEXT NOT NULL,
    "amount" DECIMAL(12,2) NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'BDT',
    "status" TEXT NOT NULL,
    "policy_revision" TEXT NOT NULL,
    "verified_at" TIMESTAMP(3) NOT NULL,
    "reason" TEXT NOT NULL,

    CONSTRAINT "transport_refund_records_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "transport_payment_records_booking_id_key" ON "transport_payment_records"("booking_id");
CREATE UNIQUE INDEX "transport_payment_records_quote_id_key" ON "transport_payment_records"("quote_id");
CREATE UNIQUE INDEX "transport_payment_records_payment_reference_key" ON "transport_payment_records"("payment_reference");
CREATE UNIQUE INDEX "transport_payment_records_transaction_id_key" ON "transport_payment_records"("transaction_id");
CREATE INDEX "transport_payment_records_provider_id_status_idx" ON "transport_payment_records"("provider_id", "status");
CREATE INDEX "transport_payment_records_customer_id_created_at_idx" ON "transport_payment_records"("customer_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "transport_payment_transactions_payment_id_key" ON "transport_payment_transactions"("payment_id");
CREATE UNIQUE INDEX "transport_payment_transactions_adapter_reference_key" ON "transport_payment_transactions"("adapter", "reference");

-- CreateIndex
CREATE INDEX "transport_financial_verifications_adapter_reference_kind_idx" ON "transport_financial_verifications"("adapter", "reference", "kind");
CREATE UNIQUE INDEX "transport_financial_verifications_adapter_verification_reference_key" ON "transport_financial_verifications"("adapter", "verification_reference");
CREATE INDEX "transport_financial_verifications_resource_id_kind_idx" ON "transport_financial_verifications"("resource_id", "kind");

-- CreateIndex
CREATE UNIQUE INDEX "transport_finance_audits_kind_resource_id_sequence_key" ON "transport_finance_audits"("kind", "resource_id", "sequence");

-- CreateIndex
CREATE UNIQUE INDEX "transport_financial_receipts_scope_key" ON "transport_financial_receipts"("scope");

-- CreateIndex
CREATE UNIQUE INDEX "transport_cod_collection_records_booking_id_key" ON "transport_cod_collection_records"("booking_id");
CREATE UNIQUE INDEX "transport_cod_collection_records_quote_id_key" ON "transport_cod_collection_records"("quote_id");
CREATE UNIQUE INDEX "transport_cod_collection_records_collection_reference_key" ON "transport_cod_collection_records"("collection_reference");
CREATE INDEX "transport_cod_collection_records_provider_id_collected_at_idx" ON "transport_cod_collection_records"("provider_id", "collected_at");

-- CreateIndex
CREATE UNIQUE INDEX "transport_provider_settlements_reference_key" ON "transport_provider_settlements"("reference");
CREATE INDEX "transport_provider_settlements_provider_id_status_idx" ON "transport_provider_settlements"("provider_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX "transport_settlement_allocations_collection_id_key" ON "transport_settlement_allocations"("collection_id");

-- CreateIndex
CREATE UNIQUE INDEX "transport_finance_ledger_source_key_key" ON "transport_finance_ledger"("source_key");
CREATE INDEX "transport_finance_ledger_booking_id_kind_idx" ON "transport_finance_ledger"("booking_id", "kind");
CREATE INDEX "transport_finance_ledger_provider_id_kind_idx" ON "transport_finance_ledger"("provider_id", "kind");

-- CreateIndex
CREATE INDEX "transport_finance_reconciliations_booking_id_created_at_idx" ON "transport_finance_reconciliations"("booking_id", "created_at");

-- CreateIndex
CREATE INDEX "transport_finance_discrepancies_booking_id_status_idx" ON "transport_finance_discrepancies"("booking_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX "transport_refund_records_payment_id_key" ON "transport_refund_records"("payment_id");
CREATE UNIQUE INDEX "transport_refund_records_reference_key" ON "transport_refund_records"("reference");

-- AddForeignKey
ALTER TABLE "transport_payment_records"
    ADD CONSTRAINT "transport_payment_records_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "user"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    ADD CONSTRAINT "transport_payment_records_provider_id_fkey" FOREIGN KEY ("provider_id") REFERENCES "provider_profiles"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    ADD CONSTRAINT "transport_payment_records_booking_id_fkey" FOREIGN KEY ("booking_id") REFERENCES "transport_booking_records"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    ADD CONSTRAINT "transport_payment_records_quote_id_fkey" FOREIGN KEY ("quote_id") REFERENCES "transport_quote_records"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "transport_payment_transactions"
    ADD CONSTRAINT "transport_payment_transactions_payment_id_fkey" FOREIGN KEY ("payment_id") REFERENCES "transport_payment_records"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "transport_cod_collection_records"
    ADD CONSTRAINT "transport_cod_collection_records_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "user"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    ADD CONSTRAINT "transport_cod_collection_records_collector_id_fkey" FOREIGN KEY ("collector_id") REFERENCES "user"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    ADD CONSTRAINT "transport_cod_collection_records_provider_id_fkey" FOREIGN KEY ("provider_id") REFERENCES "provider_profiles"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    ADD CONSTRAINT "transport_cod_collection_records_booking_id_fkey" FOREIGN KEY ("booking_id") REFERENCES "transport_booking_records"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    ADD CONSTRAINT "transport_cod_collection_records_quote_id_fkey" FOREIGN KEY ("quote_id") REFERENCES "transport_quote_records"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    ADD CONSTRAINT "transport_cod_collection_records_trip_id_fkey" FOREIGN KEY ("trip_id") REFERENCES "transport_trips"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "transport_provider_settlements"
    ADD CONSTRAINT "transport_provider_settlements_provider_id_fkey" FOREIGN KEY ("provider_id") REFERENCES "provider_profiles"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "transport_settlement_allocations"
    ADD CONSTRAINT "transport_settlement_allocations_settlement_id_fkey" FOREIGN KEY ("settlement_id") REFERENCES "transport_provider_settlements"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    ADD CONSTRAINT "transport_settlement_allocations_collection_id_fkey" FOREIGN KEY ("collection_id") REFERENCES "transport_cod_collection_records"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "transport_finance_ledger"
    ADD CONSTRAINT "transport_finance_ledger_booking_id_fkey" FOREIGN KEY ("booking_id") REFERENCES "transport_booking_records"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    ADD CONSTRAINT "transport_finance_ledger_provider_id_fkey" FOREIGN KEY ("provider_id") REFERENCES "provider_profiles"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "transport_refund_records"
    ADD CONSTRAINT "transport_refund_records_payment_id_fkey" FOREIGN KEY ("payment_id") REFERENCES "transport_payment_records"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
