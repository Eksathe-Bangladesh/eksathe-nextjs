import { afterEach, beforeEach, describe, expect, it, setSystemTime, vi, mock } from "bun:test";

const mockPrisma = {
  platformSetting: { findUnique: vi.fn() },
  user: { findUnique: vi.fn() },
  transportBookingRecord: { findUnique: vi.fn() },
};
const mockAuth = { api: { getSession: vi.fn() } };
const mockHeaders = vi.fn(async () => new Headers());

void vi.mock("@/lib/auth", () => ({ auth: mockAuth }));
void vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));
void vi.mock("next/headers", () => ({ headers: mockHeaders }));
void mock.module("server-only", () => ({}));

const {
  getTransportPricingPolicy,
  getTransportRouteDistancePolicy,
  getTransportQuoteExpiryPolicy,
  getProviderPricingConstraint,
  resolveAuthoritativeRouteDistance,
  calculateBookingEstimate,
} = await import("./transport-pricing-server");

const now = "2026-11-01T00:00:00.000Z";
const revision = "policy-revision-1";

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

const booking = {
  id: "booking-1",
  customerId: "customer-user-1",
  provider: { id: "provider-1", userId: "provider-user-1", status: "APPROVED" },
  journey: {
    pickup: "dhaka",
    destination: "  chattogram ",
    window: { start: "2026-12-10T00:00:00.000Z", end: "2026-12-11T00:00:00.000Z" },
    cargoDescription: "synthetic cargo",
    weightKg: "5.000",
    volumeM3: null,
    passengers: null,
    vehicleClass: "synthetic-vehicle",
  },
};

function resetMocks() {
  mockAuth.api.getSession.mockReset();
  mockHeaders.mockReset();
  mockPrisma.platformSetting.findUnique.mockReset();
  mockPrisma.user.findUnique.mockReset();
  mockPrisma.transportBookingRecord.findUnique.mockReset();
}

function installSettings(overrides: { pricing?: unknown; route?: unknown } = {}) {
  mockPrisma.platformSetting.findUnique.mockImplementation(
    async (args: { where: { key: string } }) => {
      const key = args.where.key;
      if (key === "transport.pricing.policy")
        return { value: overrides.pricing ?? { policy: pricingPolicy(), approval } };
      if (key === "transport.pricing.route.policy")
        return { value: overrides.route ?? routePolicy };
      if (key === "transport.quote.expiry.policy")
        return { value: { approval: "approved", version: "expiry-v1", defaultTtlHours: 24 } };
      return null;
    },
  );
}

beforeEach(() => {
  resetMocks();
  setSystemTime(new Date(now));
  mockHeaders.mockResolvedValue(new Headers());
  mockAuth.api.getSession.mockResolvedValue({ user: { id: "customer-user-1" } });
  mockPrisma.user.findUnique.mockResolvedValue({ id: "customer-user-1", status: "active" });
  mockPrisma.transportBookingRecord.findUnique.mockResolvedValue(booking);
  installSettings();
});

afterEach(() => setSystemTime());

describe("transport pricing policy resolution", () => {
  it("returns the validated policy and raw approval for an approved setting", async () => {
    const result = await getTransportPricingPolicy(mockPrisma as never, now);
    expect(result?.policy.revision).toBe(revision);
    expect(result?.policy.scope.kind).toBe("DEFAULT");
    expect(result?.rawApproval).toEqual(approval);
  });

  it("fails closed on a malformed wrapper or non-approved approval", async () => {
    mockPrisma.platformSetting.findUnique.mockResolvedValue({ value: { policy: pricingPolicy() } });
    expect(await getTransportPricingPolicy(mockPrisma as never, now)).toBeNull();

    installSettings({
      pricing: { policy: pricingPolicy(), approval: { ...approval, status: "DRAFT" } },
    });
    expect(await getTransportPricingPolicy(mockPrisma as never, now)).toBeNull();
  });

  it("resolves authoritative route distance with normalized place matching", async () => {
    const parsed = await getTransportRouteDistancePolicy(mockPrisma as never);
    expect(parsed?.version).toBe("route-v1");
    expect(resolveAuthoritativeRouteDistance(parsed!, " dhaka ", "CHATTOGRAM")).toBe("10.000");
    expect(resolveAuthoritativeRouteDistance(parsed!, "Dhaka", "Sylhet")).toBeNull();
  });

  it("resolves quote expiry and rejects an unsupported mode", async () => {
    const expiry = await getTransportQuoteExpiryPolicy(mockPrisma as never);
    expect(expiry?.resolve({ now, mode: "TRANSPORT_QUOTE" })).toBe("2026-11-02T00:00:00.000Z");
    expect(() => expiry!.resolve({ now, mode: "OTHER" })).toThrow();
  });

  it("honors a provider-specific constraint only when enabled for that provider", async () => {
    mockPrisma.platformSetting.findUnique.mockImplementation(
      async (args: { where: { key: string } }) => {
        if (args.where.key === "transport.pricing.provider.constraint.provider-1")
          return {
            value: {
              providerId: "provider-1",
              policyVersion: "transport-policy-v1",
              policyRevision: revision,
              enabled: true,
              effectiveFrom: "2026-01-01T00:00:00Z",
              effectiveUntil: null,
              allowedAdjustments: ["BASE_FARE"],
              bounds: {
                baseFare: {
                  minimum: { amount: "90", currency: "BDT" },
                  maximum: { amount: "120", currency: "BDT" },
                },
                distanceRate: {
                  minimum: { amount: "2.50", currency: "BDT" },
                  maximum: { amount: "2.50", currency: "BDT" },
                },
                weightRate: {
                  minimum: { amount: "1.25", currency: "BDT" },
                  maximum: { amount: "1.25", currency: "BDT" },
                },
              },
            },
          };
        return null;
      },
    );
    expect(
      (await getProviderPricingConstraint("provider-1", mockPrisma as never))?.providerId,
    ).toBe("provider-1");
    expect(await getProviderPricingConstraint("provider-2", mockPrisma as never)).toBeNull();
  });
});

describe("calculateBookingEstimate", () => {
  it("rejects unauthenticated callers without touching pricing data", async () => {
    mockAuth.api.getSession.mockResolvedValue(null);
    expect(
      await calculateBookingEstimate({
        bookingId: "booking-1",
        goodsCategory: "synthetic-goods",
      }),
    ).toEqual({ ok: false, code: "UNAUTHENTICATED" });
  });

  it("rejects malformed input before authorization", async () => {
    expect(await calculateBookingEstimate({ bookingId: "", goodsCategory: "" })).toEqual({
      ok: false,
      code: "INVALID_INPUT",
    });
  });

  it("denies cross-tenant estimates and missing bookings without leaking existence", async () => {
    mockPrisma.transportBookingRecord.findUnique.mockResolvedValue({
      ...booking,
      customerId: "someone-else",
      provider: { id: "provider-x", userId: "provider-x-user", status: "APPROVED" },
    });
    expect(
      await calculateBookingEstimate({ bookingId: "booking-1", goodsCategory: "synthetic-goods" }),
    ).toEqual({ ok: false, code: "PRICING_UNAVAILABLE" });

    mockPrisma.transportBookingRecord.findUnique.mockResolvedValue(null);
    expect(
      await calculateBookingEstimate({ bookingId: "booking-1", goodsCategory: "synthetic-goods" }),
    ).toEqual({ ok: false, code: "PRICING_UNAVAILABLE" });
  });

  it("rejects tampered distance, weight, or vehicle selectors", async () => {
    const result = await calculateBookingEstimate({
      bookingId: "booking-1",
      goodsCategory: "synthetic-goods",
      distanceKm: "999",
    });
    expect(result).toEqual({ ok: false, code: "NOT_ALLOWED" });
  });

  it("computes an authoritative, itemized BDT estimate owned by the caller", async () => {
    const result = await calculateBookingEstimate({
      bookingId: "booking-1",
      goodsCategory: "synthetic-goods",
      vehicleCategory: "synthetic-vehicle",
      distanceKm: "10",
      weightKg: "5",
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.estimate.currency).toBe("BDT");
    expect(result.estimate.distanceKm).toBe("10.000");
    expect(result.estimate.weightKg).toBe("5.000");
    expect(result.estimate.total).toEqual({ amount: "131.25", currency: "BDT" });
    expect(result.estimate.baseFare).toEqual({ amount: "100.00", currency: "BDT" });
    expect(result.estimate.policyRevision).toBe(revision);
  });

  it("fails closed when the pricing policy or route policy is unavailable", async () => {
    installSettings({ pricing: null });
    mockPrisma.platformSetting.findUnique.mockImplementation(
      async (args: { where: { key: string } }) =>
        args.where.key === "transport.pricing.route.policy" ? { value: routePolicy } : null,
    );
    expect(
      await calculateBookingEstimate({ bookingId: "booking-1", goodsCategory: "synthetic-goods" }),
    ).toEqual({ ok: false, code: "PRICING_UNAVAILABLE" });
  });
});
