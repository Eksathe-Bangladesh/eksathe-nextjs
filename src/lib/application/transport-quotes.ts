import { z } from "zod";

import {
  addBdtMoney,
  compareBdtMoney,
  multiplyBdtMoneyByQuantity,
  subtractBdtMoney,
  createLogisticsQuoteSnapshot,
  validateBdtMoney,
  type BdtMoney,
  type TrustedLogisticsQuoteCalculation,
} from "../domain/logistics-pricing";
import {
  trackingIdentifierSchema as id,
  trackingTimestampSchema as time,
} from "../domain/logistics-tracking";
import {
  calculateTransportFare,
  resolveTransportPricingRule,
  validateTransportPricingPolicy,
  type TransportPricingPolicy,
} from "../domain/transport-pricing";
import {
  assertPricingGrant,
  decideProviderQuotation,
  validateProviderPricingProposal,
  type ProviderPricingProposalInput,
} from "../domain/transport-pricing-finance";

const idemKey = z
  .string()
  .min(16)
  .max(128)
  .regex(/^[A-Za-z0-9_-]+$/);
const version = z.number().int().nonnegative().max(2147483646);
const category = id;
const measurement = z.string().regex(/^(?:0|[1-9]\d{0,8})(?:\.\d{1,3})?$/);
const quoteStatus = z.enum([
  "REQUESTED",
  "ESTIMATED",
  "SUBMITTED",
  "APPROVED",
  "REJECTED",
  "ACCEPTED",
  "EXPIRED",
]);

const lineSchema = z.strictObject({
  code: id,
  kind: z.enum([
    "BASE_FARE",
    "DISTANCE",
    "WEIGHT",
    "DIMENSIONS",
    "MINIMUM_ADJUSTMENT",
    "TRANSPORT_FEE",
    "ADDITIONAL_CHARGE",
  ]),
  amount: z.unknown(),
});
const quoteSnapshotSchema = z.strictObject({
  snapshotVersion: z.literal("transport-quote-snapshot-v1"),
  quoteId: id,
  policyVersion: id,
  policyRevision: id,
  calculationRevision: id,
  currency: z.literal("BDT"),
  lines: z.array(lineSchema).min(1).max(200),
  total: z.unknown(),
  calculatedAt: time,
});
export type TransportQuoteSnapshot = Readonly<{
  snapshotVersion: "transport-quote-snapshot-v1";
  quoteId: string;
  policyVersion: string;
  policyRevision: string;
  calculationRevision: string;
  currency: "BDT";
  lines: readonly Readonly<{
    code: string;
    kind: z.output<typeof lineSchema>["kind"];
    amount: BdtMoney;
  }>[];
  total: BdtMoney;
  calculatedAt: string;
}>;

const eventSchema = z.strictObject({
  sequence: z.number().int().positive(),
  action: z.enum([
    "REQUEST_QUOTE",
    "SUBMIT_PROVIDER_QUOTE",
    "APPROVE_PROVIDER_QUOTE",
    "REJECT_PROVIDER_QUOTE",
    "ACCEPT_QUOTE",
    "EXPIRE_QUOTE",
  ]),
  previousStatus: quoteStatus.nullable(),
  resultingStatus: quoteStatus,
  actorId: id,
  audience: z.enum(["CUSTOMER", "PROVIDER", "OPERATIONS", "SYSTEM"]),
  policyRevision: id,
  recordedAt: time,
  reason: z.string().nullable(),
});
const recordSchema = z.strictObject({
  id,
  bookingId: id,
  customerId: id,
  providerId: id.nullable(),
  goodsCategory: category,
  vehicleCategory: category,
  distanceKm: measurement,
  weightKg: measurement,
  policyVersion: id,
  policyRevision: id,
  calculationRevision: id,
  version: z.number().int().positive().max(2147483647),
  status: quoteStatus,
  requestedAt: time,
  expiresAt: time,
  estimate: quoteSnapshotSchema.nullable(),
  providerProposal: z.unknown().nullable(),
  approvedProposal: z.unknown().nullable(),
  acceptedSnapshot: quoteSnapshotSchema.nullable(),
  history: z.array(eventSchema).max(10000),
});
export type TransportQuoteRecord = Omit<
  z.output<typeof recordSchema>,
  "estimate" | "acceptedSnapshot"
> & {
  estimate: TransportQuoteSnapshot | null;
  acceptedSnapshot: TransportQuoteSnapshot | null;
};
type QuoteRecord = TransportQuoteRecord;

/**
 * Booking adapter: the already itemized accepted quote is represented as one
 * all-in Logistics snapshot. Fee/charge arrays are empty so booking persistence
 * cannot add the same amounts a second time. The detailed lines remain on the
 * accepted transport quote record.
 */
export function createTransportBookingPricingResolution(record: TransportQuoteRecord) {
  const accepted = parseQuoteRecord(record);
  if (accepted.status !== "ACCEPTED" || !accepted.acceptedSnapshot)
    throw new Error("Accepted transport quote unavailable");
  const calculation: TrustedLogisticsQuoteCalculation = {
    sourceQuoteId: accepted.id,
    amount: accepted.acceptedSnapshot.total.amount,
    currency: "BDT",
    calculationBasis: `transport-quote:${accepted.policyRevision}:${accepted.calculationRevision}`,
    calculationVersion: accepted.calculationRevision,
    classification: "FIXED",
    quoteStatus: "ACCEPTED",
    capturedAt: accepted.acceptedSnapshot.calculatedAt,
  };
  return Object.freeze({
    bookingId: accepted.bookingId,
    quote: Object.freeze({ id: accepted.id, version: String(accepted.version) }),
    revision: accepted.policyRevision,
    expiresAt: accepted.expiresAt,
    calculation: createLogisticsQuoteSnapshot(calculation),
    transportFee: validateBdtMoney({ amount: "0", currency: "BDT" }),
    charges: Object.freeze([] as { code: string; amount: BdtMoney }[]),
  });
}

const requestSchema = z.strictObject({
  bookingId: id,
  expectedVersion: z.literal(0),
  idempotencyKey: idemKey,
  goodsCategory: category,
  vehicleCategory: category,
  distanceKm: measurement,
  weightKg: measurement,
});
const providerInputSchema = z.strictObject({
  expectedVersion: version,
  idempotencyKey: idemKey,
  proposal: z.unknown(),
});
const decisionSchema = z.strictObject({
  expectedVersion: version,
  idempotencyKey: idemKey,
  reason: z.string().trim().min(1).max(1000).nullable(),
});
const acceptSchema = z.strictObject({ expectedVersion: version, idempotencyKey: idemKey });

const actorSchema = z.strictObject({
  id,
  kind: z.enum(["CUSTOMER", "PROVIDER", "OPERATIONS", "SYSTEM"]),
});
type Actor = z.output<typeof actorSchema>;
const grantSchema = z.strictObject({
  allowed: z.literal(true),
  actorId: id,
  action: id,
  resourceId: id,
  ownerId: id.nullable(),
  audience: z.enum(["CUSTOMER", "PROVIDER", "OPERATIONS", "SYSTEM"]),
  authorizationRevision: id,
});
type QuoteGrant = z.output<typeof grantSchema>;
const scopeSchema = z.strictObject({ actorId: id, action: id, key: idemKey });
type IdempotencyScope = z.output<typeof scopeSchema>;

export type QuoteOperation =
  | "REQUEST_QUOTE"
  | "SUBMIT_PROVIDER_QUOTE"
  | "APPROVE_PROVIDER_QUOTE"
  | "REJECT_PROVIDER_QUOTE"
  | "ACCEPT_QUOTE"
  | "EXPIRE_QUOTE"
  | "READ_QUOTE";
export type QuoteCommit = {
  previous: QuoteRecord | null;
  next: QuoteRecord;
  expectedVersion: number;
  scope: IdempotencyScope;
  canonicalPayload: string;
  grant: QuoteGrant;
  event: z.output<typeof eventSchema>;
};

export interface TransportQuoteDependencies {
  identity: { getActor(): Promise<unknown> };
  authorization: {
    authorize(input: {
      actor: Actor;
      action: QuoteOperation;
      bookingId: string;
      quote: QuoteRecord | null;
    }): Promise<unknown>;
  };
  identifiers: { generate(): Promise<string> };
  clock: { now(): string };
  pricing: {
    resolve(input: {
      actor: Actor;
      bookingId: string;
      goodsCategory: string;
      vehicleCategory: string;
    }): Promise<{
      policy: unknown;
      approval: unknown;
      expiryPolicy: { resolve(input: { now: string; mode: string }): string };
    } | null>;
    providerConstraint(input: {
      actor: Actor;
      quote: QuoteRecord;
      policy: TransportPricingPolicy;
    }): Promise<unknown>;
  };
  repository: {
    resolve(quoteId: string): Promise<unknown>;
    findReceipt(
      scope: IdempotencyScope,
    ): Promise<{ canonicalPayload: string; result: unknown } | null>;
    history(quoteId: string): Promise<readonly unknown[]>;
    /** Must atomically recheck grant/revisions, CAS version, claim scoped idempotency, append history, and persist. */
    commit(
      input: QuoteCommit,
    ): Promise<
      { kind: "created" | "existing"; result: unknown } | { kind: "conflict" | "unavailable" }
    >;
  };
}

type ErrorCode =
  | "INVALID_INPUT"
  | "QUOTE_UNAVAILABLE"
  | "NOT_ALLOWED"
  | "CONFLICT"
  | "IDEMPOTENCY_CONFLICT";
class QuoteError extends Error {
  constructor(readonly code: ErrorCode) {
    super(code);
  }
}
function fail(code: ErrorCode): never {
  throw new QuoteError(code);
}
function failure(error: unknown) {
  return {
    ok: false as const,
    code: error instanceof QuoteError ? error.code : ("QUOTE_UNAVAILABLE" as const),
  };
}
function freeze<T>(value: T): T {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) freeze(child);
  }
  return value;
}

export function validateTransportQuoteSnapshot(input: unknown): TransportQuoteSnapshot {
  return makeSnapshot(quoteSnapshotSchema.parse(input));
}

function makeSnapshot(input: {
  quoteId: string;
  policyVersion: string;
  policyRevision: string;
  calculationRevision: string;
  lines: readonly { code: string; kind: z.output<typeof lineSchema>["kind"]; amount: unknown }[];
  total: unknown;
  calculatedAt: string;
}): TransportQuoteSnapshot {
  const parsedLines = z
    .array(lineSchema)
    .min(1)
    .max(200)
    .parse(input.lines)
    .map((line) => ({
      code: id.parse(line.code),
      kind: line.kind,
      amount: validateBdtMoney(line.amount),
    }));
  if (new Set(parsedLines.map((line) => line.code)).size !== parsedLines.length)
    throw new Error("Duplicate quote amount line");
  const total = validateBdtMoney(input.total);
  const sum = parsedLines.reduce<BdtMoney>((value, line) => addBdtMoney(value, line.amount), {
    amount: "0.00",
    currency: "BDT",
  });
  if (compareBdtMoney(sum, total) !== 0) throw new Error("Quote lines do not reconcile");
  return freeze({
    snapshotVersion: "transport-quote-snapshot-v1" as const,
    quoteId: id.parse(input.quoteId),
    policyVersion: id.parse(input.policyVersion),
    policyRevision: id.parse(input.policyRevision),
    calculationRevision: id.parse(input.calculationRevision),
    currency: "BDT" as const,
    lines: parsedLines,
    total,
    calculatedAt: time.parse(input.calculatedAt),
  });
}

function snapshotForFare(
  quoteId: string,
  fare: ReturnType<typeof calculateTransportFare>,
): TransportQuoteSnapshot {
  const lines: { code: string; kind: z.output<typeof lineSchema>["kind"]; amount: BdtMoney }[] = [
    { code: "BASE_FARE", kind: "BASE_FARE", amount: fare.baseFare },
  ];
  if (fare.dimensionCombination === "SUM") {
    lines.push(
      { code: "DISTANCE", kind: "DISTANCE", amount: fare.distanceFare },
      { code: "WEIGHT", kind: "WEIGHT", amount: fare.weightFare },
    );
  } else {
    lines.push({ code: "DIMENSIONS", kind: "DIMENSIONS", amount: fare.dimensions });
  }
  for (const charge of fare.charges)
    lines.push({
      code: charge.code,
      kind: charge.kind === "DELIVERY_FEE" ? "TRANSPORT_FEE" : "ADDITIONAL_CHARGE",
      amount: charge.amount,
    });
  const lineTotal = lines.reduce<BdtMoney>((sum, line) => addBdtMoney(sum, line.amount), {
    amount: "0.00",
    currency: "BDT",
  });
  if (compareBdtMoney(lineTotal, fare.total) < 0) {
    lines.push({
      code: "MINIMUM_FARE_ADJUSTMENT",
      kind: "MINIMUM_ADJUSTMENT",
      amount: subtractBdtMoney(fare.total, lineTotal),
    });
  }
  return makeSnapshot({
    quoteId,
    policyVersion: fare.policyVersion,
    policyRevision: fare.policyRevision,
    calculationRevision: fare.calculationRevision,
    lines,
    total: fare.total,
    calculatedAt: fare.evaluatedAt,
  });
}

function snapshotForProvider(input: {
  quote: QuoteRecord;
  policy: TransportPricingPolicy;
  approvedProposal: unknown;
  calculatedAt: string;
}): TransportQuoteSnapshot {
  const rule = resolveTransportPricingRule(input.policy, {
    goodsCategory: input.quote.goodsCategory,
    vehicleCategory: input.quote.vehicleCategory,
  });
  const proposal = z
    .array(
      z.strictObject({
        goodsCategory: id,
        vehicleCategory: id,
        baseFare: z.unknown(),
        distanceRate: z.unknown(),
        weightRate: z.unknown(),
      }),
    )
    .min(1)
    .max(1000)
    .parse(input.approvedProposal)
    .find(
      (item) =>
        item.goodsCategory === input.quote.goodsCategory &&
        item.vehicleCategory === input.quote.vehicleCategory,
    );
  if (!proposal || input.quote.providerId === null)
    throw new Error("Approved provider quote unavailable");
  const baseFare = validateBdtMoney(proposal.baseFare);
  const distanceFare = multiplyBdtMoneyByQuantity(
    proposal.distanceRate,
    input.quote.distanceKm,
    input.policy.calculation.rounding,
  );
  const weightFare = multiplyBdtMoneyByQuantity(
    proposal.weightRate,
    input.quote.weightKg,
    input.policy.calculation.rounding,
  );
  const dimensions =
    input.policy.calculation.dimensionCombination === "SUM"
      ? addBdtMoney(distanceFare, weightFare)
      : compareBdtMoney(distanceFare, weightFare) >= 0
        ? distanceFare
        : weightFare;
  const core = addBdtMoney(baseFare, dimensions);
  // Reuse the approved policy's charge applicability and arithmetic, but only
  // take its charge lines so the provider's base and rates are never counted again.
  const approvedFare = calculateTransportFare({
    policy: input.policy,
    evaluatedAt: input.calculatedAt,
    goodsCategory: input.quote.goodsCategory,
    vehicleCategory: input.quote.vehicleCategory,
    distanceKm: input.quote.distanceKm,
    weightKg: input.quote.weightKg,
  });
  const charges = approvedFare.charges;
  const chargeTotal = charges.reduce<BdtMoney>((sum, line) => addBdtMoney(sum, line.amount), {
    amount: "0.00",
    currency: "BDT",
  });
  let preMinimum: BdtMoney;
  let total: BdtMoney;
  if (input.policy.calculation.minimumFareBasis === "BASE_AND_DIMENSIONS") {
    const minimumAppliedCore =
      compareBdtMoney(core, rule.minimumFare) < 0 ? rule.minimumFare : core;
    preMinimum = addBdtMoney(core, chargeTotal);
    total = addBdtMoney(minimumAppliedCore, chargeTotal);
  } else {
    preMinimum = addBdtMoney(core, chargeTotal);
    total = compareBdtMoney(preMinimum, rule.minimumFare) < 0 ? rule.minimumFare : preMinimum;
  }
  const lines: { code: string; kind: z.output<typeof lineSchema>["kind"]; amount: BdtMoney }[] = [
    { code: "BASE_FARE", kind: "BASE_FARE", amount: baseFare },
  ];
  if (input.policy.calculation.dimensionCombination === "SUM") {
    lines.push(
      { code: "DISTANCE", kind: "DISTANCE", amount: distanceFare },
      { code: "WEIGHT", kind: "WEIGHT", amount: weightFare },
    );
  } else lines.push({ code: "DIMENSIONS", kind: "DIMENSIONS", amount: dimensions });
  for (const charge of charges)
    lines.push({
      code: charge.code,
      kind: charge.kind === "DELIVERY_FEE" ? "TRANSPORT_FEE" : "ADDITIONAL_CHARGE",
      amount: charge.amount,
    });
  if (compareBdtMoney(total, preMinimum) > 0) {
    lines.push({
      code: "MINIMUM_FARE_ADJUSTMENT",
      kind: "MINIMUM_ADJUSTMENT",
      amount: subtractBdtMoney(total, preMinimum),
    });
  }
  return makeSnapshot({
    quoteId: input.quote.id,
    policyVersion: input.policy.version,
    policyRevision: input.policy.revision,
    calculationRevision: input.policy.calculationRevision,
    lines,
    total,
    calculatedAt: input.calculatedAt,
  });
}

function parseQuoteRecord(input: unknown): QuoteRecord {
  const parsed = recordSchema.safeParse(input);
  if (!parsed.success) fail("QUOTE_UNAVAILABLE");
  const normalize = (
    candidate: z.output<typeof quoteSnapshotSchema> | null,
  ): TransportQuoteSnapshot | null => {
    if (!candidate) return null;
    const normalized = makeSnapshot({
      quoteId: candidate.quoteId,
      policyVersion: candidate.policyVersion,
      policyRevision: candidate.policyRevision,
      calculationRevision: candidate.calculationRevision,
      lines: candidate.lines,
      total: candidate.total,
      calculatedAt: candidate.calculatedAt,
    });
    if (
      normalized.quoteId !== parsed.data.id ||
      normalized.policyVersion !== parsed.data.policyVersion ||
      normalized.policyRevision !== parsed.data.policyRevision ||
      normalized.calculationRevision !== parsed.data.calculationRevision
    )
      fail("QUOTE_UNAVAILABLE");
    return normalized;
  };
  const record: QuoteRecord = {
    ...parsed.data,
    estimate: normalize(parsed.data.estimate),
    acceptedSnapshot: normalize(parsed.data.acceptedSnapshot),
  };
  if (
    (record.status === "ACCEPTED") !== (record.acceptedSnapshot !== null) ||
    (record.acceptedSnapshot && record.acceptedSnapshot.calculatedAt < record.requestedAt) ||
    record.history.length !== record.version
  )
    fail("QUOTE_UNAVAILABLE");
  return record;
}

function safeProjection(record: QuoteRecord, audience: QuoteGrant["audience"], actorId?: string) {
  const common = {
    id: record.id,
    bookingId: record.bookingId,
    status: record.status,
    version: record.version,
    expiresAt: record.expiresAt,
    policyRevision: record.policyRevision,
  };
  if (audience === "CUSTOMER")
    return freeze({
      ...common,
      estimate: record.estimate,
      acceptedSnapshot: record.acceptedSnapshot,
      providerProposal: record.approvedProposal,
    });
  if (audience === "PROVIDER")
    return freeze({
      ...common,
      goodsCategory: record.goodsCategory,
      vehicleCategory: record.vehicleCategory,
      distanceKm: record.distanceKm,
      weightKg: record.weightKg,
      estimate: record.estimate,
      ...(record.providerId === actorId ? { providerProposal: record.providerProposal } : {}),
    });
  if (audience === "OPERATIONS")
    return freeze({
      ...common,
      customerId: record.customerId,
      providerId: record.providerId,
      goodsCategory: record.goodsCategory,
      vehicleCategory: record.vehicleCategory,
      estimate: record.estimate,
      providerProposal: record.providerProposal,
      approvedProposal: record.approvedProposal,
      acceptedSnapshot: record.acceptedSnapshot,
      history: record.history,
    });
  return freeze({
    ...common,
    estimate: record.estimate,
    acceptedSnapshot: record.acceptedSnapshot,
  });
}

export function createTransportQuoteService(deps: TransportQuoteDependencies) {
  async function actor(): Promise<Actor> {
    const parsed = actorSchema.safeParse(await deps.identity.getActor());
    if (!parsed.success) fail("QUOTE_UNAVAILABLE");
    return parsed.data;
  }
  async function authorize(
    who: Actor,
    action: QuoteOperation,
    bookingId: string,
    quote: QuoteRecord | null,
  ) {
    const parsed = grantSchema.safeParse(
      await deps.authorization.authorize({ actor: who, action, bookingId, quote }),
    );
    if (
      !parsed.success ||
      parsed.data.actorId !== who.id ||
      parsed.data.action !== action ||
      parsed.data.resourceId !== (quote?.id ?? bookingId)
    )
      fail("QUOTE_UNAVAILABLE");
    if (quote && parsed.data.ownerId !== quote.customerId) fail("QUOTE_UNAVAILABLE");
    if (quote && who.kind === "CUSTOMER" && who.id !== quote.customerId) fail("QUOTE_UNAVAILABLE");
    if (
      quote &&
      who.kind === "PROVIDER" &&
      quote.providerId !== null &&
      quote.providerId !== who.id &&
      action !== "READ_QUOTE"
    )
      fail("QUOTE_UNAVAILABLE");
    if (parsed.data.audience !== who.kind) fail("QUOTE_UNAVAILABLE");
    return parsed.data;
  }
  function checkHistory(record: QuoteRecord, rows: readonly unknown[]) {
    const events = z.array(eventSchema).max(10000).parse(rows);
    let status: z.output<typeof quoteStatus> | null = null;
    for (const [index, event] of events.entries()) {
      const transitionValid =
        index === 0
          ? event.action === "REQUEST_QUOTE" &&
            event.previousStatus === null &&
            ["REQUESTED", "ESTIMATED"].includes(event.resultingStatus)
          : event.previousStatus === status &&
            ((event.action === "SUBMIT_PROVIDER_QUOTE" &&
              ["REQUESTED", "ESTIMATED"].includes(status ?? "") &&
              event.resultingStatus === "SUBMITTED") ||
              (event.action === "APPROVE_PROVIDER_QUOTE" &&
                status === "SUBMITTED" &&
                event.resultingStatus === "APPROVED") ||
              (event.action === "REJECT_PROVIDER_QUOTE" &&
                status === "SUBMITTED" &&
                event.resultingStatus === "REJECTED") ||
              (event.action === "ACCEPT_QUOTE" &&
                ["ESTIMATED", "APPROVED"].includes(status ?? "") &&
                event.resultingStatus === "ACCEPTED") ||
              (event.action === "EXPIRE_QUOTE" &&
                ["REQUESTED", "ESTIMATED", "SUBMITTED", "APPROVED"].includes(status ?? "") &&
                event.resultingStatus === "EXPIRED"));
      if (
        !transitionValid ||
        event.sequence !== index + 1 ||
        event.policyRevision !== record.policyRevision ||
        (index > 0 && event.recordedAt < events[index - 1]!.recordedAt)
      )
        fail("QUOTE_UNAVAILABLE");
      status = event.resultingStatus;
    }
    if (
      events.length !== record.version ||
      events.length !== record.history.length ||
      JSON.stringify(events) !== JSON.stringify(record.history) ||
      status !== record.status
    )
      fail("QUOTE_UNAVAILABLE");
    return events;
  }
  async function load(quoteId: string) {
    const record = parseQuoteRecord(await deps.repository.resolve(quoteId));
    if (record.id !== quoteId) fail("QUOTE_UNAVAILABLE");
    const rows = await deps.repository.history(quoteId);
    checkHistory(record, rows);
    return record;
  }
  async function commit(input: {
    who: Actor;
    grant: QuoteGrant;
    previous: QuoteRecord | null;
    next: QuoteRecord;
    action: string;
    key: string;
    expectedVersion: number;
    canonicalPayload: string;
    reason: string | null;
    now: string;
  }) {
    const scope = scopeSchema.parse({
      actorId: input.who.id,
      action: input.action,
      key: input.key,
    });
    const receipt = await deps.repository.findReceipt(scope);
    if (receipt) {
      if (receipt.canonicalPayload !== input.canonicalPayload) fail("IDEMPOTENCY_CONFLICT");
      const stored = parseQuoteRecord(receipt.result);
      return safeProjection(stored, input.grant.audience, input.who.id);
    }
    if (input.previous && input.previous.version !== input.expectedVersion) fail("CONFLICT");
    const event = eventSchema.parse({
      sequence: input.next.history.length + 1,
      action: input.action,
      previousStatus: input.previous?.status ?? null,
      resultingStatus: input.next.status,
      actorId: input.who.id,
      audience: input.who.kind,
      policyRevision: input.next.policyRevision,
      recordedAt: input.now,
      reason: input.reason,
    });
    input.next.history.push(event);
    const committed = await deps.repository.commit({
      previous: input.previous,
      next: input.next,
      expectedVersion: input.expectedVersion,
      scope,
      canonicalPayload: input.canonicalPayload,
      grant: input.grant,
      event,
    });
    if (committed.kind === "conflict") fail("CONFLICT");
    if (committed.kind !== "created" && committed.kind !== "existing") fail("QUOTE_UNAVAILABLE");
    const record = parseQuoteRecord(committed.result);
    if (committed.kind === "created" && record.version !== input.expectedVersion + 1)
      fail("QUOTE_UNAVAILABLE");
    return safeProjection(record, input.grant.audience, input.who.id);
  }
  async function replayIfAny(input: {
    who: Actor;
    grant: QuoteGrant;
    action: string;
    key: string;
    canonicalPayload: string;
  }) {
    const scope = scopeSchema.parse({
      actorId: input.who.id,
      action: input.action,
      key: input.key,
    });
    const receipt = await deps.repository.findReceipt(scope);
    if (!receipt) return null;
    if (receipt.canonicalPayload !== input.canonicalPayload) fail("IDEMPOTENCY_CONFLICT");
    return safeProjection(parseQuoteRecord(receipt.result), input.grant.audience, input.who.id);
  }
  async function pricingFor(
    who: Actor,
    bookingId: string,
    goodsCategory: string,
    vehicleCategory: string,
    now: string,
  ) {
    const resolved = await deps.pricing.resolve({
      actor: who,
      bookingId,
      goodsCategory,
      vehicleCategory,
    });
    if (!resolved) fail("QUOTE_UNAVAILABLE");
    const policy = validateTransportPricingPolicy(resolved.policy, resolved.approval, now);
    const expiry = time.parse(resolved.expiryPolicy.resolve({ now, mode: "TRANSPORT_QUOTE" }));
    if (expiry <= now) fail("QUOTE_UNAVAILABLE");
    return { policy, expiry };
  }

  return {
    async request(input: unknown) {
      try {
        const parsed = requestSchema.safeParse(input);
        if (!parsed.success) fail("INVALID_INPUT");
        const who = await actor();
        if (who.kind !== "CUSTOMER") fail("QUOTE_UNAVAILABLE");
        const now = time.parse(deps.clock.now());
        const grant = await authorize(who, "REQUEST_QUOTE", parsed.data.bookingId, null);
        if (grant.ownerId !== who.id) fail("QUOTE_UNAVAILABLE");
        const canonicalPayload = JSON.stringify(parsed.data);
        const replay = await replayIfAny({
          who,
          grant,
          action: "REQUEST_QUOTE",
          key: parsed.data.idempotencyKey,
          canonicalPayload,
        });
        if (replay) return { ok: true as const, quote: replay };
        const { policy, expiry } = await pricingFor(
          who,
          parsed.data.bookingId,
          parsed.data.goodsCategory,
          parsed.data.vehicleCategory,
          now,
        );
        if (policy.scope.kind !== "DEFAULT") fail("QUOTE_UNAVAILABLE");
        const quoteId = id.parse(await deps.identifiers.generate());
        const rule = resolveTransportPricingRule(policy, parsed.data);
        const fare = calculateTransportFare({
          policy,
          evaluatedAt: now,
          goodsCategory: parsed.data.goodsCategory,
          vehicleCategory: parsed.data.vehicleCategory,
          distanceKm: parsed.data.distanceKm,
          weightKg: parsed.data.weightKg,
        });
        const estimate =
          rule.mode === "CONFIRMATION_REQUIRED" ? null : snapshotForFare(quoteId, fare);
        const record: QuoteRecord = {
          id: quoteId,
          bookingId: parsed.data.bookingId,
          customerId: who.id,
          providerId: null,
          goodsCategory: parsed.data.goodsCategory,
          vehicleCategory: parsed.data.vehicleCategory,
          distanceKm: parsed.data.distanceKm,
          weightKg: parsed.data.weightKg,
          policyVersion: policy.version,
          policyRevision: policy.revision,
          calculationRevision: policy.calculationRevision,
          version: 1,
          status: estimate ? "ESTIMATED" : "REQUESTED",
          requestedAt: now,
          expiresAt: expiry,
          estimate,
          providerProposal: null,
          approvedProposal: null,
          acceptedSnapshot: null,
          history: [],
        };
        return {
          ok: true as const,
          quote: await commit({
            who,
            grant,
            previous: null,
            next: record,
            action: "REQUEST_QUOTE",
            key: parsed.data.idempotencyKey,
            expectedVersion: 0,
            canonicalPayload,
            reason: null,
            now,
          }),
        };
      } catch (error) {
        return failure(error);
      }
    },
    async submitProvider(input: { quoteId: string; command: unknown }) {
      try {
        const parsed = providerInputSchema.safeParse(input.command);
        if (!parsed.success) fail("INVALID_INPUT");
        const who = await actor();
        if (who.kind !== "PROVIDER") fail("QUOTE_UNAVAILABLE");
        const quote = await load(id.parse(input.quoteId));
        const now = time.parse(deps.clock.now());
        const grant = await authorize(who, "SUBMIT_PROVIDER_QUOTE", quote.bookingId, quote);
        if (grant.ownerId !== quote.customerId) fail("QUOTE_UNAVAILABLE");
        const canonicalPayload = JSON.stringify({ quoteId: quote.id, command: parsed.data });
        const replay = await replayIfAny({
          who,
          grant,
          action: "SUBMIT_PROVIDER_QUOTE",
          key: parsed.data.idempotencyKey,
          canonicalPayload,
        });
        if (replay) return { ok: true as const, quote: replay };
        if (now >= quote.expiresAt || !["REQUESTED", "ESTIMATED"].includes(quote.status))
          fail("QUOTE_UNAVAILABLE");
        const { policy } = await pricingFor(
          who,
          quote.bookingId,
          quote.goodsCategory,
          quote.vehicleCategory,
          now,
        );
        if (
          policy.version !== quote.policyVersion ||
          policy.revision !== quote.policyRevision ||
          policy.calculationRevision !== quote.calculationRevision ||
          (policy.scope.kind === "PROVIDER" && policy.scope.providerId !== who.id)
        )
          fail("QUOTE_UNAVAILABLE");
        const trusted = assertPricingGrant(
          {
            allowed: true,
            actorId: who.id,
            action: "SUBMIT_PROVIDER_QUOTE",
            resourceId: quote.bookingId,
            policyRevision: policy.revision,
            authorizationRevision: grant.authorizationRevision,
          },
          {
            actorId: who.id,
            action: "SUBMIT_PROVIDER_QUOTE",
            resourceId: quote.bookingId,
            policyRevision: policy.revision,
          },
        );
        const providerPolicy = await deps.pricing.providerConstraint({ actor: who, quote, policy });
        const proposalInput = {
          ...z.record(z.string(), z.unknown()).parse(parsed.data.proposal),
          quoteId: quote.id,
          providerId: who.id,
          bookingId: quote.bookingId,
          idempotencyKey: parsed.data.idempotencyKey,
          policyVersion: policy.version,
          policyRevision: policy.revision,
        } as ProviderPricingProposalInput;
        const proposal = validateProviderPricingProposal(proposalInput, {
          policy,
          constraint: providerPolicy,
          grant: trusted,
          now,
        });
        const next = structuredClone(quote);
        next.version++;
        next.status = "SUBMITTED";
        next.providerId = who.id;
        next.providerProposal = proposal;
        const result = await commit({
          who,
          grant,
          previous: quote,
          next,
          action: "SUBMIT_PROVIDER_QUOTE",
          key: parsed.data.idempotencyKey,
          expectedVersion: parsed.data.expectedVersion,
          canonicalPayload,
          reason: null,
          now,
        });
        return { ok: true as const, quote: result };
      } catch (error) {
        return failure(error);
      }
    },
    async review(input: { quoteId: string; decision: "APPROVE" | "REJECT"; command: unknown }) {
      try {
        const parsed = decisionSchema.safeParse(input.command);
        if (!parsed.success || (input.decision === "REJECT" && !parsed.data.reason))
          fail("INVALID_INPUT");
        const who = await actor();
        const quote = await load(id.parse(input.quoteId));
        const now = time.parse(deps.clock.now());
        const action =
          input.decision === "APPROVE" ? "APPROVE_PROVIDER_QUOTE" : "REJECT_PROVIDER_QUOTE";
        const grant = await authorize(who, action, quote.bookingId, quote);
        const canonicalPayload = JSON.stringify({
          quoteId: quote.id,
          decision: input.decision,
          reason: parsed.data.reason,
          expectedVersion: parsed.data.expectedVersion,
        });
        const replay = await replayIfAny({
          who,
          grant,
          action,
          key: parsed.data.idempotencyKey,
          canonicalPayload,
        });
        if (replay) return { ok: true as const, quote: replay };
        if (now >= quote.expiresAt || quote.status !== "SUBMITTED" || !quote.providerProposal)
          fail("QUOTE_UNAVAILABLE");
        const { policy } = await pricingFor(
          who,
          quote.bookingId,
          quote.goodsCategory,
          quote.vehicleCategory,
          now,
        );
        if (
          policy.version !== quote.policyVersion ||
          policy.revision !== quote.policyRevision ||
          policy.calculationRevision !== quote.calculationRevision
        )
          fail("QUOTE_UNAVAILABLE");
        const storedProposal = z.record(z.string(), z.unknown()).safeParse(quote.providerProposal);
        if (
          !storedProposal.success ||
          storedProposal.data.quoteId !== quote.id ||
          storedProposal.data.providerId !== quote.providerId ||
          storedProposal.data.policyRevision !== quote.policyRevision ||
          storedProposal.data.status !== "SUBMITTED"
        )
          fail("QUOTE_UNAVAILABLE");
        const proposal = decideProviderQuotation({
          quotation: quote.providerProposal as ReturnType<typeof validateProviderPricingProposal>,
          decision: input.decision,
          grant: {
            allowed: true,
            actorId: who.id,
            action,
            resourceId: quote.id,
            policyRevision: quote.policyRevision,
            authorizationRevision: grant.authorizationRevision,
          },
          actorId: who.id,
          reason: parsed.data.reason,
          approvedAt: now,
        });
        const next = structuredClone(quote);
        next.version++;
        next.providerProposal = proposal;
        next.status = input.decision === "APPROVE" ? "APPROVED" : "REJECTED";
        if (input.decision === "APPROVE") next.approvedProposal = proposal.approvedSnapshot;
        const result = await commit({
          who,
          grant,
          previous: quote,
          next,
          action,
          key: parsed.data.idempotencyKey,
          expectedVersion: parsed.data.expectedVersion,
          canonicalPayload,
          reason: parsed.data.reason,
          now,
        });
        return { ok: true as const, quote: result };
      } catch (error) {
        return failure(error);
      }
    },
    async accept(input: { quoteId: string; command: unknown }) {
      try {
        const parsed = acceptSchema.safeParse(input.command);
        if (!parsed.success) fail("INVALID_INPUT");
        const who = await actor();
        if (who.kind !== "CUSTOMER") fail("QUOTE_UNAVAILABLE");
        const quote = await load(id.parse(input.quoteId));
        const now = time.parse(deps.clock.now());
        const grant = await authorize(who, "ACCEPT_QUOTE", quote.bookingId, quote);
        if (grant.ownerId !== quote.customerId || who.id !== quote.customerId)
          fail("QUOTE_UNAVAILABLE");
        const canonicalPayload = JSON.stringify({
          quoteId: quote.id,
          expectedVersion: parsed.data.expectedVersion,
        });
        const replay = await replayIfAny({
          who,
          grant,
          action: "ACCEPT_QUOTE",
          key: parsed.data.idempotencyKey,
          canonicalPayload,
        });
        if (replay) return { ok: true as const, quote: replay };
        if (now >= quote.expiresAt) fail("QUOTE_UNAVAILABLE");
        if (!["ESTIMATED", "APPROVED"].includes(quote.status)) fail("QUOTE_UNAVAILABLE");
        const { policy } = await pricingFor(
          who,
          quote.bookingId,
          quote.goodsCategory,
          quote.vehicleCategory,
          now,
        );
        if (
          policy.version !== quote.policyVersion ||
          policy.revision !== quote.policyRevision ||
          policy.calculationRevision !== quote.calculationRevision
        )
          fail("QUOTE_UNAVAILABLE");
        let snapshot: TransportQuoteSnapshot;
        if (quote.status === "ESTIMATED") {
          if (!quote.estimate) fail("QUOTE_UNAVAILABLE");
          const fare = calculateTransportFare({
            policy,
            evaluatedAt: now,
            goodsCategory: quote.goodsCategory,
            vehicleCategory: quote.vehicleCategory,
            distanceKm: quote.distanceKm,
            weightKg: quote.weightKg,
          });
          const current = snapshotForFare(quote.id, fare);
          if (
            JSON.stringify(current.lines) !== JSON.stringify(quote.estimate.lines) ||
            compareBdtMoney(current.total, quote.estimate.total) !== 0
          )
            fail("QUOTE_UNAVAILABLE");
          snapshot = current;
        } else {
          if (!quote.approvedProposal) fail("QUOTE_UNAVAILABLE");
          snapshot = snapshotForProvider({
            quote,
            policy,
            approvedProposal: quote.approvedProposal,
            calculatedAt: now,
          });
        }
        const next = structuredClone(quote);
        next.version++;
        next.status = "ACCEPTED";
        next.acceptedSnapshot = snapshot;
        return {
          ok: true as const,
          quote: await commit({
            who,
            grant,
            previous: quote,
            next,
            action: "ACCEPT_QUOTE",
            key: parsed.data.idempotencyKey,
            expectedVersion: parsed.data.expectedVersion,
            canonicalPayload,
            reason: null,
            now,
          }),
        };
      } catch (error) {
        return failure(error);
      }
    },
    async expire(input: { quoteId: string; expectedVersion: number; idempotencyKey: string }) {
      try {
        const command = z
          .strictObject({ expectedVersion: version, idempotencyKey: idemKey })
          .safeParse({
            expectedVersion: input.expectedVersion,
            idempotencyKey: input.idempotencyKey,
          });
        if (!command.success) fail("INVALID_INPUT");
        const who = await actor();
        const quote = await load(id.parse(input.quoteId));
        const now = time.parse(deps.clock.now());
        const grant = await authorize(who, "EXPIRE_QUOTE", quote.bookingId, quote);
        const canonicalPayload = JSON.stringify({
          quoteId: quote.id,
          expectedVersion: command.data.expectedVersion,
        });
        const replay = await replayIfAny({
          who,
          grant,
          action: "EXPIRE_QUOTE",
          key: command.data.idempotencyKey,
          canonicalPayload,
        });
        if (replay) return { ok: true as const, quote: replay };
        if (now < quote.expiresAt || ["ACCEPTED", "REJECTED", "EXPIRED"].includes(quote.status))
          fail("QUOTE_UNAVAILABLE");
        const next = structuredClone(quote);
        next.version++;
        next.status = "EXPIRED";
        return {
          ok: true as const,
          quote: await commit({
            who,
            grant,
            previous: quote,
            next,
            action: "EXPIRE_QUOTE",
            key: command.data.idempotencyKey,
            expectedVersion: command.data.expectedVersion,
            canonicalPayload,
            reason: null,
            now,
          }),
        };
      } catch (error) {
        return failure(error);
      }
    },
    async get(quoteId: string) {
      try {
        const who = await actor();
        const quote = await load(id.parse(quoteId));
        const grant = await authorize(who, "READ_QUOTE", quote.bookingId, quote);
        if (grant.ownerId !== quote.customerId && grant.audience !== "OPERATIONS")
          fail("QUOTE_UNAVAILABLE");
        return {
          ok: true as const,
          quote: safeProjection(quote, grant.audience, who.id),
          history:
            grant.audience === "OPERATIONS"
              ? quote.history.map(({ sequence, action, recordedAt, policyRevision, reason }) => ({
                  sequence,
                  action,
                  recordedAt,
                  policyRevision,
                  reason,
                }))
              : quote.history.map(({ sequence, action, recordedAt }) => ({
                  sequence,
                  action,
                  recordedAt,
                })),
        };
      } catch (error) {
        return failure(error);
      }
    },
  };
}
