import { beforeEach, describe, expect, it, vi, mock } from "bun:test";

const mockPrisma = {
  user: { findUnique: vi.fn() },
  providerProfile: { findUnique: vi.fn() },
  staffGrant: { findFirst: vi.fn() },
  transportBookingRecord: { findUnique: vi.fn() },
  marketplaceListing: { findUnique: vi.fn() },
  platformSetting: { findUnique: vi.fn() },
  transportQuoteRecord: {
    findUnique: vi.fn(),
    findFirst: vi.fn(),
    findMany: vi.fn(),
    create: vi.fn(),
    updateMany: vi.fn(),
  },
  transportQuoteAudit: { findMany: vi.fn(), create: vi.fn() },
  transportQuoteReceipt: { findUnique: vi.fn(), create: vi.fn() },
  transportNotificationIntent: {
    findFirst: vi.fn(),
    findUnique: vi.fn(),
    findMany: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
  },
  notification: { create: vi.fn() },
  $transaction: vi.fn(),
};
const mockAuth = { api: { getSession: vi.fn() } };
const mockHeaders = vi.fn(async () => new Headers());

void vi.mock("@/lib/auth", () => ({ auth: mockAuth }));
void vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));
void vi.mock("next/headers", () => ({ headers: mockHeaders }));
void mock.module("server-only", () => ({}));

const {
  listTransportQuotesForActor,
  requestTransportQuote,
  submitProviderQuote,
  getTransportQuote,
} = await import("./transport-quotes-server");

const revision = "policy-revision-1";
const idempotencyKey = "synthetic-quote-idempotency-0001";

function pricingPolicy() {
  return {
    scope: { kind: "DEFAULT" },
    version: "transport-policy-v1",
    revision,
    calculationRevision: "transport-calculation-v1",
    calculation: {
      revision: "transport-calculation-v1",
      formula: "BASE_PLUS_DIMENSIONS_AND_CHARGES",
      dimensionCombination: "SUM",
      minimumFareBasis: "BASE_AND_DIMENSIONS",
      rounding: "HALF_UP",
    },
    effectiveFrom: "2026-01-01T00:00:00Z",
    effectiveUntil: "2030-01-01T00:00:00Z",
    rules: [
      {
        goodsCategory: "synthetic-goods",
        vehicleCategory: "synthetic-vehicle",
        mode: "ESTIMATE",
        baseFare: { amount: "100", currency: "BDT" },
        minimumFare: { amount: "0", currency: "BDT" },
        distancePricing: { kind: "PER_UNIT", ratePerUnit: { amount: "2.50", currency: "BDT" } },
        weightPricing: { kind: "PER_UNIT", ratePerUnit: { amount: "1.25", currency: "BDT" } },
        deliveryFees: [],
        additionalCharges: [],
      },
    ],
  };
}
const approval = {
  status: "APPROVED",
  policyVersion: "transport-policy-v1",
  revision,
  calculationRevision: "transport-calculation-v1",
  approvedBy: "synthetic-admin",
  approvedAt: "2026-01-01T00:00:00Z",
};
const routePolicy = {
  approval: "approved",
  version: "route-v1",
  routes: [{ pickup: "Dhaka", destination: "Chattogram", distanceKm: "10.000" }],
};

function booking() {
  return {
    id: "booking-1",
    customerId: "customer-user-1",
    providerId: "provider-1",
    listingId: "listing-1",
    status: "open",
    journey: {
      pickup: "Dhaka",
      destination: "Chattogram",
      window: { start: "2026-12-10T00:00:00.000Z", end: "2026-12-11T00:00:00.000Z" },
      cargoDescription: "synthetic cargo",
      weightKg: "5.000",
      volumeM3: null,
      passengers: null,
      vehicleClass: "synthetic-vehicle",
    },
    provider: {
      id: "provider-1",
      userId: "provider-user-1",
      status: "APPROVED",
      user: { id: "provider-user-1", status: "active" },
      capabilities: [{ kind: "FREIGHT_TRANSPORT", sectorSlug: "transport", status: "APPROVED" }],
    },
    customer: { id: "customer-user-1", status: "active" },
  };
}

type StoredAudit = {
  quoteId: string;
  sequence: number;
  action: string;
  previousStatus: string | null;
  resultingStatus: string;
  actorId: string;
  audience: string;
  policyRevision: string;
  authorizationRevision: string;
  reason: string | null;
  recordedAt: Date;
};

function resetState() {
  mockAuth.api.getSession.mockReset();
  mockHeaders.mockReset();
  mockPrisma.user.findUnique.mockReset();
  mockPrisma.providerProfile.findUnique.mockReset();
  mockPrisma.staffGrant.findFirst.mockReset();
  mockPrisma.transportBookingRecord.findUnique.mockReset();
  mockPrisma.marketplaceListing.findUnique.mockReset();
  mockPrisma.platformSetting.findUnique.mockReset();
  mockPrisma.transportQuoteRecord.findUnique.mockReset();
  mockPrisma.transportQuoteRecord.findFirst.mockReset();
  mockPrisma.transportQuoteRecord.findMany.mockReset();
  mockPrisma.transportQuoteRecord.create.mockReset();
  mockPrisma.transportQuoteRecord.updateMany.mockReset();
  mockPrisma.transportQuoteAudit.findMany.mockReset();
  mockPrisma.transportQuoteAudit.create.mockReset();
  mockPrisma.transportQuoteReceipt.findUnique.mockReset();
  mockPrisma.transportQuoteReceipt.create.mockReset();
  mockPrisma.transportNotificationIntent.findFirst.mockReset();
  mockPrisma.transportNotificationIntent.findUnique.mockReset();
  mockPrisma.transportNotificationIntent.findMany.mockReset();
  mockPrisma.transportNotificationIntent.create.mockReset();
  mockPrisma.transportNotificationIntent.update.mockReset();
  mockPrisma.notification.create.mockReset();
  mockPrisma.$transaction.mockReset();
}

function setupCommon() {
  resetState();
  const records = new Map<string, Record<string, unknown>>();
  const audits: StoredAudit[] = [];
  const receipts = new Map<string, { canonicalPayload: string; result: unknown }>();

  mockHeaders.mockResolvedValue(new Headers());
  mockAuth.api.getSession.mockResolvedValue({ user: { id: "customer-user-1" } });
  mockPrisma.user.findUnique.mockResolvedValue({
    id: "customer-user-1",
    status: "active",
    role: "customer",
  });
  mockPrisma.providerProfile.findUnique.mockResolvedValue(null);
  mockPrisma.transportNotificationIntent.findFirst.mockResolvedValue(null);
  mockPrisma.transportNotificationIntent.findUnique.mockResolvedValue({
    id: "intent_1",
    status: "PENDING",
    attempts: 0,
    recipientUserId: "customer-user-1",
    template: "quote.received",
  });
  mockPrisma.transportNotificationIntent.findMany.mockResolvedValue([]);
  mockPrisma.transportNotificationIntent.create.mockResolvedValue({ id: "intent_1" });
  mockPrisma.transportNotificationIntent.update.mockResolvedValue({});
  mockPrisma.notification.create.mockResolvedValue({ id: "notification_1" });
  mockPrisma.staffGrant.findFirst.mockResolvedValue(null);
  mockPrisma.transportBookingRecord.findUnique.mockResolvedValue(booking());
  mockPrisma.marketplaceListing.findUnique.mockResolvedValue({
    id: "listing-1",
    providerId: "provider-1",
    kind: "FREIGHT_TRANSPORT",
    sectorSlug: "transport",
  });
  mockPrisma.platformSetting.findUnique.mockImplementation(
    async (args: { where: { key: string } }) => {
      const key = args.where.key;
      if (key === "transport.pricing.policy")
        return { value: { policy: pricingPolicy(), approval } };
      if (key === "transport.pricing.route.policy") return { value: routePolicy };
      if (key === "transport.quote.expiry.policy")
        return { value: { approval: "approved", version: "expiry-v1", defaultTtlHours: 24 } };
      return null;
    },
  );

  mockPrisma.transportQuoteReceipt.findUnique.mockImplementation(
    async (args: {
      where: {
        actorId_action_idempotencyKey: {
          actorId: string;
          action: string;
          idempotencyKey: string;
        };
      };
    }) => {
      const id = args.where.actorId_action_idempotencyKey;
      return receipts.get(`${id.actorId}:${id.action}:${id.idempotencyKey}`) ?? null;
    },
  );
  mockPrisma.transportQuoteReceipt.create.mockImplementation(async ({ data }) => {
    receipts.set(`${data.actorId}:${data.action}:${data.idempotencyKey}`, {
      canonicalPayload: data.canonicalPayload,
      result: data.result,
    });
    return data;
  });
  mockPrisma.transportQuoteRecord.findUnique.mockImplementation(
    async (args: { where: { id: string } }) => records.get(args.where.id) ?? null,
  );
  mockPrisma.transportQuoteRecord.findFirst.mockResolvedValue(null);
  mockPrisma.transportQuoteRecord.create.mockImplementation(async ({ data }) => {
    records.set(data.id, data);
    return data;
  });
  mockPrisma.transportQuoteRecord.updateMany.mockResolvedValue({ count: 1 });
  mockPrisma.transportQuoteAudit.create.mockImplementation(async ({ data }) => {
    audits.push(data as StoredAudit);
    return data;
  });
  mockPrisma.transportQuoteAudit.findMany.mockImplementation(
    async (args: { where: { quoteId: string } }) =>
      audits.filter((row) => row.quoteId === args.where.quoteId),
  );
  mockPrisma.$transaction.mockImplementation(async (fn: (tx: unknown) => Promise<unknown>) =>
    fn(mockPrisma),
  );

  return { records, audits, receipts };
}

beforeEach(() => {
  setupCommon();
});

describe("transport quote actor resolution and listing", () => {
  it("reports unauthenticated callers distinctly from inactive users", async () => {
    mockAuth.api.getSession.mockResolvedValue(null);
    expect(await listTransportQuotesForActor()).toEqual({ ok: false, code: "UNAUTHENTICATED" });

    setupCommon();
    mockPrisma.user.findUnique.mockResolvedValue({
      id: "customer-user-1",
      status: "suspended",
      role: "customer",
    });
    expect(await listTransportQuotesForActor()).toEqual({ ok: false, code: "QUOTE_UNAVAILABLE" });
  });

  it("scopes a customer list to their own quotes and exposes the approved proposal only", async () => {
    mockPrisma.transportQuoteRecord.findMany.mockResolvedValue([
      {
        id: "quote-1",
        bookingId: "booking-1",
        customerId: "customer-user-1",
        providerId: "provider-1",
        goodsCategory: "goods",
        vehicleCategory: "vehicle",
        distanceKm: "10.000",
        weightKg: "5.000",
        policyVersion: "transport-policy-v1",
        policyRevision: revision,
        calculationRevision: "transport-calculation-v1",
        version: 1,
        status: "ESTIMATED",
        requestedAt: new Date("2026-11-01T00:00:00.000Z"),
        expiresAt: new Date("2026-11-02T00:00:00.000Z"),
        estimate: null,
        providerProposal: { secret: "provider-private" },
        approvedProposal: null,
        acceptedSnapshot: null,
        audits: [
          {
            sequence: 1,
            action: "REQUEST_QUOTE",
            previousStatus: null,
            resultingStatus: "ESTIMATED",
            actorId: "customer-user-1",
            audience: "CUSTOMER",
            policyRevision: revision,
            recordedAt: new Date("2026-11-01T00:00:00.000Z"),
            reason: null,
          },
        ],
      },
    ]);
    const result = await listTransportQuotesForActor();
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.quotes[0]!.audience).toBe("CUSTOMER");
    expect(result.quotes[0]!.providerProposal).toBeNull();
  });

  it("scopes an approved provider list to bookings they own", async () => {
    mockPrisma.user.findUnique.mockResolvedValue({
      id: "provider-user-1",
      status: "active",
      role: "provider",
    });
    mockPrisma.providerProfile.findUnique.mockResolvedValue({
      id: "provider-1",
      status: "APPROVED",
    });
    mockPrisma.transportQuoteRecord.findMany.mockResolvedValue([
      {
        id: "quote-1",
        bookingId: "booking-1",
        customerId: "customer-user-1",
        providerId: "provider-1",
        goodsCategory: "goods",
        vehicleCategory: "vehicle",
        distanceKm: "10.000",
        weightKg: "5.000",
        policyVersion: "transport-policy-v1",
        policyRevision: revision,
        calculationRevision: "transport-calculation-v1",
        version: 2,
        status: "SUBMITTED",
        requestedAt: new Date("2026-11-01T00:00:00.000Z"),
        expiresAt: new Date("2026-11-02T00:00:00.000Z"),
        estimate: null,
        providerProposal: { secret: "provider-private" },
        approvedProposal: null,
        acceptedSnapshot: null,
        audits: [],
      },
    ]);
    const result = await listTransportQuotesForActor();
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.quotes[0]!.audience).toBe("PROVIDER");
    expect(result.quotes[0]!.providerProposal).toEqual({ secret: "provider-private" });
    expect(mockPrisma.transportQuoteRecord.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          OR: [{ customerId: "provider-user-1" }, { booking: { providerId: "provider-1" } }],
        },
      }),
    );
  });

  it("gives operations a global view with audit reasons", async () => {
    mockPrisma.user.findUnique.mockResolvedValue({
      id: "ops-user-1",
      status: "active",
      role: "super_admin",
    });
    mockAuth.api.getSession.mockResolvedValue({ user: { id: "ops-user-1" } });
    mockPrisma.transportQuoteRecord.findMany.mockResolvedValue([
      {
        id: "quote-1",
        bookingId: "booking-1",
        customerId: "customer-user-1",
        providerId: "provider-1",
        goodsCategory: "goods",
        vehicleCategory: "vehicle",
        distanceKm: "10.000",
        weightKg: "5.000",
        policyVersion: "transport-policy-v1",
        policyRevision: revision,
        calculationRevision: "transport-calculation-v1",
        version: 2,
        status: "REJECTED",
        requestedAt: new Date("2026-11-01T00:00:00.000Z"),
        expiresAt: new Date("2026-11-02T00:00:00.000Z"),
        estimate: null,
        providerProposal: { secret: "provider-private" },
        approvedProposal: null,
        acceptedSnapshot: null,
        audits: [
          {
            sequence: 1,
            action: "REJECT_PROVIDER_QUOTE",
            previousStatus: "SUBMITTED",
            resultingStatus: "REJECTED",
            actorId: "ops-user-1",
            audience: "OPERATIONS",
            policyRevision: revision,
            recordedAt: new Date("2026-11-01T00:00:00.000Z"),
            reason: "synthetic policy rejection",
          },
        ],
      },
    ]);
    const result = await listTransportQuotesForActor();
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.quotes[0]!.audience).toBe("OPERATIONS");
    expect(result.quotes[0]!.history[0]).toMatchObject({ reason: "synthetic policy rejection" });
  });
});

describe("requestTransportQuote authorization boundary", () => {
  it("rejects malformed input", async () => {
    expect(await requestTransportQuote({ bookingId: "" })).toEqual({
      ok: false,
      code: "INVALID_INPUT",
    });
  });

  it("rejects callers without an active customer account", async () => {
    mockPrisma.user.findUnique.mockResolvedValue(null);
    expect(
      await requestTransportQuote({
        bookingId: "booking-1",
        goodsCategory: "synthetic-goods",
        idempotencyKey,
      }),
    ).toEqual({ ok: false, code: "QUOTE_UNAVAILABLE" });
  });

  it("denies requests for a booking owned by another customer", async () => {
    mockPrisma.transportBookingRecord.findUnique.mockResolvedValue({
      ...booking(),
      customerId: "someone-else",
    });
    expect(
      await requestTransportQuote({
        bookingId: "booking-1",
        goodsCategory: "synthetic-goods",
        idempotencyKey,
      }),
    ).toEqual({ ok: false, code: "QUOTE_UNAVAILABLE" });
  });

  it("rejects client-supplied distance that disagrees with the authoritative route", async () => {
    expect(
      await requestTransportQuote({
        bookingId: "booking-1",
        goodsCategory: "synthetic-goods",
        idempotencyKey,
        distanceKm: "999",
      }),
    ).toEqual({ ok: false, code: "NOT_ALLOWED" });
  });

  it("creates an authoritative BDT estimate through the composition root", async () => {
    const result = await requestTransportQuote({
      bookingId: "booking-1",
      goodsCategory: "synthetic-goods",
      idempotencyKey,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const quote = result.quote as {
      status: string;
      estimate: { total: { amount: string; currency: string } } | null;
    };
    expect(quote.status).toBe("ESTIMATED");
    expect(quote.estimate?.total).toEqual({ amount: "131.25", currency: "BDT" });
    expect(mockPrisma.transportQuoteRecord.create).toHaveBeenCalledTimes(1);
  });
});

describe("cross-provider isolation and retrieval", () => {
  it("denies a provider that does not own the booking from submitting a quote", async () => {
    const created = await requestTransportQuote({
      bookingId: "booking-1",
      goodsCategory: "synthetic-goods",
      idempotencyKey,
    });
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    const quoteId = (created.quote as { id: string }).id;

    mockAuth.api.getSession.mockResolvedValue({ user: { id: "provider-2-user" } });
    mockPrisma.user.findUnique.mockResolvedValue({
      id: "provider-2-user",
      status: "active",
      role: "provider",
    });
    mockPrisma.providerProfile.findUnique.mockResolvedValue({
      id: "provider-2",
      status: "APPROVED",
    });

    expect(
      await submitProviderQuote(quoteId, {
        expectedVersion: 1,
        idempotencyKey: "synthetic-provider-idempotency-0001",
        proposal: { proposals: [] },
      }),
    ).toEqual({ ok: false, code: "QUOTE_UNAVAILABLE" });
  });

  it("rejects malformed and foreign quote retrieval without leaking existence", async () => {
    expect(await getTransportQuote("")).toEqual({ ok: false, code: "INVALID_INPUT" });
    mockPrisma.transportQuoteRecord.findUnique.mockResolvedValue(null);
    expect(await getTransportQuote("quote-does-not-exist")).toEqual({
      ok: false,
      code: "QUOTE_UNAVAILABLE",
    });
  });
});
