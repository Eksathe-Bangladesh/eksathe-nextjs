import { describe, expect, it } from "bun:test";

import {
  calculateTransportFare,
  resolveTransportPricingRule,
  transportPricingModeSchema,
  validateTransportPricingPolicy,
  type TransportPricingPolicyInput,
  type TrustedTransportPricingApproval,
} from "./transport-pricing";

const now = "2026-11-01T00:00:00.000Z";
const policy = (): TransportPricingPolicyInput => ({
  scope: { kind: "DEFAULT" },
  version: "synthetic-pricing-v1",
  revision: "revision-1",
  effectiveFrom: "2026-10-01T00:00:00Z",
  effectiveUntil: "2026-12-01T00:00:00Z",
  rules: [
    {
      goodsCategory: "synthetic-goods",
      vehicleCategory: "synthetic-vehicle",
      mode: "ESTIMATE",
      baseFare: { amount: "0", currency: "BDT" },
      minimumFare: { amount: "0", currency: "BDT" },
      distancePricing: { kind: "PER_UNIT", ratePerUnit: { amount: "0", currency: "BDT" } },
      weightPricing: { kind: "PER_UNIT", ratePerUnit: { amount: "0", currency: "BDT" } },
      deliveryFees: [charge("synthetic-delivery-fee", "DELIVERY_FEE")],
      additionalCharges: [charge("synthetic-charge", "OTHER")],
    },
  ],
  calculationRevision: "calculation-1",
  calculation: {
    revision: "calculation-1",
    formula: "BASE_PLUS_DIMENSIONS_AND_CHARGES",
    dimensionCombination: "SUM",
    minimumFareBasis: "BASE_AND_DIMENSIONS",
    rounding: "HALF_UP",
  },
});
const charge = (code: string, kind: "DELIVERY_FEE" | "OTHER") => ({
  code,
  kind,
  enabled: true,
  policyRevision: "revision-1",
  approvalStatus: "APPROVED" as const,
  effectiveFrom: "2026-10-01T00:00:00Z",
  effectiveUntil: null,
  appliesToGoodsCategories: ["synthetic-goods"],
  appliesToVehicleCategories: ["synthetic-vehicle"],
  minimumDistanceKm: null,
  maximumDistanceKm: null,
  minimumWeightKg: null,
  maximumWeightKg: null,
  calculation: { kind: "FIXED" as const, amount: { amount: "0", currency: "BDT" } },
});
const approval = (): TrustedTransportPricingApproval => ({
  status: "APPROVED",
  policyVersion: "synthetic-pricing-v1",
  revision: "revision-1",
  calculationRevision: "calculation-1",
  approvedBy: "synthetic-approver",
  approvedAt: "2026-10-01T00:00:00Z",
});

describe("transport pricing policy contract", () => {
  it("supports estimate, fixed, and confirmation-required modes", () => {
    for (const mode of ["ESTIMATE", "FIXED", "CONFIRMATION_REQUIRED"] as const) {
      expect(transportPricingModeSchema.parse(mode)).toBe(mode);
      const candidate = policy();
      candidate.rules[0]!.mode = mode;
      expect(validateTransportPricingPolicy(candidate, approval(), now).rules[0]?.mode).toBe(mode);
    }
  });

  it("validates and freezes category, distance, weight, fare, fee, and charge policy", () => {
    const validated = validateTransportPricingPolicy(policy(), approval(), now);
    const rule = resolveTransportPricingRule(validated, {
      goodsCategory: "synthetic-goods",
      vehicleCategory: "synthetic-vehicle",
    });

    expect(rule.baseFare).toEqual({ amount: "0.00", currency: "BDT" });
    expect(rule.minimumFare).toEqual({ amount: "0.00", currency: "BDT" });
    expect(rule.distancePricing.kind).toBe("PER_UNIT");
    expect(rule.weightPricing.kind).toBe("PER_UNIT");
    expect(rule.deliveryFees[0]?.calculation.kind).toBe("FIXED");
    expect(rule.additionalCharges[0]?.calculation.kind).toBe("FIXED");
    expect(Object.isFrozen(validated)).toBe(true);
    expect(Object.isFrozen(rule.additionalCharges[0]?.calculation)).toBe(true);
  });

  it("requires trusted approval matching the exact policy revision", () => {
    expect(() => validateTransportPricingPolicy(policy(), null, now)).toThrow(
      "Transport pricing policy unavailable",
    );
    expect(() =>
      validateTransportPricingPolicy(policy(), { ...approval(), status: "DRAFT" }, now),
    ).toThrow("Transport pricing policy unavailable");
    expect(() =>
      validateTransportPricingPolicy(policy(), { ...approval(), revision: "stale-revision" }, now),
    ).toThrow("Transport pricing policy unavailable");
    expect(() =>
      validateTransportPricingPolicy(policy(), { ...approval(), policyVersion: "other" }, now),
    ).toThrow("Transport pricing policy unavailable");
    expect(() =>
      validateTransportPricingPolicy(
        policy(),
        { ...approval(), approvedAt: "2026-12-01T00:00:00Z" },
        now,
      ),
    ).toThrow("Transport pricing policy unavailable");
  });

  it("enforces inclusive start and exclusive end effective dates", () => {
    const value = policy();
    expect(validateTransportPricingPolicy(value, approval(), "2026-10-01T00:00:00Z").version).toBe(
      value.version,
    );
    expect(() => validateTransportPricingPolicy(value, approval(), "2026-12-01T00:00:00Z")).toThrow(
      "Transport pricing policy unavailable",
    );
    expect(() => validateTransportPricingPolicy(value, approval(), "2026-09-30T23:59:59Z")).toThrow(
      "Transport pricing policy unavailable",
    );
  });

  it("fails closed on missing, malformed, ambiguous, or non-BDT policy terms", () => {
    const invalidPolicies: unknown[] = [
      null,
      { ...policy(), revision: "" },
      { ...policy(), effectiveUntil: "2026-09-01T00:00:00Z" },
      { ...policy(), rules: [] },
      {
        ...policy(),
        rules: [policy().rules[0], policy().rules[0]],
      },
      {
        ...policy(),
        rules: [{ ...policy().rules[0], baseFare: { amount: "1", currency: "USD" } }],
      },
      {
        ...policy(),
        rules: [
          {
            ...policy().rules[0],
            additionalCharges: [
              ...policy().rules[0].additionalCharges,
              ...policy().rules[0].additionalCharges,
            ],
          },
        ],
      },
    ];
    for (const input of invalidPolicies)
      expect(() => validateTransportPricingPolicy(input, approval(), now)).toThrow(
        "Transport pricing policy unavailable",
      );
  });

  it("uses strict decimal BDT validation for every monetary term", () => {
    const invalidAmounts = [
      { amount: 1, currency: "BDT" },
      { amount: "1.001", currency: "BDT" },
      { amount: "1", currency: "USD" },
    ];
    const fields = [
      "baseFare",
      "minimumFare",
      "distancePricing",
      "weightPricing",
      "deliveryFees",
      "additionalCharge",
    ] as const;

    for (const field of fields) {
      for (const invalidAmount of invalidAmounts) {
        const candidate = policy();
        if (field === "deliveryFees") {
          Object.assign(candidate.rules[0]!.deliveryFees[0]!, {
            calculation: { kind: "FIXED", amount: invalidAmount },
          });
        } else if (field === "additionalCharge") {
          Object.assign(candidate.rules[0]!.additionalCharges[0]!, {
            calculation: { kind: "FIXED", amount: invalidAmount },
          });
        } else if (field === "distancePricing") {
          Object.assign(candidate.rules[0], {
            distancePricing: { kind: "PER_UNIT", ratePerUnit: invalidAmount },
          });
        } else if (field === "weightPricing") {
          Object.assign(candidate.rules[0], {
            weightPricing: { kind: "PER_UNIT", ratePerUnit: invalidAmount },
          });
        } else {
          Object.assign(candidate.rules[0], { [field]: invalidAmount });
        }
        expect(() => validateTransportPricingPolicy(candidate, approval(), now)).toThrow(
          "Transport pricing policy unavailable",
        );
      }
    }
  });

  it("denies unmatched categories and malformed lookup input", () => {
    const validated = validateTransportPricingPolicy(policy(), approval(), now);
    expect(() =>
      resolveTransportPricingRule(validated, {
        goodsCategory: "unconfigured-goods",
        vehicleCategory: "synthetic-vehicle",
      }),
    ).toThrow("Transport pricing rule unavailable");
    expect(() =>
      resolveTransportPricingRule(validated, { goodsCategory: "", vehicleCategory: "vehicle" }),
    ).toThrow("Transport pricing rule unavailable");
  });

  it("calculates exact distance, weight, base, and minimum fare under the injected formula", () => {
    const candidate = policy();
    Object.assign(candidate.rules[0]!, {
      baseFare: { amount: "1", currency: "BDT" },
      minimumFare: { amount: "5", currency: "BDT" },
      distancePricing: {
        kind: "PER_UNIT",
        ratePerUnit: { amount: "1", currency: "BDT" },
      },
      weightPricing: {
        kind: "PER_UNIT",
        ratePerUnit: { amount: "0.25", currency: "BDT" },
      },
    });
    const result = calculateTransportFare({
      policy: validateTransportPricingPolicy(candidate, approval(), now),
      evaluatedAt: now,
      goodsCategory: "synthetic-goods",
      vehicleCategory: "synthetic-vehicle",
      distanceKm: "2",
      weightKg: "4",
    });
    expect(result.distanceFare).toEqual({ amount: "2.00", currency: "BDT" });
    expect(result.weightFare).toEqual({ amount: "1.00", currency: "BDT" });
    expect(result.minimumFareApplied).toBe(true);
    expect(result.total).toEqual({ amount: "5.00", currency: "BDT" });
    expect(Object.isFrozen(result.charges)).toBe(true);
  });

  it("uses approved progressive distance slabs and the explicit rounding rule", () => {
    const candidate = policy();
    candidate.rules[0]!.distancePricing = {
      kind: "SLABS",
      method: "PROGRESSIVE",
      slabs: [
        { fromInclusive: "0", untilExclusive: "1", ratePerUnit: { amount: "1", currency: "BDT" } },
        { fromInclusive: "1", untilExclusive: null, ratePerUnit: { amount: "2", currency: "BDT" } },
      ],
    };
    candidate.calculation.rounding = "HALF_UP";
    const result = calculateTransportFare({
      policy: validateTransportPricingPolicy(candidate, approval(), now),
      evaluatedAt: now,
      goodsCategory: "synthetic-goods",
      vehicleCategory: "synthetic-vehicle",
      distanceKm: "2",
      weightKg: "0",
    });
    expect(result.distanceFare).toEqual({ amount: "3.00", currency: "BDT" });
  });

  it("calculates weight slabs and resolves independent goods and vehicle pairs", () => {
    const candidate = policy();
    candidate.rules[0]!.weightPricing = {
      kind: "SLABS",
      method: "SINGLE_TIER",
      slabs: [
        { fromInclusive: "0", untilExclusive: "5", ratePerUnit: { amount: "1", currency: "BDT" } },
        { fromInclusive: "5", untilExclusive: null, ratePerUnit: { amount: "2", currency: "BDT" } },
      ],
    };
    candidate.rules.push({
      ...candidate.rules[0]!,
      goodsCategory: "other-goods",
      vehicleCategory: "other-vehicle",
      baseFare: { amount: "7", currency: "BDT" },
      deliveryFees: [],
      additionalCharges: [],
    });
    const validated = validateTransportPricingPolicy(candidate, approval(), now);
    const result = calculateTransportFare({
      policy: validated,
      evaluatedAt: now,
      goodsCategory: "synthetic-goods",
      vehicleCategory: "synthetic-vehicle",
      distanceKm: "0",
      weightKg: "5",
    });
    expect(result.weightFare).toEqual({ amount: "10.00", currency: "BDT" });
    expect(
      resolveTransportPricingRule(validated, {
        goodsCategory: "other-goods",
        vehicleCategory: "other-vehicle",
      }).baseFare,
    ).toEqual({ amount: "7.00", currency: "BDT" });
    expect(() =>
      resolveTransportPricingRule(validated, {
        goodsCategory: "other-goods",
        vehicleCategory: "synthetic-vehicle",
      }),
    ).toThrow("Transport pricing rule unavailable");
  });

  it("applies charge enablement, approvals, dates, categories, and calculation method", () => {
    const candidate = policy();
    const enabledCharge = charge("enabled-charge", "OTHER");
    Object.assign(enabledCharge, {
      minimumDistanceKm: "2",
      maximumWeightKg: "10",
      calculation: { kind: "PER_KM", rate: { amount: "0.50", currency: "BDT" } },
    });
    const disabledCharge = {
      ...charge("disabled-charge", "OTHER"),
      enabled: false,
      approvalStatus: "DRAFT" as const,
    };
    candidate.rules[0]!.additionalCharges = [enabledCharge, disabledCharge];
    const result = calculateTransportFare({
      policy: validateTransportPricingPolicy(candidate, approval(), now),
      evaluatedAt: now,
      goodsCategory: "synthetic-goods",
      vehicleCategory: "synthetic-vehicle",
      distanceKm: "2",
      weightKg: "0",
    });
    const active = result.charges.find((line) => line.code === "enabled-charge");
    expect(result.charges.map((line) => line.code)).toEqual([
      "synthetic-delivery-fee",
      "enabled-charge",
    ]);
    expect(active?.amount).toEqual({ amount: "1.00", currency: "BDT" });

    const belowApplicability = calculateTransportFare({
      policy: validateTransportPricingPolicy(candidate, approval(), now),
      evaluatedAt: now,
      goodsCategory: "synthetic-goods",
      vehicleCategory: "synthetic-vehicle",
      distanceKm: "1.999",
      weightKg: "0",
    });
    expect(belowApplicability.charges.map((line) => line.code)).toEqual(["synthetic-delivery-fee"]);

    const wrongCategoryPolicy = policy();
    wrongCategoryPolicy.rules[0]!.additionalCharges = [
      { ...enabledCharge, appliesToGoodsCategories: ["other-goods"] },
    ];
    const wrongCategory = calculateTransportFare({
      policy: validateTransportPricingPolicy(wrongCategoryPolicy, approval(), now),
      evaluatedAt: now,
      goodsCategory: "synthetic-goods",
      vehicleCategory: "synthetic-vehicle",
      distanceKm: "2",
      weightKg: "0",
    });
    expect(wrongCategory.charges.map((line) => line.code)).toEqual(["synthetic-delivery-fee"]);
  });

  it("rejects gaps and unbounded overlaps in configured slabs", () => {
    const candidate = policy();
    candidate.rules[0]!.distancePricing = {
      kind: "SLABS",
      method: "SINGLE_TIER",
      slabs: [
        { fromInclusive: "0", untilExclusive: "1", ratePerUnit: { amount: "0", currency: "BDT" } },
        { fromInclusive: "2", untilExclusive: null, ratePerUnit: { amount: "0", currency: "BDT" } },
      ],
    };
    expect(() => validateTransportPricingPolicy(candidate, approval(), now)).toThrow(
      "Transport pricing policy unavailable",
    );
  });
});
