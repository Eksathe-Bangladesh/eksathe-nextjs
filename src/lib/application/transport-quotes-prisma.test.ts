import { beforeEach, describe, expect, it, vi } from "bun:test";

import { Prisma } from "@/generated/prisma/client";

const mockPrisma = {
  transportQuoteRecord: {
    findUnique: vi.fn(),
    findFirst: vi.fn(),
    create: vi.fn(),
    updateMany: vi.fn(),
  },
  transportQuoteAudit: {
    findMany: vi.fn(),
    create: vi.fn(),
  },
  transportQuoteReceipt: {
    findUnique: vi.fn(),
    create: vi.fn(),
  },
  transportBookingRecord: {
    findUnique: vi.fn(),
  },
  providerProfile: {
    findUnique: vi.fn(),
  },
  transportNotificationIntent: {
    findFirst: vi.fn(),
    findUnique: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
  },
  notification: {
    create: vi.fn(),
  },
  $transaction: vi.fn(),
};

void vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

const { createTransportQuotePrismaRepository, mapPrismaQuoteRecord, mapPrismaQuoteAudit } =
  await import("./transport-quotes-prisma");

function resetMocks() {
  mockPrisma.transportQuoteRecord.findUnique.mockReset();
  mockPrisma.transportQuoteRecord.findFirst.mockReset();
  mockPrisma.transportQuoteRecord.create.mockReset();
  mockPrisma.transportQuoteRecord.updateMany.mockReset();
  mockPrisma.transportQuoteAudit.findMany.mockReset();
  mockPrisma.transportQuoteAudit.create.mockReset();
  mockPrisma.transportQuoteReceipt.findUnique.mockReset();
  mockPrisma.transportQuoteReceipt.create.mockReset();
  mockPrisma.transportBookingRecord.findUnique.mockReset();
  mockPrisma.$transaction.mockReset();
}

const audit = (
  sequence: number,
  action = "REQUEST_QUOTE",
  previousStatus: string | null = null,
) => ({
  sequence,
  action,
  previousStatus,
  resultingStatus: action === "REQUEST_QUOTE" ? "ESTIMATED" : "ACCEPTED",
  actorId: "customer-1",
  audience: "CUSTOMER",
  policyRevision: "policy-revision-1",
  recordedAt: new Date("2026-11-01T00:00:00.000Z"),
  reason: null,
});

function baseRecord(overrides: Record<string, unknown> = {}) {
  return {
    id: "quote-1",
    bookingId: "booking-1",
    customerId: "customer-1",
    providerId: null,
    goodsCategory: "goods",
    vehicleCategory: "vehicle",
    distanceKm: "10.000",
    weightKg: "5.000",
    policyVersion: "transport-policy-v1",
    policyRevision: "policy-revision-1",
    calculationRevision: "transport-calculation-v1",
    version: 1,
    status: "ESTIMATED" as const,
    requestedAt: "2026-11-01T00:00:00.000Z",
    expiresAt: "2026-11-02T00:00:00.000Z",
    estimate: null,
    providerProposal: null,
    approvedProposal: null,
    acceptedSnapshot: null,
    history: [
      {
        sequence: 1,
        action: "REQUEST_QUOTE",
        previousStatus: null,
        resultingStatus: "ESTIMATED",
        actorId: "customer-1",
        audience: "CUSTOMER",
        policyRevision: "policy-revision-1",
        recordedAt: "2026-11-01T00:00:00.000Z",
        reason: null,
      },
    ],
    ...overrides,
  };
}

function createCommit(overrides: Record<string, unknown> = {}) {
  const next = baseRecord(overrides.next as Record<string, unknown>);
  const previous = (overrides.previous as Record<string, unknown> | null) ?? null;
  return {
    previous,
    next,
    expectedVersion: (overrides.expectedVersion as number) ?? 0,
    scope: {
      actorId: (overrides.actorId as string) ?? "customer-1",
      action: (overrides.action as string) ?? "REQUEST_QUOTE",
      key: (overrides.key as string) ?? "synthetic-quote-idempotency-0001",
    },
    canonicalPayload: (overrides.canonicalPayload as string) ?? '{"canonical":true}',
    grant: {
      allowed: true as const,
      actorId: "customer-1",
      action: "REQUEST_QUOTE",
      resourceId: "booking-1",
      ownerId: "customer-1",
      audience: "CUSTOMER" as const,
      authorizationRevision: "quote-auth-v1",
    },
    event: {
      sequence: (overrides.sequence as number) ?? 1,
      action: (overrides.action as string) ?? "REQUEST_QUOTE",
      previousStatus: (overrides.previousStatus as string | null) ?? null,
      resultingStatus: (overrides.resultingStatus as string) ?? "ESTIMATED",
      actorId: "customer-1",
      audience: "CUSTOMER" as const,
      policyRevision: "policy-revision-1",
      recordedAt: "2026-11-01T00:00:00.000Z",
      reason: null,
    },
  };
}

function mapRow() {
  return {
    ...baseRecord(),
    requestedAt: new Date("2026-11-01T00:00:00.000Z"),
    expiresAt: new Date("2026-11-02T00:00:00.000Z"),
  };
}

beforeEach(() => {
  resetMocks();
  mockPrisma.$transaction.mockImplementation(async (fn: (tx: unknown) => Promise<unknown>) =>
    fn(mockPrisma),
  );
  mockPrisma.transportQuoteReceipt.findUnique.mockResolvedValue(null);
  mockPrisma.transportQuoteRecord.findUnique.mockResolvedValue(null);
  mockPrisma.transportQuoteRecord.findFirst.mockResolvedValue(null);
  mockPrisma.transportQuoteRecord.create.mockResolvedValue({});
  mockPrisma.transportQuoteRecord.updateMany.mockResolvedValue({ count: 1 });
  mockPrisma.transportQuoteAudit.create.mockResolvedValue({});
  mockPrisma.transportQuoteReceipt.create.mockResolvedValue({});
  mockPrisma.transportBookingRecord.findUnique.mockResolvedValue({
    id: "booking-1",
    customerId: "customer-1",
    providerId: "provider-1",
  });
  mockPrisma.providerProfile.findUnique.mockResolvedValue({ userId: "provider-user-1" });
  mockPrisma.transportNotificationIntent.findFirst.mockResolvedValue(null);
  mockPrisma.transportNotificationIntent.findUnique.mockResolvedValue({
    id: "intent_1",
    status: "PENDING",
    attempts: 0,
    recipientUserId: "customer-1",
    template: "quote.accepted",
  });
  mockPrisma.transportNotificationIntent.create.mockResolvedValue({ id: "intent_1" });
  mockPrisma.transportNotificationIntent.update.mockResolvedValue({});
  mockPrisma.notification.create.mockResolvedValue({ id: "notification_1" });
});

describe("transport quote Prisma record mapping", () => {
  it("maps persisted rows and audits into a domain record", () => {
    const mapped = mapPrismaQuoteRecord(mapRow(), [audit(1)]);
    expect(mapped.id).toBe("quote-1");
    expect(mapped.status).toBe("ESTIMATED");
    expect(mapped.requestedAt).toBe("2026-11-01T00:00:00.000Z");
    expect(mapped.history).toHaveLength(1);
  });

  it("maps nullable proposal and snapshot fields to null", () => {
    const mapped = mapPrismaQuoteRecord(mapRow(), []);
    expect(mapped.providerProposal).toBeNull();
    expect(mapped.approvedProposal).toBeNull();
    expect(mapped.acceptedSnapshot).toBeNull();
  });

  it("maps an audit row with ISO timestamps", () => {
    expect(mapPrismaQuoteAudit(audit(2, "ACCEPT_QUOTE", "ESTIMATED"))).toEqual({
      sequence: 2,
      action: "ACCEPT_QUOTE",
      previousStatus: "ESTIMATED",
      resultingStatus: "ACCEPTED",
      actorId: "customer-1",
      audience: "CUSTOMER",
      policyRevision: "policy-revision-1",
      recordedAt: "2026-11-01T00:00:00.000Z",
      reason: null,
    });
  });
});

describe("transport quote Prisma repository commit", () => {
  it("creates the record, audit event, and idempotency receipt on a first write", async () => {
    const repository = createTransportQuotePrismaRepository(async () => true);
    const result = await repository.commit(createCommit() as never);
    expect(result.kind).toBe("created");
    expect(mockPrisma.transportQuoteRecord.create).toHaveBeenCalledTimes(1);
    expect(mockPrisma.transportQuoteAudit.create).toHaveBeenCalledTimes(1);
    expect(mockPrisma.transportQuoteReceipt.create).toHaveBeenCalledTimes(1);
    expect(mockPrisma.transportQuoteReceipt.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        actorId: "customer-1",
        action: "REQUEST_QUOTE",
        idempotencyKey: "synthetic-quote-idempotency-0001",
        canonicalPayload: '{"canonical":true}',
      }),
    });
  });

  it("replays a matching receipt and rejects a mismatched canonical payload", async () => {
    const repository = createTransportQuotePrismaRepository(async () => true);
    mockPrisma.transportQuoteReceipt.findUnique.mockResolvedValue({
      canonicalPayload: '{"canonical":true}',
      result: baseRecord(),
    });
    expect((await repository.commit(createCommit() as never)).kind).toBe("existing");

    mockPrisma.transportQuoteReceipt.findUnique.mockResolvedValue({
      canonicalPayload: '{"canonical":false}',
      result: baseRecord(),
    });
    expect((await repository.commit(createCommit() as never)).kind).toBe("conflict");
  });

  it("returns unavailable when the commit-time revalidation fails", async () => {
    const repository = createTransportQuotePrismaRepository(async () => false);
    expect((await repository.commit(createCommit() as never)).kind).toBe("unavailable");
    expect(mockPrisma.transportQuoteRecord.create).not.toHaveBeenCalled();
  });

  it("returns conflict when the compare-and-swap update affects no row", async () => {
    const previous = baseRecord();
    const next = baseRecord({
      version: 2,
      status: "ACCEPTED",
      history: [
        ...baseRecord().history,
        {
          sequence: 2,
          action: "ACCEPT_QUOTE",
          previousStatus: "ESTIMATED",
          resultingStatus: "ACCEPTED",
          actorId: "customer-1",
          audience: "CUSTOMER",
          policyRevision: "policy-revision-1",
          recordedAt: "2026-11-01T00:00:00.000Z",
          reason: null,
        },
      ],
    });
    mockPrisma.transportQuoteRecord.updateMany.mockResolvedValue({ count: 0 });
    const repository = createTransportQuotePrismaRepository(async () => true);
    const result = await repository.commit(
      createCommit({
        previous,
        next,
        expectedVersion: 1,
        action: "ACCEPT_QUOTE",
        sequence: 2,
        resultingStatus: "ACCEPTED",
      }) as never,
    );
    expect(result.kind).toBe("conflict");
  });

  it("rejects a second accepted quote for the same booking", async () => {
    const previous = baseRecord();
    const next = baseRecord({
      version: 2,
      status: "ACCEPTED",
      history: [
        ...baseRecord().history,
        {
          sequence: 2,
          action: "EXPIRE_QUOTE",
          previousStatus: "ESTIMATED",
          resultingStatus: "ACCEPTED",
          actorId: "customer-1",
          audience: "CUSTOMER",
          policyRevision: "policy-revision-1",
          recordedAt: "2026-11-01T00:00:00.000Z",
          reason: null,
        },
      ],
    });
    mockPrisma.transportQuoteRecord.findFirst.mockResolvedValue({ id: "quote-existing" });
    const repository = createTransportQuotePrismaRepository(async () => true);
    const result = await repository.commit(
      createCommit({
        previous,
        next,
        expectedVersion: 1,
        action: "EXPIRE_QUOTE",
        sequence: 2,
        resultingStatus: "ACCEPTED",
      }) as never,
    );
    expect(result.kind).toBe("conflict");
  });

  it("returns unavailable when the booking customer no longer matches", async () => {
    mockPrisma.transportBookingRecord.findUnique.mockResolvedValue({
      id: "booking-1",
      customerId: "someone-else",
      providerId: "provider-1",
    });
    const repository = createTransportQuotePrismaRepository(async () => true);
    expect((await repository.commit(createCommit() as never)).kind).toBe("unavailable");
  });

  it("maps unique-constraint and serialization failures to conflict and hides other errors", async () => {
    const repository = createTransportQuotePrismaRepository(async () => true);
    mockPrisma.$transaction.mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError("duplicate", {
        code: "P2002",
        clientVersion: "synthetic",
      }),
    );
    expect((await repository.commit(createCommit() as never)).kind).toBe("conflict");

    mockPrisma.$transaction.mockRejectedValue(new Error("private database detail"));
    expect((await repository.commit(createCommit() as never)).kind).toBe("unavailable");
  });

  it("rejects malformed commits before opening a transaction", async () => {
    const repository = createTransportQuotePrismaRepository(async () => true);
    const result = await repository.commit(createCommit({ sequence: 9 }) as never);
    expect(result.kind).toBe("unavailable");
    expect(mockPrisma.$transaction).not.toHaveBeenCalled();
  });

  it("resolves a stored quote and history for a known id", async () => {
    mockPrisma.transportQuoteRecord.findUnique.mockResolvedValue(mapRow());
    mockPrisma.transportQuoteAudit.findMany.mockResolvedValue([audit(1)]);
    const repository = createTransportQuotePrismaRepository(async () => true);
    const resolved = await repository.resolve("quote-1");
    expect((resolved as { id: string }).id).toBe("quote-1");
    await repository.history("quote-1");
    expect(mockPrisma.transportQuoteAudit.findMany).toHaveBeenCalledWith({
      where: { quoteId: "quote-1" },
      orderBy: { sequence: "asc" },
    });
  });
});
