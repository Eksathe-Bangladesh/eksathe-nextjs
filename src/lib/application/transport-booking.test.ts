import { describe, expect, it } from "bun:test";

import { validateJourney, type TransportLifecycle } from "../domain/transport-booking";
import {
  assertNoReservationConflict,
  type TransportReservation,
} from "../domain/transport-reservation";
import {
  createTransportBookingService,
  type TransportAudit,
  type TransportCommand,
  type TransportCommit,
  type TransportDependencies,
  type TransportPolicy,
  type TransportReceipt,
  type TransportState,
} from "./transport-booking";

const now = "2026-01-01T00:00:00.000Z";
const window = { start: "2026-01-02T10:00:00.000Z", end: "2026-01-02T11:00:00.000Z" };
const later = "2026-01-03T00:00:00.000Z";
function lifecycle(actions: string[]): TransportLifecycle {
  return {
    approval: "approved",
    version: "synthetic-v1",
    initialStatus: "synthetic-open",
    statuses: ["synthetic-open", "synthetic-done"],
    rules: actions.map((action) => ({
      action,
      from: "synthetic-open",
      to: action === "complete" || action === "cancel" ? "synthetic-done" : "synthetic-open",
      requiresQuote: action === "confirm",
      requiresReservation: action === "create-trip",
      releasesReservation: action === "complete" || action === "cancel",
      requiresReason: action === "exception",
      evidence: "none",
      notificationTemplates: ["synthetic-template"],
    })),
  };
}
function policy(): TransportPolicy {
  return {
    journey: {
      approval: "approved",
      version: "synthetic-v1",
      categories: ["car"],
      maxWeightKg: "1000",
      maxVolumeM3: "100",
      maxPassengers: 10,
    },
    booking: lifecycle([
      "update",
      "submit",
      "review",
      "accept-quote",
      "confirm",
      "reject",
      "cancel",
      "expire",
      "reserve",
      "release",
      "expire-reservation",
      "create-trip",
    ]),
    trip: lifecycle([
      "confirm",
      "prepare",
      "initiate-pickup",
      "confirm-pickup",
      "depart",
      "in-transit",
      "arrive",
      "confirm-delivery",
      "complete",
      "cancel",
      "exception",
    ]),
    fleet: {
      vehicle: {
        approval: "approved",
        version: "synthetic-v1",
        registrationPattern: /^TEST-\d+$/,
        registrationCase: "upper",
        registrationUniqueness: "global",
        categories: ["car", "truck"],
        maxPassengers: 10,
        maxCargoKg: "1000",
        requireCapacity: true,
      },
      driver: {
        approval: "approved",
        version: "synthetic-v1",
        licensePattern: /^TEST-\d+$/,
        licenseCase: "upper",
        approvedIssuers: ["synthetic"],
        vehicleCategories: ["car", "truck"],
      },
      scheduling: { approval: "approved", version: "synthetic-v1", requireSameProvider: true },
      maxHistoryRecords: 100,
    },
    maxHistory: 100,
    creationNotificationTemplates: ["synthetic-create"],
    notificationsApproved: true,
    evidence: null,
  };
}
function journey() {
  return {
    pickup: "Private pickup",
    destination: "Private destination",
    window,
    cargoDescription: "Synthetic parcel",
    weightKg: "20.000",
    volumeM3: "1.000",
    passengers: 2,
    vehicleClass: "car",
  };
}
function command(): TransportCommand {
  return {
    bookingId: null,
    expectedVersion: 0,
    idempotencyKey: "synthetic-create-0001",
    domain: "booking",
    action: "create",
    listingId: "listing-1",
    requestId: "request-1",
    journey: journey(),
    quote: null,
    reservation: null,
    reason: null,
  };
}
function harness() {
  let clock = now,
    serial = 0,
    deny = false,
    identity = "customer-1",
    failCommit = false,
    loseResponse = false;
  let audience: "customer" | "provider" | "driver" | "operations" = "customer";
  const records = new Map<string, TransportState>(),
    audits = new Map<string, TransportAudit[]>(),
    receipts = new Map<string, TransportReceipt>();
  const commits: TransportCommit[] = [],
    extraReservations: TransportReservation[] = [];
  const facts = {
    vehicleId: "vehicle-1",
    driverId: "driver-1",
    vehicleProviderId: "provider-1",
    driverProviderId: "provider-1",
    vehicleVersion: 1,
    driverVersion: 1,
    revision: "fleet-v1",
    volumeApproved: true,
    vehicle: {
      registrationNumber: "TEST-1",
      vehicleClass: "car",
      passengerCapacity: 4,
      cargoCapacityKg: "50",
      available: true,
      maintenanceRestricted: false,
      operationallyRestricted: false,
      availabilityWindows: [{ start: now, end: later }],
      blockedWindows: [] as (typeof window)[],
      maintenanceWindows: [] as (typeof window)[],
      internalNotes: "SECRET",
    },
    driver: {
      license: { number: "TEST-1", issuer: "synthetic", validFrom: now, expiresAt: later },
      eligibleVehicleClasses: ["car"],
      available: true,
      operationallyRestricted: false,
      availabilityWindows: [{ start: now, end: later }],
      blockedWindows: [] as (typeof window)[],
      internalNotes: "SECRET",
    },
  };
  const pricing = {
    bookingId: "",
    quote: { id: "quote-1", version: "v1" },
    revision: "pricing-v1",
    expiresAt: later,
    calculation: {
      sourceQuoteId: "quote-1",
      amount: "10.10",
      currency: "BDT" as const,
      calculationBasis: "Synthetic base excluding fee",
      calculationVersion: "v1",
      classification: "FIXED" as const,
      quoteStatus: "ACCEPTED" as const,
      capturedAt: now,
    },
    transportFee: { amount: "0.20", currency: "BDT" },
    charges: [{ code: "approved-synthetic", amount: { amount: "0.10", currency: "BDT" } }],
  };
  const deps: TransportDependencies = {
    policy: policy(),
    identity: {
      async getActor() {
        return { kind: "USER", authenticatedUserId: identity };
      },
    },
    clock: { now: () => clock },
    identifiers: {
      async generate(kind) {
        return kind === "reference"
          ? `synthetic-reference-${String(++serial).padStart(8, "0")}`
          : `${kind}-${++serial}`;
      },
    },
    authorization: {
      async authorize({ operation, state, command: c }) {
        return deny
          ? null
          : {
              operation,
              customerId: state?.customerId ?? "customer-1",
              providerId: "provider-1",
              listingId: state?.listingId ?? c?.listingId ?? "listing-1",
              requestId: state?.requestId ?? c?.requestId ?? null,
              revision: "auth-v1",
              audience,
              driverId: "driver-1",
              driverUserId: "driver-user",
              includePrivateNotes: audience === "operations",
            };
      },
    },
    fleet: {
      async resolve() {
        return structuredClone(facts);
      },
    },
    pricing: {
      async resolve({ state }) {
        return structuredClone({ ...pricing, bookingId: state.id });
      },
    },
    evidence: {
      async resolve() {
        return null;
      },
    },
    repository: {
      async resolve(id) {
        return structuredClone(records.get(id) ?? null);
      },
      async history(id) {
        return structuredClone(audits.get(id) ?? []);
      },
      async reservations() {
        return structuredClone([
          ...extraReservations,
          ...Array.from(records.values()).flatMap((r) => (r.reservation ? [r.reservation] : [])),
        ]);
      },
      async findReceipt(scope) {
        return structuredClone(receipts.get(JSON.stringify(scope)) ?? null);
      },
      async commit(c) {
        const key = JSON.stringify(c.receipt.scope),
          oldReceipt = receipts.get(key);
        if (oldReceipt) return { kind: "existing", receipt: structuredClone(oldReceipt) };
        if (failCommit) throw new Error("PRIVATE persistence error");
        if (deny) return { kind: "denied" };
        const current = records.get(c.next.id);
        if ((current?.version ?? 0) !== (c.previous?.version ?? 0)) return { kind: "conflict" };
        if (
          !c.previous &&
          Array.from(records.values()).some(
            (r) =>
              (r.requestId && r.requestId === c.next.requestId) || r.reference === c.next.reference,
          )
        )
          return { kind: "conflict" };
        if (c.next.reservation && c.next.reservation.id !== c.previous?.reservation?.id) {
          try {
            assertNoReservationConflict(
              c.next.reservation,
              [
                ...extraReservations,
                ...Array.from(records.values()).flatMap((r) =>
                  r.reservation ? [r.reservation] : [],
                ),
              ],
              c.now,
            );
          } catch {
            return { kind: "conflict" };
          }
        }
        records.set(c.next.id, structuredClone(c.next));
        audits.set(c.next.id, [...(audits.get(c.next.id) ?? []), structuredClone(c.audit)]);
        receipts.set(key, structuredClone(c.receipt));
        commits.push(structuredClone(c));
        if (loseResponse) {
          loseResponse = false;
          throw new Error("Response lost");
        }
        return { kind: "created", receipt: structuredClone(c.receipt) };
      },
    },
  };
  const service = createTransportBookingService(deps);
  async function create() {
    const r = await service.execute(command());
    if (!r.ok) throw new Error(r.code);
    return r.booking.id;
  }
  function next(
    id: string,
    action: string,
    domain: "booking" | "trip" = "booking",
  ): TransportCommand {
    return {
      ...command(),
      bookingId: id,
      expectedVersion: records.get(id)!.version,
      idempotencyKey: `synthetic-${domain}-${action}-${++serial}`,
      domain,
      action,
      listingId: null,
      requestId: null,
      journey: null,
    };
  }
  async function reserve(id: string) {
    return service.execute({
      ...next(id, "reserve"),
      reservation: { vehicleId: "vehicle-1", driverId: "driver-1", expiresAt: later },
    });
  }
  async function trip(id: string) {
    expect((await reserve(id)).ok).toBe(true);
    return service.execute(next(id, "create-trip"));
  }
  return {
    deps,
    service,
    create,
    next,
    reserve,
    trip,
    records,
    audits,
    receipts,
    commits,
    facts,
    pricing,
    extraReservations,
    setClock: (s: string) => {
      clock = s;
    },
    setDeny: () => {
      deny = true;
    },
    setIdentity: (s: string) => {
      identity = s;
    },
    setAudience: (a: typeof audience) => {
      audience = a;
    },
    setFailure: (v: boolean) => {
      failCommit = v;
    },
    lose: () => {
      loseResponse = true;
    },
  };
}

describe("transport journey validation", () => {
  it("normalizes exact measurement input without changing caller data", () => {
    const d = journey(),
      before = structuredClone(d);
    expect(validateJourney(d, policy().journey).weightKg).toBe("20");
    expect(d).toEqual(before);
  });
  for (const [name, patch] of Object.entries({
    pickup: { pickup: " " },
    destination: { destination: "" },
    schedule: { window: { ...window, end: window.start } },
    weight: { weightKg: "1.0001" },
    negative: { weightKg: "-1" },
    volume: { volumeM3: "101" },
    passenger: { passengers: 11 },
    category: { vehicleClass: "unknown" },
    description: { cargoDescription: null },
    ownership: { customerId: "injected" },
  })) {
    it(`rejects invalid ${name}`, () => {
      expect(() => validateJourney({ ...journey(), ...patch }, policy().journey)).toThrow();
    });
  }
});
describe("transport application", () => {
  it("rejects unknown public grants without disclosing addresses", async () => {
    const h = harness(),
      id = await h.create();
    const authorize = h.deps.authorization.authorize.bind(h.deps.authorization);
    h.deps.authorization.authorize = async (args) =>
      ({ ...(await authorize(args)), audience: "public" }) as never;
    const r = await h.service.get(id);
    expect(r.ok).toBe(false);
    expect(JSON.stringify(r)).not.toContain("Private pickup");
  });
  it("rejects provider grants outside the record scope", async () => {
    const h = harness(),
      id = await h.create();
    const authorize = h.deps.authorization.authorize.bind(h.deps.authorization);
    h.deps.authorization.authorize = async (args) => {
      const g = await authorize(args);
      return g ? { ...g, providerId: "other-provider" } : null;
    };
    expect((await h.service.get(id)).ok).toBe(false);
  });
  it("rejects expired reservation creation", async () => {
    const h = harness(),
      id = await h.create();
    expect(
      (
        await h.service.execute({
          ...h.next(id, "reserve"),
          reservation: { vehicleId: "vehicle-1", driverId: "driver-1", expiresAt: now },
        })
      ).ok,
    ).toBe(false);
  });
  it("ignores expired competing holds", async () => {
    const h = harness(),
      id = await h.create();
    h.extraReservations.push({
      id: "expired",
      bookingId: "another",
      vehicleId: "vehicle-1",
      driverId: "driver-1",
      window,
      expiresAt: now,
      releasedAt: null,
    });
    expect((await h.reserve(id)).ok).toBe(true);
  });
  it("requires reservation to cover trip lifetime", async () => {
    const h = harness(),
      id = await h.create();
    expect(
      (
        await h.service.execute({
          ...h.next(id, "reserve"),
          reservation: { vehicleId: "vehicle-1", driverId: "driver-1", expiresAt: window.start },
        })
      ).ok,
    ).toBe(true);
    expect((await h.service.execute(h.next(id, "create-trip"))).ok).toBe(false);
  });
  it("rechecks fleet restrictions after reservation", async () => {
    const h = harness(),
      id = await h.create();
    await h.reserve(id);
    h.facts.vehicle.maintenanceRestricted = true;
    expect((await h.service.execute(h.next(id, "create-trip"))).ok).toBe(false);
  });
  it("rejects expired trip progress but permits policy-authorized cancellation", async () => {
    const h = harness(),
      id = await h.create();
    await h.trip(id);
    h.setClock(later);
    expect((await h.service.execute(h.next(id, "depart", "trip"))).ok).toBe(false);
    expect((await h.service.execute(h.next(id, "cancel", "trip"))).ok).toBe(true);
  });
  it("does not cancel booking independently of an existing trip", async () => {
    const h = harness(),
      id = await h.create();
    await h.trip(id);
    expect((await h.service.execute(h.next(id, "cancel"))).ok).toBe(false);
  });
  it("confirms trip using the accepted quote", async () => {
    const h = harness(),
      id = await h.create();
    await h.service.execute({ ...h.next(id, "accept-quote"), quote: h.pricing.quote });
    await h.trip(id);
    expect((await h.service.execute(h.next(id, "confirm", "trip"))).ok).toBe(true);
  });
  it("rejects tampered stored pricing rather than returning arbitrary fields", async () => {
    const h = harness(),
      id = await h.create();
    await h.service.execute({ ...h.next(id, "accept-quote"), quote: h.pricing.quote });
    h.records.get(id)!.price!.transportFee = { amount: "1", currency: "BDT", secret: "PRIVATE" };
    const r = await h.service.get(id);
    expect(r.ok).toBe(false);
    expect(JSON.stringify(r)).not.toContain("PRIVATE");
  });
  it("rejects corrupted receipt scope", async () => {
    const h = harness();
    await h.create();
    for (const receipt of h.receipts.values()) receipt.scope.key = "tampered-key-00001";
    expect((await h.service.execute(command())).ok).toBe(false);
  });
  it("atomically admits one of two stale concurrent updates", async () => {
    const h = harness(),
      id = await h.create();
    const a = h.next(id, "submit"),
      b = h.next(id, "review");
    const result = await Promise.all([h.service.execute(a), h.service.execute(b)]);
    expect(result.filter((r) => r.ok)).toHaveLength(1);
    expect(h.audits.get(id)).toHaveLength(2);
  });
  it("atomically admits one overlapping reservation across bookings", async () => {
    const h = harness(),
      first = await h.create();
    const b = await h.service.execute({
      ...command(),
      requestId: "request-2",
      idempotencyKey: "second-create-00001",
    });
    if (!b.ok) throw new Error(b.code);
    const results = await Promise.all([h.reserve(first), h.reserve(b.booking.id)]);
    expect(results.filter((r) => r.ok)).toHaveLength(1);
  });
  it("does not persist partial reservation on commit failure", async () => {
    const h = harness(),
      id = await h.create();
    h.setFailure(true);
    expect((await h.reserve(id)).ok).toBe(false);
    expect(h.records.get(id)?.reservation).toBeNull();
    expect(h.audits.get(id)).toHaveLength(1);
  });
  it("creates and reads a private authorized booking with reference and first audit", async () => {
    const h = harness(),
      id = await h.create();
    expect(h.records.get(id)?.version).toBe(1);
    expect(h.commits[0].notificationIntents).toHaveLength(1);
    const read = await h.service.get(id);
    expect(read.ok).toBe(true);
    expect(JSON.stringify(read)).not.toContain("customer-1");
  });
  it("rejects caller identity and malformed commands", async () => {
    const h = harness();
    expect((await h.service.execute({ ...command(), customerId: "intruder" })).ok).toBe(false);
    expect(h.records.size).toBe(0);
  });
  it("fails closed without policy", async () => {
    const h = harness();
    h.deps.policy = null;
    expect(await h.service.execute(command())).toEqual({ ok: false, code: "POLICY_UNAVAILABLE" });
  });
  it("rejects ambiguous lifecycle policy", async () => {
    const h = harness();
    h.deps.policy!.booking.rules.push(h.deps.policy!.booking.rules[0]);
    expect((await h.service.execute(command())).ok).toBe(false);
  });
  it("denies unauthorized creation", async () => {
    const h = harness();
    h.setDeny();
    expect((await h.service.execute(command())).ok).toBe(false);
    expect(h.records.size).toBe(0);
  });
  it("does not enumerate unauthorized or missing records", async () => {
    const h = harness(),
      id = await h.create();
    h.setIdentity("intruder");
    expect(await h.service.get(id)).toEqual(await h.service.get("missing"));
  });
  it("replays normalized creation without extra writes", async () => {
    const h = harness();
    const a = await h.service.execute(command()),
      b = await h.service.execute({ ...command(), journey: { ...journey(), weightKg: "20" } });
    expect(a.ok && b.ok && b.replayed).toBe(true);
    expect(h.commits).toHaveLength(1);
  });
  it("rejects conflicting retries", async () => {
    const h = harness();
    await h.create();
    expect(
      await h.service.execute({ ...command(), journey: { ...journey(), pickup: "changed" } }),
    ).toEqual({ ok: false, code: "IDEMPOTENCY_CONFLICT" });
  });
  it("reauthorizes retries", async () => {
    const h = harness();
    await h.create();
    h.setDeny();
    expect((await h.service.execute(command())).ok).toBe(false);
  });
  it("prevents duplicate business request under different keys in adapter", async () => {
    const h = harness();
    await h.create();
    expect(
      (await h.service.execute({ ...command(), idempotencyKey: "other-key-0000001" })).ok,
    ).toBe(false);
    expect(h.records.size).toBe(1);
  });
  it("handles same-key races", async () => {
    const h = harness();
    const results = await Promise.all([h.service.execute(command()), h.service.execute(command())]);
    expect(results.every((r) => r.ok)).toBe(true);
    expect(h.records.size).toBe(1);
    expect(h.commits).toHaveLength(1);
  });
  it("recovers a lost response using the same key", async () => {
    const h = harness();
    h.lose();
    expect((await h.service.execute(command())).ok).toBe(false);
    const r = await h.service.execute(command());
    expect(r.ok && r.replayed).toBe(true);
    expect(h.commits).toHaveLength(1);
  });
  it("recovers failed atomic persistence without partial records", async () => {
    const h = harness();
    h.setFailure(true);
    expect(await h.service.execute(command())).toEqual({
      ok: false,
      code: "TRANSPORT_UNAVAILABLE",
    });
    expect(h.records.size + h.receipts.size + h.audits.size).toBe(0);
    h.setFailure(false);
    expect((await h.service.execute(command())).ok).toBe(true);
  });
  it("updates journey and rejects stale versions", async () => {
    const h = harness(),
      id = await h.create();
    const c = { ...h.next(id, "update"), journey: { ...journey(), pickup: "new" } };
    expect((await h.service.execute(c)).ok).toBe(true);
    expect((await h.service.execute({ ...c, idempotencyKey: "stale-key-00001" })).ok).toBe(false);
    expect(h.records.get(id)?.journey.pickup).toBe("new");
  });
  it("rejects invalid lifecycle transitions", async () => {
    const h = harness(),
      id = await h.create();
    await h.service.execute(h.next(id, "cancel"));
    expect((await h.service.execute(h.next(id, "submit"))).ok).toBe(false);
  });
  for (const action of ["submit", "review", "reject", "expire"])
    it(`supports policy-controlled booking ${action}`, async () => {
      const h = harness(),
        id = await h.create();
      expect((await h.service.execute(h.next(id, action))).ok).toBe(true);
    });
  it("accepts trusted BDT quote and confirms", async () => {
    const h = harness(),
      id = await h.create();
    expect(
      (await h.service.execute({ ...h.next(id, "accept-quote"), quote: h.pricing.quote })).ok,
    ).toBe(true);
    expect(h.records.get(id)?.price?.total).toEqual({ amount: "10.40", currency: "BDT" });
    expect((await h.service.execute(h.next(id, "confirm"))).ok).toBe(true);
  });
  it("requires quote for policy-dependent confirmation", async () => {
    const h = harness(),
      id = await h.create();
    expect((await h.service.execute(h.next(id, "confirm"))).ok).toBe(false);
  });
  it("rejects foreign currency and expired quotes", async () => {
    const h = harness(),
      id = await h.create();
    h.pricing.transportFee.currency = "USD";
    expect(
      (await h.service.execute({ ...h.next(id, "accept-quote"), quote: h.pricing.quote })).ok,
    ).toBe(false);
    h.pricing.transportFee.currency = "BDT";
    h.pricing.expiresAt = now;
    expect(
      (await h.service.execute({ ...h.next(id, "accept-quote"), quote: h.pricing.quote })).ok,
    ).toBe(false);
  });
  const failures: [string, (h: ReturnType<typeof harness>) => void][] = [
    [
      "vehicle category",
      (h) => {
        h.facts.vehicle.vehicleClass = "truck";
      },
    ],
    [
      "passenger capacity",
      (h) => {
        h.facts.vehicle.passengerCapacity = 1;
      },
    ],
    [
      "cargo capacity",
      (h) => {
        h.facts.vehicle.cargoCapacityKg = "10";
      },
    ],
    [
      "vehicle unavailable",
      (h) => {
        h.facts.vehicle.available = false;
      },
    ],
    [
      "driver unavailable",
      (h) => {
        h.facts.driver.available = false;
      },
    ],
    [
      "maintenance",
      (h) => {
        h.facts.vehicle.maintenanceWindows = [window];
      },
    ],
    [
      "driver schedule",
      (h) => {
        h.facts.driver.blockedWindows = [window];
      },
    ],
    [
      "volume unapproved",
      (h) => {
        h.facts.volumeApproved = false;
      },
    ],
    [
      "licence expired",
      (h) => {
        h.facts.driver.license.expiresAt = now;
      },
    ],
  ];
  for (const [name, change] of failures)
    it(`rejects reservation for ${name}`, async () => {
      const h = harness(),
        id = await h.create();
      change(h);
      expect((await h.reserve(id)).ok).toBe(false);
      expect(h.records.get(id)?.reservation).toBeNull();
    });
  it("rejects overlapping vehicle reservation", async () => {
    const h = harness(),
      id = await h.create();
    h.extraReservations.push({
      id: "other",
      bookingId: "other-booking",
      vehicleId: "vehicle-1",
      driverId: "other-driver",
      window,
      expiresAt: later,
      releasedAt: null,
    });
    expect((await h.reserve(id)).ok).toBe(false);
  });
  it("rejects overlapping driver reservation", async () => {
    const h = harness(),
      id = await h.create();
    h.extraReservations.push({
      id: "other",
      bookingId: "other-booking",
      vehicleId: "other-vehicle",
      driverId: "driver-1",
      window,
      expiresAt: later,
      releasedAt: null,
    });
    expect((await h.reserve(id)).ok).toBe(false);
  });
  it("allows adjacent half-open reservations", async () => {
    const h = harness(),
      id = await h.create();
    h.extraReservations.push({
      id: "other",
      bookingId: "other-booking",
      vehicleId: "vehicle-1",
      driverId: "driver-1",
      window: { start: window.end, end: later },
      expiresAt: later,
      releasedAt: null,
    });
    expect((await h.reserve(id)).ok).toBe(true);
  });
  it("ignores expired reservations and supports explicit expiration", async () => {
    const h = harness(),
      id = await h.create();
    expect((await h.reserve(id)).ok).toBe(true);
    h.setClock(later);
    expect((await h.service.execute(h.next(id, "expire-reservation"))).ok).toBe(true);
    expect(h.records.get(id)?.reservation?.releasedAt).toBe(later);
  });
  it("releases reservation and cannot create a trip afterwards", async () => {
    const h = harness(),
      id = await h.create();
    await h.reserve(id);
    expect((await h.service.execute(h.next(id, "release"))).ok).toBe(true);
    expect((await h.service.execute(h.next(id, "create-trip"))).ok).toBe(false);
  });
  it("rejects journey mutation while reserved", async () => {
    const h = harness(),
      id = await h.create();
    await h.reserve(id);
    expect((await h.service.execute({ ...h.next(id, "update"), journey: journey() })).ok).toBe(
      false,
    );
  });
  it("creates a separate trip and preserves booking state", async () => {
    const h = harness(),
      id = await h.create();
    expect((await h.trip(id)).ok).toBe(true);
    expect(h.records.get(id)?.trip?.version).toBe(1);
    expect(h.records.get(id)?.status).toBe("synthetic-open");
  });
  for (const action of [
    "prepare",
    "initiate-pickup",
    "confirm-pickup",
    "depart",
    "in-transit",
    "arrive",
    "confirm-delivery",
    "complete",
    "cancel",
    "exception",
  ])
    it(`supports policy-controlled trip ${action}`, async () => {
      const h = harness(),
        id = await h.create();
      await h.trip(id);
      const c = {
        ...h.next(id, action, "trip"),
        reason: action === "exception" ? "Private reason" : null,
      };
      expect((await h.service.execute(c)).ok).toBe(true);
      expect(h.records.get(id)?.trip?.version).toBe(2);
      if (action === "complete" || action === "cancel")
        expect(h.records.get(id)?.reservation?.releasedAt).toBe(now);
    });
  it("denies unauthorized trip updates", async () => {
    const h = harness(),
      id = await h.create();
    await h.trip(id);
    h.setIdentity("intruder");
    expect((await h.service.execute(h.next(id, "depart", "trip"))).ok).toBe(false);
  });
  it("denies invalid trip transition after completion", async () => {
    const h = harness(),
      id = await h.create();
    await h.trip(id);
    await h.service.execute(h.next(id, "complete", "trip"));
    expect((await h.service.execute(h.next(id, "depart", "trip"))).ok).toBe(false);
  });
  it("restricts driver reads to assigned driver and filters money and notes", async () => {
    const h = harness(),
      id = await h.create();
    await h.trip(id);
    await h.service.execute({ ...h.next(id, "exception", "trip"), reason: "PRIVATE" });
    h.setAudience("driver");
    h.setIdentity("driver-user");
    const r = await h.service.get(id);
    expect(r.ok).toBe(true);
    expect(JSON.stringify(r)).not.toContain("PRIVATE");
    expect(JSON.stringify(r)).not.toContain('"price"');
    h.setIdentity("another-driver");
    expect((await h.service.get(id)).ok).toBe(false);
  });
  it("keeps audit history immutable across writes and rejects corruption", async () => {
    const h = harness(),
      id = await h.create();
    const first = structuredClone(h.audits.get(id)![0]);
    await h.service.execute(h.next(id, "submit"));
    expect(h.audits.get(id)![0]).toEqual(first);
    h.audits.get(id)![1].previousStatus = "tampered";
    expect((await h.service.get(id)).ok).toBe(false);
  });
  it("fails closed when evidence integration policy is absent", async () => {
    const h = harness(),
      id = await h.create();
    await h.trip(id);
    h.deps.policy!.trip.rules.find((r) => r.action === "confirm-delivery")!.evidence = "delivery";
    expect((await h.service.execute(h.next(id, "confirm-delivery", "trip"))).ok).toBe(false);
  });
  for (const kind of ["tracking", "delivery"] as const)
    it(`reuses existing ${kind} evidence validation with explicit linkage`, async () => {
      const h = harness(),
        id = await h.create();
      await h.trip(id);
      h.deps.policy!.evidence = { approval: "approved", version: "link-v1" };
      h.deps.policy!.trip.rules.find((r) => r.action === "confirm-delivery")!.evidence = kind;
      h.deps.evidence.resolve = async ({ state }) => ({
        bookingId: id,
        tripId: state.trip!.id,
        revision: "evidence-v1",
        policyVersion: "link-v1",
        shipment: {
          id: "shipment-1",
          trackingReference: "synthetic-reference-000001",
          customerId: state.customerId,
          providerId: state.providerId,
          status: "synthetic",
          version: 1,
          createdAt: now,
        },
        trackingPolicy: {
          version: "tracking-v1",
          maxHistoryEvents: 10,
          integrity: {
            initialStatus: "synthetic",
            allowedVisibilities: ["customer"],
            allowUnchangedStatusEvents: false,
            lifecycle: { approval: "approved", transitions: { synthetic: [] } },
          },
        },
        events: [
          {
            shipmentId: "shipment-1",
            sequence: 1,
            previousStatus: null,
            resultingStatus: "synthetic",
            visibility: "customer",
            actor: { kind: "USER", userId: "customer-1" },
            eventAt: now,
            recordedAt: now,
          },
        ],
        proof:
          kind === "delivery"
            ? {
                agentId: "agent-1",
                attemptId: "attempt-1",
                value: {
                  id: "proof-1",
                  kind: "CONFIRMATION",
                  shipmentId: "shipment-1",
                  attemptId: "attempt-1",
                  agentId: "agent-1",
                  verified: true,
                  authorized: true,
                  used: false,
                  capturedAt: now,
                  verifiedAt: now,
                  expiresAt: later,
                  integrityDigest: "a".repeat(64),
                  revision: "proof-v1",
                },
              }
            : null,
      });
      expect((await h.service.execute(h.next(id, "confirm-delivery", "trip"))).ok).toBe(true);
      expect(h.commits.at(-1)?.evidence?.shipment.status).toBe("synthetic");
      const resolve = h.deps.evidence.resolve.bind(h.deps.evidence);
      h.deps.evidence.resolve = async (args) => {
        const e = await resolve(args);
        return e ? { ...e, tripId: "wrong" } : null;
      };
      expect((await h.service.execute(h.next(id, "confirm-delivery", "trip"))).ok).toBe(false);
    });
});
