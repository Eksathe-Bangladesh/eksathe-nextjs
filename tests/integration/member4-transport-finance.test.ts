import { afterAll, beforeAll, describe, expect, it, mock } from "bun:test";

const testDatabaseUrl = process.env.TEST_DATABASE_URL;
if (!testDatabaseUrl)
  throw new Error(
    "Set TEST_DATABASE_URL to a dedicated, migrated PostgreSQL test database before running integration tests.",
  );
if (!/(^|_)test($|_)/i.test(new URL(testDatabaseUrl).pathname.slice(1)))
  throw new Error("TEST_DATABASE_URL must target a database with 'test' in its name.");
process.env.DATABASE_URL = testDatabaseUrl;
void mock.module("server-only", () => ({}));
void mock.module("next/cache", () => ({ cacheLife: () => {}, cacheTag: () => {} }));
void mock.module("next-intl/server", () => ({ getLocale: async () => "en" }));

const [{ prisma }, engineModule, gatewayModule] = await Promise.all([
  import("@/lib/prisma"),
  import("@/lib/application/transport-finance-engine"),
  import("@/lib/application/transport-finance-gateway"),
]);

const now = "2026-12-13T09:00:00.000Z";
const money = (amount: string) => ({ amount, currency: "BDT" as const });
const json = (value: unknown) => JSON.parse(JSON.stringify(value));
const failureOf = async (run: () => Promise<unknown>) => {
  try {
    await run();
    return null;
  } catch (error) {
    return error;
  }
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

const gatewayControls = { amount: "110.00", status: "CONFIRMED" };
let txnCounter = 0;
const trustedGateway = {
  initiate: async ({ paymentReference }: { paymentReference: string }) => ({
    paymentReference,
    transactionReference: `gwtxn_${++txnCounter}`,
    checkoutUrl: "https://gateway.example/checkout",
  }),
  verify: async ({
    paymentReference,
    transactionReference,
  }: {
    paymentReference: string;
    transactionReference: string;
  }) => ({
    verified: true,
    reference: transactionReference,
    resourceReference: paymentReference,
    amount: money(gatewayControls.amount),
    currency: "BDT",
    status: gatewayControls.status,
    verificationReference: `verified_${transactionReference}`,
    verifiedAt: now,
  }),
  verifyCollection: async ({ bookingId, reference }: { bookingId: string; reference: string }) => ({
    verified: true,
    reference,
    resourceReference: bookingId,
    amount: money(gatewayControls.amount),
    currency: "BDT",
    status: "CONFIRMED",
    verificationReference: `verified_cod_${reference}`,
    verifiedAt: now,
  }),
  verifySettlement: async ({
    settlementId,
    reference,
  }: {
    settlementId: string;
    reference: string;
  }) => ({
    verified: true,
    reference,
    resourceReference: settlementId,
    amount: money("99.00"),
    currency: "BDT",
    status: "CONFIRMED",
    verificationReference: `verified_settle_${reference}`,
    verifiedAt: now,
  }),
  verifyRefund: async ({
    paymentReference,
    reference,
  }: {
    paymentReference: string;
    reference: string;
  }) => ({
    verified: true,
    reference,
    resourceReference: paymentReference,
    amount: money("110.00"),
    currency: "BDT",
    status: "CONFIRMED",
    verificationReference: `verified_refund_${reference}`,
    verifiedAt: now,
  }),
};
const engine = engineModule.createTransportFinanceEngine(
  prisma as never,
  { test_adapter: trustedGateway as never },
  () => now,
);
const productionEngine = engineModule.createTransportFinanceEngine(prisma as never, {}, () => now);

const unitIds: string[] = [];
type Scenario = {
  customerId: string;
  otherCustomerId: string;
  providerUserId: string;
  providerId: string;
  otherProviderUserId: string;
  driverUserId: string;
  driverRecordId: string;
  vehicleId: string;
  financeUserId: string;
  operationsUserId: string;
  bookingId: string;
  quoteId: string;
  tripId: string;
  reservationId: string;
  evidenceId: string;
  key: (name: string) => string;
};

async function makeUser(id: string, role = "customer") {
  unitIds.push(id);
  await prisma.user.create({
    data: {
      id,
      name: id,
      email: `${id}@integration.example`,
      emailVerified: true,
      phone: "+8801700000000",
      role,
      status: "active",
    },
  });
}

async function scenario(withDeliveryEvidence = true): Promise<Scenario> {
  const suffix = crypto.randomUUID().slice(0, 8);
  const id = (name: string) => `m62${suffix}_${name}`;
  const s: Scenario = {
    customerId: id("customer"),
    otherCustomerId: id("customer2"),
    providerUserId: id("provuser"),
    providerId: id("provider"),
    otherProviderUserId: id("provuser2"),
    driverUserId: id("driveruser"),
    driverRecordId: id("driverrec"),
    vehicleId: id("vehicle"),
    financeUserId: id("finance"),
    operationsUserId: id("operations"),
    bookingId: id("booking"),
    quoteId: id("quote"),
    tripId: id("trip"),
    reservationId: id("reservation"),
    evidenceId: id("evidence"),
    key: (name) => `${suffix}-${name}-key-0001`,
  };
  await makeUser(s.customerId);
  await makeUser(s.otherCustomerId);
  await makeUser(s.providerUserId);
  await makeUser(s.otherProviderUserId);
  await makeUser(s.driverUserId);
  await makeUser(s.financeUserId);
  await makeUser(s.operationsUserId);
  for (const provider of [
    { userId: s.providerUserId, providerId: s.providerId },
    { userId: s.otherProviderUserId, providerId: id("provider2") },
  ]) {
    await prisma.providerProfile.create({
      data: {
        id: provider.providerId,
        userId: provider.userId,
        district: "Dhaka",
        status: "APPROVED",
        translations: {
          create: [
            { locale: "bn", name: "পরিবহন ব্যবসা", bio: "" },
            { locale: "en", name: "Transport business", bio: "" },
          ],
        },
      },
    });
  }
  await prisma.staffGrant.create({
    data: { userId: s.financeUserId, permission: "FINANCE", scopeKey: "transport" },
  });
  await prisma.staffGrant.create({
    data: { userId: s.operationsUserId, permission: "OPERATIONS", scopeKey: "transport" },
  });
  for (const [fleetId, kind, registrationNumber] of [
    [s.vehicleId, "VEHICLE" as const, `REG-${suffix}-V`],
    [s.driverRecordId, "DRIVER" as const, `REG-${suffix}-D`],
  ] as const)
    await prisma.transportFleetRecord.create({
      data: {
        id: fleetId,
        kind,
        providerId: s.providerId,
        registrationNumber,
        version: 1,
        data: json({}),
      },
    });
  await prisma.transportDriverAssociation.create({
    data: {
      id: id("association"),
      providerId: s.providerId,
      userId: s.driverUserId,
      driverRecordId: s.driverRecordId,
      status: "ACTIVE",
      version: 1,
      activeAt: new Date(now),
    },
  });
  const snapshot = {
    snapshotVersion: "transport-quote-snapshot-v1",
    quoteId: s.quoteId,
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
  await prisma.transportBookingRecord.create({
    data: {
      id: s.bookingId,
      reference: `${s.bookingId}-ref`,
      customerId: s.customerId,
      providerId: s.providerId,
      listingId: id("listing"),
      version: 1,
      status: "confirmed",
      journey: json({}),
      price: json({ quote: { id: s.quoteId, version: "1" }, total: money("110.00") }),
    },
  });
  await prisma.transportTrip.create({
    data: {
      id: s.tripId,
      bookingId: s.bookingId,
      reservationId: s.reservationId,
      vehicleId: s.vehicleId,
      driverId: s.driverRecordId,
      status: "delivery-completed",
      version: 3,
    },
  });
  await prisma.transportReservation.create({
    data: {
      id: s.reservationId,
      bookingId: s.bookingId,
      vehicleId: s.vehicleId,
      driverId: s.driverRecordId,
      startsAt: new Date("2026-12-13T08:00:00.000Z"),
      endsAt: new Date("2026-12-13T12:00:00.000Z"),
      expiresAt: new Date("2026-12-14T08:00:00.000Z"),
    },
  });
  await prisma.transportQuoteRecord.create({
    data: {
      id: s.quoteId,
      bookingId: s.bookingId,
      customerId: s.customerId,
      providerId: s.providerId,
      goodsCategory: "general",
      vehicleCategory: "truck",
      distanceKm: "10",
      weightKg: "100",
      policyVersion: "pricing_v1",
      policyRevision: "pricing_r1",
      calculationRevision: "calculation_1",
      version: 1,
      status: "ACCEPTED",
      requestedAt: new Date("2026-12-01T00:00:00.000Z"),
      expiresAt: new Date("2027-01-01T00:00:00.000Z"),
      acceptedSnapshot: json(snapshot),
    },
  });
  if (withDeliveryEvidence)
    await prisma.transportEvidence.create({
      data: {
        id: s.evidenceId,
        bookingId: s.bookingId,
        tripId: s.tripId,
        providerId: s.providerId,
        driverRecordId: s.driverRecordId,
        customerId: s.customerId,
        submitterId: s.customerId,
        kind: "CONFIRMATION",
        status: "CONSUMED",
        ownershipReference: id("ownref"),
        consumedPurpose: "delivery-confirmation",
        consumedAt: new Date(now),
        verifiedAt: new Date(now),
        version: 2,
      },
    });
  return s;
}

const initiate = (s: Scenario, key = s.key("initiate")) =>
  engine.execute(s.customerId, {
    action: "INITIATE_PAYMENT",
    bookingId: s.bookingId,
    methodCode: "test_method",
    idempotencyKey: key,
  });
const collectCod = (s: Scenario, key = s.key("cod"), reference = s.key("collection")) =>
  engine.execute(s.driverUserId, {
    action: "COLLECT_COD",
    bookingId: s.bookingId,
    collectionReference: reference,
    idempotencyKey: key,
  });

async function payConfirmed(s: Scenario) {
  gatewayControls.amount = "110.00";
  expect(await initiate(s)).toMatchObject({ ok: true });
  const payment = await prisma.transportPaymentRecord.findUniqueOrThrow({
    where: { bookingId: s.bookingId },
  });
  expect(
    await engine.execute(s.customerId, {
      action: "VERIFY_PAYMENT",
      paymentId: payment.id,
      expectedVersion: payment.version,
      idempotencyKey: s.key("verify"),
    }),
  ).toMatchObject({ ok: true });
  return prisma.transportPaymentRecord.findUniqueOrThrow({ where: { bookingId: s.bookingId } });
}

describe("member4 PostgreSQL integration", () => {
  beforeAll(async () => {
    await prisma.platformSetting.upsert({
      where: { key: "transport.finance.policy" },
      update: { value: json(policy) },
      create: { key: "transport.finance.policy", value: json(policy) },
    });
  });

  it("enforces booking foreign keys and one accepted quote per booking", async () => {
    const s = await scenario(false);
    expect(
      await failureOf(async () => {
        await prisma.transportBookingRecord.create({
          data: {
            id: `${s.bookingId}-ghost`,
            reference: `${s.bookingId}-ghost-ref`,
            customerId: "m62missingcustomer",
            providerId: s.providerId,
            listingId: "listing-x",
            version: 1,
            status: "confirmed",
            journey: json({}),
          },
        });
      }),
    ).toBeInstanceOf(Error);
    expect(
      await failureOf(async () => {
        await prisma.transportQuoteRecord.create({
          data: {
            id: `${s.quoteId}2`,
            bookingId: s.bookingId,
            customerId: s.customerId,
            providerId: s.providerId,
            goodsCategory: "general",
            vehicleCategory: "truck",
            distanceKm: "1",
            weightKg: "1",
            policyVersion: "pricing_v1",
            policyRevision: "pricing_r1",
            calculationRevision: "calculation_1",
            version: 1,
            status: "ACCEPTED",
            requestedAt: new Date(now),
            expiresAt: new Date("2027-01-01T00:00:00.000Z"),
          },
        });
      }),
    ).toMatchObject({ code: "P2002" });
  });

  it("derives payment from the accepted quote, records single commission and replays idempotently", async () => {
    const s = await scenario();
    const payment = await payConfirmed(s);
    expect(payment.amount.toFixed(2)).toBe("110.00");
    expect(payment.status).toBe("CONFIRMED");
    const quote = await prisma.transportQuoteRecord.findUniqueOrThrow({ where: { id: s.quoteId } });
    expect(payment.acceptedSnapshot).toEqual(quote.acceptedSnapshot);
    const ledger = await prisma.transportFinanceLedger.findMany({
      where: { bookingId: s.bookingId },
    });
    expect(ledger.filter((e) => e.kind === "COMMISSION")).toHaveLength(1);
    expect(ledger.find((e) => e.kind === "COMMISSION")?.amount.toFixed(2)).toBe("11.00");
    expect(ledger.find((e) => e.kind === "PROVIDER_PAYABLE")?.amount.toFixed(2)).toBe("99.00");
    expect(await initiate(s)).toMatchObject({ ok: true });
    expect(await prisma.transportPaymentRecord.count({ where: { bookingId: s.bookingId } })).toBe(
      1,
    );
    expect(
      await engine.execute(s.customerId, {
        action: "INITIATE_PAYMENT",
        bookingId: s.bookingId,
        methodCode: "test_method",
        idempotencyKey: s.key("initiate"),
        amount: money("1.00"),
      }),
    ).toMatchObject({ ok: false, code: "INVALID_INPUT" });
  });

  it("does not claim forged gateway success and opens a discrepancy", async () => {
    const s = await scenario();
    gatewayControls.amount = "110.00";
    expect(await initiate(s)).toMatchObject({ ok: true });
    const payment = await prisma.transportPaymentRecord.findUniqueOrThrow({
      where: { bookingId: s.bookingId },
    });
    gatewayControls.amount = "0.01";
    const result = await engine.execute(s.customerId, {
      action: "VERIFY_PAYMENT",
      paymentId: payment.id,
      expectedVersion: payment.version,
      idempotencyKey: s.key("verify-forged"),
    });
    gatewayControls.amount = "110.00";
    expect(result).toMatchObject({ ok: true, verificationStatus: "AMOUNT_MISMATCH" });
    expect(
      (await prisma.transportPaymentRecord.findUniqueOrThrow({ where: { id: payment.id } })).status,
    ).toBe("PENDING");
    expect(
      await prisma.transportFinanceDiscrepancy.count({
        where: { bookingId: s.bookingId, status: "OPEN" },
      }),
    ).toBe(1);
    expect(
      await prisma.transportFinanceLedger.count({
        where: { bookingId: s.bookingId, kind: "COLLECTED" },
      }),
    ).toBe(0);
  });

  it("fails closed with the empty production gateway registry", async () => {
    expect(Object.keys(gatewayModule.productionTransportGateways)).toHaveLength(0);
    const s = await scenario();
    expect(
      await productionEngine.execute(s.customerId, {
        action: "INITIATE_PAYMENT",
        bookingId: s.bookingId,
        methodCode: "test_method",
        idempotencyKey: s.key("prod-initiate"),
      }),
    ).toMatchObject({ ok: false, code: "GATEWAY_UNAVAILABLE" });
    expect(await prisma.transportPaymentRecord.count({ where: { bookingId: s.bookingId } })).toBe(
      0,
    );
  });

  it("collects COD once, settles once and reconciles matched without rewriting ledger", async () => {
    const s = await scenario();
    gatewayControls.amount = "110.00";
    expect(await collectCod(s)).toMatchObject({ ok: true });
    expect(await collectCod(s, s.key("cod2"), s.key("collection2"))).toMatchObject({ ok: false });
    expect(
      await prisma.transportCodCollectionRecord.count({ where: { bookingId: s.bookingId } }),
    ).toBe(1);
    expect(
      await prisma.transportFinanceLedger.count({
        where: { bookingId: s.bookingId, kind: "COMMISSION" },
      }),
    ).toBe(1);
    const cod = await prisma.transportCodCollectionRecord.findUniqueOrThrow({
      where: { bookingId: s.bookingId },
    });
    expect(cod.collectedAmount.toFixed(2)).toBe("110.00");
    expect(cod.commissionAmount.toFixed(2)).toBe("11.00");
    expect(cod.providerPayable.toFixed(2)).toBe("99.00");

    const prepareCmd = {
      action: "PREPARE_SETTLEMENT",
      providerId: s.providerId,
      collectionIds: [cod.id],
      idempotencyKey: s.key("prepare"),
    };
    expect(await engine.execute(s.financeUserId, prepareCmd)).toMatchObject({ ok: true });
    expect(
      await engine.execute(s.financeUserId, { ...prepareCmd, idempotencyKey: s.key("prepare2") }),
    ).toMatchObject({ ok: false });
    const settlement = await prisma.transportProviderSettlement.findFirstOrThrow({
      where: { providerId: s.providerId },
    });
    const payoutCmd = {
      action: "VERIFY_SETTLEMENT",
      settlementId: settlement.id,
      reference: s.key("payout"),
      expectedVersion: settlement.version,
      idempotencyKey: s.key("payoutverify"),
    };
    expect(await engine.execute(s.financeUserId, payoutCmd)).toMatchObject({ ok: true });
    expect(await engine.execute(s.financeUserId, payoutCmd)).toMatchObject({ ok: true });
    expect(
      await prisma.transportSettlementAllocation.count({ where: { collectionId: cod.id } }),
    ).toBe(1);
    expect(
      await prisma.transportFinanceLedger.count({
        where: { bookingId: s.bookingId, kind: "SETTLED" },
      }),
    ).toBe(1);

    const ledgerBefore = await prisma.transportFinanceLedger.count({
      where: { bookingId: s.bookingId },
    });
    expect(
      await engine.execute(s.financeUserId, {
        action: "RECONCILE",
        bookingId: s.bookingId,
        idempotencyKey: s.key("reconcile"),
      }),
    ).toMatchObject({ ok: true, reconciliation: { status: "MATCHED", problems: [] } });
    expect(await prisma.transportFinanceLedger.count({ where: { bookingId: s.bookingId } })).toBe(
      ledgerBefore,
    );
  });

  it("prevents online payment and COD settling the same booking", async () => {
    const s = await scenario();
    await payConfirmed(s);
    expect(await collectCod(s)).toMatchObject({ ok: false, code: "CONFLICT" });
    expect(
      await prisma.transportCodCollectionRecord.count({ where: { bookingId: s.bookingId } }),
    ).toBe(0);
  });

  it("refunds at most the eligible full amount with append-only reversals", async () => {
    const s = await scenario();
    const payment = await payConfirmed(s);
    expect(
      await engine.execute(s.financeUserId, {
        action: "VERIFY_REFUND",
        paymentId: payment.id,
        reference: s.key("refund"),
        reason: "Approved full refund",
        idempotencyKey: s.key("refundverify"),
      }),
    ).toMatchObject({ ok: true });
    expect(
      await engine.execute(s.financeUserId, {
        action: "VERIFY_REFUND",
        paymentId: payment.id,
        reference: s.key("refund2"),
        reason: "Second refund attempt",
        idempotencyKey: s.key("refundverify2"),
      }),
    ).toMatchObject({ ok: false });
    const refunds = await prisma.transportRefundRecord.findMany({
      where: { paymentId: payment.id },
    });
    expect(refunds).toHaveLength(1);
    expect(refunds[0].amount.toFixed(2)).toBe("110.00");
    expect(
      await prisma.transportFinanceLedger.count({
        where: { bookingId: s.bookingId, kind: "COMMISSION_REVERSAL" },
      }),
    ).toBe(1);
    expect(
      await prisma.transportFinanceLedger.count({
        where: { bookingId: s.bookingId, kind: "PAYABLE_REVERSAL" },
      }),
    ).toBe(1);
  });

  it("isolates cross-customer and cross-provider access", async () => {
    const s = await scenario();
    await payConfirmed(s);
    expect(await engine.booking(s.otherCustomerId, s.bookingId)).toMatchObject({
      ok: false,
      code: "NOT_ALLOWED",
    });
    expect(
      await engine.execute(s.otherCustomerId, {
        action: "INITIATE_PAYMENT",
        bookingId: s.bookingId,
        methodCode: "test_method",
        idempotencyKey: s.key("otherinitiate"),
      }),
    ).toMatchObject({ ok: false, code: "NOT_ALLOWED" });
    const otherProvider = await prisma.providerProfile.findFirstOrThrow({
      where: { userId: s.otherProviderUserId },
    });
    expect(await engine.booking(s.otherProviderUserId, s.bookingId)).toMatchObject({
      ok: false,
      code: "NOT_ALLOWED",
    });
    const workspace = await engine.workspace(s.otherProviderUserId);
    expect(workspace.ok).toBe(true);
    if (workspace.ok)
      expect(workspace.bookings.some((b: { id: string }) => b.id === s.bookingId)).toBe(false);
    expect(otherProvider.status).toBe("APPROVED");
  });

  it("blocks COD after driver association revocation", async () => {
    const s = await scenario();
    await prisma.transportDriverAssociation.updateMany({
      where: { userId: s.driverUserId },
      data: { status: "REVOKED", revokedAt: new Date(now), version: 2 },
    });
    expect(await collectCod(s)).toMatchObject({ ok: false, code: "NOT_ALLOWED" });
    expect(
      await prisma.transportCodCollectionRecord.count({ where: { bookingId: s.bookingId } }),
    ).toBe(0);
  });

  it("allows exactly one concurrent payment initiation under Serializable isolation", async () => {
    const s = await scenario();
    gatewayControls.amount = "110.00";
    const results = await Promise.all([initiate(s, s.key("conc1")), initiate(s, s.key("conc2"))]);
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(await prisma.transportPaymentRecord.count({ where: { bookingId: s.bookingId } })).toBe(
      1,
    );
  });

  it("allows exactly one concurrent COD collection", async () => {
    const s = await scenario();
    gatewayControls.amount = "110.00";
    const results = await Promise.all([
      collectCod(s, s.key("codconc1"), s.key("collectionconc1")),
      collectCod(s, s.key("codconc2"), s.key("collectionconc2")),
    ]);
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(
      await prisma.transportCodCollectionRecord.count({ where: { bookingId: s.bookingId } }),
    ).toBe(1);
    expect(
      await prisma.transportFinanceLedger.count({
        where: { bookingId: s.bookingId, kind: "COMMISSION" },
      }),
    ).toBe(1);
  });

  it("rolls back a Serializable transaction on failure", async () => {
    const s = await scenario();
    expect(
      await failureOf(async () => {
        await prisma.$transaction(
          async (tx) => {
            await tx.transportFinanceLedger.create({
              data: {
                id: s.key("rollbackledger"),
                bookingId: s.bookingId,
                providerId: s.providerId,
                sourceKey: s.key("rollbacksource"),
                kind: "COLLECTED",
                amount: "110.00",
                currency: "BDT",
                reference: s.key("rollbackref"),
                policyRevision: "finance_r1",
              },
            });
            throw new Error("forced rollback");
          },
          { isolationLevel: "Serializable" },
        );
      }),
    ).toBeInstanceOf(Error);
    expect(await prisma.transportFinanceLedger.count({ where: { bookingId: s.bookingId } })).toBe(
      0,
    );
  });

  it("consumes pickup evidence once and enforces the OTP consumption pair check", async () => {
    const s = await scenario(false);
    const evidenceId = s.key("pickup");
    await prisma.transportEvidence.create({
      data: {
        id: evidenceId,
        bookingId: s.bookingId,
        tripId: s.tripId,
        providerId: s.providerId,
        driverRecordId: s.driverRecordId,
        customerId: s.customerId,
        submitterId: s.driverUserId,
        kind: "PICKUP",
        status: "VERIFIED",
        ownershipReference: s.key("pickupown"),
        version: 1,
        verifiedAt: new Date(now),
      },
    });
    const consume = () =>
      prisma.transportEvidence.updateMany({
        where: { id: evidenceId, status: "VERIFIED", version: 1 },
        data: {
          status: "CONSUMED",
          consumedAt: new Date(now),
          consumedPurpose: "pickup",
          version: 2,
        },
      });
    const [first, second] = await Promise.all([consume(), consume()]);
    expect(first.count + second.count).toBe(1);
    expect(
      await failureOf(async () => {
        await prisma.transportOtpVerification.create({
          data: {
            id: s.key("otp"),
            evidenceId,
            bookingId: s.bookingId,
            tripId: s.tripId,
            receiverId: s.customerId,
            expiresAt: new Date("2026-12-14T09:00:00.000Z"),
            consumedAt: new Date(now),
          },
        });
      }),
    ).toBeInstanceOf(Error);
  });

  it("persists one warehouse handover per trip and service areas", async () => {
    const s = await scenario(false);
    await prisma.transportWarehouseHandover.create({
      data: {
        id: s.key("handover"),
        reference: s.key("handoverref"),
        bookingId: s.bookingId,
        tripId: s.tripId,
        providerId: s.providerId,
        customerId: s.customerId,
        version: 1,
        status: "started",
        state: json({}),
        updatedAt: new Date(now),
      },
    });
    expect(
      await failureOf(async () => {
        await prisma.transportWarehouseHandover.create({
          data: {
            id: s.key("handover2"),
            reference: s.key("handoverref2"),
            bookingId: s.bookingId,
            tripId: s.tripId,
            providerId: s.providerId,
            customerId: s.customerId,
            version: 1,
            status: "started",
            state: json({}),
            updatedAt: new Date(now),
          },
        });
      }),
    ).toMatchObject({ code: "P2002" });
    await prisma.transportServiceArea.create({
      data: {
        id: s.key("servicearea"),
        providerId: s.providerId,
        district: "Dhaka",
        upazila: null,
        active: true,
        version: 1,
      },
    });
    const found = await prisma.transportServiceArea.findFirst({
      where: { providerId: s.providerId, district: "Dhaka", active: true },
    });
    expect(found).not.toBeNull();
  });

  afterAll(async () => {
    await prisma.transportFinanceLedger
      .deleteMany({ where: { bookingId: { in: unitIds.map((u) => u) } } })
      .catch(() => {});
    const bookings = await prisma.transportBookingRecord.findMany({
      where: { customerId: { in: unitIds } },
      select: { id: true },
    });
    const bookingIds = bookings.map((b) => b.id);
    const providerIds = (
      await prisma.providerProfile.findMany({
        where: { userId: { in: unitIds } },
        select: { id: true },
      })
    ).map((p) => p.id);
    await prisma.transportNotificationIntent.deleteMany({
      where: { recipientUserId: { in: unitIds } },
    });
    await prisma.notification.deleteMany({ where: { userId: { in: unitIds } } });
    await prisma.transportSettlementAllocation.deleteMany({
      where: { settlement: { providerId: { in: providerIds } } },
    });
    await prisma.transportProviderSettlement.deleteMany({
      where: { providerId: { in: providerIds } },
    });
    await prisma.transportRefundRecord.deleteMany({
      where: { payment: { bookingId: { in: bookingIds } } },
    });
    await prisma.transportFinancialVerification.deleteMany({});
    await prisma.transportFinanceAudit.deleteMany({});
    await prisma.transportFinancialReceipt.deleteMany({});
    await prisma.transportPaymentTransaction.deleteMany({
      where: { payment: { bookingId: { in: bookingIds } } },
    });
    await prisma.transportPaymentRecord.deleteMany({ where: { bookingId: { in: bookingIds } } });
    await prisma.transportCodCollectionRecord.deleteMany({
      where: { bookingId: { in: bookingIds } },
    });
    await prisma.transportFinanceDiscrepancy.deleteMany({
      where: { bookingId: { in: bookingIds } },
    });
    await prisma.transportFinanceReconciliation.deleteMany({
      where: { bookingId: { in: bookingIds } },
    });
    await prisma.transportFinanceLedger.deleteMany({ where: { bookingId: { in: bookingIds } } });
    await prisma.transportOtpVerification.deleteMany({ where: { bookingId: { in: bookingIds } } });
    await prisma.transportEvidenceReceipt.deleteMany({
      where: { evidence: { bookingId: { in: bookingIds } } },
    });
    await prisma.transportEvidenceAudit.deleteMany({
      where: { evidence: { bookingId: { in: bookingIds } } },
    });
    await prisma.transportEvidence.deleteMany({ where: { bookingId: { in: bookingIds } } });
    await prisma.transportWarehouseOutbox.deleteMany({
      where: { handover: { bookingId: { in: bookingIds } } },
    });
    await prisma.transportWarehouseReceiving.deleteMany({
      where: { handover: { bookingId: { in: bookingIds } } },
    });
    await prisma.transportWarehouseReceipt.deleteMany({
      where: { handover: { bookingId: { in: bookingIds } } },
    });
    await prisma.transportWarehouseEvent.deleteMany({
      where: { handover: { bookingId: { in: bookingIds } } },
    });
    await prisma.transportWarehouseHandover.deleteMany({
      where: { bookingId: { in: bookingIds } },
    });
    await prisma.transportTrackingReceipt.deleteMany({
      where: { trip: { bookingId: { in: bookingIds } } },
    });
    await prisma.transportTrackingEvent.deleteMany({ where: { bookingId: { in: bookingIds } } });
    await prisma.transportQuoteAudit.deleteMany({
      where: { quote: { bookingId: { in: bookingIds } } },
    });
    await prisma.transportQuoteReceipt.deleteMany({});
    await prisma.transportQuoteRecord.deleteMany({ where: { bookingId: { in: bookingIds } } });
    await prisma.transportTrip.deleteMany({ where: { bookingId: { in: bookingIds } } });
    await prisma.transportReservation.deleteMany({ where: { bookingId: { in: bookingIds } } });
    await prisma.transportBookingAudit.deleteMany({ where: { bookingId: { in: bookingIds } } });
    await prisma.transportBookingRecord.deleteMany({ where: { id: { in: bookingIds } } });
    await prisma.transportDriverAssociationReceipt.deleteMany({});
    await prisma.transportDriverAssociationAudit.deleteMany({});
    await prisma.transportDriverAssociation.deleteMany({
      where: { providerId: { in: providerIds } },
    });
    await prisma.transportServiceAreaAudit.deleteMany({});
    await prisma.transportServiceArea.deleteMany({ where: { providerId: { in: providerIds } } });
    await prisma.transportVehicleServiceAreaAudit.deleteMany({});
    await prisma.transportVehicleServiceArea.deleteMany({
      where: { providerId: { in: providerIds } },
    });
    await prisma.transportFleetReceipt.deleteMany({});
    await prisma.transportFleetAudit.deleteMany({});
    await prisma.transportFleetRecord.deleteMany({ where: { providerId: { in: providerIds } } });
    await prisma.providerProfile.deleteMany({ where: { id: { in: providerIds } } });
    await prisma.staffGrant.deleteMany({ where: { userId: { in: unitIds } } });
    await prisma.user.deleteMany({ where: { id: { in: unitIds } } });
    await prisma.$disconnect();
  });
});
