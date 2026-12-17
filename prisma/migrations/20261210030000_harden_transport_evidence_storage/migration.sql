-- Existing evidence is intentionally not backfilled with fabricated verification metadata.
ALTER TABLE "transport_evidence"
  ADD COLUMN "storage_content_type" TEXT,
  ADD COLUMN "storage_size_bytes" INTEGER,
  ADD COLUMN "storage_etag" TEXT,
  ADD COLUMN "storage_version_id" TEXT;

-- A storage object remains claimed after consumption or revocation. Existing duplicate
-- keys must be reviewed before deployment; this migration must fail rather than delete them.
CREATE UNIQUE INDEX "transport_evidence_storage_key_key"
  ON "transport_evidence"("storage_key");
