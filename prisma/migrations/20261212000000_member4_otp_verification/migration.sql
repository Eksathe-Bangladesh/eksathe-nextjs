CREATE TABLE "transport_otp_verifications" (
 "id" TEXT NOT NULL PRIMARY KEY, "evidence_id" TEXT NOT NULL UNIQUE,
 "booking_id" TEXT NOT NULL, "trip_id" TEXT NOT NULL, "receiver_id" TEXT NOT NULL,
 "expires_at" TIMESTAMP(3) NOT NULL, "revoked_at" TIMESTAMP(3), "consumed_at" TIMESTAMP(3),
 "consumption_key" TEXT, "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
 CONSTRAINT "transport_otp_verifications_evidence_id_fkey" FOREIGN KEY ("evidence_id") REFERENCES "transport_evidence"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
 CONSTRAINT "otp_consumption_pair" CHECK (("consumed_at" IS NULL) = ("consumption_key" IS NULL))
);
CREATE INDEX "transport_otp_verifications_booking_id_trip_id_receiver_id_idx" ON "transport_otp_verifications"("booking_id", "trip_id", "receiver_id");
