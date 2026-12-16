import { z } from "zod";

import {
  addBdtMoney,
  compareBdtMoney,
  subtractBdtMoney,
  validateBdtMoney,
  type BdtMoney,
} from "../domain/logistics-pricing";
import { logError } from "../logging";

const id = z
  .string()
  .trim()
  .min(1)
  .max(128)
  .regex(/^[A-Za-z0-9_-]+$/);
const key = z
  .string()
  .min(16)
  .max(128)
  .regex(/^[A-Za-z0-9_-]+$/);
const time = z.string().datetime({ offset: true });
const money = z.unknown().transform((value, ctx): BdtMoney => {
  try {
    return validateBdtMoney(value);
  } catch {
    ctx.addIssue({ code: "custom", message: "Invalid BDT amount" });
    return z.NEVER;
  }
});

const actorSchema = z.strictObject({
  id,
  kind: z.enum(["CUSTOMER", "PROVIDER", "DELIVERY_AGENT", "FINANCE", "OPERATIONS"]),
});
const amountSchema = z
  .strictObject({ amount: z.string(), currency: z.literal("BDT") })
  .transform((v) => validateBdtMoney(v));
const eventSchema = z.strictObject({
  sequence: z.number().int().positive(),
  action: z.enum([
    "COD_COLLECTED",
    "COD_RECONCILED",
    "BATCH_PREPARED",
    "SETTLEMENT_RECORDED",
    "SETTLEMENT_RECONCILED",
  ]),
  actorId: id,
  at: time,
  reason: z.string().nullable(),
  reference: id.nullable(),
  version: z.number().int().positive(),
  financialStatus: z
    .enum([
      "PARTIAL",
      "COLLECTED",
      "SHORT",
      "EXCESS",
      "PREPARED",
      "SETTLED",
      "FAILED",
      "RECONCILIATION_REQUIRED",
    ])
    .nullable(),
  amountDelta: amountSchema.nullable(),
});
const discrepancySchema = z.strictObject({
  reference: id,
  kind: z.enum(["SHORT", "EXCESS", "SETTLEMENT_MISMATCH"]),
  expected: amountSchema,
  observed: amountSchema,
  reason: z.string().min(1).max(1000),
  recordedAt: time,
  correctionReference: id.nullable(),
  correctionAmount: amountSchema.nullable(),
  priorSettlementStatus: z.enum(["PREPARED", "PARTIAL", "SETTLED", "FAILED"]).nullable(),
  corrections: z.array(
    z.strictObject({
      reference: id,
      amount: amountSchema,
      reason: z.string().min(1).max(1000),
      actorId: id,
      at: time,
    }),
  ),
});
const collectionSchema = z.strictObject({
  id,
  bookingId: id,
  providerId: id,
  deliveryAgentId: id,
  deliveryConfirmationReference: id,
  collectionReference: id,
  expectedAmount: amountSchema,
  collectedAmount: amountSchema,
  commissionAmount: amountSchema,
  providerPayable: amountSchema,
  commissionPolicyRevision: id,
  pricingPolicyRevision: id,
  status: z.enum(["PARTIAL", "COLLECTED", "SHORT", "EXCESS"]),
  version: z.number().int().positive(),
  collectedAt: time,
  discrepancy: discrepancySchema.nullable(),
  history: z.array(eventSchema),
});
export type TransportCodCollection = z.output<typeof collectionSchema>;
export type TransportSettlementStatus =
  | "PREPARED"
  | "PARTIAL"
  | "SETTLED"
  | "FAILED"
  | "RECONCILIATION_REQUIRED";
export type TransportSettlement = Readonly<{
  id: string;
  batchId: string;
  preparedBy: string;
  providerId: string;
  bookingIds: readonly string[];
  transactionReferences: readonly string[];
  collectionLinks: readonly {
    transactionReference: string;
    bookingId: string;
    providerId: string;
    deliveryAgentId: string;
    deliveryConfirmationReference: string;
    collectionReference: string;
  }[];
  amount: BdtMoney;
  amountSettled: BdtMoney;
  status: TransportSettlementStatus;
  version: number;
  policyRevision: string;
  createdAt: string;
  history: readonly z.output<typeof eventSchema>[];
  discrepancy: z.output<typeof discrepancySchema> | null;
}>;
export type FinancialAudience =
  | "CUSTOMER"
  | "PROVIDER"
  | "DELIVERY_AGENT"
  | "FINANCE"
  | "OPERATIONS";
export type FinancialAction =
  | "RECORD_COD"
  | "RECONCILE_COD"
  | "PREPARE_SETTLEMENT"
  | "RECORD_SETTLEMENT"
  | "RECONCILE_SETTLEMENT"
  | "READ_FINANCIAL";
export type TransportFinancialProjection = {
  id: string;
  bookingId?: string;
  providerId?: string;
  deliveryAgentId?: string;
  collectionReference?: string;
  expectedAmount?: BdtMoney;
  collectedAmount?: BdtMoney;
  commissionAmount?: BdtMoney;
  providerPayable?: BdtMoney;
  status?: string;
  amount?: BdtMoney;
  amountSettled?: BdtMoney;
  transactionReferences?: readonly string[];
  discrepancy?: z.output<typeof discrepancySchema> | null;
  history?: readonly z.output<typeof eventSchema>[];
  version?: number;
  policyRevision?: string;
  batchId?: string;
};

export interface TransportCodSettlementDependencies {
  actor(): Promise<unknown>;
  authorize(input: {
    actor: z.output<typeof actorSchema>;
    action: FinancialAction;
    resourceId: string;
  }): Promise<unknown>;
  linkage: {
    resolve(input: {
      bookingId: string;
      deliveryConfirmationReference: string;
      actor: z.output<typeof actorSchema>;
    }): Promise<unknown>;
    verifyCollectionForSettlement(input: { transactionReference: string }): Promise<unknown>;
  };
  commission: {
    resolve(input: {
      bookingId: string;
      collectedAmount: BdtMoney;
      pricingPolicyRevision: string;
      at: string;
    }): Promise<unknown>;
  };
  settlementPolicy: {
    resolve(input: {
      providerId: string;
      transactionReferences: readonly string[];
    }): Promise<unknown>;
  };
  projections: {
    fields(input: { audience: FinancialAudience; action: "READ_FINANCIAL" }): Promise<unknown>;
  };
  clock: { now(): string };
  identifiers: {
    generate(
      kind: "cod-collection" | "settlement-batch" | "settlement" | "financial-discrepancy",
    ): Promise<string>;
  };
  repository: {
    findCollectionByBooking(bookingId: string): Promise<unknown>;
    loadCollection(id: string): Promise<unknown>;
    collectionsForSettlement(input: {
      providerId: string;
      transactionReferences: readonly string[];
    }): Promise<readonly unknown[]>;
    loadSettlement(id: string): Promise<unknown>;
    findReceipt(scope: string): Promise<{ payload: string; record: unknown } | null>;
    /** Must atomically enforce unique collection per booking, unique batch/settlement reference, scoped idempotency, CAS and append-only history. */
    commit(input: {
      scope: string;
      payload: string;
      expectedVersion: number;
      collection?: TransportCodCollection;
      settlement?: TransportSettlement;
      audit: unknown;
    }): Promise<
      { kind: "created" | "existing"; record: unknown } | { kind: "conflict" | "unavailable" }
    >;
  };
}

function freeze<T>(v: T): T {
  if (v && typeof v === "object" && !Object.isFrozen(v)) {
    Object.freeze(v);
    for (const x of Object.values(v)) freeze(x);
  }
  return v;
}
type TransportCodSettlementErrorCode =
  | "FINANCIAL_OPERATION_UNAVAILABLE"
  | "INVALID_INPUT"
  | "NOT_ALLOWED"
  | "CONCURRENCY_CONFLICT"
  | "IDEMPOTENCY_CONFLICT"
  | "SETTLEMENT_INELIGIBLE"
  | "DUPLICATE_COLLECTION"
  | "INVALID_COMMISSION"
  | "INVALID_SETTLEMENT_AMOUNT"
  | "INVALID_DISCREPANCY";

type TransportCodSettlementOperation =
  | "record_collection"
  | "prepare_settlement"
  | "record_settlement"
  | "reconcile_collection"
  | "record_settlement_discrepancy"
  | "reconcile_settlement"
  | "get_collection"
  | "get_settlement";

class TransportCodSettlementFailure extends Error {
  constructor(readonly code: TransportCodSettlementErrorCode) {
    super(code);
  }
}

function fail(code: TransportCodSettlementErrorCode = "FINANCIAL_OPERATION_UNAVAILABLE"): never {
  throw new TransportCodSettlementFailure(code);
}

function failureResult(error: unknown, operation: TransportCodSettlementOperation) {
  if (error instanceof TransportCodSettlementFailure)
    return { ok: false as const, code: error.code };

  logError(
    `transport_cod_settlements.${operation}_failed`,
    new Error("Unexpected dependency failure"),
  );
  return { ok: false as const, code: "FINANCIAL_OPERATION_UNAVAILABLE" as const };
}
function parseCollection(value: unknown): TransportCodCollection {
  const p = collectionSchema.safeParse(value);
  if (!p.success) fail();
  const record = p.data;
  if (
    record.history.length !== record.version ||
    record.history.length === 0 ||
    record.history.some(
      (event, index) =>
        event.sequence !== index + 1 ||
        event.version !== index + 1 ||
        event.financialStatus !== record.status ||
        event.amountDelta !== null ||
        (index > 0 && event.at < record.history[index - 1]!.at),
    )
  )
    fail();
  const first = record.history[0]!;
  if (
    first.action !== "COD_COLLECTED" ||
    first.actorId !== record.deliveryAgentId ||
    first.reference !== record.collectionReference ||
    first.at !== record.collectedAt ||
    first.reason !== null
  )
    fail();
  const amountComparison = compareBdtMoney(record.collectedAmount, record.expectedAmount);
  const expectedStatus =
    amountComparison === 0
      ? "COLLECTED"
      : amountComparison > 0
        ? "EXCESS"
        : compareBdtMoney(record.collectedAmount, zero()) > 0
          ? "PARTIAL"
          : "SHORT";
  if (
    record.status !== expectedStatus ||
    (amountComparison === 0) !== (record.discrepancy === null) ||
    compareBdtMoney(record.commissionAmount, record.collectedAmount) > 0 ||
    compareBdtMoney(
      record.providerPayable,
      subtractBdtMoney(record.collectedAmount, record.commissionAmount),
    ) !== 0
  )
    fail();
  if (record.discrepancy) {
    if (
      record.discrepancy.priorSettlementStatus !== null ||
      record.discrepancy.kind !== (amountComparison > 0 ? "EXCESS" : "SHORT") ||
      compareBdtMoney(record.discrepancy.expected, record.expectedAmount) !== 0 ||
      compareBdtMoney(record.discrepancy.observed, record.collectedAmount) !== 0 ||
      record.discrepancy.corrections.length !== record.history.length - 1 ||
      record.discrepancy.corrections.some((correction, index) => {
        const event = record.history[index + 1]!;
        return (
          event.action !== "COD_RECONCILED" ||
          event.reference !== correction.reference ||
          event.actorId !== correction.actorId ||
          event.at !== correction.at ||
          event.reason !== correction.reason
        );
      }) ||
      (record.discrepancy.corrections.length > 0 &&
        (record.discrepancy.correctionReference !==
          record.discrepancy.corrections.at(-1)!.reference ||
          compareBdtMoney(
            record.discrepancy.correctionAmount!,
            record.discrepancy.corrections.at(-1)!.amount,
          ) !== 0))
    )
      fail();
  } else if (record.history.length !== 1) fail();
  return freeze(p.data);
}
function parseSettlement(value: unknown): TransportSettlement {
  const p = z
    .strictObject({
      id,
      batchId: id,
      preparedBy: id,
      providerId: id,
      bookingIds: z.array(id),
      transactionReferences: z.array(id),
      collectionLinks: z.array(
        z.strictObject({
          transactionReference: id,
          bookingId: id,
          providerId: id,
          deliveryAgentId: id,
          deliveryConfirmationReference: id,
          collectionReference: id,
        }),
      ),
      amount: amountSchema,
      amountSettled: amountSchema,
      status: z.enum(["PREPARED", "PARTIAL", "SETTLED", "FAILED", "RECONCILIATION_REQUIRED"]),
      version: z.number().int().positive(),
      policyRevision: id,
      createdAt: time,
      history: z.array(eventSchema),
      discrepancy: discrepancySchema.nullable(),
    })
    .safeParse(value);
  if (!p.success) fail();
  const record = p.data;
  if (
    record.history.length !== record.version ||
    record.history.length === 0 ||
    record.history.some(
      (event, index) =>
        event.sequence !== index + 1 ||
        event.version !== index + 1 ||
        (index > 0 && event.at < record.history[index - 1]!.at),
    )
  )
    fail();
  const first = record.history[0]!;
  if (
    first.action !== "BATCH_PREPARED" ||
    first.actorId !== record.preparedBy ||
    first.reference !== record.batchId ||
    first.version !== 1 ||
    first.financialStatus !== "PREPARED" ||
    first.amountDelta !== null ||
    first.at !== record.createdAt
  )
    fail();
  for (let index = 1; index < record.history.length; index++) {
    const previous = record.history[index - 1]!;
    const current = record.history[index]!;
    if (current.action === "SETTLEMENT_RECORDED") {
      if (current.financialStatus === "RECONCILIATION_REQUIRED") {
        if (
          !["PREPARED", "PARTIAL", "SETTLED", "FAILED"].includes(previous.financialStatus ?? "") ||
          current.reference !== record.discrepancy?.reference ||
          current.amountDelta === null ||
          compareBdtMoney(current.amountDelta, zero()) !== 0
        )
          fail();
      } else if (
        !["PREPARED", "PARTIAL"].includes(previous.financialStatus ?? "") ||
        !["PARTIAL", "SETTLED", "FAILED"].includes(current.financialStatus ?? "") ||
        current.amountDelta === null ||
        (current.financialStatus === "FAILED"
          ? compareBdtMoney(current.amountDelta, zero()) !== 0
          : compareBdtMoney(current.amountDelta, zero()) <= 0)
      )
        fail();
    } else if (current.action === "SETTLEMENT_RECONCILED") {
      if (
        previous.financialStatus !== "RECONCILIATION_REQUIRED" ||
        current.financialStatus !== record.discrepancy?.priorSettlementStatus ||
        current.amountDelta !== null
      )
        fail();
    } else fail();
  }
  if (record.history.at(-1)!.financialStatus !== record.status) fail();
  const settled = record.history.reduce(
    (sum, event) => (event.amountDelta ? addBdtMoney(sum, event.amountDelta) : sum),
    zero(),
  );
  if (
    compareBdtMoney(settled, record.amountSettled) !== 0 ||
    compareBdtMoney(record.amountSettled, record.amount) > 0 ||
    (record.status === "SETTLED" && compareBdtMoney(record.amountSettled, record.amount) !== 0) ||
    (record.status === "PARTIAL" &&
      (compareBdtMoney(record.amountSettled, zero()) <= 0 ||
        compareBdtMoney(record.amountSettled, record.amount) >= 0)) ||
    (record.status === "PREPARED" &&
      (compareBdtMoney(record.amountSettled, zero()) !== 0 ||
        (record.history.length !== 1 && record.history.at(-1)!.action !== "SETTLEMENT_RECONCILED")))
  )
    fail();
  if (
    record.status === "RECONCILIATION_REQUIRED" &&
    (!record.discrepancy ||
      record.history.at(-1)!.action !== "SETTLEMENT_RECORDED" ||
      record.history.at(-1)!.reference !== record.discrepancy.reference)
  )
    fail();
  if (record.discrepancy) {
    if (
      record.discrepancy.kind !== "SETTLEMENT_MISMATCH" ||
      record.discrepancy.corrections.length !==
        record.history.filter((event) => event.action === "SETTLEMENT_RECONCILED").length
    )
      fail();
    if (
      record.discrepancy.corrections.some((correction, index) => {
        const event = record.history.filter((item) => item.action === "SETTLEMENT_RECONCILED")[
          index
        ]!;
        return (
          event.reference !== correction.reference ||
          event.actorId !== correction.actorId ||
          event.at !== correction.at ||
          event.reason !== correction.reason
        );
      })
    )
      fail();
    if (
      record.discrepancy.corrections.length > 0 &&
      (record.discrepancy.correctionReference !==
        record.discrepancy.corrections.at(-1)!.reference ||
        compareBdtMoney(
          record.discrepancy.correctionAmount!,
          record.discrepancy.corrections.at(-1)!.amount,
        ) !== 0)
    )
      fail();
  }
  if (
    new Set(record.transactionReferences).size !== record.transactionReferences.length ||
    new Set(record.bookingIds).size !== record.bookingIds.length ||
    record.transactionReferences.length !== record.bookingIds.length ||
    record.collectionLinks.length !== record.transactionReferences.length ||
    record.collectionLinks.some(
      (link, index) =>
        link.transactionReference !== record.transactionReferences[index] ||
        link.bookingId !== record.bookingIds[index] ||
        link.providerId !== record.providerId,
    )
  )
    fail();
  return freeze(p.data);
}
function actorParse(value: unknown) {
  const p = actorSchema.safeParse(value);
  if (!p.success) fail();
  return p.data;
}
function add(a: BdtMoney, b: BdtMoney) {
  return addBdtMoney(a, b);
}
function zero(): BdtMoney {
  return validateBdtMoney({ amount: "0.00", currency: "BDT" });
}
function scope(actor: string, action: FinancialAction, keyValue: string) {
  return `${actor}:${action}:${keyValue}`;
}

export function createTransportCodSettlementService(deps: TransportCodSettlementDependencies) {
  async function grant(
    actor: z.output<typeof actorSchema>,
    action: FinancialAction,
    resourceId: string,
    revision: string,
  ) {
    const p = z
      .strictObject({
        allowed: z.literal(true),
        actorId: id,
        action: z.literal(action),
        resourceId: id,
        policyRevision: id,
        authorizationRevision: id,
      })
      .safeParse(await deps.authorize({ actor, action, resourceId }));
    if (
      !p.success ||
      p.data.actorId !== actor.id ||
      p.data.resourceId !== resourceId ||
      p.data.policyRevision !== revision
    )
      fail("NOT_ALLOWED");
    return p.data;
  }
  async function commit(input: {
    actor: z.output<typeof actorSchema>;
    action: FinancialAction;
    resourceId: string;
    policyRevision: string;
    key: string;
    payload: string;
    expectedVersion: number;
    collection?: TransportCodCollection;
    settlement?: TransportSettlement;
    at: string;
    reference: string | null;
    reason: string | null;
  }) {
    const g = await grant(input.actor, input.action, input.resourceId, input.policyRevision);
    const audit = {
      action: input.action,
      resourceId: input.resourceId,
      actorId: input.actor.id,
      at: input.at,
      reference: input.reference,
      reason: input.reason,
      policyRevision: input.policyRevision,
    };
    const outcome = await deps.repository.commit({
      scope: scope(input.actor.id, input.action, input.key),
      payload: input.payload,
      expectedVersion: input.expectedVersion,
      ...(input.collection ? { collection: input.collection } : {}),
      ...(input.settlement ? { settlement: input.settlement } : {}),
      audit: { ...audit, grant: g },
    });
    if (outcome.kind === "conflict") fail("CONCURRENCY_CONFLICT");
    if (outcome.kind !== "created" && outcome.kind !== "existing") fail();
    return { kind: outcome.kind, record: outcome.record };
  }
  async function replay(input: {
    actor: z.output<typeof actorSchema>;
    action: FinancialAction;
    resourceId: string;
    policyRevision: string;
    key: string;
    payload: string;
  }) {
    await grant(input.actor, input.action, input.resourceId, input.policyRevision);
    const receipt = await deps.repository.findReceipt(
      scope(input.actor.id, input.action, input.key),
    );
    if (!receipt) return null;
    if (receipt.payload !== input.payload) fail("IDEMPOTENCY_CONFLICT");
    return receipt.record;
  }
  async function verifySettlementLinkage(record: TransportSettlement) {
    for (const link of record.collectionLinks) {
      const canonical = z
        .strictObject({
          verified: z.literal(true),
          transactionReference: id,
          collectionId: id,
          bookingId: id,
          providerId: id,
          deliveryAgentId: id,
          deliveryConfirmationReference: id,
          collectionReference: id,
        })
        .safeParse(
          await deps.linkage.verifyCollectionForSettlement({
            transactionReference: link.transactionReference,
          }),
        );
      if (
        !canonical.success ||
        canonical.data.transactionReference !== link.transactionReference ||
        canonical.data.collectionId !== link.transactionReference ||
        canonical.data.bookingId !== link.bookingId ||
        canonical.data.providerId !== link.providerId ||
        canonical.data.deliveryAgentId !== link.deliveryAgentId ||
        canonical.data.deliveryConfirmationReference !== link.deliveryConfirmationReference ||
        canonical.data.collectionReference !== link.collectionReference ||
        link.providerId !== record.providerId
      )
        fail("SETTLEMENT_INELIGIBLE");
    }
  }
  async function project(
    record: TransportCodCollection | TransportSettlement,
    audience: FinancialAudience,
    action: "READ_FINANCIAL",
    resourceId: string,
  ): Promise<TransportFinancialProjection> {
    const policyRevision =
      "commissionPolicyRevision" in record
        ? record.commissionPolicyRevision
        : record.policyRevision;
    const currentActor = actorParse(await deps.actor());
    if (audience !== currentActor.kind) fail("NOT_ALLOWED");
    await grant(currentActor, action, resourceId, policyRevision);
    if ("collectionLinks" in record) await verifySettlementLinkage(record);
    const fieldsRaw = await deps.projections.fields({ audience, action });
    const fields = z
      .array(
        z.enum([
          "id",
          "bookingId",
          "providerId",
          "deliveryAgentId",
          "collectionReference",
          "expectedAmount",
          "collectedAmount",
          "commissionAmount",
          "providerPayable",
          "status",
          "amount",
          "amountSettled",
          "transactionReferences",
          "discrepancy",
          "history",
          "version",
          "policyRevision",
          "batchId",
        ]),
      )
      .safeParse(fieldsRaw);
    if (!fields.success) fail();
    const allow: Record<FinancialAudience, readonly string[]> = {
      CUSTOMER: ["id", "bookingId", "expectedAmount", "collectedAmount", "status"],
      PROVIDER: [
        "id",
        "bookingId",
        "providerId",
        "expectedAmount",
        "collectedAmount",
        "commissionAmount",
        "providerPayable",
        "status",
        "amount",
        "amountSettled",
        "transactionReferences",
        "discrepancy",
      ],
      DELIVERY_AGENT: [
        "id",
        "bookingId",
        "collectionReference",
        "expectedAmount",
        "collectedAmount",
        "status",
      ],
      FINANCE: [
        "id",
        "bookingId",
        "providerId",
        "deliveryAgentId",
        "collectionReference",
        "expectedAmount",
        "collectedAmount",
        "commissionAmount",
        "providerPayable",
        "status",
        "amount",
        "amountSettled",
        "transactionReferences",
        "discrepancy",
        "history",
        "version",
        "policyRevision",
        "batchId",
      ],
      OPERATIONS: [
        "id",
        "bookingId",
        "providerId",
        "status",
        "amount",
        "amountSettled",
        "transactionReferences",
        "discrepancy",
        "history",
        "version",
        "batchId",
      ],
    };
    const allowed = new Set(allow[audience]);
    const output: Record<string, unknown> = {};
    for (const field of fields.data)
      if (allowed.has(field) && field in record)
        output[field] = (record as unknown as Record<string, unknown>)[field];
    if (!("id" in output)) fail();
    return freeze(output as TransportFinancialProjection);
  }
  return {
    async recordCollection(input: unknown) {
      try {
        const cmd = z
          .strictObject({
            bookingId: id,
            deliveryConfirmationReference: id,
            collectionReference: id,
            collectedAmount: money,
            expectedVersion: z.literal(0),
            idempotencyKey: key,
          })
          .safeParse(input);
        if (!cmd.success) fail("INVALID_INPUT");
        const actor = actorParse(await deps.actor());
        if (actor.kind !== "DELIVERY_AGENT") fail("NOT_ALLOWED");
        const linked = z
          .strictObject({
            bookingId: id,
            providerId: id,
            deliveryAgentId: id,
            deliveryConfirmationReference: id,
            confirmed: z.literal(true),
            expectedAmount: money,
            currency: z.literal("BDT"),
            pricingPolicyRevision: id,
          })
          .safeParse(
            await deps.linkage.resolve({
              bookingId: cmd.data.bookingId,
              deliveryConfirmationReference: cmd.data.deliveryConfirmationReference,
              actor,
            }),
          );
        if (
          !linked.success ||
          linked.data.bookingId !== cmd.data.bookingId ||
          linked.data.deliveryConfirmationReference !== cmd.data.deliveryConfirmationReference ||
          linked.data.deliveryAgentId !== actor.id
        )
          fail();
        const at = time.parse(deps.clock.now());
        const commissionRaw = await deps.commission.resolve({
          bookingId: cmd.data.bookingId,
          collectedAmount: cmd.data.collectedAmount,
          pricingPolicyRevision: linked.data.pricingPolicyRevision,
          at,
        });
        const commission = z
          .strictObject({
            amount: money,
            policyRevision: id,
            pricingPolicyRevision: id,
            approved: z.literal(true),
          })
          .safeParse(commissionRaw);
        if (
          !commission.success ||
          commission.data.pricingPolicyRevision !== linked.data.pricingPolicyRevision
        )
          fail();
        const payload = JSON.stringify({ ...cmd.data, actual: cmd.data.collectedAmount });
        const prior = await replay({
          actor,
          action: "RECORD_COD",
          resourceId: cmd.data.bookingId,
          policyRevision: commission.data.policyRevision,
          key: cmd.data.idempotencyKey,
          payload,
        });
        if (prior)
          return {
            ok: true as const,
            collection: await project(
              parseCollection(prior),
              "DELIVERY_AGENT",
              "READ_FINANCIAL",
              cmd.data.bookingId,
            ),
          };
        if (await deps.repository.findCollectionByBooking(cmd.data.bookingId))
          fail("DUPLICATE_COLLECTION");
        const actual = cmd.data.collectedAmount;
        const commissionAmount = commission.data.amount;
        if (compareBdtMoney(commissionAmount, actual) > 0) fail("INVALID_COMMISSION");
        const collectionId = id.parse(await deps.identifiers.generate("cod-collection"));
        const difference = compareBdtMoney(actual, linked.data.expectedAmount);
        const status =
          difference === 0
            ? ("COLLECTED" as const)
            : difference < 0 && compareBdtMoney(actual, zero()) > 0
              ? ("PARTIAL" as const)
              : difference < 0
                ? ("SHORT" as const)
                : ("EXCESS" as const);
        const discrepancy =
          difference === 0
            ? null
            : {
                reference: id.parse(await deps.identifiers.generate("financial-discrepancy")),
                kind: difference < 0 ? ("SHORT" as const) : ("EXCESS" as const),
                expected: linked.data.expectedAmount,
                observed: actual,
                reason: "COD collection differs from approved expected amount",
                recordedAt: at,
                correctionReference: null,
                correctionAmount: null,
                corrections: [],
                priorSettlementStatus: null,
              };
        const record = parseCollection({
          id: collectionId,
          bookingId: linked.data.bookingId,
          providerId: linked.data.providerId,
          deliveryAgentId: actor.id,
          deliveryConfirmationReference: linked.data.deliveryConfirmationReference,
          collectionReference: cmd.data.collectionReference,
          expectedAmount: linked.data.expectedAmount,
          collectedAmount: actual,
          commissionAmount,
          providerPayable: subtractBdtMoney(actual, commissionAmount),
          commissionPolicyRevision: commission.data.policyRevision,
          pricingPolicyRevision: linked.data.pricingPolicyRevision,
          status,
          version: 1,
          collectedAt: at,
          discrepancy,
          history: [
            {
              sequence: 1,
              action: "COD_COLLECTED",
              actorId: actor.id,
              at,
              reason: null,
              reference: cmd.data.collectionReference,
              version: 1,
              financialStatus: status,
              amountDelta: null,
            },
          ],
        });
        const saved = await commit({
          actor,
          action: "RECORD_COD",
          resourceId: linked.data.bookingId,
          policyRevision: commission.data.policyRevision,
          key: cmd.data.idempotencyKey,
          payload,
          expectedVersion: 0,
          collection: record,
          at,
          reference: cmd.data.collectionReference,
          reason: null,
        });
        return {
          ok: true as const,
          collection: await project(
            parseCollection(saved.record),
            "DELIVERY_AGENT",
            "READ_FINANCIAL",
            record.bookingId,
          ),
        };
      } catch (error) {
        return failureResult(error, "record_collection");
      }
    },
    async prepareSettlement(input: unknown) {
      try {
        const cmd = z
          .strictObject({
            providerId: id,
            transactionReferences: z.array(id).min(1).max(500),
            idempotencyKey: key,
            expectedVersion: z.literal(0),
          })
          .superRefine((value, context) => {
            if (new Set(value.transactionReferences).size !== value.transactionReferences.length)
              context.addIssue({
                code: "custom",
                path: ["transactionReferences"],
                message: "Duplicate collection reference",
              });
          })
          .safeParse(input);
        if (!cmd.success) fail("INVALID_INPUT");
        const actor = actorParse(await deps.actor());
        const at = time.parse(deps.clock.now());
        const policy = z
          .strictObject({
            approved: z.literal(true),
            revision: id,
            allowPartial: z.boolean(),
            eligibleCollectionStatuses: z.array(
              z.enum(["COLLECTED", "PARTIAL", "SHORT", "EXCESS"]),
            ),
          })
          .safeParse(
            await deps.settlementPolicy.resolve({
              providerId: cmd.data.providerId,
              transactionReferences: cmd.data.transactionReferences,
            }),
          );
        if (!policy.success) fail();
        const payload = JSON.stringify(cmd.data);
        const prior = await replay({
          actor,
          action: "PREPARE_SETTLEMENT",
          resourceId: cmd.data.providerId,
          policyRevision: policy.data.revision,
          key: cmd.data.idempotencyKey,
          payload,
        });
        if (prior)
          return {
            ok: true as const,
            settlement: await project(
              parseSettlement(prior),
              "FINANCE",
              "READ_FINANCIAL",
              parseSettlement(prior).id,
            ),
          };
        const resolvedCollections = (
          await deps.repository.collectionsForSettlement({
            providerId: cmd.data.providerId,
            transactionReferences: cmd.data.transactionReferences,
          })
        ).map(parseCollection);
        const byId = new Map(resolvedCollections.map((collection) => [collection.id, collection]));
        if (
          byId.size !== resolvedCollections.length ||
          byId.size !== cmd.data.transactionReferences.length ||
          cmd.data.transactionReferences.some((reference) => !byId.has(reference))
        )
          fail("SETTLEMENT_INELIGIBLE");
        const collections = cmd.data.transactionReferences.map((reference) => byId.get(reference)!);
        for (const collection of collections) {
          const canonical = z
            .strictObject({
              verified: z.literal(true),
              transactionReference: id,
              collectionId: id,
              bookingId: id,
              providerId: id,
              deliveryAgentId: id,
              deliveryConfirmationReference: id,
              collectionReference: id,
            })
            .safeParse(
              await deps.linkage.verifyCollectionForSettlement({
                transactionReference: collection.id,
              }),
            );
          if (
            !canonical.success ||
            canonical.data.transactionReference !== collection.id ||
            canonical.data.collectionId !== collection.id ||
            canonical.data.bookingId !== collection.bookingId ||
            canonical.data.providerId !== collection.providerId ||
            canonical.data.deliveryAgentId !== collection.deliveryAgentId ||
            canonical.data.deliveryConfirmationReference !==
              collection.deliveryConfirmationReference ||
            canonical.data.collectionReference !== collection.collectionReference
          )
            fail("SETTLEMENT_INELIGIBLE");
        }
        if (
          collections.some(
            (x) =>
              x.providerId !== cmd.data.providerId ||
              !policy.data.eligibleCollectionStatuses.includes(x.status) ||
              ((x.status === "SHORT" || x.status === "EXCESS" || x.status === "PARTIAL") &&
                !x.discrepancy?.correctionReference) ||
              !x.deliveryConfirmationReference ||
              !x.collectionReference,
          )
        )
          fail("SETTLEMENT_INELIGIBLE");
        const amount = collections.reduce((sum, x) => add(sum, x.providerPayable), zero());
        const batchId = id.parse(await deps.identifiers.generate("settlement-batch"));
        const settlementId = id.parse(await deps.identifiers.generate("settlement"));
        const settlement = parseSettlement({
          id: settlementId,
          batchId,
          preparedBy: actor.id,
          providerId: cmd.data.providerId,
          bookingIds: collections.map((x) => x.bookingId),
          transactionReferences: cmd.data.transactionReferences,
          collectionLinks: collections.map((x) => ({
            transactionReference: x.id,
            bookingId: x.bookingId,
            providerId: x.providerId,
            deliveryAgentId: x.deliveryAgentId,
            deliveryConfirmationReference: x.deliveryConfirmationReference,
            collectionReference: x.collectionReference,
          })),
          amount,
          amountSettled: zero(),
          status: "PREPARED",
          version: 1,
          policyRevision: policy.data.revision,
          createdAt: at,
          history: [
            {
              sequence: 1,
              action: "BATCH_PREPARED",
              actorId: actor.id,
              at,
              reason: null,
              reference: batchId,
              version: 1,
              financialStatus: "PREPARED",
              amountDelta: null,
            },
          ],
          discrepancy: null,
        });
        const saved = await commit({
          actor,
          action: "PREPARE_SETTLEMENT",
          resourceId: cmd.data.providerId,
          policyRevision: policy.data.revision,
          key: cmd.data.idempotencyKey,
          payload,
          expectedVersion: 0,
          settlement,
          at,
          reference: batchId,
          reason: null,
        });
        return {
          ok: true as const,
          settlement: await project(
            parseSettlement(saved.record),
            "FINANCE",
            "READ_FINANCIAL",
            settlement.id,
          ),
        };
      } catch (error) {
        return failureResult(error, "prepare_settlement");
      }
    },
    async recordSettlement(input: unknown) {
      try {
        const cmd = z
          .strictObject({
            settlementId: id,
            amount: money,
            outcome: z.enum(["SUCCESS", "FAILED"]),
            externalReference: id.nullable(),
            reason: z.string().trim().min(1).max(1000),
            expectedVersion: z.number().int().positive(),
            idempotencyKey: key,
          })
          .safeParse(input);
        if (!cmd.success) fail("INVALID_INPUT");
        const actor = actorParse(await deps.actor());
        const current = parseSettlement(
          await deps.repository.loadSettlement(cmd.data.settlementId),
        );
        await grant(actor, "RECORD_SETTLEMENT", current.id, current.policyRevision);
        await verifySettlementLinkage(current);
        const policy = z
          .strictObject({
            approved: z.literal(true),
            revision: id,
            allowPartial: z.boolean(),
            eligibleCollectionStatuses: z.array(
              z.enum(["COLLECTED", "PARTIAL", "SHORT", "EXCESS"]),
            ),
          })
          .safeParse(
            await deps.settlementPolicy.resolve({
              providerId: current.providerId,
              transactionReferences: current.transactionReferences,
            }),
          );
        if (!policy.success || policy.data.revision !== current.policyRevision) fail();
        const payload = JSON.stringify(cmd.data);
        const prior = await replay({
          actor,
          action: "RECORD_SETTLEMENT",
          resourceId: current.id,
          policyRevision: current.policyRevision,
          key: cmd.data.idempotencyKey,
          payload,
        });
        if (prior)
          return {
            ok: true as const,
            settlement: await project(
              parseSettlement(prior),
              "FINANCE",
              "READ_FINANCIAL",
              current.id,
            ),
          };
        if (
          current.version !== cmd.data.expectedVersion ||
          ["SETTLED", "FAILED", "RECONCILIATION_REQUIRED"].includes(current.status)
        )
          fail("CONCURRENCY_CONFLICT");
        if (
          cmd.data.outcome === "SUCCESS" &&
          (compareBdtMoney(cmd.data.amount, zero()) <= 0 ||
            compareBdtMoney(add(current.amountSettled, cmd.data.amount), current.amount) > 0 ||
            (!policy.data.allowPartial &&
              compareBdtMoney(add(current.amountSettled, cmd.data.amount), current.amount) !== 0))
        )
          fail("INVALID_SETTLEMENT_AMOUNT");
        const at = time.parse(deps.clock.now());
        const amountSettled =
          cmd.data.outcome === "SUCCESS"
            ? add(current.amountSettled, cmd.data.amount)
            : current.amountSettled;
        const status: TransportSettlementStatus =
          cmd.data.outcome === "FAILED"
            ? "FAILED"
            : compareBdtMoney(amountSettled, current.amount) === 0
              ? "SETTLED"
              : "PARTIAL";
        const settlement = parseSettlement({
          ...current,
          amountSettled,
          status,
          version: current.version + 1,
          history: [
            ...current.history,
            {
              sequence: current.history.length + 1,
              action: "SETTLEMENT_RECORDED",
              actorId: actor.id,
              at,
              reason: cmd.data.reason,
              reference: cmd.data.externalReference,
              version: current.version + 1,
              financialStatus: status,
              amountDelta: cmd.data.outcome === "SUCCESS" ? cmd.data.amount : zero(),
            },
          ],
        });
        const saved = await commit({
          actor,
          action: "RECORD_SETTLEMENT",
          resourceId: current.id,
          policyRevision: current.policyRevision,
          key: cmd.data.idempotencyKey,
          payload,
          expectedVersion: current.version,
          settlement,
          at,
          reference: cmd.data.externalReference,
          reason: cmd.data.reason,
        });
        return {
          ok: true as const,
          settlement: await project(
            parseSettlement(saved.record),
            "FINANCE",
            "READ_FINANCIAL",
            settlement.id,
          ),
        };
      } catch (error) {
        return failureResult(error, "record_settlement");
      }
    },
    async reconcileCollection(input: unknown) {
      try {
        const cmd = z
          .strictObject({
            collectionId: id,
            expectedVersion: z.number().int().positive(),
            correctionReference: id,
            correctionAmount: money,
            reason: z.string().trim().min(1).max(1000),
            idempotencyKey: key,
          })
          .safeParse(input);
        if (!cmd.success) fail("INVALID_INPUT");
        const actor = actorParse(await deps.actor());
        const current = parseCollection(
          await deps.repository.loadCollection(cmd.data.collectionId),
        );
        const priorPayload = JSON.stringify(cmd.data);
        const prior = await replay({
          actor,
          action: "RECONCILE_COD",
          resourceId: current.bookingId,
          policyRevision: current.commissionPolicyRevision,
          key: cmd.data.idempotencyKey,
          payload: priorPayload,
        });
        if (prior)
          return {
            ok: true as const,
            collection: await project(
              parseCollection(prior),
              actor.kind,
              "READ_FINANCIAL",
              current.bookingId,
            ),
          };
        if (!current.discrepancy || current.version !== cmd.data.expectedVersion)
          fail("CONCURRENCY_CONFLICT");
        const at = time.parse(deps.clock.now());
        const discrepancy = {
          ...current.discrepancy,
          correctionReference: cmd.data.correctionReference,
          correctionAmount: cmd.data.correctionAmount,
          corrections: [
            ...current.discrepancy.corrections,
            {
              reference: cmd.data.correctionReference,
              amount: cmd.data.correctionAmount,
              reason: cmd.data.reason,
              actorId: actor.id,
              at,
            },
          ],
        };
        const updated = parseCollection({
          ...current,
          discrepancy,
          version: current.version + 1,
          history: [
            ...current.history,
            {
              sequence: current.history.length + 1,
              action: "COD_RECONCILED",
              actorId: actor.id,
              at,
              reason: cmd.data.reason,
              reference: cmd.data.correctionReference,
              version: current.version + 1,
              financialStatus: current.status,
              amountDelta: null,
            },
          ],
        });
        const saved = await commit({
          actor,
          action: "RECONCILE_COD",
          resourceId: current.bookingId,
          policyRevision: current.commissionPolicyRevision,
          key: cmd.data.idempotencyKey,
          payload: priorPayload,
          expectedVersion: current.version,
          collection: updated,
          at,
          reference: cmd.data.correctionReference,
          reason: cmd.data.reason,
        });
        return {
          ok: true as const,
          collection: await project(
            parseCollection(saved.record),
            actor.kind,
            "READ_FINANCIAL",
            current.bookingId,
          ),
        };
      } catch (error) {
        return failureResult(error, "reconcile_collection");
      }
    },
    async recordSettlementDiscrepancy(input: unknown) {
      try {
        const cmd = z
          .strictObject({
            settlementId: id,
            expectedAmount: money,
            observedAmount: money,
            externalReference: id.nullable(),
            reason: z.string().trim().min(1).max(1000),
            expectedVersion: z.number().int().positive(),
            idempotencyKey: key,
          })
          .safeParse(input);
        if (!cmd.success) fail("INVALID_INPUT");
        const actor = actorParse(await deps.actor());
        const current = parseSettlement(
          await deps.repository.loadSettlement(cmd.data.settlementId),
        );
        await grant(actor, "RECONCILE_SETTLEMENT", current.id, current.policyRevision);
        await verifySettlementLinkage(current);
        const payload = JSON.stringify(cmd.data);
        const prior = await replay({
          actor,
          action: "RECONCILE_SETTLEMENT",
          resourceId: current.id,
          policyRevision: current.policyRevision,
          key: cmd.data.idempotencyKey,
          payload,
        });
        if (prior)
          return {
            ok: true as const,
            settlement: await project(
              parseSettlement(prior),
              "FINANCE",
              "READ_FINANCIAL",
              current.id,
            ),
          };
        const expectedOutstanding = subtractBdtMoney(current.amount, current.amountSettled);
        if (
          current.version !== cmd.data.expectedVersion ||
          current.status === "RECONCILIATION_REQUIRED" ||
          compareBdtMoney(cmd.data.expectedAmount, expectedOutstanding) !== 0 ||
          compareBdtMoney(cmd.data.expectedAmount, cmd.data.observedAmount) === 0
        )
          fail("INVALID_DISCREPANCY");
        const at = time.parse(deps.clock.now());
        const discrepancy = {
          reference: id.parse(await deps.identifiers.generate("financial-discrepancy")),
          kind: "SETTLEMENT_MISMATCH" as const,
          expected: cmd.data.expectedAmount,
          observed: cmd.data.observedAmount,
          reason: cmd.data.reason,
          recordedAt: at,
          correctionReference: null,
          correctionAmount: null,
          corrections: [],
          priorSettlementStatus: current.status,
        };
        const updated = parseSettlement({
          ...current,
          discrepancy,
          status: "RECONCILIATION_REQUIRED",
          version: current.version + 1,
          history: [
            ...current.history,
            {
              sequence: current.history.length + 1,
              action: "SETTLEMENT_RECORDED",
              actorId: actor.id,
              at,
              reason: cmd.data.reason,
              reference: discrepancy.reference,
              version: current.version + 1,
              financialStatus: "RECONCILIATION_REQUIRED",
              amountDelta: zero(),
            },
          ],
        });
        const saved = await commit({
          actor,
          action: "RECONCILE_SETTLEMENT",
          resourceId: current.id,
          policyRevision: current.policyRevision,
          key: cmd.data.idempotencyKey,
          payload,
          expectedVersion: current.version,
          settlement: updated,
          at,
          reference: discrepancy.reference,
          reason: cmd.data.reason,
        });
        return {
          ok: true as const,
          settlement: await project(
            parseSettlement(saved.record),
            "FINANCE",
            "READ_FINANCIAL",
            current.id,
          ),
        };
      } catch (error) {
        return failureResult(error, "record_settlement_discrepancy");
      }
    },
    async reconcileSettlement(input: unknown) {
      try {
        const cmd = z
          .strictObject({
            settlementId: id,
            expectedVersion: z.number().int().positive(),
            correctionReference: id,
            correctionAmount: money,
            reason: z.string().trim().min(1).max(1000),
            idempotencyKey: key,
          })
          .safeParse(input);
        if (!cmd.success) fail("INVALID_INPUT");
        const actor = actorParse(await deps.actor());
        const current = parseSettlement(
          await deps.repository.loadSettlement(cmd.data.settlementId),
        );
        await grant(actor, "RECONCILE_SETTLEMENT", current.id, current.policyRevision);
        await verifySettlementLinkage(current);
        const payload = JSON.stringify(cmd.data);
        const prior = await replay({
          actor,
          action: "RECONCILE_SETTLEMENT",
          resourceId: current.id,
          policyRevision: current.policyRevision,
          key: cmd.data.idempotencyKey,
          payload,
        });
        if (prior)
          return {
            ok: true as const,
            settlement: await project(
              parseSettlement(prior),
              "FINANCE",
              "READ_FINANCIAL",
              current.id,
            ),
          };
        if (
          current.version !== cmd.data.expectedVersion ||
          current.status !== "RECONCILIATION_REQUIRED" ||
          !current.discrepancy
        )
          fail("CONCURRENCY_CONFLICT");
        const at = time.parse(deps.clock.now());
        const discrepancy = {
          ...current.discrepancy,
          correctionReference: cmd.data.correctionReference,
          correctionAmount: cmd.data.correctionAmount,
          corrections: [
            ...current.discrepancy.corrections,
            {
              reference: cmd.data.correctionReference,
              amount: cmd.data.correctionAmount,
              reason: cmd.data.reason,
              actorId: actor.id,
              at,
            },
          ],
        };
        const updated = parseSettlement({
          ...current,
          discrepancy,
          status: current.discrepancy.priorSettlementStatus ?? "PARTIAL",
          version: current.version + 1,
          history: [
            ...current.history,
            {
              sequence: current.history.length + 1,
              action: "SETTLEMENT_RECONCILED",
              actorId: actor.id,
              at,
              reason: cmd.data.reason,
              reference: cmd.data.correctionReference,
              version: current.version + 1,
              financialStatus: current.discrepancy.priorSettlementStatus ?? "PARTIAL",
              amountDelta: null,
            },
          ],
        });
        const saved = await commit({
          actor,
          action: "RECONCILE_SETTLEMENT",
          resourceId: current.id,
          policyRevision: current.policyRevision,
          key: cmd.data.idempotencyKey,
          payload,
          expectedVersion: current.version,
          settlement: updated,
          at,
          reference: cmd.data.correctionReference,
          reason: cmd.data.reason,
        });
        return {
          ok: true as const,
          settlement: await project(
            parseSettlement(saved.record),
            "FINANCE",
            "READ_FINANCIAL",
            current.id,
          ),
        };
      } catch (error) {
        return failureResult(error, "reconcile_settlement");
      }
    },
    async getCollection(collectionId: string) {
      try {
        const actor = actorParse(await deps.actor());
        const collection = parseCollection(
          await deps.repository.loadCollection(id.parse(collectionId)),
        );
        return {
          ok: true as const,
          collection: await project(collection, actor.kind, "READ_FINANCIAL", collection.bookingId),
        };
      } catch (error) {
        return failureResult(error, "get_collection");
      }
    },
    async getSettlement(settlementId: string) {
      try {
        const actor = actorParse(await deps.actor());
        const settlement = parseSettlement(
          await deps.repository.loadSettlement(id.parse(settlementId)),
        );
        return {
          ok: true as const,
          settlement: await project(settlement, actor.kind, "READ_FINANCIAL", settlement.id),
        };
      } catch (error) {
        return failureResult(error, "get_settlement");
      }
    },
  };
}
