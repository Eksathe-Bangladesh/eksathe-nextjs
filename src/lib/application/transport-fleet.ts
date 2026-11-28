import { z } from "zod";

import { shipmentIdempotencyKeySchema } from "../domain/logistics";
import {
  validateShipmentActor,
  type TrustedShipmentActorContext,
} from "../domain/logistics-contracts";
import {
  trackingActorSchema,
  trackingIdentifierSchema as id,
  trackingTimestampSchema as time,
} from "../domain/logistics-tracking";
import {
  evaluateTransportAvailability,
  transportSchedulingPolicySchema,
  transportWindowSchema,
  type TransportSchedulingPolicy,
} from "../domain/transport-availability";
import {
  isDriverLicenseCurrent,
  validateDriverPolicy,
  validateTransportDriver,
  type DriverPolicy,
  type TransportDriverData,
} from "../domain/transport-driver";
import {
  validateTransportVehicle,
  validateVehiclePolicy,
  type VehiclePolicy,
  type TransportVehicleData,
} from "../domain/transport-vehicle";

const kindSchema = z.enum(["vehicle", "driver"]);
type Kind = z.output<typeof kindSchema>;
type Actor = z.output<typeof trackingActorSchema>;
export type FleetPolicy = {
  vehicle: VehiclePolicy;
  driver: DriverPolicy;
  scheduling: TransportSchedulingPolicy;
  maxHistoryRecords: number;
};
export type FleetRecord = {
  id: string;
  kind: Kind;
  providerId: string;
  version: number;
  createdAt: string;
  updatedAt: string;
  data: TransportVehicleData | TransportDriverData;
};
export type FleetAudit = {
  record: FleetRecord;
  actor: Actor;
  action: "register" | "update";
  previousVersion: number;
  authorizationRevision: string;
  policyVersion: string;
  recordedAt: string;
};
const grantSchema = z.strictObject({
  action: z.enum(["register", "update", "read", "eligibility"]),
  providerId: id,
  revision: id,
  projection: z.enum(["public", "provider", "operations"]),
  includeHistory: z.boolean(),
  includePrivate: z.boolean(),
});
export type FleetGrant = z.output<typeof grantSchema>;
const requestSchema = z
  .strictObject({
    kind: kindSchema,
    action: z.enum(["register", "update"]),
    recordId: id.nullable(),
    expectedVersion: z.number().int().min(0).max(2_147_483_646),
    idempotencyKey: shipmentIdempotencyKeySchema,
    data: z.unknown(),
  })
  .refine((r) =>
    r.action === "register"
      ? r.recordId === null && r.expectedVersion === 0
      : r.recordId !== null && r.expectedVersion > 0,
  );
type Request = z.output<typeof requestSchema>;
const recordSchema = z.strictObject({
  id,
  kind: kindSchema,
  providerId: id,
  version: z.number().int().positive().max(2_147_483_647),
  createdAt: time,
  updatedAt: time,
  data: z.unknown(),
});
const scopeSchema = z.strictObject({
  actor: trackingActorSchema,
  providerId: id,
  operation: z.literal("transport.fleet.v1"),
  key: shipmentIdempotencyKeySchema,
});
export type FleetScope = z.output<typeof scopeSchema>;
const acknowledgementSchema = z.strictObject({
  id,
  kind: kindSchema,
  version: z.number().int().positive().max(2_147_483_647),
});
const receiptSchema = z.strictObject({
  scope: scopeSchema,
  canonicalRequest: z.string().min(1),
  result: acknowledgementSchema,
});
export type FleetReceipt = z.output<typeof receiptSchema>;
export type FleetCommit = {
  previous: FleetRecord | null;
  record: FleetRecord;
  audit: FleetAudit;
  authorization: { actor: Actor; grant: FleetGrant };
  registrationUniqueness: { scope: "global" | "provider"; registrationNumber: string } | null;
  receipt: FleetReceipt;
};
export type FleetCommitResult =
  | { kind: "created" | "existing"; receipt: FleetReceipt }
  | { kind: "conflict" | "duplicate-registration" | "denied" | "missing" | "id-collision" };
export type FleetDependencies = {
  policy: FleetPolicy | null;
  identity: { getActor(): Promise<TrustedShipmentActorContext | null> };
  authorization: {
    authorize(input: {
      actor: Actor | null;
      action: FleetGrant["action"];
      kind: Kind;
      record: FleetRecord | null;
      proposedData: FleetRecord["data"] | null;
    }): Promise<FleetGrant | null>;
  };
  identifiers: { generateId(kind: Kind): Promise<string> };
  clock: { now(): string };
  repository: {
    resolve(kind: Kind, id: string): Promise<FleetRecord | null>;
    history(kind: Kind, id: string, expectedVersion: number): Promise<readonly FleetAudit[]>;
    findReceipt(scope: FleetScope): Promise<FleetReceipt | null>;
    // Atomic: reauthorize exact proposed changes/revision, enforce provider binding,
    // registration uniqueness and ID uniqueness, CAS version, write record +
    // immutable audit + receipt or none. Existing receipts precede CAS checks.
    commit(command: FleetCommit): Promise<FleetCommitResult>;
  };
};
type Code =
  | "INVALID_INPUT"
  | "POLICY_UNAVAILABLE"
  | "FLEET_UNAVAILABLE"
  | "LICENSE_INVALID"
  | "CONFLICT"
  | "DUPLICATE_REGISTRATION"
  | "IDEMPOTENCY_CONFLICT";
class FleetFailure extends Error {
  constructor(readonly code: Code) {
    super(code);
  }
}
function fail(code: Code): never {
  throw new FleetFailure(code);
}
function failure(e: unknown) {
  return {
    ok: false as const,
    code: e instanceof FleetFailure ? e.code : ("FLEET_UNAVAILABLE" as Code),
  };
}

export function createTransportFleetService(deps: FleetDependencies) {
  function policy(): FleetPolicy {
    try {
      if (!deps.policy) fail("POLICY_UNAVAILABLE");
      return {
        vehicle: validateVehiclePolicy(deps.policy.vehicle),
        driver: validateDriverPolicy(deps.policy.driver),
        scheduling: transportSchedulingPolicySchema.parse(deps.policy.scheduling),
        maxHistoryRecords: z
          .number()
          .int()
          .positive()
          .max(10000)
          .parse(deps.policy.maxHistoryRecords),
      };
    } catch {
      return fail("POLICY_UNAVAILABLE");
    }
  }
  function data(kind: Kind, input: unknown, p: FleetPolicy) {
    return kind === "vehicle"
      ? validateTransportVehicle(input, p.vehicle)
      : validateTransportDriver(input, p.driver);
  }
  function record(input: unknown, p: FleetPolicy): FleetRecord {
    const r = recordSchema.parse(input);
    if (r.createdAt > r.updatedAt) fail("FLEET_UNAVAILABLE");
    return { ...r, data: data(r.kind, r.data, p) };
  }
  async function actor(): Promise<Actor | null> {
    const identity = await deps.identity.getActor();
    return identity === null
      ? null
      : validateShipmentActor(
          identity.kind === "USER"
            ? { kind: "USER", userId: identity.authenticatedUserId }
            : { kind: "SYSTEM", serviceId: identity.executingServiceId },
          identity,
        );
  }
  async function authorize(
    who: Actor | null,
    action: FleetGrant["action"],
    kind: Kind,
    current: FleetRecord | null,
    proposedData: FleetRecord["data"] | null,
  ) {
    const parsed = grantSchema.safeParse(
      await deps.authorization.authorize(
        structuredClone({ actor: who, action, kind, record: current, proposedData }),
      ),
    );
    if (!parsed.success || parsed.data.action !== action) fail("FLEET_UNAVAILABLE");
    const g = parsed.data;
    if (current && current.providerId !== g.providerId) fail("FLEET_UNAVAILABLE");
    if (
      g.projection === "public" ? action !== "read" || g.includePrivate || g.includeHistory : !who
    )
      fail("FLEET_UNAVAILABLE");
    return g;
  }
  async function load(kind: Kind, recordId: string, p: FleetPolicy) {
    const r = record(await deps.repository.resolve(kind, recordId), p);
    if (r.id !== recordId || r.kind !== kind) fail("FLEET_UNAVAILABLE");
    return r;
  }
  async function history(current: FleetRecord, p: FleetPolicy, now: string) {
    const schema = z.strictObject({
      record: z.unknown(),
      actor: trackingActorSchema,
      action: z.enum(["register", "update"]),
      previousVersion: z.number().int().min(0),
      authorizationRevision: id,
      policyVersion: id,
      recordedAt: time,
    });
    const entries = z
      .array(schema)
      .max(p.maxHistoryRecords)
      .parse(await deps.repository.history(current.kind, current.id, current.version))
      .map((e) => ({ ...e, record: record(e.record, p) }))
      .sort((a, b) => a.record.version - b.record.version);
    let lastTime = current.createdAt;
    for (const [index, e] of entries.entries()) {
      if (
        e.record.id !== current.id ||
        e.record.kind !== current.kind ||
        e.record.providerId !== current.providerId ||
        e.record.createdAt !== current.createdAt ||
        e.record.version !== index + 1 ||
        e.previousVersion !== index ||
        e.action !== (index === 0 ? "register" : "update") ||
        e.record.updatedAt !== e.recordedAt ||
        e.recordedAt < lastTime ||
        e.recordedAt > now
      )
        fail("FLEET_UNAVAILABLE");
      lastTime = e.recordedAt;
    }
    if (
      entries.length !== current.version ||
      JSON.stringify(entries.at(-1)?.record) !== JSON.stringify(current)
    )
      fail("FLEET_UNAVAILABLE");
    return entries;
  }
  function project(r: FleetRecord, g: FleetGrant, now: string) {
    if (r.kind === "vehicle") {
      const d = r.data as TransportVehicleData;
      return {
        id: r.id,
        kind: r.kind,
        version: r.version,
        vehicleClass: d.vehicleClass,
        passengerCapacity: d.passengerCapacity,
        cargoCapacityKg: d.cargoCapacityKg,
        available: d.available && !d.maintenanceRestricted && !d.operationallyRestricted,
        ...(g.includePrivate
          ? {
              registrationNumber: d.registrationNumber,
              maintenanceRestricted: d.maintenanceRestricted,
              operationallyRestricted: d.operationallyRestricted,
              availabilityWindows: d.availabilityWindows,
              maintenanceWindows: d.maintenanceWindows,
              blockedWindows: d.blockedWindows,
              internalNotes: d.internalNotes,
            }
          : {}),
      };
    }
    const d = r.data as TransportDriverData;
    return {
      id: r.id,
      kind: r.kind,
      version: r.version,
      eligibleVehicleClasses: [...d.eligibleVehicleClasses],
      available: d.available && !d.operationallyRestricted && isDriverLicenseCurrent(d, now),
      ...(g.includePrivate
        ? {
            license: { ...d.license },
            operationallyRestricted: d.operationallyRestricted,
            availabilityWindows: d.availabilityWindows,
            blockedWindows: d.blockedWindows,
            internalNotes: d.internalNotes,
          }
        : {}),
    };
  }
  function replay(
    input: unknown,
    scope: FleetScope,
    canonical: string,
    request: Request,
    replayed: boolean,
    expected?: FleetReceipt["result"],
  ) {
    const parsed = receiptSchema.safeParse(input);
    if (!parsed.success || JSON.stringify(parsed.data.scope) !== JSON.stringify(scope))
      fail("FLEET_UNAVAILABLE");
    const r = parsed.data;
    if (r.canonicalRequest !== canonical) fail("IDEMPOTENCY_CONFLICT");
    if (
      r.result.kind !== request.kind ||
      r.result.version !== request.expectedVersion + 1 ||
      (request.recordId !== null && r.result.id !== request.recordId) ||
      (expected && JSON.stringify(r.result) !== JSON.stringify(expected))
    )
      fail("FLEET_UNAVAILABLE");
    return { ok: true as const, replayed, record: { ...r.result } };
  }
  return {
    async save(input: unknown) {
      try {
        const p = policy();
        const parsed = requestSchema.safeParse(input);
        if (!parsed.success) fail("INVALID_INPUT");
        const request = structuredClone(parsed.data);
        const now = time.parse(deps.clock.now());
        let proposed;
        try {
          proposed = data(request.kind, request.data, p);
        } catch {
          return fail("INVALID_INPUT");
        }
        const who = await actor();
        if (!who) fail("FLEET_UNAVAILABLE");
        const current =
          request.recordId === null ? null : await load(request.kind, request.recordId, p);
        const grant = await authorize(who, request.action, request.kind, current, proposed);
        const scope: FleetScope = {
          actor: who,
          providerId: grant.providerId,
          operation: "transport.fleet.v1",
          key: request.idempotencyKey,
        };
        const canonical = JSON.stringify({
          version: "fleet-command-v1",
          policyVersion: request.kind === "vehicle" ? p.vehicle.version : p.driver.version,
          kind: request.kind,
          action: request.action,
          recordId: request.recordId,
          expectedVersion: request.expectedVersion,
          data: proposed,
        });
        const receipt = await deps.repository.findReceipt(structuredClone(scope));
        if (receipt !== null) return replay(receipt, scope, canonical, request, true);
        if (current && current.version !== request.expectedVersion) fail("CONFLICT");
        if (
          request.kind === "driver" &&
          !isDriverLicenseCurrent(proposed as TransportDriverData, now)
        )
          fail("LICENSE_INVALID");
        if (current) await history(current, p, now);
        const next: FleetRecord = {
          id: current?.id ?? id.parse(await deps.identifiers.generateId(request.kind)),
          kind: request.kind,
          providerId: grant.providerId,
          version: request.expectedVersion + 1,
          createdAt: current?.createdAt ?? now,
          updatedAt: now,
          data: proposed,
        };
        const result = { id: next.id, kind: next.kind, version: next.version };
        const command: FleetCommit = {
          previous: current,
          record: next,
          authorization: { actor: who, grant },
          registrationUniqueness:
            request.kind === "vehicle"
              ? {
                  scope: p.vehicle.registrationUniqueness,
                  registrationNumber: (proposed as TransportVehicleData).registrationNumber,
                }
              : null,
          audit: {
            record: next,
            actor: who,
            action: request.action,
            previousVersion: request.expectedVersion,
            authorizationRevision: grant.revision,
            policyVersion: request.kind === "vehicle" ? p.vehicle.version : p.driver.version,
            recordedAt: now,
          },
          receipt: { scope, canonicalRequest: canonical, result },
        };
        const committed = await deps.repository.commit(structuredClone(command));
        if (committed.kind === "conflict") fail("CONFLICT");
        if (committed.kind === "duplicate-registration") fail("DUPLICATE_REGISTRATION");
        if (committed.kind !== "created" && committed.kind !== "existing")
          fail("FLEET_UNAVAILABLE");
        return replay(
          committed.receipt,
          scope,
          canonical,
          request,
          committed.kind === "existing",
          committed.kind === "created" ? result : undefined,
        );
      } catch (e) {
        return failure(e);
      }
    },
    async get(input: unknown) {
      try {
        const p = policy();
        const request = z.strictObject({ kind: kindSchema, recordId: id }).safeParse(input);
        if (!request.success) fail("INVALID_INPUT");
        const who = await actor();
        const current = await load(request.data.kind, request.data.recordId, p);
        const grant = await authorize(who, "read", current.kind, current, null);
        const now = time.parse(deps.clock.now());
        const rows = await history(current, p, now);
        return {
          ok: true as const,
          record: project(current, grant, now),
          ...(grant.includeHistory
            ? {
                history: rows.map((e) => ({
                  version: e.record.version,
                  action: e.action,
                  recordedAt: e.recordedAt,
                  record: project(e.record, grant, now),
                })),
              }
            : {}),
        };
      } catch (e) {
        return failure(e);
      }
    },
    async eligibility(input: unknown) {
      try {
        const p = policy();
        const parsed = z
          .strictObject({ vehicleId: id, driverId: id, window: transportWindowSchema })
          .safeParse(input);
        if (!parsed.success) fail("INVALID_INPUT");
        const request = parsed.data;
        const who = await actor();
        if (!who) fail("FLEET_UNAVAILABLE");
        const vehicle = await load("vehicle", request.vehicleId, p);
        await authorize(who, "eligibility", "vehicle", vehicle, null);
        const driver = await load("driver", request.driverId, p);
        await authorize(who, "eligibility", "driver", driver, null);
        const now = time.parse(deps.clock.now());
        if (request.window.start < now) fail("INVALID_INPUT");
        if (vehicle.updatedAt > now || driver.updatedAt > now) fail("FLEET_UNAVAILABLE");
        const v = vehicle.data as TransportVehicleData,
          d = driver.data as TransportDriverData;
        const checked = evaluateTransportAvailability(
          {
            providerId: vehicle.providerId,
            vehicleClass: v.vehicleClass,
            available: v.available,
            maintenanceRestricted: v.maintenanceRestricted,
            operationallyRestricted: v.operationallyRestricted,
            availabilityWindows: v.availabilityWindows,
            blockedWindows: v.blockedWindows,
            maintenanceWindows: v.maintenanceWindows,
          },
          {
            providerId: driver.providerId,
            eligibleVehicleClasses: d.eligibleVehicleClasses,
            available: d.available,
            operationallyRestricted: d.operationallyRestricted,
            availabilityWindows: d.availabilityWindows,
            blockedWindows: d.blockedWindows,
            licenseWindow: { start: d.license.validFrom, end: d.license.expiresAt },
          },
          request.window,
          p.scheduling,
        );
        return {
          ok: true as const,
          ...checked,
          versions: { vehicle: vehicle.version, driver: driver.version },
          policyVersion: p.scheduling.version,
        };
      } catch (e) {
        return failure(e);
      }
    },
  };
}
