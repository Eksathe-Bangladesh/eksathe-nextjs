import { z } from "zod";

import { compareBdtMoney, validateBdtMoney, type BdtMoney } from "../domain/logistics-pricing";
import {
  trackingIdentifierSchema as id,
  trackingTimestampSchema as time,
} from "../domain/logistics-tracking";

const idempotencyKey = z
  .string()
  .min(16)
  .max(128)
  .regex(/^[A-Za-z0-9_-]+$/);
const version = z.number().int().nonnegative().max(2147483646);
const paymentStatus = z.enum(["PENDING", "CONFIRMED", "FAILED", "EXPIRED", "CANCELLED"]);
const money = z.unknown().transform((input, context): BdtMoney => {
  try {
    return validateBdtMoney(input);
  } catch {
    context.addIssue({ code: "custom", message: "Invalid payment amount" });
    return z.NEVER;
  }
});
const audience = z.enum(["CUSTOMER", "PROVIDER", "OPERATIONS", "SYSTEM"]);
const actorSchema = z.strictObject({
  id,
  kind: z.enum(["CUSTOMER", "PROVIDER", "OPERATIONS", "SYSTEM"]),
});
type Actor = z.output<typeof actorSchema>;
const actionSchema = z.enum([
  "CREATE_PAYMENT_OBLIGATION",
  "INITIATE_PAYMENT",
  "VERIFY_PAYMENT",
  "EXPIRE_PAYMENT",
  "CANCEL_PAYMENT",
  "RECORD_PAYMENT_DISCREPANCY",
  "RECONCILE_PAYMENT_DISCREPANCY",
  "READ_PAYMENT",
]);
type PaymentAction = z.output<typeof actionSchema>;

export const transportPaymentMethodPolicySchema = z
  .strictObject({
    status: z.literal("APPROVED"),
    revision: id,
    effectiveFrom: time,
    effectiveUntil: time.nullable(),
    methods: z
      .array(z.strictObject({ code: id, enabled: z.boolean(), currency: z.literal("BDT") }))
      .min(1)
      .max(100),
  })
  .superRefine((policy, context) => {
    if (policy.effectiveUntil !== null && policy.effectiveUntil <= policy.effectiveFrom)
      context.addIssue({ code: "custom", message: "Invalid payment method policy interval" });
    if (new Set(policy.methods.map((method) => method.code)).size !== policy.methods.length)
      context.addIssue({ code: "custom", message: "Duplicate payment method" });
  });

const eventSchema = z.strictObject({
  sequence: z.number().int().positive(),
  action: z.enum([
    "CREATE_PAYMENT_OBLIGATION",
    "INITIATE_PAYMENT",
    "VERIFY_PAYMENT",
    "EXPIRE_PAYMENT",
    "CANCEL_PAYMENT",
    "RECORD_PAYMENT_DISCREPANCY",
    "RECONCILE_PAYMENT_DISCREPANCY",
  ]),
  previousStatus: paymentStatus.nullable(),
  resultingStatus: paymentStatus,
  actorId: id,
  audience: z.enum(["CUSTOMER", "PROVIDER", "OPERATIONS", "SYSTEM"]),
  policyRevision: id,
  recordedAt: time,
  externalReference: id.nullable(),
  reason: z.string().nullable(),
});
const discrepancySchema = z.strictObject({
  reference: id,
  expectedAmount: money,
  observedAmount: money,
  reason: z.string().trim().min(1).max(1000),
  status: z.enum(["OPEN", "RECONCILED"]),
  reconciliationReference: id.nullable(),
  recordedAt: time,
  reconciledAt: time.nullable(),
});
const paymentRecordSchema = z.strictObject({
  id,
  paymentReference: id,
  bookingId: id,
  acceptedQuoteId: id,
  customerId: id,
  providerId: id,
  amount: money,
  currency: z.literal("BDT"),
  methodCode: id,
  policyRevision: id,
  pricingPolicyRevision: id,
  version: z.number().int().positive().max(2147483647),
  status: paymentStatus,
  createdAt: time,
  expiresAt: time,
  initiatedAt: time.nullable(),
  confirmedAt: time.nullable(),
  transactionId: id.nullable(),
  discrepancy: discrepancySchema.nullable(),
  history: z.array(eventSchema).max(10000),
});
export type TransportPaymentRecord = z.output<typeof paymentRecordSchema>;

const obligationCommandSchema = z.strictObject({
  bookingId: id,
  acceptedQuoteId: id,
  methodCode: id,
  expectedVersion: z.literal(0),
  idempotencyKey,
});
const paymentCommandSchema = z.strictObject({ expectedVersion: version, idempotencyKey });
const discrepancyCommandSchema = z.strictObject({
  expectedVersion: version,
  idempotencyKey,
  observedAmount: money,
  reason: z.string().trim().min(1).max(1000),
  externalReference: id,
});
const reconcileCommandSchema = z.strictObject({
  expectedVersion: version,
  idempotencyKey,
  reason: z.string().trim().min(1).max(1000),
  reconciliationReference: id,
});

const grantSchema = z.strictObject({
  allowed: z.literal(true),
  actorId: id,
  action: actionSchema,
  resourceId: id,
  customerId: id,
  providerId: id.nullable(),
  audience: z.enum(["CUSTOMER", "PROVIDER", "OPERATIONS", "SYSTEM"]),
  authorizationRevision: id,
});
type PaymentGrant = z.output<typeof grantSchema>;
const scopeSchema = z.strictObject({ actorId: id, action: actionSchema, key: idempotencyKey });
type PaymentScope = z.output<typeof scopeSchema>;

export type TrustedPaymentVerification = {
  verified: true;
  verificationReference: string;
  paymentReference: string;
  transactionId: string;
  amount: unknown;
  currency: "BDT";
  result: "CONFIRMED" | "FAILED";
  verifiedAt: string;
  policyRevision: string;
};
export type PaymentCommit = {
  previous: TransportPaymentRecord | null;
  next: TransportPaymentRecord;
  expectedVersion: number;
  scope: PaymentScope;
  canonicalPayload: string;
  grant: PaymentGrant;
  event: z.output<typeof eventSchema>;
};

export interface TransportPaymentDependencies {
  identity: { getActor(): Promise<unknown> };
  authorization: {
    authorize(input: {
      actor: Actor;
      action: PaymentAction;
      payment: TransportPaymentRecord | null;
      bookingId: string;
    }): Promise<unknown>;
  };
  linkage: {
    resolve(input: { bookingId: string; acceptedQuoteId: string; actor: Actor }): Promise<unknown>;
  };
  paymentMethods: {
    resolve(input: { actor: Actor; bookingId: string }): Promise<unknown>;
  };
  expiryPolicy: {
    expiresAt(input: { createdAt: string; methodCode: string; policyRevision: string }): string;
  };
  identifiers: { generate(kind: "payment" | "payment-reference" | "discrepancy"): Promise<string> };
  clock: { now(): string };
  verifier: {
    /** Must independently verify an authoritative provider callback/ledger result, never request-body claims. */
    verify(input: {
      paymentReference: string;
      methodCode: string;
      expectedAmount: BdtMoney;
      currency: "BDT";
    }): Promise<unknown>;
  };
  projectionPolicy: {
    allowedFields(input: {
      audience: z.output<typeof audience>;
      action: "READ_PAYMENT";
    }): Promise<unknown>;
  };
  repository: {
    resolve(paymentId: string): Promise<unknown>;
    findByAcceptedQuote(acceptedQuoteId: string): Promise<unknown>;
    findByTransactionId(transactionId: string): Promise<unknown>;
    findReceipt(scope: PaymentScope): Promise<{ canonicalPayload: string; result: unknown } | null>;
    history(paymentId: string): Promise<readonly unknown[]>;
    /** Atomic: reauthorize/recheck revision, unique accepted quote and transaction id, scoped idempotency, CAS, append history, and persist all-or-none. */
    commit(
      input: PaymentCommit,
    ): Promise<
      { kind: "created" | "existing"; result: unknown } | { kind: "conflict" | "unavailable" }
    >;
  };
}

type FailureCode =
  | "INVALID_INPUT"
  | "PAYMENT_UNAVAILABLE"
  | "NOT_ALLOWED"
  | "CONFLICT"
  | "IDEMPOTENCY_CONFLICT";
class PaymentError extends Error {
  constructor(readonly code: FailureCode) {
    super(code);
  }
}
function fail(code: FailureCode): never {
  throw new PaymentError(code);
}
function failure(error: unknown) {
  return {
    ok: false as const,
    code: error instanceof PaymentError ? error.code : ("PAYMENT_UNAVAILABLE" as const),
  };
}
function freeze<T>(value: T): T {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) freeze(child);
  }
  return value;
}

const projectionFields = [
  "id",
  "paymentReference",
  "bookingId",
  "acceptedQuoteId",
  "customerId",
  "providerId",
  "amount",
  "currency",
  "methodCode",
  "policyRevision",
  "version",
  "status",
  "createdAt",
  "initiatedAt",
  "confirmedAt",
  "transactionId",
  "discrepancy",
] as const;
type ProjectionField = (typeof projectionFields)[number];
export type TransportPaymentProjection = Pick<TransportPaymentRecord, "id"> &
  Partial<Omit<TransportPaymentRecord, "id">>;

export function createTransportPaymentService(deps: TransportPaymentDependencies) {
  async function actor(): Promise<Actor> {
    const result = actorSchema.safeParse(await deps.identity.getActor());
    if (!result.success) fail("PAYMENT_UNAVAILABLE");
    return result.data;
  }
  async function authorize(
    who: Actor,
    action: PaymentAction,
    bookingId: string,
    payment: TransportPaymentRecord | null,
  ) {
    const grant = grantSchema.safeParse(
      await deps.authorization.authorize({ actor: who, action, bookingId, payment }),
    );
    if (
      !grant.success ||
      grant.data.actorId !== who.id ||
      grant.data.action !== action ||
      grant.data.resourceId !== (payment?.id ?? bookingId) ||
      grant.data.audience !== who.kind ||
      (payment &&
        (grant.data.customerId !== payment.customerId ||
          grant.data.providerId !== payment.providerId)) ||
      (who.kind === "CUSTOMER" && payment && who.id !== payment.customerId) ||
      (who.kind === "PROVIDER" && payment && who.id !== payment.providerId)
    )
      fail("PAYMENT_UNAVAILABLE");
    return grant.data;
  }
  function parseRecord(input: unknown): TransportPaymentRecord {
    const result = paymentRecordSchema.safeParse(input);
    if (
      !result.success ||
      result.data.history.length !== result.data.version ||
      (result.data.status === "CONFIRMED" &&
        (result.data.confirmedAt === null || result.data.transactionId === null)) ||
      (result.data.status !== "CONFIRMED" && result.data.confirmedAt !== null) ||
      result.data.expiresAt <= result.data.createdAt
    )
      fail("PAYMENT_UNAVAILABLE");
    return result.data;
  }
  function validateHistory(record: TransportPaymentRecord, rows: readonly unknown[]) {
    const events = z.array(eventSchema).max(10000).safeParse(rows);
    if (
      !events.success ||
      JSON.stringify(events.data) !== JSON.stringify(record.history) ||
      events.data.length !== record.version
    )
      fail("PAYMENT_UNAVAILABLE");
    let status: z.output<typeof paymentStatus> | null = null;
    for (const [index, event] of events.data.entries()) {
      let valid = false;
      if (index === 0)
        valid =
          event.action === "CREATE_PAYMENT_OBLIGATION" &&
          event.previousStatus === null &&
          event.resultingStatus === "PENDING";
      else if (event.action === "INITIATE_PAYMENT")
        valid =
          status === "PENDING" &&
          event.previousStatus === status &&
          event.resultingStatus === status;
      else if (event.action === "VERIFY_PAYMENT")
        valid =
          status === "PENDING" &&
          event.previousStatus === status &&
          ["CONFIRMED", "FAILED"].includes(event.resultingStatus);
      else if (event.action === "EXPIRE_PAYMENT" || event.action === "CANCEL_PAYMENT")
        valid =
          status === "PENDING" &&
          event.previousStatus === status &&
          event.resultingStatus === (event.action === "EXPIRE_PAYMENT" ? "EXPIRED" : "CANCELLED");
      else if (
        event.action === "RECORD_PAYMENT_DISCREPANCY" ||
        event.action === "RECONCILE_PAYMENT_DISCREPANCY"
      )
        valid = event.previousStatus === status && event.resultingStatus === status;
      if (
        !valid ||
        event.sequence !== index + 1 ||
        event.policyRevision !== record.policyRevision ||
        (index > 0 && event.recordedAt < events.data[index - 1]!.recordedAt)
      )
        fail("PAYMENT_UNAVAILABLE");
      status = event.resultingStatus;
    }
    if (status !== record.status) fail("PAYMENT_UNAVAILABLE");
    return events.data;
  }
  async function load(paymentId: string) {
    const record = parseRecord(await deps.repository.resolve(id.parse(paymentId)));
    if (record.id !== paymentId) fail("PAYMENT_UNAVAILABLE");
    validateHistory(record, await deps.repository.history(paymentId));
    return record;
  }
  async function project(
    record: TransportPaymentRecord,
    grant: PaymentGrant,
  ): Promise<TransportPaymentProjection> {
    const fields = z.array(z.enum(projectionFields)).safeParse(
      await deps.projectionPolicy.allowedFields({
        audience: audience.parse(grant.audience),
        action: "READ_PAYMENT",
      }),
    );
    if (!fields.success || !fields.data.includes("id")) fail("PAYMENT_UNAVAILABLE");
    const output: Record<string, unknown> = {};
    const allowed = new Set<ProjectionField>(fields.data);
    for (const field of projectionFields) if (allowed.has(field)) output[field] = record[field];
    return freeze(output as TransportPaymentProjection);
  }
  async function replay(scope: PaymentScope, canonicalPayload: string, grant: PaymentGrant) {
    const receipt = await deps.repository.findReceipt(scope);
    if (!receipt) return null;
    if (receipt.canonicalPayload !== canonicalPayload) fail("IDEMPOTENCY_CONFLICT");
    return project(parseRecord(receipt.result), grant);
  }
  async function commit(input: {
    actor: Actor;
    grant: PaymentGrant;
    previous: TransportPaymentRecord | null;
    next: TransportPaymentRecord;
    action: PaymentAction;
    expectedVersion: number;
    idempotencyKey: string;
    canonicalPayload: string;
    now: string;
    reason: string | null;
    externalReference: string | null;
  }) {
    const scope = scopeSchema.parse({
      actorId: input.actor.id,
      action: input.action,
      key: input.idempotencyKey,
    });
    const existing = await replay(scope, input.canonicalPayload, input.grant);
    if (existing) return existing;
    if (input.previous && input.previous.version !== input.expectedVersion) fail("CONFLICT");
    const event = eventSchema.parse({
      sequence: input.next.history.length + 1,
      action: input.action,
      previousStatus: input.previous?.status ?? null,
      resultingStatus: input.next.status,
      actorId: input.actor.id,
      audience: input.actor.kind,
      policyRevision: input.next.policyRevision,
      recordedAt: input.now,
      externalReference: input.externalReference,
      reason: input.reason,
    });
    input.next.history.push(event);
    const result = await deps.repository.commit({
      previous: input.previous,
      next: input.next,
      expectedVersion: input.expectedVersion,
      scope,
      canonicalPayload: input.canonicalPayload,
      grant: input.grant,
      event,
    });
    if (result.kind === "conflict") fail("CONFLICT");
    if (result.kind !== "created" && result.kind !== "existing") fail("PAYMENT_UNAVAILABLE");
    const record = parseRecord(result.result);
    validateHistory(record, record.history);
    if (result.kind === "created" && record.version !== input.expectedVersion + 1)
      fail("PAYMENT_UNAVAILABLE");
    return project(record, input.grant);
  }
  async function methodPolicy(actor: Actor, bookingId: string, methodCode: string, now: string) {
    const parsed = transportPaymentMethodPolicySchema.safeParse(
      await deps.paymentMethods.resolve({ actor, bookingId }),
    );
    if (
      !parsed.success ||
      now < parsed.data.effectiveFrom ||
      (parsed.data.effectiveUntil !== null && now >= parsed.data.effectiveUntil)
    )
      fail("PAYMENT_UNAVAILABLE");
    const method = parsed.data.methods.find(
      (candidate) => candidate.code === methodCode && candidate.enabled,
    );
    if (!method || method.currency !== "BDT") fail("PAYMENT_UNAVAILABLE");
    return parsed.data.revision;
  }

  return {
    async createObligation(input: unknown) {
      try {
        const command = obligationCommandSchema.safeParse(input);
        if (!command.success) fail("INVALID_INPUT");
        const who = await actor();
        if (who.kind !== "CUSTOMER") fail("PAYMENT_UNAVAILABLE");
        const now = time.parse(deps.clock.now());
        const grant = await authorize(
          who,
          "CREATE_PAYMENT_OBLIGATION",
          command.data.bookingId,
          null,
        );
        if (grant.customerId !== who.id) fail("PAYMENT_UNAVAILABLE");
        const canonicalPayload = JSON.stringify(command.data);
        const scope = scopeSchema.parse({
          actorId: who.id,
          action: "CREATE_PAYMENT_OBLIGATION",
          key: command.data.idempotencyKey,
        });
        const prior = await replay(scope, canonicalPayload, grant);
        if (prior) return { ok: true as const, payment: prior };
        const link = z
          .strictObject({
            bookingId: id,
            quoteId: id,
            bookingStatus: z.literal("CONFIRMED"),
            quoteStatus: z.literal("ACCEPTED"),
            customerId: id,
            providerId: id,
            amount: money,
            currency: z.literal("BDT"),
            pricingPolicyRevision: id,
          })
          .safeParse(
            await deps.linkage.resolve({
              bookingId: command.data.bookingId,
              acceptedQuoteId: command.data.acceptedQuoteId,
              actor: who,
            }),
          );
        if (
          !link.success ||
          link.data.bookingId !== command.data.bookingId ||
          link.data.quoteId !== command.data.acceptedQuoteId ||
          link.data.customerId !== who.id ||
          grant.customerId !== link.data.customerId
        )
          fail("PAYMENT_UNAVAILABLE");
        const policyRevision = await methodPolicy(
          who,
          link.data.bookingId,
          command.data.methodCode,
          now,
        );
        const expiresAt = time.parse(
          deps.expiryPolicy.expiresAt({
            createdAt: now,
            methodCode: command.data.methodCode,
            policyRevision,
          }),
        );
        if (expiresAt <= now) fail("PAYMENT_UNAVAILABLE");
        if (await deps.repository.findByAcceptedQuote(link.data.quoteId)) fail("NOT_ALLOWED");
        const paymentId = id.parse(await deps.identifiers.generate("payment"));
        const paymentReference = id.parse(await deps.identifiers.generate("payment-reference"));
        const next = paymentRecordSchema.parse({
          id: paymentId,
          paymentReference,
          bookingId: link.data.bookingId,
          acceptedQuoteId: link.data.quoteId,
          customerId: link.data.customerId,
          providerId: link.data.providerId,
          amount: link.data.amount,
          currency: link.data.currency,
          methodCode: command.data.methodCode,
          policyRevision,
          pricingPolicyRevision: link.data.pricingPolicyRevision,
          version: 1,
          status: "PENDING",
          createdAt: now,
          expiresAt,
          initiatedAt: null,
          confirmedAt: null,
          transactionId: null,
          discrepancy: null,
          history: [],
        });
        return {
          ok: true as const,
          payment: await commit({
            actor: who,
            grant,
            previous: null,
            next,
            action: "CREATE_PAYMENT_OBLIGATION",
            expectedVersion: 0,
            idempotencyKey: command.data.idempotencyKey,
            canonicalPayload,
            now,
            reason: null,
            externalReference: null,
          }),
        };
      } catch (error) {
        return failure(error);
      }
    },
    async initiate(input: { paymentId: string; command: unknown }) {
      try {
        const command = paymentCommandSchema.safeParse(input.command);
        if (!command.success) fail("INVALID_INPUT");
        const who = await actor();
        const record = await load(input.paymentId);
        const now = time.parse(deps.clock.now());
        const grant = await authorize(who, "INITIATE_PAYMENT", record.bookingId, record);
        const canonicalPayload = JSON.stringify({
          paymentId: record.id,
          expectedVersion: command.data.expectedVersion,
        });
        const scope = scopeSchema.parse({
          actorId: who.id,
          action: "INITIATE_PAYMENT",
          key: command.data.idempotencyKey,
        });
        const prior = await replay(scope, canonicalPayload, grant);
        if (prior)
          return {
            ok: true as const,
            payment: prior,
            intent: freeze({
              paymentReference: record.paymentReference,
              methodCode: record.methodCode,
              amount: record.amount,
              currency: record.currency,
            }),
          };
        if (
          record.status !== "PENDING" ||
          record.initiatedAt !== null ||
          now >= record.expiresAt ||
          (await methodPolicy(who, record.bookingId, record.methodCode, now)) !==
            record.policyRevision
        )
          fail("PAYMENT_UNAVAILABLE");
        const next = structuredClone(record);
        next.version++;
        next.initiatedAt = now;
        const payment = await commit({
          actor: who,
          grant,
          previous: record,
          next,
          action: "INITIATE_PAYMENT",
          expectedVersion: command.data.expectedVersion,
          idempotencyKey: command.data.idempotencyKey,
          canonicalPayload,
          now,
          reason: null,
          externalReference: null,
        });
        // A transport intent contains identifiers only; no credentials or gateway operation is performed.
        return {
          ok: true as const,
          payment,
          intent: freeze({
            paymentReference: record.paymentReference,
            methodCode: record.methodCode,
            amount: record.amount,
            currency: record.currency,
          }),
        };
      } catch (error) {
        return failure(error);
      }
    },
    async verify(input: { paymentId: string; command: unknown }) {
      try {
        const command = paymentCommandSchema.safeParse(input.command);
        if (!command.success) fail("INVALID_INPUT");
        const who = await actor();
        const record = await load(input.paymentId);
        const now = time.parse(deps.clock.now());
        const grant = await authorize(who, "VERIFY_PAYMENT", record.bookingId, record);
        const canonicalPayload = JSON.stringify({
          paymentId: record.id,
          expectedVersion: command.data.expectedVersion,
        });
        const scope = scopeSchema.parse({
          actorId: who.id,
          action: "VERIFY_PAYMENT",
          key: command.data.idempotencyKey,
        });
        const prior = await replay(scope, canonicalPayload, grant);
        if (prior) return { ok: true as const, payment: prior };
        if (record.status !== "PENDING" || record.initiatedAt === null || now >= record.expiresAt)
          fail("PAYMENT_UNAVAILABLE");
        const verification = z
          .strictObject({
            verified: z.literal(true),
            verificationReference: id,
            paymentReference: id,
            transactionId: id,
            amount: money,
            currency: z.literal("BDT"),
            result: z.enum(["CONFIRMED", "FAILED"]),
            verifiedAt: time,
            policyRevision: id,
          })
          .safeParse(
            await deps.verifier.verify({
              paymentReference: record.paymentReference,
              methodCode: record.methodCode,
              expectedAmount: record.amount,
              currency: "BDT",
            }),
          );
        if (
          !verification.success ||
          verification.data.paymentReference !== record.paymentReference ||
          compareBdtMoney(verification.data.amount, record.amount) !== 0 ||
          verification.data.currency !== record.currency ||
          verification.data.verifiedAt > now ||
          verification.data.policyRevision !== record.policyRevision ||
          (await deps.repository.findByTransactionId(verification.data.transactionId))
        )
          fail("PAYMENT_UNAVAILABLE");
        const next = structuredClone(record);
        next.version++;
        next.status = verification.data.result;
        next.transactionId = verification.data.transactionId;
        if (verification.data.result === "CONFIRMED")
          next.confirmedAt = verification.data.verifiedAt;
        const payment = await commit({
          actor: who,
          grant,
          previous: record,
          next,
          action: "VERIFY_PAYMENT",
          expectedVersion: command.data.expectedVersion,
          idempotencyKey: command.data.idempotencyKey,
          canonicalPayload,
          now,
          reason: null,
          externalReference: verification.data.verificationReference,
        });
        return { ok: true as const, payment };
      } catch (error) {
        return failure(error);
      }
    },
    async closePending(input: {
      paymentId: string;
      action: "EXPIRE_PAYMENT" | "CANCEL_PAYMENT";
      command: unknown;
      reason: string | null;
    }) {
      try {
        const command = paymentCommandSchema.safeParse(input.command);
        if (!command.success) fail("INVALID_INPUT");
        const who = await actor();
        const record = await load(input.paymentId);
        const now = time.parse(deps.clock.now());
        const grant = await authorize(who, input.action, record.bookingId, record);
        const canonicalPayload = JSON.stringify({
          paymentId: record.id,
          action: input.action,
          expectedVersion: command.data.expectedVersion,
          reason: input.reason,
        });
        const scope = scopeSchema.parse({
          actorId: who.id,
          action: input.action,
          key: command.data.idempotencyKey,
        });
        const prior = await replay(scope, canonicalPayload, grant);
        if (prior) return { ok: true as const, payment: prior };
        if (
          record.status !== "PENDING" ||
          (input.action === "EXPIRE_PAYMENT" && now < record.expiresAt) ||
          (input.action === "CANCEL_PAYMENT" && !input.reason?.trim())
        )
          fail("PAYMENT_UNAVAILABLE");
        const next = structuredClone(record);
        next.version++;
        next.status = input.action === "EXPIRE_PAYMENT" ? "EXPIRED" : "CANCELLED";
        return {
          ok: true as const,
          payment: await commit({
            actor: who,
            grant,
            previous: record,
            next,
            action: input.action,
            expectedVersion: command.data.expectedVersion,
            idempotencyKey: command.data.idempotencyKey,
            canonicalPayload,
            now,
            reason: input.reason?.trim() ?? null,
            externalReference: null,
          }),
        };
      } catch (error) {
        return failure(error);
      }
    },
    async recordDiscrepancy(input: { paymentId: string; command: unknown }) {
      try {
        const command = discrepancyCommandSchema.safeParse(input.command);
        if (!command.success) fail("INVALID_INPUT");
        const who = await actor();
        const record = await load(input.paymentId);
        const now = time.parse(deps.clock.now());
        const grant = await authorize(who, "RECORD_PAYMENT_DISCREPANCY", record.bookingId, record);
        const canonicalPayload = JSON.stringify({ paymentId: record.id, ...command.data });
        const scope = scopeSchema.parse({
          actorId: who.id,
          action: "RECORD_PAYMENT_DISCREPANCY",
          key: command.data.idempotencyKey,
        });
        const prior = await replay(scope, canonicalPayload, grant);
        if (prior) return { ok: true as const, payment: prior };
        if (
          record.discrepancy?.status === "OPEN" ||
          compareBdtMoney(command.data.observedAmount, record.amount) === 0
        )
          fail("NOT_ALLOWED");
        const discrepancy = discrepancySchema.parse({
          reference: await deps.identifiers.generate("discrepancy"),
          expectedAmount: record.amount,
          observedAmount: command.data.observedAmount,
          reason: command.data.reason,
          status: "OPEN",
          reconciliationReference: null,
          recordedAt: now,
          reconciledAt: null,
        });
        const next = structuredClone(record);
        next.version++;
        next.discrepancy = discrepancy;
        return {
          ok: true as const,
          payment: await commit({
            actor: who,
            grant,
            previous: record,
            next,
            action: "RECORD_PAYMENT_DISCREPANCY",
            expectedVersion: command.data.expectedVersion,
            idempotencyKey: command.data.idempotencyKey,
            canonicalPayload,
            now,
            reason: command.data.reason,
            externalReference: command.data.externalReference,
          }),
        };
      } catch (error) {
        return failure(error);
      }
    },
    async reconcileDiscrepancy(input: { paymentId: string; command: unknown }) {
      try {
        const command = reconcileCommandSchema.safeParse(input.command);
        if (!command.success) fail("INVALID_INPUT");
        const who = await actor();
        const record = await load(input.paymentId);
        const now = time.parse(deps.clock.now());
        const grant = await authorize(
          who,
          "RECONCILE_PAYMENT_DISCREPANCY",
          record.bookingId,
          record,
        );
        const canonicalPayload = JSON.stringify({ paymentId: record.id, ...command.data });
        const scope = scopeSchema.parse({
          actorId: who.id,
          action: "RECONCILE_PAYMENT_DISCREPANCY",
          key: command.data.idempotencyKey,
        });
        const prior = await replay(scope, canonicalPayload, grant);
        if (prior) return { ok: true as const, payment: prior };
        if (!record.discrepancy || record.discrepancy.status !== "OPEN") fail("NOT_ALLOWED");
        const next = structuredClone(record);
        next.version++;
        next.discrepancy!.status = "RECONCILED";
        next.discrepancy!.reconciliationReference = command.data.reconciliationReference;
        next.discrepancy!.reconciledAt = now;
        return {
          ok: true as const,
          payment: await commit({
            actor: who,
            grant,
            previous: record,
            next,
            action: "RECONCILE_PAYMENT_DISCREPANCY",
            expectedVersion: command.data.expectedVersion,
            idempotencyKey: command.data.idempotencyKey,
            canonicalPayload,
            now,
            reason: command.data.reason,
            externalReference: command.data.reconciliationReference,
          }),
        };
      } catch (error) {
        return failure(error);
      }
    },
    async get(paymentId: string) {
      try {
        const who = await actor();
        const record = await load(paymentId);
        const grant = await authorize(who, "READ_PAYMENT", record.bookingId, record);
        return { ok: true as const, payment: await project(record, grant) };
      } catch (error) {
        return failure(error);
      }
    },
  };
}
