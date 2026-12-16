import "server-only";
import { headers } from "next/headers";

import { auth } from "@/lib/auth";
import { trackingActorSchema } from "@/lib/domain/logistics-tracking";
import { prisma } from "@/lib/prisma";

import {
  createTransportFleetService,
  type FleetDependencies,
  type FleetPolicy,
  type FleetGrant,
  type FleetRecord,
} from "./transport-fleet";
import { transportFleetPrismaRepository } from "./transport-fleet-prisma";

type Actor = z.output<typeof trackingActorSchema>;
import { z } from "zod";

import { shipmentIdempotencyKeySchema } from "@/lib/domain/logistics";
import { trackingIdentifierSchema } from "@/lib/domain/logistics-tracking";
import {
  transportSchedulingPolicySchema,
  type TransportSchedulingPolicy,
} from "@/lib/domain/transport-availability";
import { driverDataSchema, type DriverPolicy } from "@/lib/domain/transport-driver";
import { vehicleDataSchema, type VehiclePolicy } from "@/lib/domain/transport-vehicle";

import { parseTransportDriverPolicy, parseTransportVehiclePolicy } from "./transport-policy-json";

const mutationFields = { idempotencyKey: shipmentIdempotencyKeySchema };
const updateFields = {
  ...mutationFields,
  recordId: trackingIdentifierSchema,
  expectedVersion: z.number().int().positive().max(2_147_483_646),
};
const registerVehicleSchema = vehicleDataSchema.extend(mutationFields);
const registerDriverSchema = driverDataSchema.extend(mutationFields);
const updateVehicleSchema = vehicleDataSchema.partial().extend(updateFields);
const updateDriverSchema = driverDataSchema.partial().extend(updateFields);

async function getPlatformSetting<T>(key: string): Promise<T | null> {
  const row = await prisma.platformSetting.findUnique({ where: { key } });
  if (!row) return null;
  return row.value as T;
}

async function getTransportVehiclePolicy(): Promise<VehiclePolicy | null> {
  const raw = await getPlatformSetting<VehiclePolicy>("transport.vehicle.policy");
  if (!raw) return null;
  try {
    return parseTransportVehiclePolicy(raw);
  } catch {
    return null;
  }
}

async function getTransportDriverPolicy(): Promise<DriverPolicy | null> {
  const raw = await getPlatformSetting<DriverPolicy>("transport.driver.policy");
  if (!raw) return null;
  try {
    return parseTransportDriverPolicy(raw);
  } catch {
    return null;
  }
}

async function getTransportSchedulingPolicy(): Promise<TransportSchedulingPolicy | null> {
  const raw = await getPlatformSetting<TransportSchedulingPolicy>("transport.scheduling.policy");
  if (!raw) return null;
  try {
    return transportSchedulingPolicySchema.parse(raw);
  } catch {
    return null;
  }
}

async function getFleetPolicy(): Promise<FleetPolicy | null> {
  const [vehicle, driver, scheduling] = await Promise.all([
    getTransportVehiclePolicy(),
    getTransportDriverPolicy(),
    getTransportSchedulingPolicy(),
  ]);
  if (!vehicle || !driver || !scheduling) return null;
  return {
    vehicle,
    driver,
    scheduling,
    maxHistoryRecords: 1000,
  };
}

async function getAuthenticatedActor(): Promise<{ userId: string; providerId: string } | null> {
  const session = await auth.api.getSession({ headers: await headers() });
  if (!session?.user) return null;
  const userId = session.user.id;

  const providerProfile = await prisma.providerProfile.findUnique({
    where: { userId },
    select: { id: true, status: true },
  });
  if (!providerProfile || providerProfile.status !== "APPROVED") return null;

  return { userId, providerId: providerProfile.id };
}

async function authorizeFleetAction(input: {
  actor: Actor | null;
  action: FleetGrant["action"];
  kind: "vehicle" | "driver";
  record: FleetRecord | null;
  proposedData: FleetRecord["data"] | null;
}): Promise<FleetGrant | null> {
  const authContext = await getAuthenticatedActor();
  if (!authContext) return null;

  const { providerId } = authContext;

  if (input.actor?.kind !== "USER" || input.actor.userId !== authContext.userId) return null;

  if (input.record && input.record.providerId !== providerId) return null;

  if (input.proposedData && "providerId" in input.proposedData) {
    const proposedProviderId = (input.proposedData as { providerId?: string }).providerId;
    if (proposedProviderId && proposedProviderId !== providerId) return null;
  }

  return {
    action: input.action,
    providerId,
    revision: "fleet-auth-v1",
    projection: "provider",
    includeHistory: true,
    includePrivate: true,
  };
}

function createIdGenerator() {
  return {
    async generateId(kind: "vehicle" | "driver"): Promise<string> {
      const prefix = kind === "vehicle" ? "vhc" : "drv";
      return `${prefix}_${crypto.randomUUID()}`;
    },
  };
}

function createClock() {
  return {
    now(): string {
      return new Date().toISOString();
    },
  };
}

export async function getTransportFleetService() {
  const policy = await getFleetPolicy();
  if (!policy) {
    throw new Error("Transport fleet policy unavailable");
  }

  const actorContext = await getAuthenticatedActor();
  if (!actorContext) {
    throw new Error("Unauthenticated or unauthorized provider");
  }

  const deps: FleetDependencies = {
    policy,
    identity: {
      getActor: async () => ({
        kind: "USER",
        authenticatedUserId: actorContext.userId,
      }),
    },
    authorization: {
      authorize: authorizeFleetAction,
    },
    identifiers: createIdGenerator(),
    clock: createClock(),
    repository: transportFleetPrismaRepository,
  };

  return createTransportFleetService(deps);
}

export async function registerVehicle(input: {
  registrationNumber: string;
  vehicleClass: string;
  passengerCapacity: number | null;
  cargoCapacityKg: string | null;
  available: boolean;
  maintenanceRestricted: boolean;
  operationallyRestricted: boolean;
  availabilityWindows: { start: string; end: string }[];
  blockedWindows: { start: string; end: string }[];
  maintenanceWindows: { start: string; end: string }[];
  internalNotes: string | null;
  idempotencyKey: string;
}) {
  const parsed = registerVehicleSchema.safeParse(input);
  if (!parsed.success) return { ok: false as const, code: "INVALID_INPUT" as const };
  input = parsed.data;
  let service;
  try {
    service = await getTransportFleetService();
  } catch {
    return { ok: false as const, code: "FLEET_UNAVAILABLE" as const };
  }
  const result = await service.save({
    kind: "vehicle",
    action: "register",
    recordId: null,
    expectedVersion: 0,
    idempotencyKey: input.idempotencyKey,
    data: {
      registrationNumber: input.registrationNumber,
      vehicleClass: input.vehicleClass,
      passengerCapacity: input.passengerCapacity,
      cargoCapacityKg: input.cargoCapacityKg,
      available: input.available,
      maintenanceRestricted: input.maintenanceRestricted,
      operationallyRestricted: input.operationallyRestricted,
      availabilityWindows: input.availabilityWindows,
      blockedWindows: input.blockedWindows,
      maintenanceWindows: input.maintenanceWindows,
      internalNotes: input.internalNotes,
    },
  });
  return result;
}

export async function registerDriver(input: {
  license: { number: string; issuer: string; validFrom: string; expiresAt: string };
  eligibleVehicleClasses: string[];
  available: boolean;
  operationallyRestricted: boolean;
  availabilityWindows: { start: string; end: string }[];
  blockedWindows: { start: string; end: string }[];
  internalNotes: string | null;
  idempotencyKey: string;
}) {
  const parsed = registerDriverSchema.safeParse(input);
  if (!parsed.success) return { ok: false as const, code: "INVALID_INPUT" as const };
  input = parsed.data;
  let service;
  try {
    service = await getTransportFleetService();
  } catch {
    return { ok: false as const, code: "FLEET_UNAVAILABLE" as const };
  }
  const result = await service.save({
    kind: "driver",
    action: "register",
    recordId: null,
    expectedVersion: 0,
    idempotencyKey: input.idempotencyKey,
    data: {
      license: input.license,
      eligibleVehicleClasses: input.eligibleVehicleClasses,
      available: input.available,
      operationallyRestricted: input.operationallyRestricted,
      availabilityWindows: input.availabilityWindows,
      blockedWindows: input.blockedWindows,
      internalNotes: input.internalNotes,
    },
  });
  return result;
}

export async function updateVehicle(input: {
  recordId: string;
  expectedVersion: number;
  registrationNumber?: string;
  vehicleClass?: string;
  passengerCapacity?: number | null;
  cargoCapacityKg?: string | null;
  available?: boolean;
  maintenanceRestricted?: boolean;
  operationallyRestricted?: boolean;
  availabilityWindows?: { start: string; end: string }[];
  blockedWindows?: { start: string; end: string }[];
  maintenanceWindows?: { start: string; end: string }[];
  internalNotes?: string | null;
  idempotencyKey: string;
}) {
  const parsed = updateVehicleSchema.safeParse(input);
  if (!parsed.success) return { ok: false as const, code: "INVALID_INPUT" as const };
  input = parsed.data;
  let service;
  try {
    service = await getTransportFleetService();
  } catch {
    return { ok: false as const, code: "FLEET_UNAVAILABLE" as const };
  }

  // First fetch the current record to get existing data
  const currentRecord = await transportFleetPrismaRepository.resolve("vehicle", input.recordId);
  if (!currentRecord) {
    return { ok: false as const, code: "FLEET_UNAVAILABLE" as const };
  }

  const currentData = currentRecord.data as {
    registrationNumber: string;
    vehicleClass: string;
    passengerCapacity: number | null;
    cargoCapacityKg: string | null;
    available: boolean;
    maintenanceRestricted: boolean;
    operationallyRestricted: boolean;
    availabilityWindows: { start: string; end: string }[];
    blockedWindows: { start: string; end: string }[];
    maintenanceWindows: { start: string; end: string }[];
    internalNotes: string | null;
  };

  const result = await service.save({
    kind: "vehicle",
    action: "update",
    recordId: input.recordId,
    expectedVersion: input.expectedVersion,
    idempotencyKey: input.idempotencyKey,
    data: {
      registrationNumber: input.registrationNumber ?? currentData.registrationNumber,
      vehicleClass: input.vehicleClass ?? currentData.vehicleClass,
      passengerCapacity: input.passengerCapacity ?? currentData.passengerCapacity,
      cargoCapacityKg: input.cargoCapacityKg ?? currentData.cargoCapacityKg,
      available: input.available ?? currentData.available,
      maintenanceRestricted: input.maintenanceRestricted ?? currentData.maintenanceRestricted,
      operationallyRestricted: input.operationallyRestricted ?? currentData.operationallyRestricted,
      availabilityWindows: input.availabilityWindows ?? currentData.availabilityWindows,
      blockedWindows: input.blockedWindows ?? currentData.blockedWindows,
      maintenanceWindows: input.maintenanceWindows ?? currentData.maintenanceWindows,
      internalNotes: input.internalNotes ?? currentData.internalNotes,
    },
  });
  return result;
}

export async function updateDriver(input: {
  recordId: string;
  expectedVersion: number;
  license?: { number: string; issuer: string; validFrom: string; expiresAt: string };
  eligibleVehicleClasses?: string[];
  available?: boolean;
  operationallyRestricted?: boolean;
  availabilityWindows?: { start: string; end: string }[];
  blockedWindows?: { start: string; end: string }[];
  internalNotes?: string | null;
  idempotencyKey: string;
}) {
  const parsed = updateDriverSchema.safeParse(input);
  if (!parsed.success) return { ok: false as const, code: "INVALID_INPUT" as const };
  input = parsed.data;
  let service;
  try {
    service = await getTransportFleetService();
  } catch {
    return { ok: false as const, code: "FLEET_UNAVAILABLE" as const };
  }

  // First fetch the current record to get existing data
  const currentRecord = await transportFleetPrismaRepository.resolve("driver", input.recordId);
  if (!currentRecord) {
    return { ok: false as const, code: "FLEET_UNAVAILABLE" as const };
  }

  const currentData = currentRecord.data as {
    license: { number: string; issuer: string; validFrom: string; expiresAt: string };
    eligibleVehicleClasses: string[];
    available: boolean;
    operationallyRestricted: boolean;
    availabilityWindows: { start: string; end: string }[];
    blockedWindows: { start: string; end: string }[];
    internalNotes: string | null;
  };

  const result = await service.save({
    kind: "driver",
    action: "update",
    recordId: input.recordId,
    expectedVersion: input.expectedVersion,
    idempotencyKey: input.idempotencyKey,
    data: {
      license: input.license ?? currentData.license,
      eligibleVehicleClasses: input.eligibleVehicleClasses ?? currentData.eligibleVehicleClasses,
      available: input.available ?? currentData.available,
      operationallyRestricted: input.operationallyRestricted ?? currentData.operationallyRestricted,
      availabilityWindows: input.availabilityWindows ?? currentData.availabilityWindows,
      blockedWindows: input.blockedWindows ?? currentData.blockedWindows,
      internalNotes: input.internalNotes ?? currentData.internalNotes,
    },
  });
  return result;
}
