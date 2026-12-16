import { beforeEach, describe, expect, it, mock } from "bun:test";
import { createHmac } from "node:crypto";

import type { PrismaClient, Prisma } from "@/generated/prisma/client";

import { createTransportFinanceEngine } from "./transport-finance-engine";
import {
  authenticateHmacCallback,
  withGatewayTimeout,
  type TransportFinanceGateway,
} from "./transport-finance-gateway";

// Synthetic trusted boundary fixtures only. No production adapter is registered.
const now = "2026-12-13T09:00:00.000Z",
  secret = "synthetic-test-gateway-secret-at-least-32-bytes";
type Row = Record<string, unknown>;
const money = (amount: string) => ({ amount, currency: "BDT" as const });
const names = [
  "user",
  "staffGrant",
  "providerProfile",
  "transportNotificationIntent",
  "notification",
  "notificationTranslation",
  "transportDriverAssociation",
  "platformSetting",
  "transportBookingRecord",
  "transportQuoteRecord",
  "transportEvidence",
  "transportPaymentRecord",
  "transportPaymentTransaction",
  "transportFinancialVerification",
  "transportFinanceAudit",
  "transportFinancialReceipt",
  "transportCodCollectionRecord",
  "transportProviderSettlement",
  "transportSettlementAllocation",
  "transportFinanceLedger",
  "transportFinanceReconciliation",
  "transportFinanceDiscrepancy",
  "transportRefundRecord",
];
function harness() {
  let tables: Record<string, Row[]> = Object.fromEntries(names.map((n) => [n, []]));
  let sequence = 0,
    queue = Promise.resolve();
  const controls = {
    fault: "",
    amount: null as string | null,
    status: "CONFIRMED",
    verificationReference: null as string | null,
    hang: false,
    actorDisabled: false,
  };
  const snapshot = {
    snapshotVersion: "transport-quote-snapshot-v1",
    quoteId: "quote_1",
    policyVersion: "pricing_v1",
    policyRevision: "pricing_r1",
    calculationRevision: "calculation_1",
    currency: "BDT",
    lines: [
      { code: "BASE", kind: "BASE_FARE", amount: money("100.00") },
      { code: "FEE", kind: "ADDITIONAL_CHARGE", amount: money("10.00") },
    ],
    total: money("110.00"),
    calculatedAt: "2026-12-01T00:00:00.000Z",
  };
  const policy = {
    approval: "approved",
    revision: "finance_r1",
    effectiveFrom: "2026-01-01T00:00:00.000Z",
    effectiveUntil: null,
    eligibleBookingStatuses: ["confirmed"],
    paymentExpirySeconds: 3600,
    methods: {
      status: "APPROVED",
      revision: "methods_r1",
      effectiveFrom: "2026-01-01T00:00:00.000Z",
      effectiveUntil: null,
      methods: [{ code: "test_method", currency: "BDT", enabled: true }],
    },
    gateways: [
      {
        methodCode: "test_method",
        adapter: "test_adapter",
        checkoutOrigins: ["https://gateway.example"],
      },
    ],
    commission: {
      policy: {
        version: "commission_v1",
        revision: "commission_r1",
        pricingPolicyRevision: "pricing_r1",
        effectiveFrom: "2026-01-01T00:00:00.000Z",
        effectiveUntil: null,
        basis: "FARE_TOTAL",
        rounding: "DOWN",
        method: { kind: "PERCENTAGE", basisPoints: "1000" },
      },
      approval: {
        status: "APPROVED",
        policyVersion: "commission_v1",
        revision: "commission_r1",
        approvedBy: "finance_1",
        approvedAt: "2026-01-01T00:00:00.000Z",
      },
    },
    cod: { approved: true, revision: "cod_r1", adapter: "test_adapter", allowDiscrepancies: true },
    settlement: {
      approved: true,
      revision: "settlement_r1",
      adapter: "test_adapter",
      allowPartial: false,
      eligibleCollectionStatuses: ["COLLECTED"],
      periodStart: "2026-12-01T00:00:00.000Z",
      periodEnd: "2027-01-01T00:00:00.000Z",
    },
    refund: {
      approved: true,
      revision: "refund_r1",
      adapter: "test_adapter",
      mode: "FULL_UNSETTLED",
      reverseCommission: true,
      eligibleBookingStatuses: ["confirmed"],
    },
  };
  tables.platformSetting.push({ key: "transport.finance.policy", value: policy });
  tables.user.push(
    ...[
      "customer_1",
      "customer_2",
      "provider_user",
      "other_provider",
      "driver_user",
      "finance_user",
      "operations_user",
    ].map((id) => ({ id, status: "active", role: "user" })),
  );
  tables.staffGrant.push(
    { userId: "finance_user", permission: "FINANCE", scopeKey: "transport" },
    { userId: "operations_user", permission: "OPERATIONS", scopeKey: "transport" },
  );
  tables.providerProfile.push(
    { userId: "provider_user", id: "provider_1", status: "APPROVED" },
    { userId: "other_provider", id: "provider_2", status: "APPROVED" },
  );
  tables.transportDriverAssociation.push({
    userId: "driver_user",
    driverRecordId: "driver_1",
    providerId: "provider_1",
    status: "ACTIVE",
  });
  tables.transportBookingRecord.push({
    id: "booking_1",
    reference: "booking-ref-1",
    customerId: "customer_1",
    providerId: "provider_1",
    status: "confirmed",
    updatedAt: new Date(now),
    provider: { status: "APPROVED", user: { status: "active" } },
    trips: [{ id: "trip_1", driverId: "driver_1", version: 3, status: "delivery-completed" }],
    price: { quote: { id: "quote_1", version: "1" }, total: money("110.00") },
  });
  tables.transportQuoteRecord.push({
    id: "quote_1",
    bookingId: "booking_1",
    customerId: "customer_1",
    providerId: "provider_1",
    version: 1,
    status: "ACCEPTED",
    policyRevision: "pricing_r1",
    acceptedSnapshot: snapshot,
  });
  tables.transportEvidence.push({
    id: "proof_1",
    bookingId: "booking_1",
    tripId: "trip_1",
    customerId: "customer_1",
    submitterId: "customer_1",
    status: "CONSUMED",
    consumedPurpose: "delivery-confirmation",
    consumedAt: new Date(now),
    verifiedAt: new Date(now),
    expiresAt: null,
  });
  function related(row: Row, key: string): unknown {
    if (key === "collection")
      return tables.transportCodCollectionRecord.find((c) => c.id === row.collectionId);
    if (key === "payment") return tables.transportPaymentRecord.find((p) => p.id === row.paymentId);
    return row[key];
  }
  function matches(row: Row, where: Row): boolean {
    return Object.entries(where).every(([key, v]) => {
      if (key === "OR") return (v as Row[]).some((clause) => matches(row, clause));
      const actual = related(row, key);
      if (v && typeof v === "object" && !(v instanceof Date)) {
        const value = v as Row;
        if ("in" in value) return (value.in as unknown[]).includes(actual);
        if ("some" in value) return (actual as Row[]).some((r) => matches(r, value.some as Row));
        if ("gt" in value) return (actual as Date) > (value.gt as Date);
        if (actual && typeof actual === "object") return matches(actual as Row, value);
        if (key.includes("_") && !(key in row)) return matches(row, value);
      }
      return actual === v;
    });
  }
  const uniques: Record<string, string[][]> = {
    transportPaymentRecord: [
      ["id"],
      ["bookingId"],
      ["quoteId"],
      ["paymentReference"],
      ["transactionId"],
    ],
    transportPaymentTransaction: [["paymentId"], ["adapter", "reference"]],
    transportFinancialReceipt: [["scope"]],
    transportFinancialVerification: [["adapter", "verificationReference"]],
    transportCodCollectionRecord: [["bookingId"], ["quoteId"], ["collectionReference"]],
    transportProviderSettlement: [["reference"]],
    transportSettlementAllocation: [["collectionId"]],
    transportFinanceLedger: [["sourceKey"]],
    transportFinanceAudit: [["kind", "resourceId", "sequence"]],
    transportRefundRecord: [["paymentId"], ["reference"]],
    transportNotificationIntent: [
      ["recipientUserId", "resourceKind", "resourceId", "template", "sequence"],
    ],
  };
  const db: Record<string, unknown> = {};
  for (const name of names)
    db[name] = {
      findUnique: async ({ where }: { where: Row }) =>
        structuredClone(tables[name].find((r) => matches(r, where)) ?? null),
      findFirst: async ({ where }: { where: Row }) =>
        structuredClone(tables[name].find((r) => matches(r, where)) ?? null),
      findMany: async ({
        where = {},
        include,
        orderBy,
        take,
      }: { where?: Row; include?: Row; orderBy?: Row; take?: number } = {}) => {
        let rows = structuredClone(tables[name].filter((r) => matches(r, where)));
        if (orderBy) {
          const [field, direction] = Object.entries(orderBy)[0];
          rows.sort(
            (a, b) =>
              (a[field]! < b[field]! ? -1 : a[field] === b[field] ? 0 : 1) *
              (direction === "desc" ? -1 : 1),
          );
        }
        if (take) rows = rows.slice(0, take);
        return include?.settlement
          ? rows.map((row) => ({
              ...row,
              settlement: structuredClone(
                tables.transportProviderSettlement.find((s) => s.id === row.settlementId),
              ),
            }))
          : rows;
      },
      create: async ({ data }: { data: Row }) => {
        if (controls.fault === name) throw new Error("Injected write failure");
        if (
          (uniques[name] ?? []).some(
            (keys) =>
              keys.every((k) => data[k] !== null && data[k] !== undefined) &&
              tables[name].some((row) => keys.every((k) => row[k] === data[k])),
          )
        )
          throw new Error("CONFLICT");
        const row = {
          id: `row_${++sequence}`,
          createdAt: new Date(now),
          updatedAt: new Date(now),
          currency: "BDT",
          ...structuredClone(data),
        };
        tables[name].push(row);
        return structuredClone(row);
      },
      updateMany: async ({ where, data }: { where: Row; data: Row }) => {
        if (controls.fault === name) throw new Error("Injected write failure");
        const rows = tables[name].filter((r) => matches(r, where));
        for (const r of rows) Object.assign(r, structuredClone(data));
        return { count: rows.length };
      },
      update: async ({ where, data }: { where: Row; data: Row }) => {
        if (controls.fault === name) throw new Error("Injected write failure");
        const row = tables[name].find((r) => matches(r, where));
        if (!row) throw new Error("CONFLICT");
        Object.assign(row, structuredClone(data));
        return structuredClone(row);
      },
    };
  db.$transaction = (run: (tx: Prisma.TransactionClient) => Promise<unknown>, options: unknown) => {
    expect(options).toEqual({ isolationLevel: "Serializable" });
    const result = queue.then(async () => {
      const before = structuredClone(tables);
      try {
        return await run(db as unknown as Prisma.TransactionClient);
      } catch (e) {
        tables = before;
        throw e;
      }
    });
    queue = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  };
  const intents = new Map<string, string>();
  const result = (reference: string, resourceReference: string, amount: string) => ({
    verified: true,
    reference,
    resourceReference,
    amount: money(controls.amount ?? amount),
    currency: "BDT",
    status: controls.status,
    verificationReference: controls.verificationReference ?? `verified_${reference}`,
    verifiedAt: now,
  });
  const gateway: TransportFinanceGateway = {
    initiate: async ({ paymentReference }) => {
      intents.set(paymentReference, `gateway_${intents.size + 1}`);
      return {
        paymentReference,
        transactionReference: intents.get(paymentReference)!,
        checkoutUrl: "https://gateway.example/checkout",
      };
    },
    verify: async ({ paymentReference, transactionReference }) =>
      controls.hang
        ? new Promise(() => {})
        : result(transactionReference, paymentReference, "110.00"),
    cancel: async ({ paymentReference, transactionReference }) => ({
      ...result(transactionReference, paymentReference, "110.00"),
      status: "CANCELLED",
    }),
    authenticateCallback: (input) =>
      authenticateHmacCallback({ ...input, secret, maxAgeSeconds: 300 }),
    verifyCollection: async ({ bookingId, reference }) => result(reference, bookingId, "110.00"),
    verifySettlement: async ({ settlementId, reference }) =>
      result(reference, settlementId, "99.00"),
    verifyRefund: async ({ paymentReference, reference }) =>
      result(reference, paymentReference, "110.00"),
  };
  const database = db as unknown as PrismaClient;
  const engine = createTransportFinanceEngine(database, { test_adapter: gateway }, () => now);
  const execute = (user: string, command: unknown) => engine.execute(user, command);
  const initiate = () =>
    execute("customer_1", {
      action: "INITIATE_PAYMENT",
      bookingId: "booking_1",
      methodCode: "test_method",
      idempotencyKey: "payment-initiate-key-001",
    });
  const verify = (extra: Row = {}) =>
    execute("customer_1", {
      action: "VERIFY_PAYMENT",
      paymentId: tables.transportPaymentRecord[0].id,
      expectedVersion: 2,
      idempotencyKey: "payment-verify-key-001",
      ...extra,
    });
  const collect = (extra: Row = {}) =>
    execute("driver_user", {
      action: "COLLECT_COD",
      bookingId: "booking_1",
      collectionReference: "collection_1",
      idempotencyKey: "cod-collection-key-001",
      ...extra,
    });
  const prepare = () =>
    execute("finance_user", {
      action: "PREPARE_SETTLEMENT",
      providerId: "provider_1",
      collectionIds: [String(tables.transportCodCollectionRecord[0].id)],
      idempotencyKey: "settlement-prepare-key-001",
    });
  const payout = (extra: Row = {}) =>
    execute("finance_user", {
      action: "VERIFY_SETTLEMENT",
      settlementId: tables.transportProviderSettlement[0].id,
      reference: "payout_1",
      expectedVersion: 1,
      idempotencyKey: "settlement-verify-key-001",
      ...extra,
    });
  return {
    engine,
    database,
    gateway,
    controls,
    policy,
    execute,
    initiate,
    verify,
    collect,
    prepare,
    payout,
    get tables() {
      return tables;
    },
  };
}

describe("transport financial persistence security", () => {
  it("persists only quote-derived money, immutable snapshot, verification, receipt and ledger", async () => {
    const h = harness();
    expect(await h.initiate()).toMatchObject({ ok: true });
    expect(h.tables.transportPaymentRecord[0]).toMatchObject({
      amount: "110.00",
      status: "PENDING",
      version: 2,
    });
    expect(h.tables.transportPaymentRecord[0].acceptedSnapshot).toEqual(
      h.tables.transportQuoteRecord[0].acceptedSnapshot,
    );
    expect(await h.verify()).toMatchObject({ ok: true });
    expect(h.tables.transportPaymentRecord[0]).toMatchObject({ status: "CONFIRMED", version: 3 });
    expect(h.tables.transportFinancialVerification).toHaveLength(1);
    expect(h.tables.transportFinanceAudit).toHaveLength(3);
    expect(h.tables.transportFinanceLedger.find((r) => r.kind === "COMMISSION")?.amount).toBe(
      "11.00",
    );
    expect(h.tables.transportFinanceLedger.find((r) => r.kind === "PROVIDER_PAYABLE")?.amount).toBe(
      "99.00",
    );
  });
  for (const forged of [
    { amount: money("0.01") },
    { status: "CONFIRMED" },
    { verified: true },
    { commissionAmount: money("0") },
  ])
    it("rejects forged client financial fields " + Object.keys(forged)[0], async () => {
      const h = harness();
      expect(
        await h.execute("customer_1", {
          action: "INITIATE_PAYMENT",
          bookingId: "booking_1",
          methodCode: "test_method",
          idempotencyKey: "payment-forged-key-001",
          ...forged,
        }),
      ).toMatchObject({ ok: false, code: "INVALID_INPUT" });
      expect(h.tables.transportPaymentRecord).toHaveLength(0);
    });
  it("fails closed without a registered production gateway", async () => {
    const h = harness(),
      engine = createTransportFinanceEngine(h.database, {}, () => now);
    expect(
      await engine.execute("customer_1", {
        action: "INITIATE_PAYMENT",
        bookingId: "booking_1",
        methodCode: "test_method",
        idempotencyKey: "payment-missing-key-001",
      }),
    ).toMatchObject({ ok: false, code: "GATEWAY_UNAVAILABLE" });
    expect(h.tables.transportPaymentRecord).toHaveLength(0);
  });
  it("rejects cross-customer and cross-provider reads and writes", async () => {
    const h = harness();
    await h.initiate();
    expect(await h.engine.booking("customer_2", "booking_1")).toMatchObject({
      ok: false,
      code: "NOT_ALLOWED",
    });
    expect(await h.engine.booking("other_provider", "booking_1")).toMatchObject({
      ok: false,
      code: "NOT_ALLOWED",
    });
    expect(
      await h.execute("provider_user", {
        action: "VERIFY_PAYMENT",
        paymentId: h.tables.transportPaymentRecord[0].id,
        expectedVersion: 2,
        idempotencyKey: "unauthorized-verify-key",
      }),
    ).toMatchObject({ ok: false, code: "NOT_ALLOWED" });
  });
  it("records trusted amount mismatch without claiming paid", async () => {
    const h = harness();
    await h.initiate();
    h.controls.amount = "0.01";
    expect(await h.verify()).toMatchObject({ ok: true, verificationStatus: "AMOUNT_MISMATCH" });
    expect(h.tables.transportPaymentRecord[0].status).toBe("PENDING");
    expect(h.tables.transportFinanceLedger).toHaveLength(0);
    expect(h.tables.transportFinanceDiscrepancy).toHaveLength(1);
  });
  it("replays exact commands and rejects idempotency conflicts", async () => {
    const h = harness();
    await h.initiate();
    await h.verify();
    expect(await h.verify()).toMatchObject({ ok: true });
    expect(h.tables.transportFinancialVerification).toHaveLength(1);
    expect(await h.verify({ expectedVersion: 3 })).toMatchObject({
      ok: false,
      code: "IDEMPOTENCY_CONFLICT",
    });
  });
  it("requires valid signatures and prevents stale callback replay", async () => {
    const h = harness();
    await h.initiate();
    const payment = h.tables.transportPaymentRecord[0],
      txn = h.tables.transportPaymentTransaction[0];
    const payload = JSON.stringify({
      eventId: "event_1",
      paymentReference: payment.paymentReference,
      transactionReference: txn.reference,
      issuedAt: now,
    });
    expect(await h.verify({ callback: { payload, signature: "0".repeat(64) } })).toMatchObject({
      ok: false,
    });
    const signature = createHmac("sha256", secret).update(payload).digest("hex");
    expect(await h.verify({ callback: { payload, signature } })).toMatchObject({ ok: true });
    expect(
      await h.verify({
        idempotencyKey: "callback-duplicate-key",
        expectedVersion: 3,
        callback: { payload, signature },
      }),
    ).toMatchObject({ ok: true });
    expect(h.tables.transportFinancialVerification).toHaveLength(1);
    const old = JSON.stringify({
      eventId: "old_event",
      paymentReference: payment.paymentReference,
      transactionReference: txn.reference,
      issuedAt: "2026-12-12T09:00:00.000Z",
    });
    expect(
      await h.verify({
        idempotencyKey: "callback-old-key-001",
        callback: {
          payload: old,
          signature: createHmac("sha256", secret).update(old).digest("hex"),
        },
      }),
    ).toMatchObject({ ok: false });
  });
  it("does not confirm after a gateway timeout", async () => {
    const h = harness();
    await h.initiate();
    h.controls.hang = true;
    expect(await h.verify()).toMatchObject({ ok: false });
    expect(h.tables.transportPaymentRecord[0].status).toBe("PENDING");
  }, 10000);
  for (const status of ["FAILED", "CANCELLED"])
    it("persists verified " + status + " without earnings", async () => {
      const h = harness();
      await h.initiate();
      h.controls.status = status;
      expect(await h.verify()).toMatchObject({ ok: true });
      expect(h.tables.transportPaymentRecord[0].status).toBe(status);
      expect(h.tables.transportFinanceLedger).toHaveLength(0);
    });
  for (const target of [
    "transportPaymentRecord",
    "transportPaymentTransaction",
    "transportFinanceAudit",
    "transportFinancialReceipt",
  ])
    it("rolls back initiation on " + target + " failure", async () => {
      const h = harness();
      h.controls.fault = target;
      expect(await h.initiate()).toMatchObject({ ok: false });
      expect(h.tables.transportPaymentRecord).toHaveLength(0);
      expect(h.tables.transportFinanceAudit).toHaveLength(0);
    });
  it("rejects duplicate gateway transaction references", async () => {
    const h = harness();
    h.tables.transportPaymentTransaction.push({
      id: "other_transaction",
      paymentId: "other_payment",
      adapter: "test_adapter",
      reference: "gateway_1",
    });
    expect(await h.initiate()).toMatchObject({ ok: false });
    expect(h.tables.transportPaymentRecord).toHaveLength(0);
  });
  it("rolls back confirmation when ledger persistence fails", async () => {
    const h = harness();
    await h.initiate();
    h.controls.fault = "transportFinanceLedger";
    expect(await h.verify()).toMatchObject({ ok: false });
    expect(h.tables.transportPaymentRecord[0].status).toBe("PENDING");
    expect(h.tables.transportFinancialVerification).toHaveLength(0);
  });
  it("requires an active assigned collector and independent COD verification", async () => {
    const h = harness();
    expect(
      await h.execute("customer_1", {
        action: "COLLECT_COD",
        bookingId: "booking_1",
        collectionReference: "collection_1",
        idempotencyKey: "unauthorized-cod-key",
      }),
    ).toMatchObject({ ok: false, code: "NOT_ALLOWED" });
    expect(await h.collect({ collectedAmount: money("110.00") })).toMatchObject({
      ok: false,
      code: "INVALID_INPUT",
    });
    expect(await h.collect()).toMatchObject({ ok: true });
    expect(h.tables.transportCodCollectionRecord[0]).toMatchObject({
      collectorId: "driver_user",
      tripId: "trip_1",
      collectedAmount: "110.00",
      providerPayable: "99.00",
    });
  });
  it("records trusted COD discrepancies and prohibits duplicate collection", async () => {
    const h = harness();
    h.controls.amount = "90.00";
    expect(await h.collect()).toMatchObject({ ok: true });
    expect(h.tables.transportCodCollectionRecord[0].status).toBe("PARTIAL");
    expect(
      await h.collect({
        idempotencyKey: "duplicate-collection-key",
        collectionReference: "collection_2",
      }),
    ).toMatchObject({ ok: false });
    expect(await h.prepare()).toMatchObject({ ok: false });
  });
  it("prevents simultaneous payment and COD funding", async () => {
    const h = harness();
    await h.initiate();
    expect(await h.collect()).toMatchObject({ ok: false, code: "CONFLICT" });
    expect(h.tables.transportCodCollectionRecord).toHaveLength(0);
  });
  it("requires approved commission and settlement policies", async () => {
    const h = harness();
    h.policy.commission.approval.status = "DRAFT";
    expect(await h.collect()).toMatchObject({ ok: false });
    expect(h.tables.transportCodCollectionRecord).toHaveLength(0);
  });
  it("reserves collections once and records only independently verified full payouts", async () => {
    const h = harness();
    expect(await h.collect()).toMatchObject({ ok: true });
    expect(await h.prepare()).toMatchObject({ ok: true });
    expect(h.tables.transportSettlementAllocation).toHaveLength(1);
    expect(await h.payout()).toMatchObject({ ok: true });
    expect(h.tables.transportProviderSettlement[0]).toMatchObject({
      status: "SETTLED",
      amountSettled: "99.00",
    });
    expect(
      await h.payout({ idempotencyKey: "double-settlement-key", expectedVersion: 2 }),
    ).toMatchObject({ ok: false });
    expect(h.tables.transportFinanceLedger.filter((e) => e.kind === "SETTLED")).toHaveLength(1);
  });
  it("prevents concurrent settlement reservations", async () => {
    const h = harness();
    await h.collect();
    const cmd = {
      action: "PREPARE_SETTLEMENT",
      providerId: "provider_1",
      collectionIds: [h.tables.transportCodCollectionRecord[0].id],
      idempotencyKey: "concurrent-prepare-key-1",
    };
    const results = await Promise.all([
      h.execute("finance_user", cmd),
      h.execute("finance_user", { ...cmd, idempotencyKey: "concurrent-prepare-key-2" }),
    ]);
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(h.tables.transportProviderSettlement).toHaveLength(1);
  });
  it("operations cannot prepare settlement or adjust financial amounts", async () => {
    const h = harness();
    await h.collect();
    expect(
      await h.execute("operations_user", {
        action: "PREPARE_SETTLEMENT",
        providerId: "provider_1",
        collectionIds: [h.tables.transportCodCollectionRecord[0].id],
        idempotencyKey: "operations-prepare-key",
      }),
    ).toMatchObject({ ok: false, code: "NOT_ALLOWED" });
    expect(
      await h.execute("finance_user", {
        action: "RECONCILE",
        bookingId: "booking_1",
        amount: money("999"),
        idempotencyKey: "unauthorized-adjustment",
      }),
    ).toMatchObject({ ok: false, code: "INVALID_INPUT" });
  });
  for (const target of [
    "transportSettlementAllocation",
    "transportFinanceAudit",
    "transportFinancialReceipt",
  ])
    it("rolls back settlement preparation on " + target + " failure", async () => {
      const h = harness();
      await h.collect();
      h.controls.fault = target;
      expect(await h.prepare()).toMatchObject({ ok: false });
      expect(h.tables.transportProviderSettlement).toHaveLength(0);
      expect(h.tables.transportSettlementAllocation).toHaveLength(0);
    });
  it("reconciles immutable quote, receipts, commissions, payables and payout", async () => {
    const h = harness();
    await h.collect();
    await h.prepare();
    await h.payout();
    expect(
      await h.execute("finance_user", {
        action: "RECONCILE",
        bookingId: "booking_1",
        idempotencyKey: "reconcile-full-key-001",
      }),
    ).toMatchObject({ ok: true, reconciliation: { status: "MATCHED", problems: [] } });
    h.tables.transportFinanceLedger.find((e) => e.kind === "COMMISSION")!.amount = "1.00";
    expect(
      await h.execute("finance_user", {
        action: "RECONCILE",
        bookingId: "booking_1",
        idempotencyKey: "reconcile-mismatch-001",
      }),
    ).toMatchObject({ ok: true, reconciliation: { status: "UNMATCHED" } });
    expect(h.tables.transportFinanceReconciliation).toHaveLength(2);
  });
  it("refuses discrepancy resolution while funds remain unmatched", async () => {
    const h = harness();
    await h.execute("operations_user", {
      action: "REPORT_DISCREPANCY",
      bookingId: "booking_1",
      reason: "Synthetic missing receipt",
      idempotencyKey: "report-discrepancy-key",
    });
    expect(
      await h.execute("finance_user", {
        action: "RESOLVE_DISCREPANCY",
        discrepancyId: h.tables.transportFinanceDiscrepancy[0].id,
        expectedVersion: 1,
        reason: "Reviewed",
        idempotencyKey: "resolve-discrepancy-key",
      }),
    ).toMatchObject({ ok: false, code: "CONFLICT" });
    expect(h.tables.transportFinanceDiscrepancy[0].status).toBe("OPEN");
  });
  it("persists approved verified refunds and append-only reversals without negative balances", async () => {
    const h = harness();
    await h.initiate();
    await h.verify();
    expect(
      await h.execute("finance_user", {
        action: "VERIFY_REFUND",
        paymentId: h.tables.transportPaymentRecord[0].id,
        reference: "refund_1",
        reason: "Approved full refund",
        idempotencyKey: "refund-verify-key-001",
      }),
    ).toMatchObject({ ok: true });
    expect(h.tables.transportRefundRecord).toHaveLength(1);
    expect(h.tables.transportPaymentRecord[0].status).toBe("CONFIRMED");
    expect(await h.engine.workspace("provider_user")).toMatchObject({
      ok: true,
      earnings: { pending: money("0.00"), refunds: money("110.00") },
    });
  });
});

describe("trusted gateway boundary", () => {
  it("aborts slow providers", async () => {
    let aborted = false;
    let rejected = false;
    try {
      await withGatewayTimeout(
        (signal) =>
          new Promise((_resolve, reject) => {
            signal.addEventListener("abort", () => {
              aborted = true;
              reject(new Error("aborted"));
            });
          }),
        5,
      );
    } catch {
      rejected = true;
    }
    expect(rejected).toBe(true);
    expect(aborted).toBe(true);
  });
});

let apiHarness: ReturnType<typeof harness>;
let apiUser: string | null = "customer_1";
void mock.module("@/lib/auth", () => ({
  auth: { api: { getSession: async () => (apiUser ? { user: { id: apiUser } } : null) } },
}));
void mock.module("./transport-finance-server", () => ({
  executeTransportFinance: async (raw: unknown) => apiHarness.engine.execute(apiUser!, raw),
  getTransportFinanceWorkspace: async () =>
    apiUser ? apiHarness.engine.workspace(apiUser) : { ok: false, code: "UNAUTHENTICATED" },
  getTransportPayment: async (id: string) =>
    apiUser ? apiHarness.engine.payment(apiUser, id) : { ok: false, code: "UNAUTHENTICATED" },
  getTransportBookingFinance: async (id: string) =>
    apiUser ? apiHarness.engine.booking(apiUser, id) : { ok: false, code: "UNAUTHENTICATED" },
}));
const { GET: getPayments, POST: postPayment } = await import("@/app/api/transport/payments/route");
const { POST: postVerification } =
  await import("@/app/api/transport/payments/[paymentId]/verify/route");
const { POST: postCancelPayment } =
  await import("@/app/api/transport/payments/[paymentId]/cancel/route");
const { GET: getPaymentHistory } =
  await import("@/app/api/transport/payments/[paymentId]/history/route");
const { POST: postRefund } = await import("@/app/api/transport/payments/[paymentId]/refunds/route");
const { GET: getBookingFinance } =
  await import("@/app/api/transport/bookings/[bookingId]/finance/route");
const { GET: getPayment } = await import("@/app/api/transport/payments/[paymentId]/route");
const { GET: getCod, POST: postCod } =
  await import("@/app/api/transport/bookings/[bookingId]/cod/route");
const { GET: getEarnings } = await import("@/app/api/transport/earnings/route");
const { GET: getSettlements, POST: postSettlement } =
  await import("@/app/api/transport/settlements/route");
const { POST: postVerifySettlement } =
  await import("@/app/api/transport/settlements/[settlementId]/verify/route");
const { GET: getReconciliation, POST: postReconciliation } =
  await import("@/app/api/transport/reconciliation/route");
const { GET: getDiscrepancies, POST: postDiscrepancy } =
  await import("@/app/api/transport/discrepancies/route");
const { POST: postResolveDiscrepancy } =
  await import("@/app/api/transport/discrepancies/[discrepancyId]/resolve/route");
const { GET: getFinanceWorkspace } = await import("@/app/api/transport/finance/route");
const apiRequest = (body: unknown, origin = "https://eksathe.example") =>
  new Request("https://eksathe.example/api/transport/payments", {
    method: "POST",
    headers: { origin, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
describe("transport financial APIs", () => {
  beforeEach(() => {
    apiHarness = harness();
    apiUser = "customer_1";
  });
  it("requires Better Auth, same origin and strict body fields", async () => {
    const body = {
      bookingId: "booking_1",
      methodCode: "test_method",
      idempotencyKey: "api-initiation-key-001",
    };
    apiUser = null;
    expect((await postPayment(apiRequest(body))).status).toBe(401);
    apiUser = "customer_1";
    expect((await postPayment(apiRequest(body, "https://forged.example"))).status).toBe(403);
    expect((await postPayment(apiRequest({ ...body, amount: money("0.01") }))).status).toBe(400);
    expect((await postPayment(apiRequest({ ...body, action: "VERIFY_PAYMENT" }))).status).toBe(400);
    expect(apiHarness.tables.transportPaymentRecord).toHaveLength(0);
  });
  it("initiates and verifies through real services with private no-store responses", async () => {
    const initiated = await postPayment(
      apiRequest({
        bookingId: "booking_1",
        methodCode: "test_method",
        idempotencyKey: "api-initiation-key-001",
      }),
    );
    expect(initiated.status).toBe(200);
    expect(initiated.headers.get("cache-control")).toBe("private, no-store");
    const paymentId = String(apiHarness.tables.transportPaymentRecord[0].id),
      context = { params: Promise.resolve({ paymentId }) };
    expect(
      (
        await postVerification(
          apiRequest({ expectedVersion: 2, idempotencyKey: "api-verification-key-001" }),
          context,
        )
      ).status,
    ).toBe(200);
    const paymentsList = await getPayments();
    expect(paymentsList.status).toBe(200);
    expect(paymentsList.headers.get("cache-control")).toBe("private, no-store");
    const historyResp = await getPaymentHistory(new Request("https://eksathe.example"), context);
    expect(historyResp.status).toBe(200);
    expect((await historyResp.json()).history).toHaveLength(3);
    const bookingContext = { params: Promise.resolve({ bookingId: "booking_1" }) };
    const financial = await getBookingFinance(
      new Request("https://eksathe.example"),
      bookingContext,
    );
    expect(financial.status).toBe(200);
    expect((await financial.json()).acceptedSnapshot.total).toEqual(money("110.00"));
    apiUser = "customer_2";
    expect(
      (await getBookingFinance(new Request("https://eksathe.example"), bookingContext)).status,
    ).toBe(403);
    expect((await getPayment(new Request("https://eksathe.example"), context)).status).toBe(403);
    expect((await getPaymentHistory(new Request("https://eksathe.example"), context)).status).toBe(
      403,
    );
    apiUser = null;
    expect((await getPayment(new Request("https://eksathe.example"), context)).status).toBe(401);
  });
  it("rejects route scope replacement and unauthorized COD and settlement", async () => {
    expect(
      (
        await postCod(
          apiRequest({
            bookingId: "forged",
            collectionReference: "cod_1",
            idempotencyKey: "api-collection-key-001",
          }),
          { params: Promise.resolve({ bookingId: "booking_1" }) },
        )
      ).status,
    ).toBe(400);
    expect(
      (
        await postCod(
          apiRequest({ collectionReference: "cod_1", idempotencyKey: "api-collection-key-001" }),
          { params: Promise.resolve({ bookingId: "booking_1" }) },
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await postSettlement(
          apiRequest({
            providerId: "provider_1",
            collectionIds: ["collection_1"],
            idempotencyKey: "api-settlement-key-001",
          }),
        )
      ).status,
    ).toBe(403);
    expect((await getEarnings()).status).toBe(403);
    expect((await getSettlements()).status).toBe(403);
    expect((await getDiscrepancies()).status).toBe(403);
    expect((await getReconciliation()).status).toBe(403);
  });
  it("supports customer payment cancellation and finance-only verified refund APIs", async () => {
    await postPayment(
      apiRequest({
        bookingId: "booking_1",
        methodCode: "test_method",
        idempotencyKey: "api-cancel-init-001",
      }),
    );
    const paymentId = String(apiHarness.tables.transportPaymentRecord[0].id),
      context = { params: Promise.resolve({ paymentId }) };
    apiUser = "provider_user";
    expect(
      (
        await postCancelPayment(
          apiRequest({
            expectedVersion: 2,
            reason: "Provider cancel attempt",
            idempotencyKey: "api-provider-cancel-001",
          }),
          context,
        )
      ).status,
    ).toBe(403);
    apiUser = "customer_1";
    const cancelled = await postCancelPayment(
      apiRequest({
        expectedVersion: 2,
        reason: "Customer changed plans",
        idempotencyKey: "api-customer-cancel-001",
      }),
      context,
    );
    expect(cancelled.status).toBe(200);
    expect(cancelled.headers.get("cache-control")).toBe("private, no-store");
    expect(apiHarness.tables.transportPaymentRecord[0].status).toBe("CANCELLED");

    apiHarness = harness();
    apiUser = "customer_1";
    await postPayment(
      apiRequest({
        bookingId: "booking_1",
        methodCode: "test_method",
        idempotencyKey: "api-refund-init-001",
      }),
    );
    const confirmedId = String(apiHarness.tables.transportPaymentRecord[0].id),
      confirmedCtx = { params: Promise.resolve({ paymentId: confirmedId }) };
    expect(
      (
        await postVerification(
          apiRequest({ expectedVersion: 2, idempotencyKey: "api-refund-verify-001" }),
          confirmedCtx,
        )
      ).status,
    ).toBe(200);
    expect(
      (
        await postRefund(
          apiRequest({
            reference: "refund_ref_1",
            reason: "Customer refund attempt",
            idempotencyKey: "api-cust-refund-001",
          }),
          confirmedCtx,
        )
      ).status,
    ).toBe(403);
    apiUser = "operations_user";
    expect(
      (
        await postRefund(
          apiRequest({
            reference: "refund_ref_1",
            reason: "Ops refund attempt",
            idempotencyKey: "api-ops-refund-001",
          }),
          confirmedCtx,
        )
      ).status,
    ).toBe(403);
    apiUser = "finance_user";
    expect(
      (
        await postRefund(
          apiRequest({
            paymentId: "forged",
            reference: "refund_ref_1",
            reason: "Forged scope",
            idempotencyKey: "api-forged-refund-001",
          }),
          confirmedCtx,
        )
      ).status,
    ).toBe(400);
    const refunded = await postRefund(
      apiRequest({
        reference: "refund_ref_1",
        reason: "Approved refund",
        idempotencyKey: "api-fin-refund-001",
      }),
      confirmedCtx,
    );
    expect(refunded.status).toBe(200);
    expect(refunded.headers.get("cache-control")).toBe("private, no-store");
  });
  it("enforces driver COD, provider earnings/settlement reads, and finance-only settlement verification APIs", async () => {
    const bookingCtx = { params: Promise.resolve({ bookingId: "booking_1" }) };
    apiUser = "driver_user";
    const codResp = await postCod(
      apiRequest({ collectionReference: "cod_api_ref_1", idempotencyKey: "api-driver-cod-001" }),
      bookingCtx,
    );
    expect(codResp.status).toBe(200);
    expect(codResp.headers.get("cache-control")).toBe("private, no-store");
    const driverCodGet = await getCod(new Request("https://eksathe.example"), bookingCtx);
    expect(driverCodGet.status).toBe(200);
    expect((await driverCodGet.json()).cod.collectedAmount).toEqual(money("110.00"));
    expect((await getEarnings()).status).toBe(403);

    apiUser = "other_provider";
    expect((await getCod(new Request("https://eksathe.example"), bookingCtx)).status).toBe(403);

    apiUser = "provider_user";
    const earningsResp = await getEarnings();
    expect(earningsResp.status).toBe(200);
    expect(earningsResp.headers.get("cache-control")).toBe("private, no-store");
    expect((await earningsResp.json()).earnings.payable).toEqual(money("99.00"));

    const collectionId = String(apiHarness.tables.transportCodCollectionRecord[0].id);
    apiUser = "operations_user";
    expect(
      (
        await postSettlement(
          apiRequest({
            providerId: "provider_1",
            collectionIds: [collectionId],
            idempotencyKey: "api-ops-settle-001",
          }),
        )
      ).status,
    ).toBe(403);

    apiUser = "finance_user";
    const prepared = await postSettlement(
      apiRequest({
        providerId: "provider_1",
        collectionIds: [collectionId],
        idempotencyKey: "api-fin-settle-001",
      }),
    );
    expect(prepared.status).toBe(200);
    const settlementId = String(apiHarness.tables.transportProviderSettlement[0].id);
    apiUser = "operations_user";
    expect(
      (
        await postVerifySettlement(
          apiRequest({
            reference: "payout_api_1",
            expectedVersion: 1,
            idempotencyKey: "api-ops-payout-001",
          }),
          { params: Promise.resolve({ settlementId }) },
        )
      ).status,
    ).toBe(403);

    apiUser = "finance_user";
    const verified = await postVerifySettlement(
      apiRequest({
        reference: "payout_api_1",
        expectedVersion: 1,
        idempotencyKey: "api-fin-payout-001",
      }),
      { params: Promise.resolve({ settlementId }) },
    );
    expect(verified.status).toBe(200);
    apiUser = "provider_user";
    const settlementsGet = await getSettlements();
    expect(settlementsGet.status).toBe(200);
    expect((await settlementsGet.json()).settlements[0].status).toBe("SETTLED");
    expect((await getFinanceWorkspace()).status).toBe(200);
  });
  it("enforces operations vs finance separation across reconciliation and discrepancy APIs", async () => {
    apiUser = "driver_user";
    const codOk = await postCod(
      apiRequest({ collectionReference: "cod_recon_ref_1", idempotencyKey: "api-recon-cod-001" }),
      { params: Promise.resolve({ bookingId: "booking_1" }) },
    );
    expect(codOk.status).toBe(200);

    apiUser = "provider_user";
    expect(
      (
        await postReconciliation(
          apiRequest({ bookingId: "booking_1", idempotencyKey: "api-prov-recon-001" }),
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await postDiscrepancy(
          apiRequest({
            bookingId: "booking_1",
            reason: "Provider report",
            idempotencyKey: "api-prov-disc-001",
          }),
        )
      ).status,
    ).toBe(403);

    apiUser = "operations_user";
    const reported = await postDiscrepancy(
      apiRequest({
        bookingId: "booking_1",
        reason: "Manual review needed",
        idempotencyKey: "api-ops-disc-001",
      }),
    );
    expect(reported.status).toBe(200);
    const discrepancyId = String(apiHarness.tables.transportFinanceDiscrepancy[0].id);
    const discrepanciesGet = await getDiscrepancies();
    expect(discrepanciesGet.status).toBe(200);
    expect((await discrepanciesGet.json()).discrepancies).toHaveLength(1);
    expect(
      (
        await postResolveDiscrepancy(
          apiRequest({
            expectedVersion: 1,
            reason: "Ops resolve attempt",
            idempotencyKey: "api-ops-resolve-001",
          }),
          { params: Promise.resolve({ discrepancyId }) },
        )
      ).status,
    ).toBe(403);

    apiUser = "finance_user";
    const reconciled = await postReconciliation(
      apiRequest({ bookingId: "booking_1", idempotencyKey: "api-fin-recon-001" }),
    );
    expect(reconciled.status).toBe(200);
    const reconGet = await getReconciliation();
    expect(reconGet.status).toBe(200);
    expect((await reconGet.json()).reconciliationHistory.length).toBeGreaterThanOrEqual(2);
    const resolved = await postResolveDiscrepancy(
      apiRequest({
        expectedVersion: 1,
        reason: "Matched after reconciliation",
        idempotencyKey: "api-fin-resolve-001",
      }),
      { params: Promise.resolve({ discrepancyId }) },
    );
    expect(resolved.status).toBe(200);
    expect(apiHarness.tables.transportFinanceDiscrepancy[0].status).toBe("RESOLVED");
  });
});
