import { z } from "zod";

// Exported projections only. This module never imports Prisma, storage, or authentication.
// Snapshot claims cannot establish current database state or trusted storage verification.
const optionalText = z.string().nullable().optional();
const evidenceSnapshotSchema = z.object({
  id: z.string().min(1),
  bookingId: optionalText,
  tripId: optionalText,
  providerId: optionalText,
  customerId: optionalText,
  submitterId: optionalText,
  driverRecordId: optionalText,
  ownershipReference: optionalText,
  kind: z.enum(["PICKUP", "SIGNATURE", "PHOTO", "OTP", "CONFIRMATION"]),
  status: z.enum(["PENDING", "VERIFIED", "CONSUMED", "REVOKED", "EXPIRED"]),
  storageKey: optionalText,
  storageContentType: optionalText,
  storageSizeBytes: z.number().nullable().optional(),
  storageETag: optionalText,
  storageVersionId: optionalText,
});
const snapshotSchema = z.object({
  formatVersion: z.literal(1),
  coverage: z.enum(["complete", "partial"]),
  evidence: z.array(evidenceSnapshotSchema).max(100_000),
  bookings: z
    .array(z.object({ id: z.string().min(1), providerId: z.string(), customerId: z.string() }))
    .max(100_000),
  trips: z
    .array(z.object({ id: z.string().min(1), bookingId: z.string(), driverId: z.string() }))
    .max(100_000),
});

export type TransportEvidenceSnapshot = z.input<typeof snapshotSchema>;
type EvidenceRow = z.infer<typeof evidenceSnapshotSchema>;
type Issue =
  | "LEGACY_OWNERSHIP_GAP"
  | "MISSING_OR_INVALID_STORAGE_METADATA"
  | "INVALID_STORAGE_REFERENCE"
  | "INVALID_LINKAGE"
  | "UNRESOLVED_LINKAGE"
  | "REVOKED_REFERENCE"
  | "DUPLICATE_STORAGE_KEY";

const extensions: Readonly<Record<string, string>> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "application/pdf": "pdf",
};
const hasText = (value: string | null | undefined) => Boolean(value?.trim());
const isStored = (row: EvidenceRow) => ["PICKUP", "SIGNATURE", "PHOTO"].includes(row.kind);

function validStorageMetadata(row: EvidenceRow) {
  return Boolean(
    row.storageContentType &&
    Object.hasOwn(extensions, row.storageContentType) &&
    !(row.kind === "PHOTO" && row.storageContentType === "application/pdf") &&
    Number.isSafeInteger(row.storageSizeBytes) &&
    row.storageSizeBytes !== null &&
    row.storageSizeBytes !== undefined &&
    row.storageSizeBytes > 0 &&
    row.storageSizeBytes <= (row.kind === "PHOTO" ? 5_000_000 : 10_000_000) &&
    hasText(row.storageETag),
  );
}

function validStorageReference(row: EvidenceRow) {
  if (!row.storageKey || !row.storageContentType) return false;
  const parts = row.storageKey.split("/");
  const expected = [
    "transport-evidence",
    row.bookingId,
    row.tripId,
    row.submitterId,
    row.kind.toLowerCase(),
  ];
  return (
    parts.length === 6 &&
    expected.every((part, index) => hasText(part) && parts[index] === part) &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.[a-z]+$/.test(parts[5]) &&
    Object.hasOwn(extensions, row.storageContentType) &&
    parts[5].endsWith(`.${extensions[row.storageContentType]}`)
  );
}

/** Analyze an explicitly supplied export without reading or changing external state. */
export function reconcileTransportEvidenceSnapshot(raw: unknown) {
  const parsed = snapshotSchema.safeParse(raw);
  if (!parsed.success) {
    return {
      ok: false as const,
      code: "INVALID_SNAPSHOT" as const,
      invalidPaths: parsed.error.issues.map((issue) => issue.path.join(".")),
    };
  }
  const snapshot = parsed.data;
  for (const collection of ["evidence", "bookings", "trips"] as const) {
    const ids = snapshot[collection].map((row) => row.id);
    if (new Set(ids).size !== ids.length)
      return {
        ok: false as const,
        code: "AMBIGUOUS_SNAPSHOT_IDS" as const,
        invalidPaths: [collection],
      };
  }
  const bookings = new Map(snapshot.bookings.map((row) => [row.id, row]));
  const trips = new Map(snapshot.trips.map((row) => [row.id, row]));
  const storageKeys = new Map<string, string[]>();
  for (const row of snapshot.evidence) {
    // PostgreSQL's unique index includes empty strings and all kinds/statuses, but permits NULL.
    if (row.storageKey !== null && row.storageKey !== undefined) {
      const ids = storageKeys.get(row.storageKey) ?? [];
      ids.push(row.id);
      storageKeys.set(row.storageKey, ids);
    }
  }
  const duplicateStorageKeyGroups = [...storageKeys.values()]
    .filter((ids) => ids.length > 1)
    .map((evidenceIds) => ({ evidenceIds }));
  const duplicateIds = new Set(duplicateStorageKeyGroups.flatMap((group) => group.evidenceIds));
  const findings: { evidenceId: string; issues: Issue[] }[] = [];
  for (const row of snapshot.evidence) {
    const issues: Issue[] = [];
    if (
      ![
        row.bookingId,
        row.tripId,
        row.providerId,
        row.customerId,
        row.submitterId,
        row.ownershipReference,
      ].every(hasText) ||
      (row.kind === "PICKUP" && !hasText(row.driverRecordId))
    )
      issues.push("LEGACY_OWNERSHIP_GAP");
    if (isStored(row)) {
      if (!validStorageMetadata(row)) issues.push("MISSING_OR_INVALID_STORAGE_METADATA");
      if (!validStorageReference(row)) issues.push("INVALID_STORAGE_REFERENCE");
    } else if (
      row.storageKey !== null && row.storageKey !== undefined ||
      hasText(row.storageContentType) ||
      row.storageSizeBytes !== null && row.storageSizeBytes !== undefined ||
      hasText(row.storageETag) ||
      hasText(row.storageVersionId)
    ) {
      issues.push("INVALID_STORAGE_REFERENCE");
    }
    const booking = row.bookingId ? bookings.get(row.bookingId) : undefined;
    const trip = row.tripId ? trips.get(row.tripId) : undefined;
    if (!booking || !trip)
      issues.push(snapshot.coverage === "complete" ? "INVALID_LINKAGE" : "UNRESOLVED_LINKAGE");
    if (
      (booking && (row.providerId !== booking.providerId || row.customerId !== booking.customerId)) ||
      (trip && trip.bookingId !== row.bookingId) ||
      (row.kind === "PICKUP" && trip && row.driverRecordId !== trip.driverId) ||
      (row.kind !== "PICKUP" && (row.submitterId !== row.customerId || row.driverRecordId !== null))
    ) {
      if (!issues.includes("INVALID_LINKAGE")) issues.push("INVALID_LINKAGE");
    }
    if (row.status === "REVOKED") issues.push("REVOKED_REFERENCE");
    if (duplicateIds.has(row.id)) issues.push("DUPLICATE_STORAGE_KEY");
    if (issues.length) findings.push({ evidenceId: row.id, issues });
  }
  const count = (issue: Issue) => findings.filter((finding) => finding.issues.includes(issue)).length;
  return {
    ok: true as const,
    scope: "supplied-snapshot-only" as const,
    declaredCoverage: snapshot.coverage,
    databaseInspected: false,
    storageObjectsVerified: false,
    authorizationVerified: false,
    migrationAuthorized: false,
    counts: {
      evidenceRows: snapshot.evidence.length,
      storedEvidenceRows: snapshot.evidence.filter(isStored).length,
      duplicateStorageKeyGroups: duplicateStorageKeyGroups.length,
      duplicateStorageKeyRows: duplicateIds.size,
      legacyOwnershipGapRows: count("LEGACY_OWNERSHIP_GAP"),
      missingOrInvalidStorageMetadataRows: count("MISSING_OR_INVALID_STORAGE_METADATA"),
      invalidStorageReferenceRows: count("INVALID_STORAGE_REFERENCE"),
      revokedRows: count("REVOKED_REFERENCE"),
      invalidLinkageRows: count("INVALID_LINKAGE"),
      unresolvedLinkageRows: count("UNRESOLVED_LINKAGE"),
    },
    duplicateStorageKeyGroups,
    findings,
  };
}
