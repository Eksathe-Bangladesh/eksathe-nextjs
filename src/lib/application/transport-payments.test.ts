import { describe, expect, it } from "bun:test";

import { createTransportPaymentService } from "./transport-payments";

const now = "2026-11-01T00:00:00.000Z";
const idem1 = "synthetic-payment-idempotency-001";
const idem2 = "synthetic-payment-idempotency-002";
const idem3 = "synthetic-payment-idempotency-003";

type TestActor = { id: string; kind: "CUSTOMER" | "PROVIDER" | "OPERATIONS" | "SYSTEM" };
function harness(
  options: {
    deny?: boolean;
    linkageMismatch?: boolean;
    verifier?: "CONFIRMED" | "FAILED" | "INVALID";
    missingProjection?: boolean;
    expiryMs?: number;
  } = {},
) {
  const records = new Map<string, any>();
  const receipts = new Map<string, { canonicalPayload: string; result: unknown }>();
  const quotePayments = new Map<string, string>();
  const transactions = new Map<string, string>();
  const actors: TestActor[] = [
    { id: "customer-1", kind: "CUSTOMER" },
    { id: "provider-1", kind: "PROVIDER" },
    { id: "operations-1", kind: "OPERATIONS" },
    { id: "system-1", kind: "SYSTEM" },
    { id: "customer-other", kind: "CUSTOMER" },
  ];
  let activeActor = actors[0]!;
  let currentTime = now;
  let verificationResult = options.verifier ?? "CONFIRMED";
  let transactionId = "transaction-1";
  let nextId = 1;
  const service = createTransportPaymentService({
    identity: {
      async getActor() {
        return activeActor;
      },
    },
    authorization: {
      async authorize({ actor, action, payment, bookingId }) {
        if (options.deny) return null;
        if (actor.kind === "CUSTOMER" && payment && actor.id !== payment.customerId) return null;
        if (
          actor.kind === "PROVIDER" &&
          payment &&
          actor.id !== payment.providerId &&
          action !== "READ_PAYMENT"
        )
          return null;
        if (
          actor.kind === "OPERATIONS" &&
          ![
            "EXPIRE_PAYMENT",
            "RECORD_PAYMENT_DISCREPANCY",
            "RECONCILE_PAYMENT_DISCREPANCY",
            "READ_PAYMENT",
          ].includes(action)
        )
          return null;
        if (actor.kind === "SYSTEM" && action !== "EXPIRE_PAYMENT") return null;
        return {
          allowed: true,
          actorId: actor.id,
          action,
          resourceId: payment?.id ?? bookingId,
          customerId: payment?.customerId ?? actor.id,
          providerId: payment?.providerId ?? "provider-1",
          audience: actor.kind,
          authorizationRevision: "synthetic-auth-revision",
        };
      },
    },
    linkage: {
      async resolve({ bookingId, acceptedQuoteId }) {
        return {
          bookingId: options.linkageMismatch ? "other-booking" : bookingId,
          quoteId: options.linkageMismatch ? "other-quote" : acceptedQuoteId,
          bookingStatus: "CONFIRMED",
          quoteStatus: "ACCEPTED",
          customerId: "customer-1",
          providerId: "provider-1",
          amount: { amount: "42.50", currency: "BDT" },
          currency: "BDT",
          pricingPolicyRevision: "pricing-policy-r4",
        };
      },
    },
    paymentMethods: {
      async resolve() {
        return {
          status: "APPROVED",
          revision: "payment-method-policy-r2",
          effectiveFrom: "2026-10-01T00:00:00Z",
          effectiveUntil: null,
          methods: [{ code: "synthetic-method", enabled: true, currency: "BDT" }],
        };
      },
    },
    expiryPolicy: {
      expiresAt({ createdAt }) {
        return new Date(Date.parse(createdAt) + (options.expiryMs ?? 3_600_000)).toISOString();
      },
    },
    identifiers: {
      async generate(kind) {
        return `${kind}-${nextId++}`;
      },
    },
    clock: {
      now() {
        return currentTime;
      },
    },
    verifier: {
      async verify({ paymentReference, expectedAmount }) {
        if (verificationResult === "INVALID")
          return {
            verified: true,
            verificationReference: "verification-1",
            paymentReference,
            transactionId,
            amount: { amount: "0.01", currency: "BDT" },
            currency: "BDT",
            result: "CONFIRMED",
            verifiedAt: currentTime,
            policyRevision: "payment-method-policy-r2",
            clientClaimedSuccess: true,
          };
        return {
          verified: true,
          verificationReference: "verification-1",
          paymentReference,
          transactionId,
          amount: expectedAmount,
          currency: "BDT",
          result: verificationResult,
          verifiedAt: currentTime,
          policyRevision: "payment-method-policy-r2",
        };
      },
    },
    projectionPolicy: {
      async allowedFields({ audience }) {
        if (options.missingProjection) return undefined;
        if (audience === "CUSTOMER")
          return [
            "id",
            "paymentReference",
            "amount",
            "currency",
            "methodCode",
            "status",
            "initiatedAt",
          ];
        if (audience === "PROVIDER") return ["id", "bookingId", "status", "currency"];
        return [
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
        ];
      },
    },
    repository: {
      async resolve(paymentId) {
        return records.has(paymentId) ? structuredClone(records.get(paymentId)) : null;
      },
      async findByAcceptedQuote(quoteId) {
        const paymentId = quotePayments.get(quoteId);
        return paymentId ? structuredClone(records.get(paymentId)) : null;
      },
      async findByTransactionId(id) {
        const paymentId = transactions.get(id);
        return paymentId ? structuredClone(records.get(paymentId)) : null;
      },
      async findReceipt(scope) {
        return receipts.get(`${scope.actorId}:${scope.action}:${scope.key}`) ?? null;
      },
      async history(paymentId) {
        return structuredClone(records.get(paymentId)?.history ?? []);
      },
      async commit(input) {
        const receiptKey = `${input.scope.actorId}:${input.scope.action}:${input.scope.key}`;
        const receipt = receipts.get(receiptKey);
        if (receipt)
          return receipt.canonicalPayload === input.canonicalPayload
            ? { kind: "existing" as const, result: structuredClone(receipt.result) }
            : { kind: "conflict" as const };
        const existing = records.get(input.next.id);
        if ((existing?.version ?? 0) !== input.expectedVersion)
          return { kind: "conflict" as const };
        if (!existing && quotePayments.has(input.next.acceptedQuoteId))
          return { kind: "conflict" as const };
        if (input.next.transactionId && transactions.has(input.next.transactionId))
          return { kind: "conflict" as const };
        const next = structuredClone(input.next);
        records.set(next.id, next);
        if (!existing) quotePayments.set(next.acceptedQuoteId, next.id);
        if (next.transactionId) transactions.set(next.transactionId, next.id);
        receipts.set(receiptKey, {
          canonicalPayload: input.canonicalPayload,
          result: structuredClone(next),
        });
        return { kind: "created" as const, result: structuredClone(next) };
      },
    },
  });
  return {
    service,
    records,
    actors,
    setActor(actor: TestActor) {
      activeActor = actor;
    },
    setTime(time: string) {
      currentTime = time;
    },
    setVerification(result: "CONFIRMED" | "FAILED" | "INVALID", transaction = transactionId) {
      verificationResult = result;
      transactionId = transaction;
    },
  };
}

async function create(
  h: ReturnType<typeof harness>,
  key = idem1,
  quoteId = "accepted-quote-1",
  bookingId = "booking-1",
) {
  h.setActor(h.actors[0]!);
  return h.service.createObligation({
    bookingId,
    acceptedQuoteId: quoteId,
    methodCode: "synthetic-method",
    expectedVersion: 0,
    idempotencyKey: key,
  });
}

async function initiate(h: ReturnType<typeof harness>, paymentId: string, key = idem2) {
  h.setActor(h.actors[0]!);
  return h.service.initiate({ paymentId, command: { expectedVersion: 1, idempotencyKey: key } });
}

describe("transport payment coordination", () => {
  it("creates obligations only from a confirmed booking and accepted quote with exact BDT amount", async () => {
    const h = harness();
    const created = await create(h);
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    expect(created.payment.amount).toEqual({ amount: "42.50", currency: "BDT" });
    expect(created.payment.status).toBe("PENDING");
    expect(
      await h.service.createObligation({
        bookingId: "booking-1",
        acceptedQuoteId: "accepted-quote-1",
        methodCode: "synthetic-method",
        expectedVersion: 0,
        idempotencyKey: idem2,
        amount: { amount: "1", currency: "BDT" },
      }),
    ).toEqual({ ok: false, code: "INVALID_INPUT" });
    const wrongLink = harness({ linkageMismatch: true });
    expect((await create(wrongLink)).ok).toBe(false);
  });

  it("requires authorization and prevents duplicate obligations for one accepted quote", async () => {
    const denied = harness({ deny: true });
    expect(await create(denied)).toEqual({ ok: false, code: "PAYMENT_UNAVAILABLE" });
    const h = harness();
    const first = await create(h);
    if (!first.ok) throw new Error("synthetic payment setup failed");
    const retry = await create(h);
    expect(retry.ok && retry.payment.id === first.payment.id).toBe(true);
    expect(await create(h, idem2)).toEqual({ ok: false, code: "NOT_ALLOWED" });
    expect(h.records.size).toBe(1);
  });

  it("initiates with a credential-free intent and rejects unverified or tampered confirmations", async () => {
    const h = harness();
    const created = await create(h);
    if (!created.ok) throw new Error("synthetic payment setup failed");
    const paymentReference = created.payment.paymentReference;
    if (!paymentReference) throw new Error("synthetic payment reference missing");
    const started = await initiate(h, created.payment.id);
    expect(started.ok).toBe(true);
    if (!started.ok) return;
    expect(started.payment.status).toBe("PENDING");
    expect(started.intent).toEqual({
      paymentReference,
      methodCode: "synthetic-method",
      amount: { amount: "42.50", currency: "BDT" },
      currency: "BDT",
    });
    expect(
      Object.keys(started.intent).some((key) => /secret|token|password|credential/i.test(key)),
    ).toBe(false);
    expect(
      await h.service.verify({
        paymentId: created.payment.id,
        command: { expectedVersion: 2, idempotencyKey: idem3, result: "CONFIRMED" },
      }),
    ).toEqual({ ok: false, code: "INVALID_INPUT" });
    h.setVerification("INVALID");
    expect(
      (
        await h.service.verify({
          paymentId: created.payment.id,
          command: { expectedVersion: 2, idempotencyKey: idem3 },
        })
      ).ok,
    ).toBe(false);
    expect(h.records.get(created.payment.id).status).toBe("PENDING");
    h.setVerification("CONFIRMED");
    const confirmed = await h.service.verify({
      paymentId: created.payment.id,
      command: { expectedVersion: 2, idempotencyKey: idem3 },
    });
    expect(confirmed.ok).toBe(true);
    if (confirmed.ok) {
      expect(confirmed.payment.status).toBe("CONFIRMED");
      expect(confirmed.payment.amount).toEqual({ amount: "42.50", currency: "BDT" });
    }
  });

  it("supports verified failure and prevents duplicate transaction confirmation", async () => {
    const failedHarness = harness({ verifier: "FAILED" });
    const failedObligation = await create(failedHarness);
    if (!failedObligation.ok) throw new Error("synthetic payment setup failed");
    await initiate(failedHarness, failedObligation.payment.id);
    const failed = await failedHarness.service.verify({
      paymentId: failedObligation.payment.id,
      command: { expectedVersion: 2, idempotencyKey: idem3 },
    });
    expect(failed.ok).toBe(true);
    if (failed.ok) expect(failed.payment.status).toBe("FAILED");

    const h = harness();
    const first = await create(h);
    const second = await create(h, idem2, "accepted-quote-2", "booking-2");
    if (!first.ok || !second.ok) throw new Error("synthetic payment setup failed");
    await initiate(h, first.payment.id);
    const confirmed = await h.service.verify({
      paymentId: first.payment.id,
      command: { expectedVersion: 2, idempotencyKey: idem3 },
    });
    expect(confirmed.ok).toBe(true);
    await initiate(h, second.payment.id, "synthetic-initiation-key-004");
    expect(
      await h.service.verify({
        paymentId: second.payment.id,
        command: { expectedVersion: 2, idempotencyKey: "synthetic-verify-key-005" },
      }),
    ).toEqual({ ok: false, code: "PAYMENT_UNAVAILABLE" });
    expect(h.records.get(second.payment.id).status).toBe("PENDING");
  });

  it("recovers idempotent operations and rejects conflicting retries", async () => {
    const h = harness();
    const created = await create(h);
    if (!created.ok) throw new Error("synthetic payment setup failed");
    const initiation = await initiate(h, created.payment.id);
    expect(initiation.ok).toBe(true);
    expect(await initiate(h, created.payment.id)).toEqual(initiation);
    expect(
      await h.service.initiate({
        paymentId: created.payment.id,
        command: { expectedVersion: 2, idempotencyKey: idem3 },
      }),
    ).toEqual({ ok: false, code: "PAYMENT_UNAVAILABLE" });
    expect(h.records.get(created.payment.id).history).toHaveLength(2);
  });

  it("allows only one concurrent verification at an optimistic version", async () => {
    const h = harness();
    const created = await create(h);
    if (!created.ok) throw new Error("synthetic payment setup failed");
    await initiate(h, created.payment.id);
    const results = await Promise.all([
      h.service.verify({
        paymentId: created.payment.id,
        command: { expectedVersion: 2, idempotencyKey: idem3 },
      }),
      h.service.verify({
        paymentId: created.payment.id,
        command: { expectedVersion: 2, idempotencyKey: "synthetic-verify-key-006" },
      }),
    ]);
    expect(results.filter((result) => result.ok)).toHaveLength(1);
    expect(results.filter((result) => !result.ok && result.code === "CONFLICT")).toHaveLength(1);
    expect(h.records.get(created.payment.id).history).toHaveLength(3);
  });

  it("expires or cancels only pending payments under authorized actions", async () => {
    const h = harness({ expiryMs: 60_000 });
    const created = await create(h);
    if (!created.ok) throw new Error("synthetic payment setup failed");
    h.setTime("2026-11-01T00:01:00.000Z");
    h.setActor(h.actors[3]!);
    const expired = await h.service.closePending({
      paymentId: created.payment.id,
      action: "EXPIRE_PAYMENT",
      command: { expectedVersion: 1, idempotencyKey: idem2 },
      reason: null,
    });
    expect(expired.ok).toBe(true);
    if (expired.ok) expect(expired.payment.status).toBe("EXPIRED");
    const cancelHarness = harness();
    const obligation = await create(cancelHarness);
    if (!obligation.ok) throw new Error("synthetic payment setup failed");
    cancelHarness.setActor(cancelHarness.actors[0]!);
    const cancelled = await cancelHarness.service.closePending({
      paymentId: obligation.payment.id,
      action: "CANCEL_PAYMENT",
      command: { expectedVersion: 1, idempotencyKey: idem2 },
      reason: "synthetic customer cancellation",
    });
    expect(cancelled.ok).toBe(true);
    if (cancelled.ok) expect(cancelled.payment.status).toBe("CANCELLED");
  });

  it("records and reconciles payment discrepancies with opaque references", async () => {
    const h = harness();
    const created = await create(h);
    if (!created.ok) throw new Error("synthetic payment setup failed");
    h.setActor(h.actors[2]!);
    const discrepancy = await h.service.recordDiscrepancy({
      paymentId: created.payment.id,
      command: {
        expectedVersion: 1,
        idempotencyKey: idem2,
        observedAmount: { amount: "41.50", currency: "BDT" },
        reason: "synthetic reconciliation discrepancy",
        externalReference: "external-record-1",
      },
    });
    expect(discrepancy.ok).toBe(true);
    if (!discrepancy.ok) return;
    expect(discrepancy.payment.discrepancy?.status).toBe("OPEN");
    const reconciled = await h.service.reconcileDiscrepancy({
      paymentId: created.payment.id,
      command: {
        expectedVersion: 2,
        idempotencyKey: idem3,
        reason: "synthetic reconciliation complete",
        reconciliationReference: "reconciliation-record-1",
      },
    });
    expect(reconciled.ok).toBe(true);
    if (reconciled.ok)
      expect(reconciled.payment.discrepancy?.reconciliationReference).toBe(
        "reconciliation-record-1",
      );
    expect(h.records.get(created.payment.id).history).toHaveLength(3);
  });

  it("uses audience field policies and denies unknown owners or missing projection policy", async () => {
    const h = harness();
    const created = await create(h);
    if (!created.ok) throw new Error("synthetic payment setup failed");
    h.setActor(h.actors[1]!);
    const providerView = await h.service.get(created.payment.id);
    expect(providerView.ok).toBe(true);
    if (providerView.ok)
      expect(Object.keys(providerView.payment).sort()).toEqual([
        "bookingId",
        "currency",
        "id",
        "status",
      ]);
    h.setActor(h.actors[4]!);
    expect(await h.service.get(created.payment.id)).toEqual({
      ok: false,
      code: "PAYMENT_UNAVAILABLE",
    });
    const missing = harness({ missingProjection: true });
    expect((await create(missing)).ok).toBe(false);
    expect(await missing.service.get("payment-1")).toEqual({
      ok: false,
      code: "PAYMENT_UNAVAILABLE",
    });
  });
});
