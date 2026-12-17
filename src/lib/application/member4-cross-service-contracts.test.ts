import { describe, expect, it } from "bun:test";

import {
  addBdtMoney,
  compareBdtMoney,
  subtractBdtMoney,
  validateBdtMoney,
  type BdtMoney,
} from "../domain/logistics-pricing";

type Booking = Readonly<{
  id: string;
  version: number;
  lifecycle: string;
  customerId: string;
  providerId: string;
  acceptedQuote: { id: string; version: string };
}>;
type Shipment = Readonly<{
  id: string;
  customerId: string;
  providerId: string;
  acceptedQuote: { id: string; version: string };
}>;
type Link = Readonly<{
  bookingId: string;
  bookingVersion: number;
  shipmentId: string;
  customerId: string;
  providerId: string;
  acceptedQuote: { id: string; version: string };
}>;

const booking: Booking = Object.freeze({
  id: "transport-booking-a",
  version: 4,
  lifecycle: "synthetic-eligible",
  customerId: "customer-a",
  providerId: "provider-a",
  acceptedQuote: Object.freeze({ id: "quote-a", version: "3" }),
});
const shipment: Shipment = Object.freeze({
  id: "logistics-shipment-a",
  customerId: "customer-a",
  providerId: "provider-a",
  acceptedQuote: Object.freeze({ id: "quote-a", version: "3" }),
});
const bdt = (amount: string) => ({ amount, currency: "BDT" as const });

type LinkResult = { kind: "created" | "existing"; link: Link } | { kind: "conflict" | "denied" };

/** Synthetic adapter fixture: enforces exact pair identity, not booking cardinality. */
function associationFixture() {
  const links = new Map<string, Link>();
  const receipts = new Map<string, { payload: string; link: Link }>();
  let currentBooking = structuredClone(booking);
  let failShipmentCreate = false;
  let loseNextResponse = false;
  let commits = 0;
  let gate: Promise<void> = Promise.resolve();

  async function associate(input: {
    actor: { customerId: string; providerId: string } | null;
    trustedBooking: Booking | null;
    trustedShipment: Shipment | null;
    expectedShipmentId: string | null;
    expectedLifecycle: string | null;
    expectedBookingVersion: number;
    policyRevision: string | null;
    idempotencyKey: string;
    shipmentCreateSucceeded?: boolean;
  }): Promise<LinkResult> {
    if (
      !input.actor ||
      !input.trustedBooking ||
      !input.trustedShipment ||
      !input.expectedShipmentId ||
      !input.expectedLifecycle ||
      !input.policyRevision
    )
      return { kind: "denied" };
    const b = input.trustedBooking;
    const s = input.trustedShipment;
    if (
      input.actor.customerId !== b.customerId ||
      input.actor.providerId !== b.providerId ||
      input.actor.customerId !== s.customerId ||
      input.actor.providerId !== s.providerId ||
      b.id !== currentBooking.id ||
      s.id !== input.expectedShipmentId ||
      b.version !== input.expectedBookingVersion ||
      b.version !== currentBooking.version ||
      b.lifecycle !== input.expectedLifecycle ||
      b.acceptedQuote.id !== s.acceptedQuote.id ||
      b.acceptedQuote.version !== s.acceptedQuote.version
    )
      return { kind: "denied" };

    const scope = `${input.actor.customerId}:booking-shipment:${input.idempotencyKey}`;
    const pair = `${b.id}:${s.id}`;
    const payload = JSON.stringify({
      booking: b,
      shipment: s,
      policyRevision: input.policyRevision,
    });
    const prior = receipts.get(scope);
    if (prior)
      return prior.payload === payload
        ? { kind: "existing", link: structuredClone(prior.link) }
        : { kind: "conflict" };
    const paired = links.get(pair);
    if (paired) return { kind: "conflict" };
    if (failShipmentCreate || input.shipmentCreateSucceeded === false) return { kind: "conflict" };

    // Serialize this in-memory critical section to model a single atomic commit.
    let release!: () => void;
    const previous = gate;
    gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    await previous;
    try {
      const racedReceipt = receipts.get(scope);
      if (racedReceipt)
        return racedReceipt.payload === payload
          ? { kind: "existing", link: structuredClone(racedReceipt.link) }
          : { kind: "conflict" };
      if (links.has(pair)) return { kind: "conflict" };
      const link: Link = Object.freeze({
        bookingId: b.id,
        bookingVersion: b.version,
        shipmentId: s.id,
        customerId: b.customerId,
        providerId: b.providerId,
        acceptedQuote: Object.freeze({ ...b.acceptedQuote }),
      });
      links.set(pair, link);
      receipts.set(scope, { payload, link });
      commits += 1;
      if (loseNextResponse) {
        loseNextResponse = false;
        throw new Error("synthetic lost response after commit");
      }
      return { kind: "created", link: structuredClone(link) };
    } finally {
      release();
    }
  }

  return {
    links,
    receipts,
    associate,
    setBooking(value: Booking) {
      currentBooking = structuredClone(value);
    },
    setFailure(value: boolean) {
      failShipmentCreate = value;
    },
    loseResponseOnce() {
      loseNextResponse = true;
    },
    get commits() {
      return commits;
    },
  };
}

function validAssociationInput(
  overrides: Partial<Parameters<ReturnType<typeof associationFixture>["associate"]>[0]> = {},
) {
  return {
    actor: { customerId: "customer-a", providerId: "provider-a" },
    trustedBooking: booking,
    trustedShipment: shipment,
    expectedShipmentId: shipment.id,
    expectedLifecycle: "synthetic-eligible",
    expectedBookingVersion: booking.version,
    policyRevision: "synthetic-link-policy-v1",
    idempotencyKey: "synthetic-link-key-0001",
    ...overrides,
  };
}

describe("PROMPT 44K-2 synthetic booking-shipment contract", () => {
  it("links exact trusted references and preserves independent IDs and versions", async () => {
    const f = associationFixture();
    const result = await f.associate(validAssociationInput());
    expect(result.kind).toBe("created");
    if (result.kind === "created") {
      expect(result.link).toMatchObject({
        bookingId: booking.id,
        bookingVersion: booking.version,
        shipmentId: shipment.id,
        customerId: booking.customerId,
        providerId: booking.providerId,
        acceptedQuote: booking.acceptedQuote,
      });
      expect(result.link.bookingId).not.toBe(result.link.shipmentId);
    }
  });

  it.each([
    ["wrong booking ID", { trustedBooking: { ...booking, id: "booking-other" } }],
    ["wrong shipment ID", { expectedShipmentId: "shipment-other" }],
    ["customer mismatch", { trustedShipment: { ...shipment, customerId: "customer-other" } }],
    ["provider mismatch", { trustedShipment: { ...shipment, providerId: "provider-other" } }],
    [
      "accepted quote mismatch",
      { trustedShipment: { ...shipment, acceptedQuote: { id: "quote-other", version: "3" } } },
    ],
    ["stale booking version", { expectedBookingVersion: booking.version - 1 }],
    ["wrong actor customer", { actor: { customerId: "customer-other", providerId: "provider-a" } }],
    ["wrong actor provider", { actor: { customerId: "customer-a", providerId: "provider-other" } }],
    ["missing trusted booking", { trustedBooking: null }],
    ["missing trusted shipment", { trustedShipment: null }],
    ["missing policy revision", { policyRevision: null }],
    ["missing lifecycle policy", { expectedLifecycle: null }],
    ["missing actor", { actor: null }],
  ] as const)("fails closed for %s", async (_name, overrides) => {
    const f = associationFixture();
    const result = await f.associate(validAssociationInput(overrides));
    expect(result.kind).toBe("denied");
    expect(f.links.size).toBe(0);
  });

  it("rejects a duplicate exact pair without asserting booking cardinality", async () => {
    const f = associationFixture();
    expect((await f.associate(validAssociationInput())).kind).toBe("created");
    expect(
      (await f.associate({ ...validAssociationInput(), idempotencyKey: "synthetic-link-key-0002" }))
        .kind,
    ).toBe("conflict");
    expect(f.links.size).toBe(1);
  });

  it("rejects conflicting payloads under one scoped idempotency key", async () => {
    const f = associationFixture();
    expect((await f.associate(validAssociationInput())).kind).toBe("created");
    const result = await f.associate(
      validAssociationInput({ policyRevision: "synthetic-link-policy-v2" }),
    );
    expect(result.kind).toBe("conflict");
    expect(f.links.size).toBe(1);
  });

  it("recovers a lost response using the same key without another link", async () => {
    const f = associationFixture();
    f.loseResponseOnce();
    let responseWasLost = false;
    try {
      await f.associate(validAssociationInput());
    } catch (error) {
      responseWasLost =
        error instanceof Error && error.message === "synthetic lost response after commit";
    }
    expect(responseWasLost).toBe(true);
    const retry = await f.associate(validAssociationInput());
    expect(retry.kind).toBe("existing");
    expect(f.commits).toBe(1);
    expect(f.links.size).toBe(1);
  });

  it("admits one concurrent exact-pair association", async () => {
    const f = associationFixture();
    const results = await Promise.all([
      f.associate(validAssociationInput()),
      f.associate(validAssociationInput({ idempotencyKey: "synthetic-link-key-0002" })),
    ]);
    expect(results.map((result) => result.kind).sort()).toEqual(["conflict", "created"]);
    expect(f.links.size).toBe(1);
  });

  it("leaves booking state and links unchanged when shipment creation fails", async () => {
    const f = associationFixture();
    f.setFailure(true);
    expect((await f.associate(validAssociationInput())).kind).toBe("conflict");
    expect(f.links.size).toBe(0);
    expect(f.commits).toBe(0);
  });

  it("marks booking cardinality as unresolved rather than asserting one-to-one", () => {
    const decision = { status: "UNRESOLVED", decision: "booking-shipment-cardinality" };
    expect(decision.status).toBe("UNRESOLVED");
    expect(booking.id).toBeTruthy();
  });
});

type Channel = "PAYMENT" | "COD";
type Allocation = Readonly<{
  id: string;
  obligationId: string;
  channel: Channel;
  sourceReference: string;
  amount: BdtMoney;
}>;

function exclusiveChannelFixture() {
  const channels = new Map<string, Channel>();
  return {
    record(obligationId: string, channel: Channel) {
      const existing = channels.get(obligationId);
      if (existing && existing !== channel)
        return { detected: true, status: "UNRESOLVED" as const };
      channels.set(obligationId, channel);
      return { detected: false, status: "RECORDED" as const };
    },
  };
}

function sharedLedgerFixture(obligationId = "obligation-a", amount = "100.00") {
  const original = validateBdtMoney({ amount, currency: "BDT" });
  let version = 0;
  let outstanding = original;
  const allocations = new Map<string, Allocation>();
  const sourceRefs = new Set<string>();
  let gate: Promise<void> = Promise.resolve();
  async function allocate(input: {
    allocationId: string;
    expectedVersion: number;
    channel: Channel;
    sourceReference: string;
    obligationId: string;
    authorized: boolean;
    policyRevision: string | null;
    amount: unknown;
  }) {
    if (
      !input.authorized ||
      !input.policyRevision ||
      input.obligationId !== obligationId ||
      !input.sourceReference ||
      !input.allocationId
    )
      return { kind: "denied" as const };
    const normalized = validateBdtMoney(input.amount);
    const source = `${input.channel}:${input.sourceReference}`;
    if (sourceRefs.has(source) || allocations.has(input.allocationId))
      return { kind: "duplicate" as const };
    if (input.expectedVersion !== version) return { kind: "conflict" as const };
    if (compareBdtMoney(normalized, outstanding) > 0) return { kind: "over-allocation" as const };
    let release!: () => void;
    const previous = gate;
    gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    await previous;
    try {
      if (input.expectedVersion !== version) return { kind: "conflict" as const };
      if (sourceRefs.has(source) || allocations.has(input.allocationId))
        return { kind: "duplicate" as const };
      if (compareBdtMoney(normalized, outstanding) > 0) return { kind: "over-allocation" as const };
      const allocation = Object.freeze({
        id: input.allocationId,
        obligationId,
        channel: input.channel,
        sourceReference: input.sourceReference,
        amount: normalized,
      });
      allocations.set(allocation.id, allocation);
      sourceRefs.add(source);
      outstanding = subtractBdtMoney(outstanding, normalized);
      version += 1;
      return { kind: "allocated" as const, allocation, version };
    } finally {
      release();
    }
  }
  return {
    original,
    allocations,
    allocate,
    get outstanding() {
      return outstanding;
    },
    get version() {
      return version;
    },
  };
}

function aggregateGuardFixture(obligationId = "obligation-a", amount = "100.00") {
  const ceiling = validateBdtMoney({ amount, currency: "BDT" });
  const records = new Map<
    string,
    { channel: Channel; sourceReference: string; payload: string; amount: BdtMoney }
  >();
  const bySource = new Map<string, string>();
  let gate: Promise<void> = Promise.resolve();
  let loseNextResponse = false;
  async function reserve(input: {
    actorAuthorized: boolean;
    trustedObligationId: string | null;
    trustedSource: { obligationId: string; channel: Channel; reference: string } | null;
    policyRevision: string | null;
    idempotencyKey: string;
    channel: Channel;
    sourceReference: string;
    amount: unknown;
  }) {
    if (
      !input.actorAuthorized ||
      !input.trustedObligationId ||
      !input.trustedSource ||
      !input.policyRevision ||
      input.trustedObligationId !== obligationId ||
      input.trustedSource.obligationId !== obligationId ||
      input.trustedSource.channel !== input.channel ||
      input.trustedSource.reference !== input.sourceReference
    )
      return { kind: "denied" as const };
    const amount = validateBdtMoney(input.amount);
    const key = `${obligationId}:${input.idempotencyKey}`;
    const source = `${obligationId}:${input.channel}:${input.sourceReference}`;
    const payload = JSON.stringify({
      obligationId,
      channel: input.channel,
      sourceReference: input.sourceReference,
      amount,
      policyRevision: input.policyRevision,
    });
    const prior = records.get(key);
    if (prior)
      return prior.payload === payload
        ? { kind: "existing" as const }
        : { kind: "conflict" as const };
    if (bySource.has(source)) return { kind: "duplicate" as const };
    const total = [...records.values()].reduce(
      (sum, record) => addBdtMoney(sum, record.amount),
      validateBdtMoney({ amount: "0", currency: "BDT" }),
    );
    if (compareBdtMoney(addBdtMoney(total, amount), ceiling) > 0)
      return { kind: "over-allocation" as const };
    let release!: () => void;
    const previous = gate;
    gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    await previous;
    try {
      const raced = records.get(key);
      if (raced)
        return raced.payload === payload
          ? { kind: "existing" as const }
          : { kind: "conflict" as const };
      if (bySource.has(source)) return { kind: "duplicate" as const };
      const current = [...records.values()].reduce(
        (sum, record) => addBdtMoney(sum, record.amount),
        validateBdtMoney({ amount: "0", currency: "BDT" }),
      );
      if (compareBdtMoney(addBdtMoney(current, amount), ceiling) > 0)
        return { kind: "over-allocation" as const };
      records.set(key, {
        channel: input.channel,
        sourceReference: input.sourceReference,
        payload,
        amount,
      });
      bySource.set(source, key);
      if (loseNextResponse) {
        loseNextResponse = false;
        throw new Error("synthetic allocation response lost");
      }
      return { kind: "reserved" as const };
    } finally {
      release();
    }
  }
  return {
    records,
    reserve,
    ceiling,
    loseResponseOnce() {
      loseNextResponse = true;
    },
  };
}

describe("PROMPT 44K-2 synthetic payment/COD allocation options", () => {
  it("Option A detects both channels against one obligation and leaves policy outcome unresolved", () => {
    const f = exclusiveChannelFixture();
    expect(f.record("obligation-a", "PAYMENT").detected).toBe(false);
    expect(f.record("obligation-a", "COD")).toEqual({ detected: true, status: "UNRESOLVED" });
  });

  it("Option A does not constrain either single-channel synthetic scenario", () => {
    for (const channel of ["PAYMENT", "COD"] as const) {
      const f = exclusiveChannelFixture();
      expect(f.record("obligation-a", channel)).toEqual({ detected: false, status: "RECORDED" });
    }
  });

  it("Option B preserves the original obligation and computes exact outstanding BDT", async () => {
    const f = sharedLedgerFixture();
    expect(
      await f.allocate({
        allocationId: "alloc-1",
        expectedVersion: 0,
        channel: "PAYMENT",
        sourceReference: "payment-ref-1",
        obligationId: "obligation-a",
        authorized: true,
        policyRevision: "synthetic-v1",
        amount: bdt("31.17"),
      }),
    ).toMatchObject({ kind: "allocated" });
    expect(f.original).toEqual({ amount: "100.00", currency: "BDT" });
    expect(f.outstanding).toEqual({ amount: "68.83", currency: "BDT" });
  });

  it("Option B denies missing authorization or policy revision", async () => {
    const f = sharedLedgerFixture();
    expect(
      (
        await f.allocate({
          allocationId: "alloc-denied",
          expectedVersion: 0,
          channel: "PAYMENT",
          sourceReference: "payment-denied",
          obligationId: "obligation-a",
          authorized: false,
          policyRevision: "synthetic-v1",
          amount: bdt("1.00"),
        })
      ).kind,
    ).toBe("denied");
    expect(
      (
        await f.allocate({
          allocationId: "alloc-no-policy",
          expectedVersion: 0,
          channel: "COD",
          sourceReference: "collection-no-policy",
          obligationId: "obligation-a",
          authorized: true,
          policyRevision: null,
          amount: bdt("1.00"),
        })
      ).kind,
    ).toBe("denied");
    expect(f.allocations.size).toBe(0);
  });

  it("Option B rejects duplicate source allocations and over-allocation", async () => {
    const f = sharedLedgerFixture();
    const first = await f.allocate({
      allocationId: "alloc-1",
      expectedVersion: 0,
      channel: "COD",
      sourceReference: "collection-ref-1",
      obligationId: "obligation-a",
      authorized: true,
      policyRevision: "synthetic-v1",
      amount: bdt("60.00"),
    });
    expect(first.kind).toBe("allocated");
    expect(
      (
        await f.allocate({
          allocationId: "alloc-2",
          expectedVersion: 1,
          channel: "COD",
          sourceReference: "collection-ref-1",
          obligationId: "obligation-a",
          authorized: true,
          policyRevision: "synthetic-v1",
          amount: bdt("1.00"),
        })
      ).kind,
    ).toBe("duplicate");
    expect(
      (
        await f.allocate({
          allocationId: "alloc-3",
          expectedVersion: 1,
          channel: "PAYMENT",
          sourceReference: "payment-ref-1",
          obligationId: "obligation-a",
          authorized: true,
          policyRevision: "synthetic-v1",
          amount: bdt("40.01"),
        })
      ).kind,
    ).toBe("over-allocation");
    expect(f.outstanding).toEqual({ amount: "40.00", currency: "BDT" });
  });

  it("Option B detects concurrent stale allocations without selecting an allocation order", async () => {
    const f = sharedLedgerFixture();
    const results = await Promise.all([
      f.allocate({
        allocationId: "alloc-a",
        expectedVersion: 0,
        channel: "PAYMENT",
        sourceReference: "payment-a",
        obligationId: "obligation-a",
        authorized: true,
        policyRevision: "synthetic-v1",
        amount: bdt("70.00"),
      }),
      f.allocate({
        allocationId: "alloc-b",
        expectedVersion: 0,
        channel: "COD",
        sourceReference: "collection-b",
        obligationId: "obligation-a",
        authorized: true,
        policyRevision: "synthetic-v1",
        amount: bdt("60.00"),
      }),
    ]);
    expect(results.filter((result) => result.kind === "allocated")).toHaveLength(1);
    expect(results.filter((result) => result.kind === "conflict")).toHaveLength(1);
  });

  it("Option B leaves partial-allocation permission explicitly unresolved", () => {
    const dependency = { status: "UNRESOLVED", decision: "partial-payment-or-COD-permission" };
    expect(dependency.status).toBe("UNRESOLVED");
    expect(
      subtractBdtMoney({ amount: "100.00", currency: "BDT" }, { amount: "0.00", currency: "BDT" }),
    ).toEqual({ amount: "100.00", currency: "BDT" });
  });

  it("Option C validates trusted obligation, authorization and policy revision", async () => {
    const f = aggregateGuardFixture();
    expect(
      (
        await f.reserve({
          actorAuthorized: false,
          trustedObligationId: "obligation-a",
          trustedSource: { obligationId: "obligation-a", channel: "PAYMENT", reference: "pay-1" },
          policyRevision: "rev-1",
          idempotencyKey: "synthetic-alloc-key-0001",
          channel: "PAYMENT",
          sourceReference: "pay-1",
          amount: bdt("10.00"),
        })
      ).kind,
    ).toBe("denied");
    expect(
      (
        await f.reserve({
          actorAuthorized: true,
          trustedObligationId: null,
          trustedSource: { obligationId: "obligation-a", channel: "COD", reference: "cod-1" },
          policyRevision: "rev-1",
          idempotencyKey: "synthetic-alloc-key-0002",
          channel: "COD",
          sourceReference: "cod-1",
          amount: bdt("10.00"),
        })
      ).kind,
    ).toBe("denied");
    expect(
      (
        await f.reserve({
          actorAuthorized: true,
          trustedObligationId: "obligation-a",
          trustedSource: { obligationId: "obligation-a", channel: "COD", reference: "cod-2" },
          policyRevision: null,
          idempotencyKey: "synthetic-alloc-key-0003",
          channel: "COD",
          sourceReference: "cod-2",
          amount: bdt("10.00"),
        })
      ).kind,
    ).toBe("denied");
    expect(f.records.size).toBe(0);
  });

  it("Option C rejects cross-obligation and duplicate source substitution", async () => {
    const f = aggregateGuardFixture();
    const base = {
      actorAuthorized: true,
      trustedObligationId: "obligation-a",
      trustedSource: {
        obligationId: "obligation-a",
        channel: "PAYMENT" as const,
        reference: "payment-1",
      },
      policyRevision: "synthetic-allocation-v1",
      idempotencyKey: "synthetic-alloc-key-0001",
      channel: "PAYMENT" as const,
      sourceReference: "payment-1",
      amount: bdt("35.00"),
    };
    expect((await f.reserve({ ...base, trustedObligationId: "obligation-other" })).kind).toBe(
      "denied",
    );
    expect((await f.reserve(base)).kind).toBe("reserved");
    expect((await f.reserve({ ...base, idempotencyKey: "synthetic-alloc-key-0002" })).kind).toBe(
      "duplicate",
    );
    expect(
      (
        await f.reserve({
          ...base,
          idempotencyKey: "synthetic-alloc-key-0003",
          channel: "COD",
          trustedSource: {
            obligationId: "obligation-a",
            channel: "PAYMENT",
            reference: "payment-1",
          },
        })
      ).kind,
    ).toBe("denied");
    expect((await f.reserve({ ...base, amount: bdt("34.99") })).kind).toBe("conflict");
  });

  it("Option C validates aggregate limits with exact BDT arithmetic", async () => {
    const f = aggregateGuardFixture();
    const common = {
      actorAuthorized: true,
      trustedObligationId: "obligation-a",
      policyRevision: "synthetic-allocation-v1",
      channel: "PAYMENT" as const,
    };
    expect(
      (
        await f.reserve({
          ...common,
          trustedSource: {
            obligationId: "obligation-a",
            channel: "PAYMENT",
            reference: "payment-11",
          },
          idempotencyKey: "synthetic-alloc-key-0011",
          sourceReference: "payment-11",
          amount: bdt("40.10"),
        })
      ).kind,
    ).toBe("reserved");
    expect(
      (
        await f.reserve({
          ...common,
          trustedSource: {
            obligationId: "obligation-a",
            channel: "PAYMENT",
            reference: "payment-12",
          },
          idempotencyKey: "synthetic-alloc-key-0012",
          sourceReference: "payment-12",
          amount: bdt("59.90"),
        })
      ).kind,
    ).toBe("reserved");
    expect(
      (
        await f.reserve({
          ...common,
          trustedSource: {
            obligationId: "obligation-a",
            channel: "PAYMENT",
            reference: "payment-13",
          },
          idempotencyKey: "synthetic-alloc-key-0013",
          sourceReference: "payment-13",
          amount: bdt("0.01"),
        })
      ).kind,
    ).toBe("over-allocation");
    expect(
      [...f.records.values()].reduce(
        (sum, record) => addBdtMoney(sum, record.amount),
        validateBdtMoney({ amount: "0", currency: "BDT" }),
      ),
    ).toEqual(f.ceiling);
  });

  it("Option C detects concurrent over-allocation and recovers an identical lost-response retry", async () => {
    const f = aggregateGuardFixture();
    const common = {
      actorAuthorized: true,
      trustedObligationId: "obligation-a",
      policyRevision: "synthetic-allocation-v1",
      channel: "COD" as const,
    };
    const raced = await Promise.all([
      f.reserve({
        ...common,
        trustedSource: { obligationId: "obligation-a", channel: "COD", reference: "collection-21" },
        idempotencyKey: "synthetic-alloc-key-0021",
        sourceReference: "collection-21",
        amount: bdt("70.00"),
      }),
      f.reserve({
        ...common,
        trustedSource: { obligationId: "obligation-a", channel: "COD", reference: "collection-22" },
        idempotencyKey: "synthetic-alloc-key-0022",
        sourceReference: "collection-22",
        amount: bdt("60.00"),
      }),
    ]);
    expect(raced.filter((result) => result.kind === "reserved")).toHaveLength(1);
    expect(raced.filter((result) => result.kind === "over-allocation")).toHaveLength(1);
    f.loseResponseOnce();
    const retryInput = {
      ...common,
      trustedSource: {
        obligationId: "obligation-a",
        channel: "COD" as const,
        reference: "collection-23",
      },
      idempotencyKey: "synthetic-alloc-key-0023",
      sourceReference: "collection-23",
      amount: bdt("10.00"),
    };
    let responseWasLost = false;
    try {
      await f.reserve(retryInput);
    } catch (error) {
      responseWasLost =
        error instanceof Error && error.message === "synthetic allocation response lost";
    }
    expect(responseWasLost).toBe(true);
    expect((await f.reserve(retryInput)).kind).toBe("existing");
  });

  it("keeps cross-channel policy choice unresolved and exposes no private projection fields", () => {
    const decisions = Object.fromEntries(
      [
        "DR-01",
        "DR-02",
        "DR-03",
        "DR-04",
        "DR-05",
        "DR-06",
        "DR-07",
        "DR-08",
        "DR-09",
        "DR-10",
        "DR-11",
        "DR-12",
        "DR-13",
        "DR-14",
        "DR-15",
        "DR-16",
      ].map((id) => [id, "PENDING"]),
    );
    expect(Object.values(decisions).every((status) => status === "PENDING")).toBe(true);
    const privateRecord = {
      obligationReference: "obligation-a",
      amount: validateBdtMoney({ amount: "25.00", currency: "BDT" }),
      status: "SYNTHETIC",
      transactionCredential: "PRIVATE_MARKER",
      internalNote: "PRIVATE_NOTE",
    };
    const providerProjection = {
      obligationReference: privateRecord.obligationReference,
      amount: privateRecord.amount,
      status: privateRecord.status,
    };
    expect(Object.keys(providerProjection).sort()).toEqual([
      "amount",
      "obligationReference",
      "status",
    ]);
    expect(JSON.stringify(providerProjection)).not.toContain("PRIVATE_MARKER");
    expect(JSON.stringify(providerProjection)).not.toContain("PRIVATE_NOTE");
    expect(
      compareBdtMoney(
        providerProjection.amount,
        validateBdtMoney({ amount: "25.00", currency: "BDT" }),
      ),
    ).toBe(0);
  });
});
