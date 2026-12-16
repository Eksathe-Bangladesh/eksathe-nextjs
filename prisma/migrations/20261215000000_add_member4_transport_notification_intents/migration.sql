-- CreateTable
CREATE TABLE "transport_notification_intents" (
    "id" TEXT NOT NULL,
    "resource_kind" TEXT NOT NULL,
    "resource_id" TEXT NOT NULL,
    "booking_id" TEXT,
    "recipient_user_id" TEXT NOT NULL,
    "template" TEXT NOT NULL,
    "sequence" INTEGER NOT NULL,
    "policy_version" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "notification_id" TEXT,
    "last_error_code" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "transport_notification_intents_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "transport_notification_intents_recipient_user_id_resource_kind_resource_id_template_sequence_key"
ON "transport_notification_intents"("recipient_user_id", "resource_kind", "resource_id", "template", "sequence");
CREATE INDEX "transport_notification_intents_status_created_at_idx" ON "transport_notification_intents"("status", "created_at");
CREATE INDEX "transport_notification_intents_booking_id_created_at_idx" ON "transport_notification_intents"("booking_id", "created_at");

-- AddForeignKey
ALTER TABLE "transport_notification_intents"
ADD CONSTRAINT "transport_notification_intents_recipient_user_id_fkey"
FOREIGN KEY ("recipient_user_id") REFERENCES "user"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
