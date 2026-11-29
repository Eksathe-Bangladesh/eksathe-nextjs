import { z } from "zod";

import {
  addBdtMoney,
  calculateBdtPercentage,
  compareBdtMoney,
  subtractBdtMoney,
  validateBdtMoney,
  type BdtMoney,
} from "./logistics-pricing";
import {
  trackingIdentifierSchema as id,
  trackingTimestampSchema as time,
} from "./logistics-tracking";
import {
  calculateTransportFare,
  resolveTransportPricingRule,
  transportPricingPolicySchema,
  type TransportPricingPolicy,
} from "./transport-pricing";

const money = z.unknown().transform((value, context): BdtMoney => {
  try {
    return validateBdtMoney(value);
  } catch {
    context.addIssue({ code: "custom", message: "Invalid BDT amount" });
    return z.NEVER;
  }
});
const key = z
  .string()
  .min(16)
  .max(128)
  .regex(/^[A-Za-z0-9_-]+$/);
const revision = id;

export const transportPricingAdminActionSchema = z.enum([
  "CREATE",
  "UPDATE",
  "SUBMIT_FOR_APPROVAL",
  "APPROVE",
  "REJECT",
  "ACTIVATE",
  "DEACTIVATE",
]);
export const transportPricingAdminCommandSchema = z
  .strictObject({
    action: transportPricingAdminActionSchema,
    policyId: id.nullable(),
    expectedVersion: z.number().int().min(0).max(2147483646),
    idempotencyKey: key,
    reason: z.string().trim().min(1).max(1000).nullable(),
    policy: transportPricingPolicySchema,
  })
  .superRefine((command, context) => {
    if (["REJECT", "DEACTIVATE"].includes(command.action) && !command.reason)
      context.addIssue({ code: "custom", path: ["reason"], message: "Reason required" });
    if (command.action === "CREATE" && (command.policyId !== null || command.expectedVersion !== 0))
      context.addIssue({ code: "custom", path: ["policyId"], message: "Invalid create target" });
    if (command.action !== "CREATE" && command.policyId === null)
      context.addIssue({ code: "custom", path: ["policyId"], message: "Policy required" });
  });
export type TransportPricingAdminCommand = z.output<typeof transportPricingAdminCommandSchema>;

const pricingGrantSchema = z.strictObject({
  allowed: z.literal(true),
  actorId: id,
  action: z.string().min(1),
  resourceId: id.nullable(),
  policyRevision: revision,
  authorizationRevision: revision,
});
export type TrustedPricingGrant = z.input<typeof pricingGrantSchema>;

export function assertPricingGrant(
  input: unknown,
  expected: { actorId?: string; action: string; resourceId: string | null; policyRevision: string },
) {
  const grant = pricingGrantSchema.safeParse(input);
  if (
    !grant.success ||
    (expected.actorId !== undefined && grant.data.actorId !== expected.actorId) ||
    grant.data.action !== expected.action ||
    grant.data.resourceId !== expected.resourceId ||
    grant.data.policyRevision !== expected.policyRevision
  )
    throw new Error("Pricing operation unavailable");
  return Object.freeze(grant.data);
}

export interface TransportPricingAdminRepository {
  versionHistory(policyId: string): Promise<readonly unknown[]>;
  /** Atomically enforces scoped idempotency, version CAS, approval and append-only history. */
  commit(
    command: TransportPricingAdminCommand & { grant: TrustedPricingGrant },
  ): Promise<
    | { kind: "created" | "updated" | "existing"; policyId: string; version: number }
    | { kind: "conflict" | "unavailable" }
  >;
}

const adjustableFieldSchema = z.enum(["BASE_FARE", "DISTANCE_RATE", "WEIGHT_RATE"]);
const boundSchema = z
  .strictObject({ minimum: money, maximum: money })
  .superRefine((bound, context) => {
    if (compareBdtMoney(bound.minimum, bound.maximum) > 0)
      context.addIssue({ code: "custom", message: "Invalid provider pricing bounds" });
  });
export const providerPricingConstraintSchema = z.strictObject({
  providerId: id,
  policyVersion: id,
  policyRevision: id,
  enabled: z.boolean(),
  effectiveFrom: time,
  effectiveUntil: time.nullable(),
  allowedAdjustments: z.array(adjustableFieldSchema).max(3),
  bounds: z.strictObject({
    baseFare: boundSchema,
    distanceRate: boundSchema,
    weightRate: boundSchema,
  }),
});
export type ProviderPricingConstraint = z.output<typeof providerPricingConstraintSchema>;

const providerRateProposalSchema = z.strictObject({
  goodsCategory: id,
  vehicleCategory: id,
  baseFare: money,
  distanceRate: money,
  weightRate: money,
});
const providerProposalSchema = z.strictObject({
  quoteId: id,
  providerId: id,
  bookingId: id,
  idempotencyKey: key,
  policyVersion: id,
  policyRevision: id,
  proposals: z.array(providerRateProposalSchema).min(1).max(1000),
});
export type ProviderPricingProposalInput = z.input<typeof providerProposalSchema>;

function within(amount: BdtMoney, bound: { minimum: BdtMoney; maximum: BdtMoney }) {
  return compareBdtMoney(amount, bound.minimum) >= 0 && compareBdtMoney(amount, bound.maximum) <= 0;
}

export function validateProviderPricingProposal(
  input: unknown,
  context: {
    policy: TransportPricingPolicy;
    constraint: unknown;
    grant: unknown;
    now: string;
  },
) {
  const proposal = providerProposalSchema.safeParse(input);
  const constraint = providerPricingConstraintSchema.safeParse(context.constraint);
  const now = time.safeParse(context.now);
  if (
    !proposal.success ||
    !constraint.success ||
    !now.success ||
    !constraint.data.enabled ||
    (constraint.data.effectiveUntil !== null &&
      constraint.data.effectiveUntil <= constraint.data.effectiveFrom)
  )
    throw new Error("Provider quotation unavailable");
  assertPricingGrant(context.grant, {
    actorId: constraint.data.providerId,
    action: "SUBMIT_PROVIDER_QUOTE",
    resourceId: proposal.data.bookingId,
    policyRevision: context.policy.revision,
  });
  if (
    proposal.data.providerId !== constraint.data.providerId ||
    proposal.data.policyVersion !== context.policy.version ||
    proposal.data.policyRevision !== context.policy.revision ||
    constraint.data.policyVersion !== context.policy.version ||
    constraint.data.policyRevision !== context.policy.revision ||
    now.data < constraint.data.effectiveFrom ||
    (constraint.data.effectiveUntil !== null && now.data >= constraint.data.effectiveUntil) ||
    (context.policy.scope.kind === "PROVIDER" &&
      context.policy.scope.providerId !== proposal.data.providerId)
  )
    throw new Error("Provider quotation unavailable");

  const allowed = new Set(constraint.data.allowedAdjustments);
  const seen = new Set<string>();
  const validated = proposal.data.proposals.map((proposed) => {
    const tuple = `${proposed.goodsCategory}\u0000${proposed.vehicleCategory}`;
    if (seen.has(tuple)) throw new Error("Provider quotation unavailable");
    seen.add(tuple);
    const base = resolveTransportPricingRule(context.policy, proposed);
    const baseDistance =
      base.distancePricing.kind === "PER_UNIT" ? base.distancePricing.ratePerUnit : null;
    const baseWeight =
      base.weightPricing.kind === "PER_UNIT" ? base.weightPricing.ratePerUnit : null;
    if (
      (!allowed.has("BASE_FARE") && compareBdtMoney(proposed.baseFare, base.baseFare) !== 0) ||
      (!allowed.has("DISTANCE_RATE") &&
        (!baseDistance || compareBdtMoney(proposed.distanceRate, baseDistance) !== 0)) ||
      (!allowed.has("WEIGHT_RATE") &&
        (!baseWeight || compareBdtMoney(proposed.weightRate, baseWeight) !== 0)) ||
      !within(proposed.baseFare, constraint.data.bounds.baseFare) ||
      !within(proposed.distanceRate, constraint.data.bounds.distanceRate) ||
      !within(proposed.weightRate, constraint.data.bounds.weightRate)
    )
      throw new Error("Provider quotation outside approved policy");
    return Object.freeze({ ...proposed });
  });
  return freezeFinance({
    quoteId: proposal.data.quoteId,
    providerId: proposal.data.providerId,
    bookingId: proposal.data.bookingId,
    idempotencyKey: proposal.data.idempotencyKey,
    policyVersion: proposal.data.policyVersion,
    policyRevision: proposal.data.policyRevision,
    proposals: validated,
    status: "SUBMITTED" as const,
  });
}

export function decideProviderQuotation(input: {
  quotation: ReturnType<typeof validateProviderPricingProposal>;
  decision: "APPROVE" | "REJECT";
  grant: unknown;
  actorId: string;
  reason: string | null;
  approvedAt: string;
}) {
  const approvedAt = time.safeParse(input.approvedAt);
  if (
    !approvedAt.success ||
    input.quotation.status !== "SUBMITTED" ||
    (input.decision === "REJECT" && !input.reason?.trim())
  )
    throw new Error("Provider quotation decision unavailable");
  assertPricingGrant(input.grant, {
    actorId: input.actorId,
    action: input.decision === "APPROVE" ? "APPROVE_PROVIDER_QUOTE" : "REJECT_PROVIDER_QUOTE",
    resourceId: input.quotation.quoteId,
    policyRevision: input.quotation.policyRevision,
  });
  return freezeFinance({
    ...input.quotation,
    status: input.decision === "APPROVE" ? ("APPROVED" as const) : ("REJECTED" as const),
    decision: { actorId: input.actorId, reason: input.reason, decidedAt: approvedAt.data },
    approvedSnapshot: input.decision === "APPROVE" ? input.quotation.proposals : null,
  });
}

export const commissionBasisSchema = z.enum([
  "BASE_FARE",
  "DISTANCE_FARE",
  "WEIGHT_FARE",
  "DELIVERY_FEES",
  "ADDITIONAL_CHARGES",
  "FARE_TOTAL",
]);
const commissionPolicyShape = z.strictObject({
  version: id,
  revision: id,
  pricingPolicyRevision: id,
  effectiveFrom: time,
  effectiveUntil: time.nullable(),
  basis: commissionBasisSchema,
  rounding: z.enum(["DOWN", "HALF_UP", "UP"]),
  method: z.discriminatedUnion("kind", [
    z.strictObject({
      kind: z.literal("PERCENTAGE"),
      basisPoints: z.string().regex(/^(?:0|[1-9]\d{0,8})$/),
    }),
    z.strictObject({ kind: z.literal("FIXED"), amount: money, fixedPermitted: z.literal(true) }),
  ]),
});
export type TransportCommissionPolicyInput = z.input<typeof commissionPolicyShape>;
export type TransportCommissionPolicy = z.output<typeof commissionPolicyShape>;

export function validateTransportCommissionPolicy(
  input: unknown,
  approval: unknown,
  nowInput: string,
) {
  const policy = commissionPolicyShape.safeParse(input);
  const now = time.safeParse(nowInput);
  const trusted = z
    .strictObject({
      status: z.literal("APPROVED"),
      policyVersion: id,
      revision: id,
      approvedBy: id,
      approvedAt: time,
    })
    .safeParse(approval);
  if (
    !policy.success ||
    !now.success ||
    !trusted.success ||
    trusted.data.policyVersion !== policy.data.version ||
    trusted.data.revision !== policy.data.revision ||
    trusted.data.approvedAt > now.data ||
    now.data < policy.data.effectiveFrom ||
    (policy.data.effectiveUntil !== null && now.data >= policy.data.effectiveUntil)
  )
    throw new Error("Commission policy unavailable");
  return freezeFinance(policy.data);
}

export function calculateTransportCommission(input: {
  policy: TransportCommissionPolicy;
  fareSnapshot: ReturnType<typeof calculateTransportFare>;
  transactionReference: string;
  idempotencyKey: string;
  recordedAt: string;
  grant: unknown;
  actorId: string;
}) {
  const transactionReference = id.safeParse(input.transactionReference);
  const idempotencyKey = key.safeParse(input.idempotencyKey);
  const recordedAt = time.safeParse(input.recordedAt);
  if (
    !transactionReference.success ||
    !idempotencyKey.success ||
    !recordedAt.success ||
    input.fareSnapshot.policyRevision !== input.policy.pricingPolicyRevision
  )
    throw new Error("Commission calculation unavailable");
  assertPricingGrant(input.grant, {
    actorId: input.actorId,
    action: "CALCULATE_COMMISSION",
    resourceId: transactionReference.data,
    policyRevision: input.policy.revision,
  });
  const amounts: Record<z.output<typeof commissionBasisSchema>, BdtMoney> = {
    BASE_FARE: input.fareSnapshot.baseFare,
    DISTANCE_FARE: input.fareSnapshot.distanceFare,
    WEIGHT_FARE: input.fareSnapshot.weightFare,
    DELIVERY_FEES: sumAmounts(
      input.fareSnapshot.charges.filter((charge) => charge.kind === "DELIVERY_FEE"),
    ),
    ADDITIONAL_CHARGES: sumAmounts(
      input.fareSnapshot.charges.filter((charge) => charge.kind !== "DELIVERY_FEE"),
    ),
    FARE_TOTAL: input.fareSnapshot.total,
  };
  const basisAmount = amounts[input.policy.basis];
  const commissionAmount =
    input.policy.method.kind === "PERCENTAGE"
      ? calculateBdtPercentage(basisAmount, input.policy.method.basisPoints, input.policy.rounding)
      : input.policy.method.amount;
  if (compareBdtMoney(commissionAmount, input.fareSnapshot.total) > 0)
    throw new Error("Commission exceeds fare total");
  return freezeFinance({
    transactionReference: transactionReference.data,
    idempotencyKey: idempotencyKey.data,
    policyVersion: input.policy.version,
    policyRevision: input.policy.revision,
    basis: input.policy.basis,
    basisAmount,
    commissionAmount,
    recordedAt: recordedAt.data,
  });
}

export const cancellationDecisionPolicySchema = z
  .strictObject({
    version: id,
    revision: id,
    effectiveFrom: time,
    effectiveUntil: time.nullable(),
    rules: z
      .array(
        z.strictObject({
          ruleId: id,
          approvalStatus: z.literal("APPROVED"),
          policyRevision: id,
          kind: z.enum(["STANDARD", "APPROVED_EXCEPTION"]),
          exceptionApprovalId: id.nullable(),
          bookingStage: id,
          tripStage: id.nullable(),
          reasonCode: id,
          responsibleParty: z.enum([
            "CUSTOMER",
            "PROVIDER",
            "DRIVER",
            "OPERATIONS",
            "FORCE_MAJEURE",
          ]),
          minimumMinutesBeforeJourney: z.number().int().nonnegative().nullable(),
          maximumMinutesBeforeJourneyExclusive: z.number().int().positive().nullable(),
          decision: z.enum(["ALLOW", "DENY", "REVIEW"]),
          chargeCode: id.nullable(),
        }),
      )
      .min(1)
      .max(1000),
  })
  .superRefine((policy, context) => {
    if (policy.effectiveUntil !== null && policy.effectiveUntil <= policy.effectiveFrom)
      context.addIssue({
        code: "custom",
        path: ["effectiveUntil"],
        message: "Invalid cancellation policy interval",
      });
    policy.rules.forEach((rule, index) => {
      if (
        (rule.kind === "APPROVED_EXCEPTION") !== (rule.exceptionApprovalId !== null) ||
        (rule.minimumMinutesBeforeJourney !== null &&
          rule.maximumMinutesBeforeJourneyExclusive !== null &&
          rule.minimumMinutesBeforeJourney >= rule.maximumMinutesBeforeJourneyExclusive)
      )
        context.addIssue({
          code: "custom",
          path: ["rules", index],
          message: "Invalid cancellation rule",
        });
    });
  });
export type CancellationDecisionPolicy = z.output<typeof cancellationDecisionPolicySchema>;

export function decideTransportCancellation(input: {
  policy: unknown;
  pricingPolicy: TransportPricingPolicy;
  approval: unknown;
  bookingId: string;
  evaluatedAt: string;
  journeyStartsAt: string;
  bookingStage: string;
  tripStage: string | null;
  reasonCode: string;
  responsibleParty: z.output<
    typeof cancellationDecisionPolicySchema
  >["rules"][number]["responsibleParty"];
  grant: unknown;
  actorId: string;
}) {
  const policy = cancellationDecisionPolicySchema.safeParse(input.policy);
  const now = time.safeParse(input.evaluatedAt);
  const starts = time.safeParse(input.journeyStartsAt);
  const approved = z
    .strictObject({
      status: z.literal("APPROVED"),
      version: id,
      revision: id,
      approvedBy: id,
      approvedAt: time,
    })
    .safeParse(input.approval);
  if (
    !policy.success ||
    !now.success ||
    !starts.success ||
    !approved.success ||
    approved.data.version !== policy.data.version ||
    approved.data.revision !== policy.data.revision ||
    approved.data.approvedAt > now.data ||
    now.data < policy.data.effectiveFrom ||
    (policy.data.effectiveUntil !== null && now.data >= policy.data.effectiveUntil) ||
    policy.data.rules.some(
      (rule) =>
        rule.policyRevision !== policy.data.revision ||
        (rule.kind === "APPROVED_EXCEPTION" && rule.exceptionApprovalId === null),
    )
  )
    throw new Error("Cancellation decision unavailable");
  const milliseconds = Date.parse(starts.data) - Date.parse(now.data);
  const matches = policy.data.rules.filter(
    (rule) =>
      rule.bookingStage === input.bookingStage &&
      rule.tripStage === input.tripStage &&
      rule.reasonCode === input.reasonCode &&
      rule.responsibleParty === input.responsibleParty &&
      (rule.minimumMinutesBeforeJourney === null ||
        milliseconds >= rule.minimumMinutesBeforeJourney * 60000) &&
      (rule.maximumMinutesBeforeJourneyExclusive === null ||
        milliseconds < rule.maximumMinutesBeforeJourneyExclusive * 60000),
  );
  if (matches.length !== 1) throw new Error("Cancellation decision unavailable");
  const rule = matches[0]!;
  if (
    rule.chargeCode !== null &&
    !input.pricingPolicy.rules.some((pricingRule) =>
      [...pricingRule.deliveryFees, ...pricingRule.additionalCharges].some(
        (charge) =>
          charge.code === rule.chargeCode &&
          charge.kind === "CANCELLATION" &&
          charge.enabled &&
          charge.approvalStatus === "APPROVED" &&
          charge.policyRevision === input.pricingPolicy.revision,
      ),
    )
  )
    throw new Error("Cancellation decision unavailable");
  assertPricingGrant(input.grant, {
    actorId: input.actorId,
    action: "REQUEST_CANCELLATION",
    resourceId: input.bookingId,
    policyRevision: policy.data.revision,
  });
  return freezeFinance({
    decision: rule.decision,
    chargeCode: rule.decision === "ALLOW" ? rule.chargeCode : null,
    policyVersion: policy.data.version,
    policyRevision: policy.data.revision,
    ruleId: rule.ruleId,
    evaluatedAt: now.data,
  });
}

function sumAmounts(values: readonly { amount: BdtMoney }[]): BdtMoney {
  return values.reduce((sum, value) => addBdtMoney(sum, value.amount), {
    amount: "0.00",
    currency: "BDT",
  });
}

export const transportCodInputSchema = z.strictObject({
  transactionReference: id,
  idempotencyKey: key,
  expectedVersion: z.number().int().nonnegative().max(2147483646),
  collectionReference: id,
  deliveryConfirmed: z.literal(true),
  expectedAmount: money,
  collectedAmount: money,
  commissionAmount: money,
  policyRevision: id,
  collectedAt: time,
});
export type TransportCodInput = z.input<typeof transportCodInputSchema>;

export function createTransportCodRecord(input: unknown, grant: unknown, actorId: string) {
  const parsed = transportCodInputSchema.safeParse(input);
  if (!parsed.success) throw new Error("COD record unavailable");
  assertPricingGrant(grant, {
    actorId,
    action: "RECORD_COD",
    resourceId: parsed.data.transactionReference,
    policyRevision: parsed.data.policyRevision,
  });
  if (compareBdtMoney(parsed.data.commissionAmount, parsed.data.collectedAmount) > 0)
    throw new Error("COD record unavailable");
  const difference = compareBdtMoney(parsed.data.expectedAmount, parsed.data.collectedAmount);
  const discrepancy =
    difference === 0
      ? null
      : {
          direction: difference < 0 ? ("EXCESS" as const) : ("SHORTAGE" as const),
          amount:
            difference < 0
              ? subtractBdtMoney(parsed.data.collectedAmount, parsed.data.expectedAmount)
              : subtractBdtMoney(parsed.data.expectedAmount, parsed.data.collectedAmount),
        };
  return freezeFinance({
    ...parsed.data,
    providerPayable: subtractBdtMoney(parsed.data.collectedAmount, parsed.data.commissionAmount),
    settlementStatus: discrepancy ? ("RECONCILIATION_REQUIRED" as const) : ("READY" as const),
    discrepancy,
    history: [
      {
        sequence: 1,
        action: "COD_RECORDED" as const,
        actorId,
        recordedAt: parsed.data.collectedAt,
      },
    ],
  });
}

export function reconcileTransportCod(input: {
  record: ReturnType<typeof createTransportCodRecord>;
  grant: unknown;
  actorId: string;
  reason: string;
  recordedAt: string;
  resolution: "CONFIRMED" | "CORRECTED";
  correctionReference: string | null;
}) {
  const when = time.safeParse(input.recordedAt);
  const correctionReference =
    input.correctionReference === null ? null : id.safeParse(input.correctionReference);
  if (
    !when.success ||
    !input.reason.trim() ||
    !input.record.discrepancy ||
    (input.resolution === "CORRECTED" && (!correctionReference || !correctionReference.success)) ||
    (input.resolution === "CONFIRMED" && input.correctionReference !== null)
  )
    throw new Error("COD reconciliation unavailable");
  assertPricingGrant(input.grant, {
    actorId: input.actorId,
    action: "RECONCILE_COD",
    resourceId: input.record.transactionReference,
    policyRevision: input.record.policyRevision,
  });
  return freezeFinance({
    ...input.record,
    settlementStatus: "RECONCILED" as const,
    history: [
      ...input.record.history,
      {
        sequence: input.record.history.length + 1,
        action: "COD_RECONCILED" as const,
        actorId: input.actorId,
        recordedAt: when.data,
        reason: input.reason.trim(),
        resolution: input.resolution,
        correctionReference: input.resolution === "CORRECTED" ? correctionReference!.data : null,
      },
    ],
  });
}

export const transportSettlementStatusSchema = z.enum([
  "PENDING",
  "READY",
  "RECONCILIATION_REQUIRED",
  "RECONCILED",
]);
const settlementTransitionPolicySchema = z.strictObject({
  approval: z.literal("approved"),
  revision: id,
  transitions: z.record(id, z.array(transportSettlementStatusSchema)),
});

export function recordTransportSettlementStatus(input: {
  record: ReturnType<typeof createTransportCodRecord> | ReturnType<typeof reconcileTransportCod>;
  nextStatus: z.output<typeof transportSettlementStatusSchema>;
  transitionPolicy: unknown;
  grant: unknown;
  actorId: string;
  reason: string;
  recordedAt: string;
}) {
  const policy = settlementTransitionPolicySchema.safeParse(input.transitionPolicy);
  const timestamp = time.safeParse(input.recordedAt);
  if (
    !policy.success ||
    !timestamp.success ||
    !input.reason.trim() ||
    policy.data.revision !== input.record.policyRevision ||
    !policy.data.transitions[input.record.settlementStatus]?.includes(input.nextStatus)
  )
    throw new Error("Settlement status unavailable");
  assertPricingGrant(input.grant, {
    actorId: input.actorId,
    action: "UPDATE_SETTLEMENT",
    resourceId: input.record.transactionReference,
    policyRevision: input.record.policyRevision,
  });
  return freezeFinance({
    ...input.record,
    settlementStatus: input.nextStatus,
    history: [
      ...input.record.history,
      {
        sequence: input.record.history.length + 1,
        action: "SETTLEMENT_STATUS_RECORDED" as const,
        actorId: input.actorId,
        recordedAt: timestamp.data,
        reason: input.reason.trim(),
        status: input.nextStatus,
        policyRevision: policy.data.revision,
      },
    ],
  });
}

export const transportFinancialCommitSchema = z.strictObject({
  transactionReference: id,
  idempotencyScope: id,
  expectedVersion: z.number().int().nonnegative().max(2147483646),
  idempotencyKey: key,
  payloadFingerprint: z.string().regex(/^[a-f0-9]{64}$/),
  policyRevision: id,
  operation: z.enum([
    "RECORD_COD",
    "RECONCILE_COD",
    "CALCULATE_COMMISSION",
    "DECIDE_CANCELLATION",
    "UPDATE_SETTLEMENT",
  ]),
  record: z.unknown(),
  grant: pricingGrantSchema,
});
export type TransportFinancialCommit = z.output<typeof transportFinancialCommitSchema>;

export interface TransportFinancialRepository {
  /**
   * Commit one financial snapshot and append-only audit atomically. Adapters must
   * enforce transaction-reference and scoped-idempotency uniqueness, optimistic
   * version checks, fresh authorization, and all-or-none persistence. A retry
   * after an unknown result uses the same actor/scope/key and payload.
   */
  commit(
    input: TransportFinancialCommit,
  ): Promise<"created" | "existing" | "conflict" | "unavailable">;
  history(transactionReference: string): Promise<readonly unknown[]>;
}

export function projectTransportCodRecord(
  record: ReturnType<typeof createTransportCodRecord>,
  grant: unknown,
) {
  const audienceGrant = z
    .strictObject({
      authorized: z.literal(true),
      audience: z.enum(["CUSTOMER", "PROVIDER", "FINANCE", "OPERATIONS"]),
      transactionReference: id,
      fields: z.array(
        z.enum([
          "transactionReference",
          "expectedAmount",
          "collectedAmount",
          "commissionAmount",
          "providerPayable",
          "settlementStatus",
          "discrepancy",
          "history",
        ]),
      ),
    })
    .safeParse(grant);
  if (
    !audienceGrant.success ||
    audienceGrant.data.transactionReference !== record.transactionReference
  )
    throw new Error("Financial record unavailable");
  const allowlists = {
    CUSTOMER: ["expectedAmount", "collectedAmount", "settlementStatus"],
    PROVIDER: [
      "collectedAmount",
      "commissionAmount",
      "providerPayable",
      "settlementStatus",
      "discrepancy",
    ],
    FINANCE: [
      "transactionReference",
      "expectedAmount",
      "collectedAmount",
      "commissionAmount",
      "providerPayable",
      "settlementStatus",
      "discrepancy",
      "history",
    ],
    OPERATIONS: ["transactionReference", "settlementStatus", "discrepancy", "history"],
  } as const;
  const allowed = new Set(allowlists[audienceGrant.data.audience]);
  const output: Record<string, unknown> = {};
  for (const field of audienceGrant.data.fields)
    if (allowed.has(field as never)) output[field] = record[field as keyof typeof record];
  return freezeFinance(output);
}

function freezeFinance<T>(value: T): T {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) freezeFinance(child);
  }
  return value;
}
