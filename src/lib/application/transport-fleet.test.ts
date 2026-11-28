import { describe, expect, it } from "bun:test";

import {
  evaluateTransportAvailability,
  isTransportWindowCovered,
  transportWindowSchema,
  transportWindowsOverlap,
} from "../domain/transport-availability";
import { validateTransportDriver } from "../domain/transport-driver";
import { validateTransportVehicle } from "../domain/transport-vehicle";
import {
  createTransportFleetService,
  type FleetAudit,
  type FleetCommit,
  type FleetDependencies,
  type FleetPolicy,
  type FleetReceipt,
  type FleetRecord,
} from "./transport-fleet";

const now = "2026-01-01T00:00:00.000Z";
const window = { start: "2026-01-02T10:00:00.000Z", end: "2026-01-02T11:00:00.000Z" };
const wide = { start: now, end: "2027-01-01T00:00:00.000Z" };
function policy(): FleetPolicy {
  return {
    vehicle: {
      approval: "approved",
      version: "synthetic-vehicle-v1",
      registrationPattern: /^TEST-\d{3}$/,
      registrationCase: "upper",
      registrationUniqueness: "global",
      categories: ["synthetic-car", "synthetic-truck"],
      maxPassengers: 10,
      maxCargoKg: "1000",
      requireCapacity: true,
    },
    driver: {
      approval: "approved",
      version: "synthetic-driver-v1",
      licensePattern: /^LICENSE-\d{3}$/,
      licenseCase: "upper",
      approvedIssuers: ["synthetic-issuer"],
      vehicleCategories: ["synthetic-car", "synthetic-truck"],
    },
    scheduling: {
      approval: "approved",
      version: "synthetic-schedule-v1",
      requireSameProvider: true,
    },
    maxHistoryRecords: 100,
  };
}
function vehicle() {
  return {
    registrationNumber: "test-001",
    vehicleClass: "synthetic-car",
    passengerCapacity: 4,
    cargoCapacityKg: "50.000",
    available: true,
    maintenanceRestricted: false,
    operationallyRestricted: false,
    availabilityWindows: [wide],
    blockedWindows: [],
    maintenanceWindows: [],
    internalNotes: "PRIVATE vehicle note",
  };
}
function driver() {
  return {
    license: {
      number: "license-001",
      issuer: "synthetic-issuer",
      validFrom: now,
      expiresAt: wide.end,
    },
    eligibleVehicleClasses: ["synthetic-car"],
    available: true,
    operationallyRestricted: false,
    availabilityWindows: [wide],
    blockedWindows: [],
    internalNotes: "PRIVATE driver note",
  };
}
function register(kind: "vehicle" | "driver" = "vehicle") {
  return {
    kind,
    action: "register",
    recordId: null,
    expectedVersion: 0,
    idempotencyKey: `synthetic-${kind}-key-0001`,
    data: kind === "vehicle" ? vehicle() : driver(),
  };
}
function update(record: FleetRecord, data: unknown = record.data) {
  return {
    kind: record.kind,
    action: "update",
    recordId: record.id,
    expectedVersion: record.version,
    idempotencyKey: `synthetic-update-${record.id}-${record.version}`,
    data,
  };
}
function fixture() {
  const memory = {
    records: new Map<string, FleetRecord>(),
    audits: [] as FleetAudit[],
    receipts: new Map<string, FleetReceipt>(),
    commands: [] as FleetCommit[],
    ids: 0,
    lostResponse: false,
    providerId: "provider-a",
  };
  const key = (kind: string, id: string) => `${kind}:${id}`;
  const deps: FleetDependencies = {
    policy: policy(),
    clock: { now: () => now },
    identifiers: { generateId: async (kind) => `${kind}-${++memory.ids}` },
    identity: { getActor: async () => ({ kind: "USER", authenticatedUserId: "provider-user" }) },
    authorization: {
      authorize: async (input) => ({
        action: input.action,
        providerId: memory.providerId,
        revision: "auth-v1",
        projection: "provider",
        includeHistory: true,
        includePrivate: true,
      }),
    },
    repository: {
      resolve: async (kind, id) => structuredClone(memory.records.get(key(kind, id)) ?? null),
      history: async (kind, id) =>
        structuredClone(memory.audits.filter((a) => a.record.kind === kind && a.record.id === id)),
      findReceipt: async (scope) =>
        structuredClone(memory.receipts.get(JSON.stringify(scope)) ?? null),
      commit: async (c) => {
        const receipt = memory.receipts.get(JSON.stringify(c.receipt.scope));
        if (receipt) return { kind: "existing", receipt: structuredClone(receipt) };
        if (c.authorization.grant.revision !== "auth-v1") return { kind: "denied" };
        const existing = memory.records.get(key(c.record.kind, c.record.id));
        if (
          c.previous
            ? !existing ||
              existing.version !== c.previous.version ||
              existing.providerId !== c.record.providerId
            : existing
        )
          return { kind: "conflict" };
        if (
          c.registrationUniqueness &&
          [...memory.records.values()].some(
            (r) =>
              r.kind === "vehicle" &&
              r.id !== c.record.id &&
              "registrationNumber" in r.data &&
              r.data.registrationNumber === c.registrationUniqueness!.registrationNumber &&
              (c.registrationUniqueness!.scope === "global" ||
                r.providerId === c.record.providerId),
          )
        )
          return { kind: "duplicate-registration" };
        memory.records.set(key(c.record.kind, c.record.id), structuredClone(c.record));
        memory.audits.push(structuredClone(c.audit));
        memory.receipts.set(JSON.stringify(c.receipt.scope), structuredClone(c.receipt));
        memory.commands.push(structuredClone(c));
        if (memory.lostResponse) throw new Error("PRIVATE commit outcome");
        return { kind: "created", receipt: structuredClone(c.receipt) };
      },
    },
  };
  return { memory, deps, service: createTransportFleetService(deps) };
}

describe("transport vehicle and driver domain", () => {
  it("normalizes metadata under explicit policy", () => {
    expect(validateTransportVehicle(vehicle(), policy().vehicle).registrationNumber).toBe(
      "TEST-001",
    );
    expect(validateTransportVehicle(vehicle(), policy().vehicle).cargoCapacityKg).toBe("50");
    expect(validateTransportDriver(driver(), policy().driver).license.number).toBe("LICENSE-001");
  });
  for (const [label, change] of [
    ["bad registration", { registrationNumber: "BAD" }],
    ["invalid category", { vehicleClass: "unknown" }],
    ["zero passengers", { passengerCapacity: 0 }],
    ["fractional passengers", { passengerCapacity: 1.5 }],
    ["excess passengers", { passengerCapacity: 11 }],
    ["negative cargo", { cargoCapacityKg: "-1" }],
    ["excess cargo", { cargoCapacityKg: "1001" }],
    ["cargo precision", { cargoCapacityKg: "0.0001" }],
    ["missing capacities", { cargoCapacityKg: null, passengerCapacity: null }],
    ["ownership injection", { providerId: "other" }],
  ] as const)
    it(`rejects ${label}`, () =>
      expect(() =>
        validateTransportVehicle({ ...vehicle(), ...change }, policy().vehicle),
      ).toThrow());
  for (const [label, change] of [
    ["bad license", { number: "BAD" }],
    ["wrong issuer", { issuer: "unknown" }],
    ["reversed license interval", { validFrom: wide.end, expiresAt: now }],
    ["invalid expiry", { expiresAt: "2026-02-30T00:00:00Z" }],
  ] as const)
    it(`rejects ${label}`, () =>
      expect(() =>
        validateTransportDriver(
          { ...driver(), license: { ...driver().license, ...change } },
          policy().driver,
        ),
      ).toThrow());
  it("rejects unsupported and duplicate driver categories", () => {
    for (const eligibleVehicleClasses of [["unknown"], ["synthetic-car", "synthetic-car"], []])
      expect(() =>
        validateTransportDriver({ ...driver(), eligibleVehicleClasses }, policy().driver),
      ).toThrow();
  });
});

describe("transport scheduling", () => {
  it("detects overlap symmetrically and permits adjacency", () => {
    expect(transportWindowsOverlap(window, { start: window.start, end: window.end })).toBe(true);
    const adjacent = { start: window.end, end: "2026-01-02T12:00:00.000Z" };
    expect(transportWindowsOverlap(window, adjacent)).toBe(false);
    expect(transportWindowsOverlap(adjacent, window)).toBe(false);
    expect(
      transportWindowsOverlap(window, {
        start: "2026-01-02T09:00:00Z",
        end: "2026-01-02T10:30:00Z",
      }),
    ).toBe(true);
  });
  it("normalizes timezone offsets before comparison", () =>
    expect(
      transportWindowsOverlap(window, {
        start: "2026-01-02T16:00:00+06:00",
        end: "2026-01-02T17:00:00+06:00",
      }),
    ).toBe(true));
  for (const [label, w] of [
    ["zero length", { start: now, end: now }],
    ["reverse", { start: wide.end, end: now }],
    ["missing timezone", { start: "2026-01-02T10:00:00", end: window.end }],
    ["invalid date", { start: "2026-02-30T00:00:00Z", end: wide.end }],
    ["missing endpoint", { start: now }],
  ] as const)
    it(`rejects ${label} window`, () =>
      expect(transportWindowSchema.safeParse(w).success).toBe(false));
  it("covers adjacent availability but not gaps or empty windows", () => {
    expect(
      isTransportWindowCovered(window, [
        { start: window.start, end: "2026-01-02T10:30:00Z" },
        { start: "2026-01-02T10:30:00Z", end: window.end },
      ]),
    ).toBe(true);
    expect(
      isTransportWindowCovered(window, [
        { start: window.start, end: "2026-01-02T10:20:00Z" },
        { start: "2026-01-02T10:30:00Z", end: window.end },
      ]),
    ).toBe(false);
    expect(isTransportWindowCovered(window, [])).toBe(false);
  });
  const v = () => ({
    providerId: "provider-a",
    vehicleClass: "synthetic-car",
    available: true,
    maintenanceRestricted: false,
    operationallyRestricted: false,
    availabilityWindows: [wide],
    blockedWindows: [],
    maintenanceWindows: [],
  });
  const d = () => ({
    providerId: "provider-a",
    eligibleVehicleClasses: ["synthetic-car"],
    available: true,
    operationallyRestricted: false,
    availabilityWindows: [wide],
    blockedWindows: [],
    licenseWindow: wide,
  });
  it("accepts compatible eligible resources", () =>
    expect(evaluateTransportAvailability(v(), d(), window, policy().scheduling)).toEqual({
      eligible: true,
      reasons: [],
    }));
  for (const [label, change] of [
    ["unavailable vehicle", { available: false }],
    ["maintenance", { maintenanceRestricted: true }],
    ["restriction", { operationallyRestricted: true }],
    ["maintenance window", { maintenanceWindows: [window] }],
    ["booking conflict", { blockedWindows: [window] }],
    ["missing availability", { availabilityWindows: [] }],
  ] as const)
    it(`rejects ${label}`, () => {
      const changed = { ...v(), ...change };
      expect(
        evaluateTransportAvailability(
          {
            ...changed,
            maintenanceWindows: [...changed.maintenanceWindows],
            blockedWindows: [...changed.blockedWindows],
            availabilityWindows: [...changed.availabilityWindows],
          },
          d(),
          window,
          policy().scheduling,
        ).eligible,
      ).toBe(false);
    });
  for (const [label, change] of [
    ["unavailable driver", { available: false }],
    ["restricted driver", { operationallyRestricted: true }],
    ["driver conflict", { blockedWindows: [window] }],
    ["category mismatch", { eligibleVehicleClasses: ["synthetic-truck"] }],
    ["provider mismatch", { providerId: "other" }],
    ["license expires during trip", { licenseWindow: { start: now, end: "2026-01-02T10:30:00Z" } }],
  ] as const)
    it(`rejects ${label}`, () => {
      const changed = { ...d(), ...change };
      expect(
        evaluateTransportAvailability(
          v(),
          {
            ...changed,
            blockedWindows: [...changed.blockedWindows],
            eligibleVehicleClasses: [...changed.eligibleVehicleClasses],
          },
          window,
          policy().scheduling,
        ).eligible,
      ).toBe(false);
    });
  it("requires an approved scheduling policy", () =>
    expect(() => evaluateTransportAvailability(v(), d(), window, undefined as never)).toThrow());
});

describe("fleet application service", () => {
  it("registers vehicles and drivers with server-derived provider and audit", async () => {
    const f = fixture();
    expect(await f.service.save(register())).toMatchObject({ ok: true, replayed: false });
    expect(await f.service.save(register("driver"))).toMatchObject({ ok: true, replayed: false });
    expect(f.memory.audits).toHaveLength(2);
    expect(f.memory.commands[0].record.providerId).toBe("provider-a");
    expect(f.memory.commands[0].audit.actor).toEqual({ kind: "USER", userId: "provider-user" });
  });
  it("prevents duplicate canonical registration under different keys", async () => {
    const f = fixture();
    await f.service.save(register());
    expect(
      await f.service.save({
        ...register(),
        idempotencyKey: "synthetic-other-key-0001",
        data: { ...vehicle(), registrationNumber: " TEST-001 " },
      }),
    ).toEqual({ ok: false, code: "DUPLICATE_REGISTRATION" });
    expect(f.memory.records.size).toBe(1);
  });
  it("updates information, availability and maintenance without mutating old audits", async () => {
    const f = fixture();
    await f.service.save(register());
    const r = [...f.memory.records.values()][0];
    const before = JSON.stringify(f.memory.audits[0]);
    expect(
      (
        await f.service.save(
          update(r, { ...r.data, available: false, maintenanceRestricted: true }),
        )
      ).ok,
    ).toBe(true);
    expect(JSON.stringify(f.memory.audits[0])).toBe(before);
    expect(f.memory.audits).toHaveLength(2);
    expect(await f.service.get({ kind: "vehicle", recordId: r.id })).toMatchObject({
      ok: true,
      record: { available: false, maintenanceRestricted: true },
      history: [{ version: 1 }, { version: 2 }],
    });
  });
  it("updates driver availability and license metadata", async () => {
    const f = fixture();
    await f.service.save(register("driver"));
    const r = [...f.memory.records.values()][0];
    expect(
      (
        await f.service.save(
          update(r, {
            ...driver(),
            available: false,
            license: { ...driver().license, number: "LICENSE-002" },
          }),
        )
      ).ok,
    ).toBe(true);
    expect(await f.service.get({ kind: "driver", recordId: r.id })).toMatchObject({
      ok: true,
      record: { available: false, license: { number: "LICENSE-002" } },
    });
  });
  it("rejects expired and not-yet-valid licenses on registration", async () => {
    for (const license of [
      { ...driver().license, validFrom: "2025-01-01T00:00:00Z", expiresAt: now },
      { ...driver().license, validFrom: "2026-02-01T00:00:00Z" },
    ]) {
      const f = fixture();
      expect(
        await f.service.save({ ...register("driver"), data: { ...driver(), license } }),
      ).toEqual({ ok: false, code: "LICENSE_INVALID" });
      expect(f.memory.records.size).toBe(0);
    }
  });
  it("reports expired stored drivers unavailable without deleting history", async () => {
    const f = fixture();
    await f.service.save(register("driver"));
    const r = [...f.memory.records.values()][0];
    f.deps.clock.now = () => wide.end;
    expect(await f.service.get({ kind: "driver", recordId: r.id })).toMatchObject({
      ok: true,
      record: { available: false },
    });
  });
  for (const kind of ["vehicle", "driver"] as const)
    it(`denies unauthorized ${kind} updates and reads`, async () => {
      const f = fixture();
      await f.service.save(register(kind));
      const r = [...f.memory.records.values()][0];
      f.memory.providerId = "other-provider";
      expect(await f.service.save(update(r))).toEqual({ ok: false, code: "FLEET_UNAVAILABLE" });
      expect(await f.service.get({ kind, recordId: r.id })).toEqual({
        ok: false,
        code: "FLEET_UNAVAILABLE",
      });
      expect(f.memory.audits).toHaveLength(1);
    });
  it("requires authenticated writes and denies caller ownership claims", async () => {
    const f = fixture();
    expect(await f.service.save({ ...register(), providerId: "other" })).toEqual({
      ok: false,
      code: "INVALID_INPUT",
    });
    f.deps.identity.getActor = async () => null;
    expect(await f.service.save(register())).toEqual({ ok: false, code: "FLEET_UNAVAILABLE" });
  });
  it("fails closed without operational policy", async () => {
    const f = fixture();
    f.deps.policy = null;
    expect(await f.service.save(register())).toEqual({ ok: false, code: "POLICY_UNAVAILABLE" });
  });
  it("provides privacy-safe public projections and refuses public history/private expansion", async () => {
    const f = fixture();
    await f.service.save(register("driver"));
    const r = [...f.memory.records.values()][0];
    f.deps.identity.getActor = async () => null;
    f.deps.authorization.authorize = async (input) => ({
      action: input.action,
      providerId: "provider-a",
      revision: "auth-v1",
      projection: "public",
      includeHistory: false,
      includePrivate: false,
    });
    const result = await f.service.get({ kind: "driver", recordId: r.id });
    expect(result.ok).toBe(true);
    for (const secret of ["LICENSE", "PRIVATE", "license", "internalNotes", "provider-a"])
      expect(JSON.stringify(result)).not.toContain(secret);
    f.deps.authorization.authorize = async (input) => ({
      action: input.action,
      providerId: "provider-a",
      revision: "auth-v1",
      projection: "public",
      includeHistory: true,
      includePrivate: true,
    });
    expect((await f.service.get({ kind: "driver", recordId: r.id })).ok).toBe(false);
  });
  it("evaluates authorized vehicle/driver schedule eligibility without reservation", async () => {
    const f = fixture();
    await f.service.save(register());
    await f.service.save(register("driver"));
    expect(
      await f.service.eligibility({ vehicleId: "vehicle-1", driverId: "driver-2", window }),
    ).toMatchObject({ ok: true, eligible: true, versions: { vehicle: 1, driver: 1 } });
    expect(f.memory.commands).toHaveLength(2);
  });
  it("denies unauthorized compatibility checks and past windows", async () => {
    const f = fixture();
    await f.service.save(register());
    await f.service.save(register("driver"));
    expect(
      await f.service.eligibility({
        vehicleId: "vehicle-1",
        driverId: "driver-2",
        window: { start: "2025-01-01T00:00:00Z", end: now },
      }),
    ).toEqual({ ok: false, code: "INVALID_INPUT" });
    f.deps.authorization.authorize = async () => null;
    expect(
      await f.service.eligibility({ vehicleId: "vehicle-1", driverId: "driver-2", window }),
    ).toEqual({ ok: false, code: "FLEET_UNAVAILABLE" });
  });
  it("replays registration and updates without duplicate audits", async () => {
    const f = fixture();
    await f.service.save(register());
    expect(await f.service.save(register())).toMatchObject({ ok: true, replayed: true });
    const r = [...f.memory.records.values()][0];
    const input = update(r, { ...r.data, available: false });
    await f.service.save(input);
    expect(await f.service.save(input)).toMatchObject({ ok: true, replayed: true });
    expect(f.memory.audits).toHaveLength(2);
  });
  it("detects conflicting retries and reauthorizes before replay", async () => {
    const f = fixture();
    await f.service.save(register());
    expect(
      await f.service.save({ ...register(), data: { ...vehicle(), passengerCapacity: 5 } }),
    ).toEqual({ ok: false, code: "IDEMPOTENCY_CONFLICT" });
    f.deps.authorization.authorize = async () => null;
    expect((await f.service.save(register())).ok).toBe(false);
  });
  it("handles registration races and update version conflicts", async () => {
    const f = fixture();
    const registrations = await Promise.all([
      f.service.save(register()),
      f.service.save({ ...register(), idempotencyKey: "synthetic-other-key-0001" }),
    ]);
    expect(registrations.filter((r) => r.ok)).toHaveLength(1);
    expect(registrations).toContainEqual({ ok: false, code: "DUPLICATE_REGISTRATION" });
    const r = [...f.memory.records.values()][0];
    const updates = await Promise.all([
      f.service.save(update(r, { ...r.data, available: false })),
      f.service.save({ ...update(r), idempotencyKey: "synthetic-update-other-key-0001" }),
    ]);
    expect(updates.filter((r) => r.ok)).toHaveLength(1);
    expect(updates).toContainEqual({ ok: false, code: "CONFLICT" });
  });
  it("handles same-key races with one record and receipt", async () => {
    const f = fixture();
    const results = await Promise.all([f.service.save(register()), f.service.save(register())]);
    expect(results.every((r) => r.ok)).toBe(true);
    expect(f.memory.records.size).toBe(1);
    expect(f.memory.audits).toHaveLength(1);
  });
  it("does not partially persist failed commits and can recover using the same key", async () => {
    const f = fixture();
    const original = f.deps.repository.commit.bind(f.deps.repository);
    f.deps.repository.commit = async () => {
      throw new Error("PRIVATE storage failure");
    };
    expect(await f.service.save(register())).toEqual({ ok: false, code: "FLEET_UNAVAILABLE" });
    expect(f.memory.records.size).toBe(0);
    expect(f.memory.audits).toHaveLength(0);
    expect(f.memory.receipts.size).toBe(0);
    f.deps.repository.commit = original;
    expect((await f.service.save(register())).ok).toBe(true);
  });
  it("recovers a lost response without another record", async () => {
    const f = fixture();
    f.memory.lostResponse = true;
    expect(await f.service.save(register())).toEqual({ ok: false, code: "FLEET_UNAVAILABLE" });
    expect(await f.service.save(register())).toMatchObject({ ok: true, replayed: true });
    expect(f.memory.audits).toHaveLength(1);
  });
  it("fails safely for missing records, corrupted history and tampered receipts", async () => {
    const f = fixture();
    expect(await f.service.get({ kind: "vehicle", recordId: "missing" })).toEqual({
      ok: false,
      code: "FLEET_UNAVAILABLE",
    });
    await f.service.save(register());
    const r = [...f.memory.records.values()][0];
    f.memory.audits[0].previousVersion = 5;
    expect((await f.service.get({ kind: "vehicle", recordId: r.id })).ok).toBe(false);
    [...f.memory.receipts.values()][0].scope.providerId = "other";
    expect((await f.service.save(register())).ok).toBe(false);
  });
  it("preserves caller payloads and rejects stale update versions", async () => {
    const f = fixture();
    const input = register();
    const before = JSON.stringify(input);
    await f.service.save(input);
    expect(JSON.stringify(input)).toBe(before);
    const r = [...f.memory.records.values()][0];
    expect(await f.service.save({ ...update(r), expectedVersion: 2 })).toEqual({
      ok: false,
      code: "CONFLICT",
    });
  });
});
