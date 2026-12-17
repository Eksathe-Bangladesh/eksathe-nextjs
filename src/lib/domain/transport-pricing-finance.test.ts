import { describe, expect, it } from "bun:test";

import {
  addBdtMoney,
  calculateBdtPercentage,
  multiplyBdtMoneyByQuantity,
  subtractBdtMoney,
} from "./logistics-pricing";
import {
  validateTransportPricingPolicy,
  type TransportPricingPolicyInput,
} from "./transport-pricing";
import {
  assertPricingGrant,
  calculateTransportCommission,
  cancellationDecisionPolicySchema,
  createTransportCodRecord,
  decideProviderQuotation,
  decideTransportCancellation,
  projectTransportCodRecord,
  providerPricingConstraintSchema,
  reconcileTransportCod,
  recordTransportSettlementStatus,
  transportCodInputSchema,
  transportFinancialCommitSchema,
  transportPricingAdminCommandSchema,
  validateProviderPricingProposal,
  validateTransportCommissionPolicy,
  type TrustedPricingGrant,
} from "./transport-pricing-finance";

const now = "2026-11-01T00:00:00.000Z";
const idempotencyKey = "synthetic-idempotency-key-001";
const grant = (
  action: string,
  resourceId: string | null,
  policyRevision = "revision-1",
): TrustedPricingGrant => ({
  allowed: true,
  actorId: "synthetic-actor",
  action,
  resourceId,
  policyRevision,
  authorizationRevision: "auth-revision-1",
});
const policyInput = (): TransportPricingPolicyInput => ({
  scope: { kind: "DEFAULT" },
  version: "synthetic-policy-v1",
  revision: "revision-1",
  calculationRevision: "calc-rev-1",
  calculation: {
    revision: "calc-rev-1",
    formula: "BASE_PLUS_DIMENSIONS_AND_CHARGES",
    dimensionCombination: "SUM",
    minimumFareBasis: "BASE_AND_DIMENSIONS",
    rounding: "HALF_UP",
  },
  effectiveFrom: "2026-10-01T00:00:00Z",
  effectiveUntil: "2026-12-01T00:00:00Z",
  rules: [
    {
      goodsCategory: "synthetic-goods",
      vehicleCategory: "synthetic-vehicle",
      mode: "FIXED",
      baseFare: { amount: "100.00", currency: "BDT" },
      minimumFare: { amount: "100.00", currency: "BDT" },
      distancePricing: { kind: "PER_UNIT", ratePerUnit: { amount: "2.50", currency: "BDT" } },
      weightPricing: { kind: "PER_UNIT", ratePerUnit: { amount: "1.25", currency: "BDT" } },
      deliveryFees: [],
      additionalCharges: [],
    },
  ],
});
const approvedPricing = () =>
  validateTransportPricingPolicy(
    policyInput(),
    {
      status: "APPROVED",
      policyVersion: "synthetic-policy-v1",
      revision: "revision-1",
      calculationRevision: "calc-rev-1",
      approvedBy: "synthetic-admin",
      approvedAt: "2026-10-01T00:00:00Z",
    },
    now,
  );
const fare = () => ({
  policyVersion: "synthetic-policy-v1",
  policyRevision: "revision-1",
  calculationRevision: "calc-rev-1",
  dimensionCombination: "SUM" as const,
  goodsCategory: "synthetic-goods",
  vehicleCategory: "synthetic-vehicle",
  mode: "FIXED" as const,
  evaluatedAt: now,
  distanceKm: "10.000",
  weightKg: "5.000",
  baseFare: { amount: "100.00", currency: "BDT" as const },
  distanceFare: { amount: "25.00", currency: "BDT" as const },
  weightFare: { amount: "6.25", currency: "BDT" as const },
  dimensions: { amount: "31.25", currency: "BDT" as const },
  coreFare: { amount: "131.25", currency: "BDT" as const },
  minimumFareApplied: false,
  charges: [],
  total: { amount: "131.25", currency: "BDT" as const },
  currency: "BDT" as const,
});

describe("transport pricing finance foundation", () => {
  it("performs exact BDT arithmetic with explicit rounding", () => {
    expect(
      addBdtMoney({ amount: "0.10", currency: "BDT" }, { amount: "0.20", currency: "BDT" }),
    ).toEqual({ amount: "0.30", currency: "BDT" });
    expect(
      subtractBdtMoney({ amount: "1.00", currency: "BDT" }, { amount: "0.10", currency: "BDT" }),
    ).toEqual({ amount: "0.90", currency: "BDT" });
    expect(
      multiplyBdtMoneyByQuantity({ amount: "0.01", currency: "BDT" }, "0.5", "HALF_UP"),
    ).toEqual({ amount: "0.01", currency: "BDT" });
    expect(calculateBdtPercentage({ amount: "100.01", currency: "BDT" }, "125", "HALF_UP")).toEqual(
      { amount: "1.25", currency: "BDT" },
    );
    expect(() =>
      subtractBdtMoney({ amount: "1", currency: "BDT" }, { amount: "2", currency: "BDT" }),
    ).toThrow();
  });

  it("fails closed on missing, wrong-action, wrong-resource, or wrong-revision grants", () => {
    expect(() =>
      assertPricingGrant(null, {
        action: "RECORD_COD",
        resourceId: "txn-1",
        policyRevision: "revision-1",
      }),
    ).toThrow("Pricing operation unavailable");
    expect(() =>
      assertPricingGrant(grant("UPDATE_SETTLEMENT", "txn-1"), {
        actorId: "synthetic-actor",
        action: "RECORD_COD",
        resourceId: "txn-1",
        policyRevision: "revision-1",
      }),
    ).toThrow("Pricing operation unavailable");
    expect(() =>
      assertPricingGrant(grant("RECORD_COD", "txn-2"), {
        action: "RECORD_COD",
        resourceId: "txn-1",
        policyRevision: "revision-1",
      }),
    ).toThrow("Pricing operation unavailable");
  });

  it("validates admin policy commands and requires reasons for rejection/deactivation", () => {
    const base = {
      policyId: "pricing-policy-1",
      expectedVersion: 1,
      idempotencyKey,
      reason: null,
      policy: policyInput(),
    };
    expect(
      transportPricingAdminCommandSchema.safeParse({ ...base, action: "UPDATE" }).success,
    ).toBe(true);
    expect(
      transportPricingAdminCommandSchema.safeParse({ ...base, action: "REJECT" }).success,
    ).toBe(false);
    expect(
      transportPricingAdminCommandSchema.safeParse({
        ...base,
        action: "DEACTIVATE",
        reason: "approved synthetic reason",
      }).success,
    ).toBe(true);
    expect(
      transportPricingAdminCommandSchema.safeParse({
        ...base,
        action: "CREATE",
        policyId: null,
        expectedVersion: 0,
      }).success,
    ).toBe(true);
  });

  it("bounds provider proposals to approved policy and permitted adjustments", () => {
    const constraint = providerPricingConstraintSchema.parse({
      providerId: "synthetic-actor",
      policyVersion: "synthetic-policy-v1",
      policyRevision: "revision-1",
      enabled: true,
      effectiveFrom: "2026-10-01T00:00:00Z",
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
    });
    const input = {
      quoteId: "quote-1",
      providerId: "synthetic-actor",
      bookingId: "booking-1",
      idempotencyKey,
      policyVersion: "synthetic-policy-v1",
      policyRevision: "revision-1",
      proposals: [
        {
          goodsCategory: "synthetic-goods",
          vehicleCategory: "synthetic-vehicle",
          baseFare: { amount: "110", currency: "BDT" },
          distanceRate: { amount: "2.50", currency: "BDT" },
          weightRate: { amount: "1.25", currency: "BDT" },
        },
      ],
    };
    const quotation = validateProviderPricingProposal(input, {
      policy: approvedPricing(),
      constraint,
      grant: grant("SUBMIT_PROVIDER_QUOTE", "booking-1"),
      now,
    });
    expect(quotation.status).toBe("SUBMITTED");
    const approved = decideProviderQuotation({
      quotation,
      decision: "APPROVE",
      grant: grant("APPROVE_PROVIDER_QUOTE", "quote-1"),
      actorId: "synthetic-actor",
      reason: null,
      approvedAt: now,
    });
    expect(approved.status).toBe("APPROVED");
    expect(approved.approvedSnapshot).toHaveLength(1);
    expect(() =>
      decideProviderQuotation({
        quotation,
        decision: "REJECT",
        grant: grant("REJECT_PROVIDER_QUOTE", "quote-1"),
        actorId: "synthetic-actor",
        reason: " ",
        approvedAt: now,
      }),
    ).toThrow();
    expect(
      decideProviderQuotation({
        quotation,
        decision: "REJECT",
        grant: grant("REJECT_PROVIDER_QUOTE", "quote-1"),
        actorId: "synthetic-actor",
        reason: "synthetic policy rejection",
        approvedAt: now,
      }).status,
    ).toBe("REJECTED");
    // The function receives input as its first argument; exercise denial with an altered proposal.
    expect(() =>
      validateProviderPricingProposal(
        {
          ...input,
          proposals: [{ ...input.proposals[0]!, baseFare: { amount: "121", currency: "BDT" } }],
        },
        {
          policy: approvedPricing(),
          constraint,
          grant: grant("SUBMIT_PROVIDER_QUOTE", "booking-1"),
          now,
        },
      ),
    ).toThrow("Provider quotation outside approved policy");
    expect(() =>
      validateProviderPricingProposal(input, {
        policy: approvedPricing(),
        constraint,
        grant: grant("UPDATE_SETTLEMENT", "booking-1"),
        now,
      }),
    ).toThrow("Pricing operation unavailable");
    const lockedConstraint = { ...constraint, allowedAdjustments: [] };
    const lockedProposal = {
      ...input,
      proposals: [
        {
          ...input.proposals[0]!,
          baseFare: { amount: "100", currency: "BDT" },
        },
      ],
    };
    expect(
      validateProviderPricingProposal(lockedProposal, {
        policy: approvedPricing(),
        constraint: lockedConstraint,
        grant: grant("SUBMIT_PROVIDER_QUOTE", "booking-1"),
        now,
      }).status,
    ).toBe("SUBMITTED");
  });

  it("calculates approved commission from explicit basis and rejects stale pricing revisions", () => {
    const policy = validateTransportCommissionPolicy(
      {
        version: "commission-v1",
        revision: "commission-rev-1",
        pricingPolicyRevision: "revision-1",
        effectiveFrom: "2026-10-01T00:00:00Z",
        effectiveUntil: null,
        basis: "FARE_TOTAL",
        rounding: "HALF_UP",
        method: { kind: "PERCENTAGE", basisPoints: "500" },
      },
      {
        status: "APPROVED",
        policyVersion: "commission-v1",
        revision: "commission-rev-1",
        approvedBy: "synthetic-admin",
        approvedAt: "2026-10-01T00:00:00Z",
      },
      now,
    );
    const commission = calculateTransportCommission({
      policy,
      fareSnapshot: fare(),
      transactionReference: "txn-1",
      idempotencyKey,
      recordedAt: now,
      grant: grant("CALCULATE_COMMISSION", "txn-1", "commission-rev-1"),
      actorId: "synthetic-actor",
    });
    expect(commission.commissionAmount).toEqual({ amount: "6.56", currency: "BDT" });
    expect(Object.isFrozen(commission)).toBe(true);
    expect(() =>
      calculateTransportCommission({
        policy,
        fareSnapshot: { ...fare(), policyRevision: "stale" },
        transactionReference: "txn-1",
        idempotencyKey,
        recordedAt: now,
        grant: grant("CALCULATE_COMMISSION", "txn-1", "commission-rev-1"),
        actorId: "synthetic-actor",
      }),
    ).toThrow();
    const fixed = validateTransportCommissionPolicy(
      {
        version: "commission-fixed-v1",
        revision: "commission-fixed-rev",
        pricingPolicyRevision: "revision-1",
        effectiveFrom: "2026-10-01T00:00:00Z",
        effectiveUntil: null,
        basis: "BASE_FARE",
        rounding: "DOWN",
        method: { kind: "FIXED", amount: { amount: "1", currency: "BDT" }, fixedPermitted: true },
      },
      {
        status: "APPROVED",
        policyVersion: "commission-fixed-v1",
        revision: "commission-fixed-rev",
        approvedBy: "synthetic-admin",
        approvedAt: "2026-10-01T00:00:00Z",
      },
      now,
    );
    expect(
      calculateTransportCommission({
        policy: fixed,
        fareSnapshot: fare(),
        transactionReference: "txn-2",
        idempotencyKey,
        recordedAt: now,
        grant: grant("CALCULATE_COMMISSION", "txn-2", "commission-fixed-rev"),
        actorId: "synthetic-actor",
      }).commissionAmount,
    ).toEqual({ amount: "1.00", currency: "BDT" });
  });

  it("fails closed on unmatched, unauthorized, or unapproved cancellation policy decisions", () => {
    const policy = cancellationDecisionPolicySchema.parse({
      version: "cancel-v1",
      revision: "cancel-rev-1",
      effectiveFrom: "2026-10-01T00:00:00Z",
      effectiveUntil: null,
      rules: [
        {
          ruleId: "rule-1",
          approvalStatus: "APPROVED",
          policyRevision: "cancel-rev-1",
          kind: "STANDARD",
          exceptionApprovalId: null,
          bookingStage: "CONFIRMED",
          tripStage: null,
          reasonCode: "CUSTOMER_REQUEST",
          responsibleParty: "CUSTOMER",
          minimumMinutesBeforeJourney: 60,
          maximumMinutesBeforeJourneyExclusive: null,
          decision: "ALLOW",
          chargeCode: null,
        },
      ],
    });
    const context = {
      policy,
      pricingPolicy: approvedPricing(),
      approval: {
        status: "APPROVED",
        version: "cancel-v1",
        revision: "cancel-rev-1",
        approvedBy: "synthetic-admin",
        approvedAt: "2026-10-01T00:00:00Z",
      },
      bookingId: "booking-1",
      evaluatedAt: now,
      journeyStartsAt: "2026-11-02T00:00:00Z",
      bookingStage: "CONFIRMED",
      tripStage: null,
      reasonCode: "CUSTOMER_REQUEST",
      responsibleParty: "CUSTOMER" as const,
      grant: grant("REQUEST_CANCELLATION", "booking-1", "cancel-rev-1"),
      actorId: "synthetic-actor",
    };
    expect(decideTransportCancellation(context).decision).toBe("ALLOW");
    expect(() => decideTransportCancellation({ ...context, reasonCode: "UNMATCHED" })).toThrow();
    expect(() =>
      decideTransportCancellation({
        ...context,
        grant: grant("RECORD_COD", "booking-1", "cancel-rev-1"),
      }),
    ).toThrow();
    expect(() =>
      decideTransportCancellation({
        ...context,
        approval: { ...context.approval, status: "DRAFT" },
      }),
    ).toThrow();
  });

  it("records COD, provider payable, discrepancy, reconciliation, and append-only settlement history", () => {
    expect(
      transportCodInputSchema.safeParse({
        transactionReference: "txn-1",
        idempotencyKey,
        expectedVersion: 0,
        collectionReference: "collect-1",
        deliveryConfirmed: false,
        expectedAmount: { amount: "100", currency: "BDT" },
        collectedAmount: { amount: "100", currency: "BDT" },
        commissionAmount: { amount: "5", currency: "BDT" },
        policyRevision: "revision-1",
        collectedAt: now,
      }).success,
    ).toBe(false);
    const record = createTransportCodRecord(
      {
        transactionReference: "txn-1",
        idempotencyKey,
        expectedVersion: 0,
        collectionReference: "collect-1",
        deliveryConfirmed: true,
        expectedAmount: { amount: "100.10", currency: "BDT" },
        collectedAmount: { amount: "100.00", currency: "BDT" },
        commissionAmount: { amount: "5.05", currency: "BDT" },
        policyRevision: "revision-1",
        collectedAt: now,
      },
      grant("RECORD_COD", "txn-1"),
      "synthetic-actor",
    );
    expect(record.providerPayable).toEqual({ amount: "94.95", currency: "BDT" });
    expect(record.discrepancy).toEqual({
      direction: "SHORTAGE",
      amount: { amount: "0.10", currency: "BDT" },
    });
    expect(record.settlementStatus).toBe("RECONCILIATION_REQUIRED");
    const reconciled = reconcileTransportCod({
      record,
      grant: grant("RECONCILE_COD", "txn-1"),
      actorId: "synthetic-actor",
      reason: "synthetic reconciliation evidence",
      recordedAt: now,
      resolution: "CONFIRMED",
      correctionReference: null,
    });
    expect(reconciled.history).toHaveLength(2);
    const settled = recordTransportSettlementStatus({
      record: reconciled,
      nextStatus: "READY",
      transitionPolicy: {
        approval: "approved",
        revision: "revision-1",
        transitions: { RECONCILED: ["READY"] },
      },
      grant: grant("UPDATE_SETTLEMENT", "txn-1"),
      actorId: "synthetic-actor",
      reason: "synthetic approved transition",
      recordedAt: now,
    });
    expect(settled.history).toHaveLength(3);
    expect(Object.isFrozen(settled.history)).toBe(true);
    expect(record.history).toHaveLength(1);
    expect(() =>
      reconcileTransportCod({
        record,
        grant: grant("RECONCILE_COD", "txn-1"),
        actorId: "synthetic-actor",
        reason: "correction must be referenced",
        recordedAt: now,
        resolution: "CORRECTED",
        correctionReference: null,
      }),
    ).toThrow("COD reconciliation unavailable");
    const corrected = reconcileTransportCod({
      record,
      grant: grant("RECONCILE_COD", "txn-1"),
      actorId: "synthetic-actor",
      reason: "synthetic referenced correction",
      recordedAt: now,
      resolution: "CORRECTED",
      correctionReference: "correction-record-1",
    });
    const correctionEvent = corrected.history.find((event) => event.action === "COD_RECONCILED");
    expect(correctionEvent?.correctionReference).toBe("correction-record-1");
    expect(corrected.collectedAmount).toEqual(record.collectedAmount);
    expect(() =>
      createTransportCodRecord(
        {
          transactionReference: "txn-2",
          idempotencyKey,
          expectedVersion: 0,
          collectionReference: "collect-2",
          deliveryConfirmed: true,
          expectedAmount: { amount: "1", currency: "BDT" },
          collectedAmount: { amount: "1", currency: "BDT" },
          commissionAmount: { amount: "2", currency: "BDT" },
          policyRevision: "revision-1",
          collectedAt: now,
        },
        grant("RECORD_COD", "txn-2"),
        "synthetic-actor",
      ),
    ).toThrow();
    expect(() =>
      reconcileTransportCod({
        record,
        grant: grant("UPDATE_SETTLEMENT", "txn-1"),
        actorId: "synthetic-actor",
        reason: "wrong action",
        recordedAt: now,
        resolution: "CONFIRMED",
        correctionReference: null,
      }),
    ).toThrow();
    expect(() =>
      recordTransportSettlementStatus({
        record: reconciled,
        nextStatus: "READY",
        transitionPolicy: {
          approval: "approved",
          revision: "revision-1",
          transitions: { RECONCILED: ["READY"] },
        },
        grant: grant("RECONCILE_COD", "txn-1"),
        actorId: "synthetic-actor",
        reason: "wrong action",
        recordedAt: now,
      }),
    ).toThrow();
  });

  it("requires transaction references, idempotency keys, and nonnegative expected versions", async () => {
    const base = {
      transactionReference: "txn-contract",
      idempotencyKey,
      expectedVersion: 0,
      collectionReference: "collection-contract",
      deliveryConfirmed: true,
      expectedAmount: { amount: "0.10", currency: "BDT" },
      collectedAmount: { amount: "0.10", currency: "BDT" },
      commissionAmount: { amount: "0.01", currency: "BDT" },
      policyRevision: "revision-1",
      collectedAt: now,
    };
    expect(transportCodInputSchema.safeParse(base).success).toBe(true);
    expect(transportCodInputSchema.safeParse({ ...base, transactionReference: "" }).success).toBe(
      false,
    );
    expect(transportCodInputSchema.safeParse({ ...base, expectedVersion: -1 }).success).toBe(false);
    const commit = {
      transactionReference: "txn-contract",
      idempotencyScope: "provider-synthetic",
      expectedVersion: 0,
      idempotencyKey,
      payloadFingerprint: "a".repeat(64),
      policyRevision: "revision-1",
      operation: "RECORD_COD",
      record: base,
      grant: grant("RECORD_COD", "txn-contract"),
    };
    expect(transportFinancialCommitSchema.safeParse(commit).success).toBe(true);
    expect(
      transportFinancialCommitSchema.safeParse({ ...commit, payloadFingerprint: "not-a-digest" })
        .success,
    ).toBe(false);
    // Synthetic adapter exercises the documented atomic CAS/idempotency contract, not production persistence.
    const saved = new Map<string, { fingerprint: string; version: number }>();
    const keys = new Map<string, string>();
    const commitSynthetic = async (input: typeof commit) => {
      const key = `${input.idempotencyScope}:${input.idempotencyKey}`;
      const priorKey = keys.get(key);
      if (priorKey)
        return priorKey === input.payloadFingerprint
          ? ("existing" as const)
          : ("conflict" as const);
      const current = saved.get(input.transactionReference);
      if ((current?.version ?? 0) !== input.expectedVersion) return "conflict" as const;
      saved.set(input.transactionReference, {
        fingerprint: input.payloadFingerprint,
        version: input.expectedVersion + 1,
      });
      keys.set(key, input.payloadFingerprint);
      return "created" as const;
    };
    const concurrent = await Promise.all([commitSynthetic(commit), commitSynthetic(commit)]);
    expect(concurrent.sort()).toEqual(["created", "existing"]);
    expect(await commitSynthetic({ ...commit, payloadFingerprint: "b".repeat(64) })).toBe(
      "conflict",
    );
    expect(
      await commitSynthetic({
        ...commit,
        transactionReference: "txn-next",
        idempotencyKey: "other-idempotency-key-02",
        expectedVersion: 1,
      }),
    ).toBe("conflict");
  });

  it("returns only audience-allowlisted financial fields and hides private audit data", () => {
    const record = createTransportCodRecord(
      {
        transactionReference: "txn-privacy",
        idempotencyKey,
        expectedVersion: 0,
        collectionReference: "collection-private",
        deliveryConfirmed: true,
        expectedAmount: { amount: "10", currency: "BDT" },
        collectedAmount: { amount: "10", currency: "BDT" },
        commissionAmount: { amount: "1", currency: "BDT" },
        policyRevision: "revision-1",
        collectedAt: now,
      },
      grant("RECORD_COD", "txn-privacy"),
      "synthetic-actor",
    );
    const customer = projectTransportCodRecord(record, {
      authorized: true,
      audience: "CUSTOMER",
      transactionReference: "txn-privacy",
      fields: ["expectedAmount", "collectedAmount", "history"],
    });
    expect(Object.keys(customer).sort()).toEqual(["collectedAmount", "expectedAmount"]);
    expect(() =>
      projectTransportCodRecord(record, {
        authorized: true,
        audience: "CUSTOMER",
        transactionReference: "other-transaction",
        fields: ["expectedAmount"],
      }),
    ).toThrow();
    expect(() =>
      projectTransportCodRecord(record, {
        authorized: true,
        audience: "CUSTOMER",
        transactionReference: "txn-privacy",
        fields: ["collectionReference"],
      }),
    ).toThrow();
  });
});
