import { beforeEach, describe, expect, it, vi, mock, setSystemTime } from "bun:test";
import { createHmac } from "node:crypto";

import type { TransportEvidence } from "@/generated/prisma/client";

void mock.module("server-only", () => ({}));

const mockPrisma = {
  platformSetting: { findUnique: vi.fn() },
  user: { findUnique: vi.fn() },
  transportBookingRecord: { findUnique: vi.fn(), update: vi.fn() },
  transportTrip: { findUnique: vi.fn(), update: vi.fn() },
  transportDriverAssociation: { findFirst: vi.fn() },
  transportEvidence: { findUnique: vi.fn() },
  transportNotificationIntent: {
    findFirst: vi.fn(),
    findUnique: vi.fn(),
    findMany: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
    updateMany: vi.fn(),
  },
  notification: { create: vi.fn() },
  $transaction: vi.fn(),
};
const mockAuth = { api: { getSession: vi.fn() } };
const verifyStorage = vi.fn();

void vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));
void vi.mock("@/lib/auth", () => ({ auth: mockAuth }));
void vi.mock("next/headers", () => ({ headers: vi.fn(async () => new Headers()) }));
void vi.mock("@/lib/storage/s3", () => ({ validateStoredObject: verifyStorage }));

const {
  submitTransportEvidence,
  verifyTransportOtp,
  recordTransportTracking,
  confirmTransportDelivery,
  confirmTransportPickup,
} = await import("./transport-evidence-server");
const { POST: postPickupConfirmation } =
  await import("@/app/api/transport/bookings/[bookingId]/pickup/confirm/route");

beforeEach(() => {
  vi.resetAllMocks();
  mockAuth.api.getSession.mockResolvedValue(null);
  mockPrisma.platformSetting.findUnique.mockResolvedValue(null);
  mockPrisma.transportNotificationIntent.findFirst.mockResolvedValue(null);
  mockPrisma.transportNotificationIntent.findUnique.mockResolvedValue({
    id: "intent_1",
    status: "PENDING",
    attempts: 0,
    recipientUserId: "customer_1",
    template: "pickup.confirmed",
  });
  mockPrisma.transportNotificationIntent.findMany.mockResolvedValue([]);
  mockPrisma.transportNotificationIntent.create.mockResolvedValue({ id: "intent_1" });
  mockPrisma.transportNotificationIntent.update.mockResolvedValue({});
  mockPrisma.transportNotificationIntent.updateMany.mockResolvedValue({ count: 1 });
  mockPrisma.notification.create.mockResolvedValue({ id: "notification_1" });
});

describe("transport evidence and delivery tracking", () => {
  it("fails closed without approved evidence policy", async () => {
    const result = await submitTransportEvidence({
      bookingId: "booking_1",
      tripId: "trip_1",
      kind: "PICKUP",
      ownershipReference: "pickup-trip_1",
      idempotencyKey: "synthetic-evidence-key-001",
      eventAt: "2026-12-10T12:00:00.000Z",
    });
    expect(result).toMatchObject({ ok: false, code: "EVIDENCE_POLICY_UNAVAILABLE" });
  });

  it("fails closed for invalid OTP policy configuration", async () => {
    mockPrisma.platformSetting.findUnique.mockResolvedValue({
      value: {
        approval: "draft",
        version: "invalid",
        revision: "invalid",
        allowedKinds: ["OTP"],
        otp: null,
      },
    });
    mockAuth.api.getSession.mockResolvedValue({ user: { id: "customer_1" } });
    const result = await verifyTransportOtp({
      bookingId: "booking_1",
      tripId: "trip_1",
      evidenceId: "evidence_1",
      code: "123456",
      idempotencyKey: "synthetic-evidence-key-002",
    });
    expect(result).toMatchObject({ ok: false, code: "EVIDENCE_POLICY_UNAVAILABLE" });
  });

  it("fails closed for missing tracking policy", async () => {
    const result = await recordTransportTracking({
      bookingId: "booking_1",
      tripId: "trip_1",
      status: "in-transit",
      eventAt: "2026-12-10T12:00:00.000Z",
      expectedVersion: 1,
      idempotencyKey: "synthetic-tracking-key-001",
      visibility: "customer",
    });
    expect(result).toMatchObject({ ok: false, code: "TRACKING_POLICY_UNAVAILABLE" });
  });

  it("rejects malformed evidence input", async () => {
    const result = await submitTransportEvidence({
      bookingId: "",
      tripId: "",
      kind: "PHOTO",
      ownershipReference: "",
      idempotencyKey: "short",
      eventAt: "not-a-date",
    });
    expect(result).toMatchObject({ ok: false, code: "INVALID_INPUT" });
  });
});

const proofKinds = ["PICKUP", "SIGNATURE", "PHOTO"] as const;
type ProofKind = (typeof proofKinds)[number];
const proofUuid = "12345678-1234-4234-8234-123456789abc";
const fixtureTime = new Date("2026-12-10T12:00:00.000Z");
const evidencePolicy = {
  approval: "approved",
  version: "evidence-v1",
  revision: "evidence-r1",
  allowedKinds: ["PICKUP", "SIGNATURE", "PHOTO", "OTP", "CONFIRMATION"],
  otp: null,
};
const trackingPolicy = {
  approval: "approved",
  version: "tracking-v1",
  initialStatus: "ready",
  transitions: { ready: ["arrived"], arrived: ["delivery-completed"], "delivery-completed": [] },
};
type EvidencePolicyFixture = Omit<typeof evidencePolicy, "otp"> & {
  otp: { verifier: string; codeLength: number; ttlSeconds: number; maxRetries: number } | null;
};

function storageKey(kind: ProofKind, actor = kind === "PICKUP" ? "driver_user" : "customer_1") {
  return `transport-evidence/booking_1/trip_1/${actor}/${kind.toLowerCase()}/${proofUuid}.png`;
}

function submission(kind: ProofKind = "PICKUP") {
  return {
    bookingId: "booking_1",
    tripId: "trip_1",
    kind,
    storageKey: storageKey(kind),
    contentType: "image/png",
    sizeBytes: 100,
    ownershipReference: "proof-reference-1",
    idempotencyKey: "evidence-submission-001",
    eventAt: fixtureTime.toISOString(),
  };
}

function confirmation() {
  return {
    bookingId: "booking_1",
    tripId: "trip_1",
    evidenceId: "evidence_1",
    expectedVersion: 1,
    idempotencyKey: "delivery-confirmation-001",
    eventAt: fixtureTime.toISOString(),
  };
}

function evidenceRow(kind: ProofKind = "PHOTO"): TransportEvidence {
  return {
    id: "evidence_1",
    bookingId: "booking_1",
    tripId: "trip_1",
    providerId: "provider_1",
    driverRecordId: kind === "PICKUP" ? "driver_record_1" : null,
    customerId: "customer_1",
    submitterId: kind === "PICKUP" ? "driver_user" : "customer_1",
    kind,
    status: "VERIFIED",
    ownershipReference: "proof-reference-1",
    storageKey: storageKey(kind),
    storageContentType: "image/png",
    storageSizeBytes: 100,
    storageETag: '"object-etag-1"',
    storageVersionId: "object-version-1",
    otpHash: null,
    expiresAt: null,
    retryCount: 0,
    maxRetries: 0,
    verifiedAt: fixtureTime,
    consumedAt: null,
    consumedPurpose: null,
    version: 1,
    createdAt: fixtureTime,
    updatedAt: fixtureTime,
  };
}

type Receipt = {
  evidenceId?: string;
  tripId?: string;
  actorKind: string;
  actorId: string;
  operation: string;
  idempotencyKey: string;
  canonicalRequest: string;
  result: unknown;
};
type EventRow = { id: string; tripId: string; sequence: number };
type HarnessState = {
  actorId: string;
  actorStatus: string;
  driverActive: boolean;
  booking: {
    id: string;
    providerId: string;
    customerId: string;
    provider: { id: string; status: string; userId: string; user: { status: string } };
  };
  trip: {
    id: string;
    bookingId: string;
    status: string;
    version: number;
    driverId: string;
    vehicleId: string;
    reservationId: string;
  };
  evidence: TransportEvidence[];
  otpReceipts: Array<{
    id: string;
    evidenceId: string;
    bookingId: string;
    tripId: string;
    receiverId: string;
    expiresAt: Date;
    consumedAt: Date | null;
    revokedAt: Date | null;
    consumptionKey: string | null;
  }>;
  evidenceReceipts: Receipt[];
  trackingReceipts: Receipt[];
  notificationIntents: Array<Record<string, unknown>>;
  notifications: Array<Record<string, unknown>>;
  audits: unknown[];
  events: EventRow[];
};

function matches(row: object, where: object) {
  const record = row as Record<string, unknown>;
  return Object.entries(where).every(([key, value]) => {
    const actual = record[key];
    if (actual instanceof Date && value instanceof Date)
      return actual.getTime() === value.getTime();
    if (value && typeof value === "object" && "gt" in value && actual instanceof Date)
      return actual > (value as { gt: Date }).gt;
    return actual === value;
  });
}

// Unit-only transactional double: snapshots roll back on thrown errors and
// queued transactions model serial execution. This does not replace PostgreSQL
// isolation/constraint integration testing.
function harness(kind: ProofKind = "PICKUP", seedEvidence = false) {
  let state: HarnessState = {
    actorId: kind === "PICKUP" ? "driver_user" : "customer_1",
    actorStatus: "active",
    driverActive: true,
    booking: {
      id: "booking_1",
      customerId: "customer_1",
      providerId: "provider_1",
      provider: {
        id: "provider_1",
        status: "APPROVED",
        userId: "provider_user",
        user: { status: "active" },
      },
    },
    trip: {
      id: "trip_1",
      bookingId: "booking_1",
      status: "arrived",
      version: 1,
      driverId: "driver_record_1",
      vehicleId: "vehicle_1",
      reservationId: "reservation_1",
    },
    evidence: seedEvidence ? [evidenceRow(kind)] : [],
    otpReceipts: [],
    evidenceReceipts: [],
    trackingReceipts: [],
    notificationIntents: [],
    notifications: [],
    audits: [],
    events: [],
  };
  const faults = {
    evidenceCas: false,
    tripCas: false,
    audit: false,
    event: false,
    receipt: false,
    onBegin: null as ((draft: HarnessState) => void) | null,
  };
  const writes = { consumption: 0, trip: 0, audit: 0, event: 0, receipt: 0 };
  const settings = {
    evidence: structuredClone(evidencePolicy) as EvidencePolicyFixture,
    tracking: structuredClone(trackingPolicy),
  };
  const lookupSetting = async ({ where }: { where: { key: string } }) => ({
    value:
      where.key === "transport.delivery.evidence.policy" ? settings.evidence : settings.tracking,
  });
  function bookingFor(
    current: HarnessState,
    query: {
      where: { id: string };
      include: { trips: { where: { id: string } } };
    },
  ) {
    if (query.where.id !== current.booking.id) return null;
    return structuredClone({
      ...current.booking,
      trips:
        query.include.trips.where.id === current.trip.id &&
        current.trip.bookingId === current.booking.id
          ? [current.trip]
          : [],
    });
  }
  function userFor(current: HarnessState, { where }: { where: { id: string } }) {
    return where.id === current.actorId
      ? { id: current.actorId, status: current.actorStatus, role: "user" }
      : null;
  }
  function associationFor(
    current: HarnessState,
    {
      where,
    }: {
      where: { userId: string; providerId: string; driverRecordId: string; status: string };
    },
  ) {
    return current.driverActive &&
      where.userId === "driver_user" &&
      where.providerId === current.booking.providerId &&
      where.driverRecordId === current.trip.driverId &&
      current.trip.driverId === "driver_record_1" &&
      where.status === "ACTIVE"
      ? { id: "association_1" }
      : null;
  }
  function receiptModel(rows: Receipt[]) {
    return {
      findUnique: async ({
        where,
      }: {
        where: { actorKind_actorId_operation_idempotencyKey: object };
      }) =>
        structuredClone(
          rows.find((row) => matches(row, where.actorKind_actorId_operation_idempotencyKey)) ??
            null,
        ),
      create: async ({ data }: { data: Receipt }) => {
        writes.receipt++;
        if (faults.receipt) throw new Error("Injected receipt failure");
        rows.push(structuredClone(data));
        return data;
      },
    };
  }
  function client(draft: HarnessState) {
    return {
      platformSetting: { findUnique: lookupSetting },
      user: { findUnique: async (query: Parameters<typeof userFor>[1]) => userFor(draft, query) },
      transportBookingRecord: {
        findUnique: async (query: Parameters<typeof bookingFor>[1]) => bookingFor(draft, query),
      },
      transportDriverAssociation: {
        findFirst: async (query: Parameters<typeof associationFor>[1]) =>
          associationFor(draft, query),
      },
      transportEvidence: {
        findUnique: async ({ where }: { where: { id: string } }) =>
          structuredClone(draft.evidence.find((row) => row.id === where.id) ?? null),
        findFirst: async ({ where }: { where: { OR: object[] } }) =>
          structuredClone(
            draft.evidence.find((row) => where.OR.some((filter) => matches(row, filter))) ?? null,
          ),
        create: async ({ data }: { data: TransportEvidence }) => {
          if (draft.evidence.some((row) => row.storageKey && row.storageKey === data.storageKey))
            throw new Error("Unique storage key violation");
          const row = {
            ...data,
            consumedAt: data.consumedAt ?? null,
            consumedPurpose: data.consumedPurpose ?? null,
          };
          draft.evidence.push(structuredClone(row));
          return row;
        },
        updateMany: async ({
          where,
          data,
        }: {
          where: object;
          data: Partial<TransportEvidence>;
        }) => {
          writes.consumption++;
          const row = draft.evidence.find((candidate) => matches(candidate, where));
          if (!row || faults.evidenceCas) return { count: 0 };
          Object.assign(row, structuredClone(data));
          return { count: 1 };
        },
      },
      transportOtpVerification: {
        create: async ({
          data,
        }: {
          data: Omit<
            HarnessState["otpReceipts"][number],
            "consumedAt" | "revokedAt" | "consumptionKey"
          >;
        }) => {
          if (draft.otpReceipts.some((r) => r.evidenceId === data.evidenceId))
            throw new Error("Duplicate OTP receipt");
          const row = { ...data, consumedAt: null, revokedAt: null, consumptionKey: null };
          draft.otpReceipts.push(row);
          return row;
        },
        findUnique: async ({ where }: { where: { evidenceId: string } }) =>
          structuredClone(draft.otpReceipts.find((r) => r.evidenceId === where.evidenceId) ?? null),
        updateMany: async ({ where, data }: { where: object; data: object }) => {
          const row = draft.otpReceipts.find((r) => matches(r, where));
          if (!row) return { count: 0 };
          Object.assign(row, data);
          return { count: 1 };
        },
      },
      transportEvidenceReceipt: receiptModel(draft.evidenceReceipts),
      transportTrackingReceipt: receiptModel(draft.trackingReceipts),
      transportNotificationIntent: {
        findFirst: async ({ where }: { where: object }) =>
          structuredClone(draft.notificationIntents.find((row) => matches(row, where)) ?? null),
        findUnique: async ({ where }: { where: object }) =>
          structuredClone(draft.notificationIntents.find((row) => matches(row, where)) ?? null),
        findMany: async ({ where = {} }: { where?: object } = {}) =>
          structuredClone(draft.notificationIntents.filter((row) => matches(row, where))),
        create: async ({ data }: { data: Record<string, unknown> }) => {
          const row = { createdAt: new Date(), updatedAt: new Date(), ...structuredClone(data) };
          draft.notificationIntents.push(row);
          return structuredClone(row);
        },
        update: async ({ where, data }: { where: object; data: object }) => {
          const row = draft.notificationIntents.find((candidate) => matches(candidate, where));
          if (!row) throw new Error("Missing intent");
          Object.assign(row, structuredClone(data));
          return structuredClone(row);
        },
        updateMany: async ({ where, data }: { where: object; data: object }) => {
          const rows = draft.notificationIntents.filter((candidate) => matches(candidate, where));
          for (const row of rows) Object.assign(row, structuredClone(data));
          return { count: rows.length };
        },
      },
      notification: {
        create: async ({ data }: { data: Record<string, unknown> }) => {
          const row = {
            id: `notification_${draft.notifications.length + 1}`,
            ...structuredClone(data),
          };
          draft.notifications.push(row);
          return { id: row.id };
        },
      },
      transportEvidenceAudit: {
        create: async ({ data }: { data: unknown }) => {
          writes.audit++;
          if (faults.audit) throw new Error("Injected audit failure");
          draft.audits.push(structuredClone(data));
          return data;
        },
      },
      transportTrip: {
        updateMany: async ({
          where,
          data,
        }: {
          where: object;
          data: Partial<HarnessState["trip"]>;
        }) => {
          writes.trip++;
          if (faults.tripCas || !matches(draft.trip, where)) return { count: 0 };
          Object.assign(draft.trip, structuredClone(data));
          return { count: 1 };
        },
      },
      transportTrackingEvent: {
        count: async ({ where }: { where: { tripId: string } }) =>
          draft.events.filter((row) => row.tripId === where.tripId).length,
        create: async ({ data }: { data: EventRow }) => {
          writes.event++;
          if (faults.event) throw new Error("Injected tracking event failure");
          draft.events.push(structuredClone(data));
          return data;
        },
      },
    };
  }
  mockAuth.api.getSession.mockImplementation(async () => ({ user: { id: state.actorId } }));
  mockPrisma.user.findUnique.mockImplementation(async (query: Parameters<typeof userFor>[1]) =>
    userFor(state, query),
  );
  mockPrisma.platformSetting.findUnique.mockImplementation(lookupSetting);
  mockPrisma.transportBookingRecord.findUnique.mockImplementation(
    async (query: Parameters<typeof bookingFor>[1]) => bookingFor(state, query),
  );
  mockPrisma.transportDriverAssociation.findFirst.mockImplementation(
    async (query: Parameters<typeof associationFor>[1]) => associationFor(state, query),
  );
  mockPrisma.transportEvidence.findUnique.mockImplementation(
    async ({ where }: { where: { id: string } }) =>
      structuredClone(state.evidence.find((row) => row.id === where.id) ?? null),
  );
  verifyStorage.mockResolvedValue({
    contentType: "image/png",
    sizeBytes: 100,
    etag: '"object-etag-1"',
    versionId: "object-version-1",
  });
  let queue = Promise.resolve();
  mockPrisma.$transaction.mockImplementation(
    (work: (tx: ReturnType<typeof client>) => Promise<unknown>, options: unknown) => {
      expect(options).toMatchObject({ isolationLevel: "Serializable" });
      const result = queue.then(async () => {
        const draft = structuredClone(state);
        faults.onBegin?.(draft);
        const value = await work(client(draft));
        state = draft;
        return value;
      });
      queue = result.then(
        () => undefined,
        () => undefined,
      );
      return result;
    },
  );
  return {
    get state() {
      return state;
    },
    faults,
    writes,
    settings,
  };
}

describe("trusted storage validation parity", () => {
  for (const kind of proofKinds) {
    it(`${kind} requires real storage verification and persists its verified identity`, async () => {
      const db = harness(kind);
      const input = submission(kind);
      expect(await submitTransportEvidence(input)).toMatchObject({ ok: true, replayed: false });
      expect(verifyStorage).toHaveBeenCalledWith(
        input.storageKey,
        "image/png",
        kind === "PHOTO" ? 5_000_000 : 10_000_000,
        100,
        expect.any(AbortSignal),
      );
      expect(db.state.evidence).toHaveLength(1);
      expect(db.state.evidence[0]).toMatchObject({
        status: "VERIFIED",
        storageETag: '"object-etag-1"',
        storageVersionId: "object-version-1",
        storageContentType: "image/png",
        storageSizeBytes: 100,
      });
      expect(db.state.trip.version).toBe(1);
      expect(db.state.events).toHaveLength(0);
    });

    for (const reason of ["missing object", "storage unavailable", "invalid magic bytes"]) {
      it(`${kind} rejects ${reason} without a verification record`, async () => {
        const db = harness(kind);
        verifyStorage.mockRejectedValue(new Error(reason));
        expect(await submitTransportEvidence(submission(kind))).toMatchObject({
          ok: false,
          code: "EVIDENCE_INVALID",
        });
        expect(verifyStorage).toHaveBeenCalledTimes(1);
        expect(mockPrisma.$transaction).not.toHaveBeenCalled();
        expect(db.state.evidence).toHaveLength(0);
      });
    }

    it(`${kind} cannot treat a missing verifier response as verification`, async () => {
      harness(kind);
      verifyStorage.mockResolvedValue(undefined);
      expect(await submitTransportEvidence(submission(kind))).toMatchObject({
        ok: false,
        code: "EVIDENCE_INVALID",
      });
      expect(mockPrisma.$transaction).not.toHaveBeenCalled();
    });

    for (const [label, transform] of [
      ["cross-booking", (key: string) => key.replace("booking_1", "booking_2")],
      ["cross-trip", (key: string) => key.replace("trip_1", "trip_2")],
      [
        "wrong owner",
        (key: string) =>
          key.replace(kind === "PICKUP" ? "driver_user" : "customer_1", "other_user"),
      ],
      ["wrong evidence kind", (key: string) => key.replace(`/${kind.toLowerCase()}/`, "/otp/")],
      ["URL", (key: string) => `https://untrusted.example/${key}`],
      ["traversal", (key: string) => key.replace(proofUuid, `../${proofUuid}`)],
      ["extension mismatch", (key: string) => key.replace(".png", ".pdf")],
      ["malformed object ID", (key: string) => key.replace(proofUuid, "not-an-issued-uuid")],
    ] as const) {
      it(`${kind} rejects ${label} references before contacting storage`, async () => {
        const db = harness(kind);
        const input = submission(kind);
        expect(
          await submitTransportEvidence({ ...input, storageKey: transform(input.storageKey) }),
        ).toMatchObject({ ok: false, code: "EVIDENCE_INVALID" });
        expect(verifyStorage).not.toHaveBeenCalled();
        expect(db.state.evidence).toHaveLength(0);
      });
    }

    it(`${kind} rejects missing storage metadata`, async () => {
      harness(kind);
      expect(
        await submitTransportEvidence({ ...submission(kind), storageKey: null }),
      ).toMatchObject({ ok: false, code: "EVIDENCE_INVALID" });
      expect(await submitTransportEvidence({ ...submission(kind), sizeBytes: null })).toMatchObject(
        { ok: false, code: "EVIDENCE_INVALID" },
      );
      expect(
        await submitTransportEvidence({ ...submission(kind), contentType: null }),
      ).toMatchObject({ ok: false, code: "EVIDENCE_INVALID" });
      expect(verifyStorage).not.toHaveBeenCalled();
    });
  }

  it("pickup times out a hung verifier, cancels the request, and writes nothing", async () => {
    const db = harness();
    verifyStorage.mockImplementation(() => new Promise(() => {}));
    expect(await submitTransportEvidence(submission())).toMatchObject({
      ok: false,
      code: "EVIDENCE_INVALID",
    });
    const signal = verifyStorage.mock.calls[0][4] as AbortSignal;
    expect(signal.aborted).toBe(true);
    expect(mockPrisma.$transaction).not.toHaveBeenCalled();
    expect(db.state.evidence).toHaveLength(0);
  }, 10000);

  for (const metadata of [
    { contentType: "image/jpeg", sizeBytes: 100, etag: '"etag"', versionId: null },
    { contentType: "image/png", sizeBytes: 101, etag: '"etag"', versionId: null },
    { contentType: "image/png", sizeBytes: 100, etag: null, versionId: null },
  ]) {
    it(`rejects inconsistent verified metadata ${JSON.stringify(metadata)}`, async () => {
      harness();
      verifyStorage.mockResolvedValue(metadata);
      expect(await submitTransportEvidence(submission())).toMatchObject({
        ok: false,
        code: "EVIDENCE_INVALID",
      });
      expect(mockPrisma.$transaction).not.toHaveBeenCalled();
    });
  }

  it("rejects PDF masquerading as PHOTO and photo size over the limit", async () => {
    harness("PHOTO");
    expect(
      await submitTransportEvidence({
        ...submission("PHOTO"),
        contentType: "application/pdf",
        storageKey: storageKey("PHOTO").replace(".png", ".pdf"),
      }),
    ).toMatchObject({ ok: false, code: "EVIDENCE_INVALID" });
    expect(
      await submitTransportEvidence({ ...submission("PHOTO"), sizeBytes: 5_000_001 }),
    ).toMatchObject({ ok: false, code: "EVIDENCE_INVALID" });
    expect(verifyStorage).not.toHaveBeenCalled();
  });
});

describe("evidence ownership, revocation and replay", () => {
  for (const [label, mutate] of [
    [
      "unassigned driver",
      (state: HarnessState) => {
        state.driverActive = false;
      },
    ],
    [
      "unapproved provider",
      (state: HarnessState) => {
        state.booking.provider.status = "SUSPENDED";
      },
    ],
    [
      "inactive provider owner",
      (state: HarnessState) => {
        state.booking.provider.user.status = "suspended";
      },
    ],
    [
      "different assigned driver",
      (state: HarnessState) => {
        state.trip.driverId = "driver_record_2";
      },
    ],
  ] as const) {
    it(`rejects pickup from ${label}`, async () => {
      const db = harness();
      mutate(db.state);
      expect(await submitTransportEvidence(submission())).toMatchObject({
        ok: false,
        code: "NOT_ALLOWED",
      });
      expect(verifyStorage).not.toHaveBeenCalled();
    });
    it(`rechecks ${label} inside the registration transaction`, async () => {
      const db = harness();
      db.faults.onBegin = mutate;
      expect(await submitTransportEvidence(submission())).toMatchObject({
        ok: false,
        code: "NOT_ALLOWED",
      });
      expect(verifyStorage).toHaveBeenCalledTimes(1);
      expect(db.state.evidence).toHaveLength(0);
    });
  }

  it("requires the authenticated customer for receiver evidence", async () => {
    const db = harness("SIGNATURE");
    db.state.actorId = "other_customer";
    expect(await submitTransportEvidence(submission("SIGNATURE"))).toMatchObject({
      ok: false,
      code: "NOT_ALLOWED",
    });
    expect(verifyStorage).not.toHaveBeenCalled();
  });

  it("rejects a trip not linked to the booking", async () => {
    const db = harness();
    db.state.trip.bookingId = "booking_2";
    expect(await submitTransportEvidence(submission())).toMatchObject({
      ok: false,
      code: "NOT_FOUND",
    });
    expect(verifyStorage).not.toHaveBeenCalled();
  });

  for (const status of ["VERIFIED", "REVOKED", "CONSUMED"] as const) {
    it(`cannot register an existing ${status} object under a new ownership reference`, async () => {
      const db = harness("PICKUP", true);
      db.state.evidence[0].status = status;
      expect(
        await submitTransportEvidence({
          ...submission(),
          ownershipReference: "different-client-reference",
        }),
      ).toMatchObject({ ok: false, code: "DUPLICATE_EVIDENCE" });
      expect(db.state.evidence).toHaveLength(1);
      expect(db.state.evidence[0].status).toBe(status);
    });
  }

  it("replays only the identical registration request", async () => {
    const db = harness();
    const input = submission();
    expect(await submitTransportEvidence(input)).toMatchObject({ ok: true, replayed: false });
    expect(await submitTransportEvidence(input)).toMatchObject({ ok: true, replayed: true });
    expect(
      await submitTransportEvidence({ ...input, ownershipReference: "changed-reference" }),
    ).toMatchObject({ ok: false, code: "IDEMPOTENCY_CONFLICT" });
    expect(db.state.evidence).toHaveLength(1);
    expect(db.state.evidenceReceipts).toHaveLength(1);
  });

  it("does not replay a registration receipt for revoked evidence", async () => {
    const db = harness();
    const input = submission();
    expect(await submitTransportEvidence(input)).toMatchObject({ ok: true });
    db.state.evidence[0].status = "REVOKED";
    expect(await submitTransportEvidence(input)).toMatchObject({
      ok: false,
      code: "EVIDENCE_INVALID",
    });
  });

  it("rolls back registration when its receipt cannot be saved", async () => {
    const db = harness();
    db.faults.receipt = true;
    expect(await submitTransportEvidence(submission())).toMatchObject({
      ok: false,
      code: "EVIDENCE_UNAVAILABLE",
    });
    expect(db.state.evidence).toHaveLength(0);
    expect(db.state.audits).toHaveLength(0);
    expect(db.state.evidenceReceipts).toHaveLength(0);
  });
});

describe("atomic evidence consumption (transactional unit double)", () => {
  for (const kind of ["SIGNATURE", "PHOTO"] as const) {
    it(`reverifies ${kind} before consuming it with the trip transition`, async () => {
      const db = harness(kind, true);
      expect(await confirmTransportDelivery(confirmation())).toMatchObject({
        ok: true,
        replayed: false,
      });
      expect(verifyStorage).toHaveBeenCalledTimes(1);
      expect(db.state.evidence[0]).toMatchObject({
        status: "CONSUMED",
        consumedPurpose: "delivery-confirmation",
        version: 2,
      });
      expect(db.state.trip).toMatchObject({ status: "delivery-completed", version: 2 });
      expect(db.state.audits).toHaveLength(1);
      expect(db.state.events).toHaveLength(1);
      expect(db.state.trackingReceipts).toHaveLength(1);
    });
  }

  for (const [label, mutate] of [
    [
      "pickup instead of receiver proof",
      (row: TransportEvidence) => {
        row.kind = "PICKUP";
      },
    ],
    [
      "revoked reference",
      (row: TransportEvidence) => {
        row.status = "REVOKED";
      },
    ],
    [
      "unverified reference",
      (row: TransportEvidence) => {
        row.status = "PENDING";
      },
    ],
    [
      "cross-booking reference",
      (row: TransportEvidence) => {
        row.bookingId = "booking_2";
      },
    ],
    [
      "cross-trip reference",
      (row: TransportEvidence) => {
        row.tripId = "trip_2";
      },
    ],
    [
      "cross-provider reference",
      (row: TransportEvidence) => {
        row.providerId = "provider_2";
      },
    ],
    [
      "wrong owner",
      (row: TransportEvidence) => {
        row.submitterId = "other_customer";
      },
    ],
    [
      "driver-owned receiver proof",
      (row: TransportEvidence) => {
        row.driverRecordId = "driver_record_1";
      },
    ],
    [
      "missing verification timestamp",
      (row: TransportEvidence) => {
        row.verifiedAt = null;
      },
    ],
    [
      "expired reference",
      (row: TransportEvidence) => {
        row.expiresAt = new Date(0);
      },
    ],
    [
      "legacy unverified storage metadata",
      (row: TransportEvidence) => {
        row.storageContentType = null;
      },
    ],
    [
      "legacy missing object identity",
      (row: TransportEvidence) => {
        row.storageETag = null;
      },
    ],
  ] as const) {
    it(`rejects ${label} without consuming or transitioning`, async () => {
      const db = harness("PHOTO", true);
      mutate(db.state.evidence[0]);
      const before = structuredClone(db.state);
      expect(await confirmTransportDelivery(confirmation())).toMatchObject({
        ok: false,
        code: "EVIDENCE_INVALID",
      });
      expect(db.state).toEqual(before);
      expect(db.writes.consumption).toBe(0);
    });
  }

  it("rejects an arbitrary evidence ID", async () => {
    const db = harness("PHOTO", true);
    expect(
      await confirmTransportDelivery({
        ...confirmation(),
        evidenceId: "client-supplied-unverified-id",
      }),
    ).toMatchObject({ ok: false, code: "EVIDENCE_INVALID" });
    expect(db.writes.consumption).toBe(0);
  });

  for (const change of ["deleted", "etag", "version"] as const) {
    it(`rejects a storage object ${change} after submission`, async () => {
      const db = harness("PHOTO", true);
      if (change === "deleted") verifyStorage.mockRejectedValue(new Error("NoSuchKey"));
      else
        verifyStorage.mockResolvedValue({
          contentType: "image/png",
          sizeBytes: 100,
          etag: change === "etag" ? '"changed-etag"' : '"object-etag-1"',
          versionId: change === "version" ? "changed-version" : "object-version-1",
        });
      expect(await confirmTransportDelivery(confirmation())).toMatchObject({
        ok: false,
        code: "EVIDENCE_INVALID",
      });
      expect(db.state.evidence[0].status).toBe("VERIFIED");
      expect(db.state.trip.version).toBe(1);
    });
  }

  it("rechecks revocation after storage verification and before consumption", async () => {
    const db = harness("PHOTO", true);
    db.faults.onBegin = (state) => {
      state.evidence[0].status = "REVOKED";
      state.evidence[0].version++;
    };
    expect(await confirmTransportDelivery(confirmation())).toMatchObject({
      ok: false,
      code: "EVIDENCE_INVALID",
    });
    expect(db.writes.consumption).toBe(0);
    expect(db.state.trip.version).toBe(1);
  });

  it("does not replay a delivery receipt after transactional revocation", async () => {
    const db = harness("PHOTO", true);
    const input = confirmation();
    expect(await confirmTransportDelivery(input)).toMatchObject({ ok: true, replayed: false });
    db.faults.onBegin = (state) => {
      state.evidence[0].status = "REVOKED";
      state.evidence[0].version++;
    };
    expect(await confirmTransportDelivery(input)).toMatchObject({
      ok: false,
      code: "EVIDENCE_INVALID",
    });
    expect(db.writes.consumption).toBe(1);
    expect(db.state.events).toHaveLength(1);
    expect(db.state.trip.version).toBe(2);
  });

  for (const phase of ["storage verification", "transaction entry"] as const) {
    it(`rejects evidence that expires during ${phase}`, async () => {
      const db = harness("PHOTO", true);
      const now = Date.now();
      db.state.evidence[0].expiresAt = new Date(now + 1000);
      const expire = () => setSystemTime(new Date(now + 2000));
      if (phase === "transaction entry") db.faults.onBegin = expire;
      else
        verifyStorage.mockImplementation(async () => {
          expire();
          return {
            contentType: "image/png",
            sizeBytes: 100,
            etag: '"object-etag-1"',
            versionId: "object-version-1",
          };
        });
      try {
        expect(await confirmTransportDelivery(confirmation())).toMatchObject({
          ok: false,
          code: "EVIDENCE_INVALID",
        });
        expect(db.writes.consumption).toBe(0);
        expect(db.state.evidence[0].status).toBe("VERIFIED");
        expect(db.state.trip.version).toBe(1);
      } finally {
        setSystemTime();
      }
    });
  }

  it("rejects duplicate consumption but permits an identical receipt replay", async () => {
    const db = harness("PHOTO", true);
    const input = confirmation();
    expect(await confirmTransportDelivery(input)).toMatchObject({ ok: true, replayed: false });
    expect(await confirmTransportDelivery(input)).toMatchObject({ ok: true, replayed: true });
    expect(
      await confirmTransportDelivery({
        ...input,
        idempotencyKey: "different-consumption-key",
        expectedVersion: 2,
      }),
    ).toMatchObject({ ok: false });
    expect(
      await confirmTransportDelivery({ ...input, eventAt: "2026-12-10T12:01:00.000Z" }),
    ).toMatchObject({ ok: false, code: "IDEMPOTENCY_CONFLICT" });
    expect(db.writes.consumption).toBe(1);
    expect(db.state.events).toHaveLength(1);
  });

  it("commits only one of two concurrent consumption attempts", async () => {
    const db = harness("PHOTO", true);
    const results = await Promise.all([
      confirmTransportDelivery(confirmation()),
      confirmTransportDelivery({ ...confirmation(), idempotencyKey: "competing-consumption-key" }),
    ]);
    expect(results.filter((result) => result.ok)).toHaveLength(1);
    expect(results.filter((result) => !result.ok)).toHaveLength(1);
    expect(db.writes.consumption).toBe(1);
    expect(db.state.evidence[0].version).toBe(2);
    expect(db.state.trip.version).toBe(2);
    expect(db.state.trackingReceipts).toHaveLength(1);
  });

  for (const fault of ["evidenceCas", "tripCas", "audit", "event", "receipt"] as const) {
    it(`rolls back evidence and trip state after ${fault} failure`, async () => {
      const db = harness("PHOTO", true);
      db.faults[fault] = true;
      const before = structuredClone(db.state);
      expect(await confirmTransportDelivery(confirmation())).toMatchObject({
        ok: false,
        code: "DELIVERY_CONFIRMATION_UNAVAILABLE",
      });
      expect(db.writes.consumption).toBe(1);
      expect(db.state).toEqual(before);
    });
  }
});

describe("tracking cannot bypass evidence consumption", () => {
  for (const [from, target] of [
    ["ready", "delivery-completed"],
    ["arrived", "delivery-completed"],
    ["ready", "pickup-completed"],
    ["arrived", "custom-delivered-alias"],
  ]) {
    it(`rejects ${from} to ${target} even when tracking policy permits the edge`, async () => {
      const db = harness("PHOTO", true);
      db.state.trip.status = from;
      mockPrisma.platformSetting.findUnique.mockResolvedValue({
        value: {
          ...trackingPolicy,
          transitions: { [from]: [target], [target]: [] },
        },
      });
      const before = structuredClone(db.state);
      expect(
        await recordTransportTracking({
          bookingId: "booking_1",
          tripId: "trip_1",
          status: target,
          eventAt: fixtureTime.toISOString(),
          expectedVersion: 1,
          idempotencyKey: "tracking-bypass-attempt-001",
          visibility: "customer",
        }),
      ).toMatchObject({ ok: false, code: "NOT_ALLOWED" });
      expect(mockPrisma.$transaction).not.toHaveBeenCalled();
      expect(db.state).toEqual(before);
    });
  }
});

function otpHarness() {
  const db = harness("PHOTO", true);
  db.settings.evidence.otp = {
    verifier: "HMAC_SHA256",
    codeLength: 6,
    ttlSeconds: 300,
    maxRetries: 3,
  };
  const row = db.state.evidence[0];
  Object.assign(row, {
    kind: "OTP",
    status: "PENDING",
    storageKey: null,
    storageContentType: null,
    storageSizeBytes: null,
    storageETag: null,
    storageVersionId: null,
    verifiedAt: null,
    expiresAt: new Date(Date.now() + 300000),
    maxRetries: 3,
    otpHash: createHmac("sha256", process.env.BETTER_AUTH_SECRET!).update("123456").digest("hex"),
  });
  return db;
}
const otpInput = () => ({
  bookingId: "booking_1",
  tripId: "trip_1",
  evidenceId: "evidence_1",
  code: "123456",
  idempotencyKey: "otp-verification-key-001",
});

describe("single-use OTP verification", () => {
  const secret = "test-only-otp-secret-with-at-least-32-characters";
  async function withOtp(run: (db: ReturnType<typeof otpHarness>) => Promise<void>) {
    const previous = process.env.BETTER_AUTH_SECRET;
    process.env.BETTER_AUTH_SECRET = secret;
    try {
      await run(otpHarness());
    } finally {
      if (previous === undefined) delete process.env.BETTER_AUTH_SECRET;
      else process.env.BETTER_AUTH_SECRET = previous;
    }
  }
  it("does not issue undeliverable codes without a trusted dispatch adapter", async () =>
    withOtp(async (db) => {
      expect(
        await submitTransportEvidence({
          bookingId: "booking_1",
          tripId: "trip_1",
          kind: "OTP",
          ownershipReference: "receiver_1",
          idempotencyKey: "otp-issuance-key-001",
          eventAt: fixtureTime.toISOString(),
        }),
      ).toMatchObject({ ok: false, code: "OTP_DELIVERY_UNAVAILABLE" });
      expect(db.state.otpReceipts).toHaveLength(0);
    }));
  it("issues a bound receipt once, consumes it with delivery and never exposes OTP material", async () =>
    withOtp(async (db) => {
      const result = await verifyTransportOtp(otpInput());
      expect(result).toMatchObject({ ok: true });
      expect(db.state.otpReceipts[0]).toMatchObject({
        bookingId: "booking_1",
        tripId: "trip_1",
        receiverId: "customer_1",
        consumedAt: null,
      });
      expect(JSON.stringify([result, db.state.evidenceReceipts, db.state.audits])).not.toContain(
        "123456",
      );
      expect(db.state.evidence[0].otpHash).toBeNull();
      expect(await verifyTransportOtp(otpInput())).toMatchObject({ ok: false });
      expect(await confirmTransportDelivery(confirmation())).toMatchObject({ ok: true });
      expect(db.state.otpReceipts[0].consumedAt).toBeInstanceOf(Date);
      expect(await verifyTransportOtp(otpInput())).toMatchObject({ ok: false });
      expect(
        await confirmTransportDelivery({
          ...confirmation(),
          idempotencyKey: "another-delivery-key-001",
        }),
      ).toMatchObject({ ok: false });
      expect(db.state.events).toHaveLength(1);
    }));
  for (const field of ["bookingId", "tripId", "evidenceId"] as const) {
    it("does not replay a verification for changed " + field, async () =>
      withOtp(async () => {
        expect(await verifyTransportOtp(otpInput())).toMatchObject({ ok: true });
        expect(await verifyTransportOtp({ ...otpInput(), [field]: "other_1" })).toMatchObject({
          ok: false,
        });
      }),
    );
  }
  for (const mutation of ["expired", "revoked", "receiver", "booking", "trip"] as const) {
    it("rejects a " + mutation + " receipt at consumption", async () =>
      withOtp(async (db) => {
        expect(await verifyTransportOtp(otpInput())).toMatchObject({ ok: true });
        const r = db.state.otpReceipts[0];
        if (mutation === "expired") r.expiresAt = new Date(0);
        if (mutation === "revoked") r.revokedAt = new Date();
        if (mutation === "receiver") r.receiverId = "other_1";
        if (mutation === "booking") r.bookingId = "other_1";
        if (mutation === "trip") r.tripId = "other_1";
        expect(await confirmTransportDelivery(confirmation())).toMatchObject({ ok: false });
        expect(db.state.evidence[0].status).toBe("VERIFIED");
        expect(db.state.events).toHaveLength(0);
      }),
    );
  }
  it("rejects stale evidence and inactive receivers inside verification transaction", async () =>
    withOtp(async (db) => {
      db.faults.onBegin = (draft) => {
        draft.actorStatus = "disabled";
      };
      expect(await verifyTransportOtp(otpInput())).toMatchObject({ ok: false });
      expect(db.state.otpReceipts).toHaveLength(0);
    }));
  for (const status of ["REVOKED", "EXPIRED", "CONSUMED"] as const) {
    it("rejects " + status + " evidence", async () =>
      withOtp(async (db) => {
        db.state.evidence[0].status = status;
        expect(await verifyTransportOtp(otpInput())).toMatchObject({ ok: false });
      }),
    );
  }
  it("rejects expired codes and enforces retry limits", async () =>
    withOtp(async (db) => {
      db.state.evidence[0].expiresAt = new Date(0);
      expect(await verifyTransportOtp(otpInput())).toMatchObject({
        ok: false,
        code: "OTP_EXPIRED",
      });
      db.state.evidence[0].expiresAt = new Date(Date.now() + 300000);
      for (let i = 0; i < 3; i++)
        expect(await verifyTransportOtp({ ...otpInput(), code: "999999" })).toMatchObject({
          ok: false,
          code: "OTP_INVALID",
        });
      expect(await verifyTransportOtp(otpInput())).toMatchObject({
        ok: false,
        code: "OTP_RETRY_LIMIT",
      });
    }));
  it("allows one concurrent verification and one concurrent consumption", async () =>
    withOtp(async (db) => {
      const verified = await Promise.all([
        verifyTransportOtp(otpInput()),
        verifyTransportOtp({ ...otpInput(), idempotencyKey: "competing-verification-001" }),
      ]);
      expect(verified.filter((r) => r.ok)).toHaveLength(1);
      const consumed = await Promise.all([
        confirmTransportDelivery(confirmation()),
        confirmTransportDelivery({
          ...confirmation(),
          idempotencyKey: "competing-delivery-key-001",
        }),
      ]);
      expect(consumed.filter((r) => r.ok)).toHaveLength(1);
      expect(db.state.otpReceipts).toHaveLength(1);
      expect(db.state.events).toHaveLength(1);
    }));
  for (const fault of ["audit", "receipt"] as const) {
    it("rolls back verification on " + fault + " failure", async () =>
      withOtp(async (db) => {
        const before = structuredClone(db.state);
        db.faults[fault] = true;
        expect(await verifyTransportOtp(otpInput())).toMatchObject({ ok: false });
        expect(db.state).toEqual(before);
      }),
    );
  }
  for (const fault of ["evidenceCas", "tripCas", "audit", "event", "receipt"] as const) {
    it("rolls back OTP consumption on " + fault + " failure", async () =>
      withOtp(async (db) => {
        expect(await verifyTransportOtp(otpInput())).toMatchObject({ ok: true });
        const before = structuredClone(db.state);
        db.faults[fault] = true;
        expect(await confirmTransportDelivery(confirmation())).toMatchObject({ ok: false });
        expect(db.state).toEqual(before);
      }),
    );
  }
});

describe("atomic pickup transition", () => {
  function pickupHarness() {
    const db = harness("PICKUP", true);
    db.settings.tracking.transitions.arrived.push("pickup-completed");
    return db;
  }
  it("exposes an authenticated pickup API and rejects forged booking scope", async () => {
    const db = pickupHarness();
    const { bookingId: _bookingId, ...body } = confirmation();
    const request = () =>
      new Request("https://test.example/api/transport/bookings/booking_1/pickup/confirm", {
        method: "POST",
        headers: { origin: "https://test.example", "content-type": "application/json" },
        body: JSON.stringify(body),
      });
    expect(
      (
        await postPickupConfirmation(request(), {
          params: Promise.resolve({ bookingId: "other_booking" }),
        })
      ).status,
    ).toBe(403);
    const response = await postPickupConfirmation(request(), {
      params: Promise.resolve({ bookingId: "booking_1" }),
    });
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(db.state.trip.status).toBe("pickup-completed");
  });
  it("consumes trusted proof and writes trip, audit, event and replay receipt together", async () => {
    const db = pickupHarness();
    expect(await confirmTransportPickup(confirmation())).toMatchObject({
      ok: true,
      replayed: false,
    });
    expect(db.state.trip.status).toBe("pickup-completed");
    expect(db.state.evidence[0]).toMatchObject({
      status: "CONSUMED",
      consumedPurpose: "pickup-confirmation",
    });
    expect(db.state.audits).toHaveLength(1);
    expect(db.state.events).toHaveLength(1);
    expect(await confirmTransportPickup(confirmation())).toMatchObject({
      ok: true,
      replayed: true,
    });
    expect(db.state.events).toHaveLength(1);
  });
  for (const change of ["driver", "assignment", "provider", "proof", "storage"] as const) {
    it("rejects changed " + change + " before consumption", async () => {
      const db = pickupHarness();
      if (change === "driver")
        db.faults.onBegin = (d) => {
          d.driverActive = false;
        };
      if (change === "assignment")
        db.faults.onBegin = (d) => {
          d.trip.driverId = "other_driver";
        };
      if (change === "provider")
        db.faults.onBegin = (d) => {
          d.booking.provider.status = "SUSPENDED";
        };
      if (change === "proof")
        db.faults.onBegin = (d) => {
          d.evidence[0].status = "REVOKED";
        };
      if (change === "storage") verifyStorage.mockRejectedValue(new Error("Missing"));
      expect(await confirmTransportPickup(confirmation())).toMatchObject({ ok: false });
      expect(db.state.events).toHaveLength(0);
    });
  }
  it("prevents concurrent pickup consumption", async () => {
    const db = pickupHarness();
    const results = await Promise.all([
      confirmTransportPickup(confirmation()),
      confirmTransportPickup({ ...confirmation(), idempotencyKey: "competing-pickup-key-001" }),
    ]);
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(db.state.events).toHaveLength(1);
  });
  for (const fault of ["evidenceCas", "tripCas", "audit", "event", "receipt"] as const) {
    it("rolls back pickup on " + fault + " failure", async () => {
      const db = pickupHarness();
      const before = structuredClone(db.state);
      db.faults[fault] = true;
      expect(await confirmTransportPickup(confirmation())).toMatchObject({ ok: false });
      expect(db.state).toEqual(before);
    });
  }
});
