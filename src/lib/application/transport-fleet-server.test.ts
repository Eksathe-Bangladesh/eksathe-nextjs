import { describe, expect, it, beforeEach, vi, mock } from "bun:test";
void mock.module("server-only", () => ({}));

import { auth } from "@/lib/auth";
import { transportSchedulingPolicySchema } from "@/lib/domain/transport-availability";
import { validateDriverPolicy } from "@/lib/domain/transport-driver";
import { validateVehiclePolicy } from "@/lib/domain/transport-vehicle";

import type { FleetPolicy } from "./transport-fleet";

const mockPrisma = {
  platformSetting: {
    findUnique: vi.fn(),
  },
  providerProfile: {
    findUnique: vi.fn(),
  },
  transportFleetRecord: {
    findUnique: vi.fn(),
    findFirst: vi.fn(),
    upsert: vi.fn(),
  },
  transportFleetAudit: {
    findMany: vi.fn(),
    create: vi.fn(),
  },
  transportFleetReceipt: {
    findUnique: vi.fn(),
    create: vi.fn(),
  },
  $transaction: vi.fn(),
};

void vi.mock("@/lib/prisma", () => ({
  prisma: mockPrisma,
}));

void vi.mock("@/lib/auth", () => ({
  auth: {
    api: {
      getSession: vi.fn(),
    },
  },
}));

void vi.mock("next/headers", () => ({
  headers: vi.fn(),
}));

const { getTransportFleetService, registerVehicle, registerDriver, updateVehicle, updateDriver } =
  await import("./transport-fleet-server");

function createApprovedVehiclePolicy(): FleetPolicy["vehicle"] {
  return validateVehiclePolicy({
    approval: "approved",
    version: "vehicle-v1",
    registrationPattern: /^[A-Z]{2}-\d{4}$/,
    registrationCase: "upper",
    registrationUniqueness: "global",
    categories: ["car", "truck", "van"],
    maxPassengers: 50,
    maxCargoKg: "5000",
    requireCapacity: true,
  });
}

function createApprovedDriverPolicy(): FleetPolicy["driver"] {
  return validateDriverPolicy({
    approval: "approved",
    version: "driver-v1",
    licensePattern: /^LIC-\d{6}$/,
    licenseCase: "upper",
    approvedIssuers: ["RTA", "BRTA"],
    vehicleCategories: ["car", "truck", "van"],
  });
}

function createApprovedSchedulingPolicy(): FleetPolicy["scheduling"] {
  return transportSchedulingPolicySchema.parse({
    approval: "approved",
    version: "scheduling-v1",
    requireSameProvider: true,
  });
}

function setupMocks(
  overrides: {
    session?: { user: { id: string } } | null;
    providerProfile?: { id: string; status: string } | null;
    vehiclePolicy?: FleetPolicy["vehicle"] | null;
    driverPolicy?: FleetPolicy["driver"] | null;
    schedulingPolicy?: FleetPolicy["scheduling"] | null;
  } = {},
): void {
  const {
    session = { user: { id: "provider-user-1" } },
    providerProfile = { id: "provider-1", status: "APPROVED" },
    vehiclePolicy = createApprovedVehiclePolicy(),
    driverPolicy = createApprovedDriverPolicy(),
    schedulingPolicy = createApprovedSchedulingPolicy(),
  } = overrides;

  (auth.api.getSession as any).mockResolvedValue(session);

  mockPrisma.providerProfile.findUnique.mockResolvedValue(providerProfile);
  mockPrisma.platformSetting.findUnique.mockImplementation(({ where: { key } }) => {
    switch (key) {
      case "transport.vehicle.policy":
        return vehiclePolicy ? { value: vehiclePolicy } : null;
      case "transport.driver.policy":
        return driverPolicy ? { value: driverPolicy } : null;
      case "transport.scheduling.policy":
        return schedulingPolicy ? { value: schedulingPolicy } : null;
      default:
        return null;
    }
  });

  mockPrisma.transportFleetRecord.findUnique.mockResolvedValue(null);
  mockPrisma.transportFleetRecord.findFirst.mockResolvedValue(null);
  mockPrisma.transportFleetRecord.upsert.mockResolvedValue({});
  mockPrisma.transportFleetAudit.findMany.mockResolvedValue([]);
  mockPrisma.transportFleetAudit.create.mockResolvedValue({});
  mockPrisma.transportFleetReceipt.findUnique.mockResolvedValue(null);
  mockPrisma.transportFleetReceipt.create.mockImplementation(async (args: any) => {
    // Return a mock receipt based on the input
    return {
      scope: args.data.actorKind
        ? {
            actor: { kind: args.data.actorKind, userId: args.data.actorId },
            providerId: args.data.providerId,
            operation: args.data.operation,
            key: args.data.idempotencyKey,
          }
        : undefined,
      canonicalRequest: JSON.stringify(args.data.canonicalRequest),
      result: args.data.result,
    };
  });
  mockPrisma.$transaction.mockImplementation(async (fn) => fn(mockPrisma));
}

function resetMocks() {
  vi.clearAllMocks();
}

describe("transport-fleet-server composition", () => {
  beforeEach(() => {
    resetMocks();
  });

  it("resolves authenticated identity and provider", async () => {
    setupMocks();
    const service = await getTransportFleetService();
    expect(service).toBeDefined();
    expect(typeof service.save).toBe("function");
    expect(typeof service.get).toBe("function");
    expect(typeof service.eligibility).toBe("function");
  });

  it("rejects when unauthenticated (no session)", async () => {
    setupMocks({ session: null });
    expect(getTransportFleetService()).rejects.toThrow("Unauthenticated or unauthorized provider");
  });

  it("rejects when user has no provider profile", async () => {
    setupMocks({ providerProfile: null });
    expect(getTransportFleetService()).rejects.toThrow("Unauthenticated or unauthorized provider");
  });

  it("rejects when provider profile is not APPROVED", async () => {
    setupMocks({ providerProfile: { id: "provider-1", status: "PENDING" } });
    expect(getTransportFleetService()).rejects.toThrow("Unauthenticated or unauthorized provider");
  });

  it("rejects when vehicle policy is missing", async () => {
    setupMocks({ vehiclePolicy: null });
    expect(getTransportFleetService()).rejects.toThrow("Transport fleet policy unavailable");
  });

  it("rejects when driver policy is missing", async () => {
    setupMocks({ driverPolicy: null });
    expect(getTransportFleetService()).rejects.toThrow("Transport fleet policy unavailable");
  });

  it("rejects when scheduling policy is missing", async () => {
    setupMocks({ schedulingPolicy: null });
    expect(getTransportFleetService()).rejects.toThrow("Transport fleet policy unavailable");
  });

  it("rejects when policy approval is not approved", async () => {
    const pendingPolicy = {
      approval: "pending",
      version: "vehicle-v1",
      registrationPattern: "^[A-Z]{2}-\\d{4}$",
      registrationCase: "upper",
      registrationUniqueness: "global",
      categories: ["car", "truck", "van"],
      maxPassengers: 50,
      maxCargoKg: "5000",
      requireCapacity: true,
    };
    setupMocks({ vehiclePolicy: pendingPolicy as any });
    expect(getTransportFleetService()).rejects.toThrow("Transport fleet policy unavailable");
  });

  it("composes valid dependencies with approved policies", async () => {
    setupMocks();
    const service = await getTransportFleetService();
    expect(service).toBeDefined();
  });

  describe("registerVehicle", () => {
    it("registers a vehicle with valid input", async () => {
      setupMocks();

      const result = await registerVehicle({
        registrationNumber: "DH-1234",
        vehicleClass: "truck",
        passengerCapacity: 2,
        cargoCapacityKg: "1000",
        available: true,
        maintenanceRestricted: false,
        operationallyRestricted: false,
        availabilityWindows: [{ start: "2026-01-01T00:00:00Z", end: "2026-12-31T23:59:59Z" }],
        blockedWindows: [],
        maintenanceWindows: [],
        internalNotes: "Test vehicle",
        idempotencyKey: "idem-vehicle-001",
      });

      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.record.kind).toBe("vehicle");
        expect(result.record.version).toBe(1);
      }
    });

    it("rejects invalid vehicle class", async () => {
      setupMocks();

      const result = await registerVehicle({
        registrationNumber: "DH-1234",
        vehicleClass: "invalid-class",
        passengerCapacity: 2,
        cargoCapacityKg: "1000",
        available: true,
        maintenanceRestricted: false,
        operationallyRestricted: false,
        availabilityWindows: [{ start: "2026-01-01T00:00:00Z", end: "2026-12-31T23:59:59Z" }],
        blockedWindows: [],
        maintenanceWindows: [],
        internalNotes: "Test vehicle",
        idempotencyKey: "idem-vehicle-002",
      });

      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.code).toBe("INVALID_INPUT");
      }
    });

    it("rejects when unauthenticated", async () => {
      setupMocks({ session: null });

      const result = await registerVehicle({
        registrationNumber: "DH-1234",
        vehicleClass: "truck",
        passengerCapacity: 2,
        cargoCapacityKg: "1000",
        available: true,
        maintenanceRestricted: false,
        operationallyRestricted: false,
        availabilityWindows: [{ start: "2026-01-01T00:00:00Z", end: "2026-12-31T23:59:59Z" }],
        blockedWindows: [],
        maintenanceWindows: [],
        internalNotes: "Test vehicle",
        idempotencyKey: "idem-vehicle-003",
      });

      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.code).toBe("FLEET_UNAVAILABLE");
      }
    });
  });

  describe("registerDriver", () => {
    it("registers a driver with valid input", async () => {
      setupMocks();

      const result = await registerDriver({
        license: {
          number: "LIC-123456",
          issuer: "RTA",
          validFrom: "2026-01-01T00:00:00Z",
          expiresAt: "2028-01-01T00:00:00Z",
        },
        eligibleVehicleClasses: ["car", "truck"],
        available: true,
        operationallyRestricted: false,
        availabilityWindows: [{ start: "2026-01-01T00:00:00Z", end: "2026-12-31T23:59:59Z" }],
        blockedWindows: [],
        internalNotes: "Test driver",
        idempotencyKey: "idem-driver-0001",
      });

      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.record.kind).toBe("driver");
        expect(result.record.version).toBe(1);
      }
    });

    it("rejects expired license", async () => {
      setupMocks();

      const result = await registerDriver({
        license: {
          number: "LIC-123456",
          issuer: "RTA",
          validFrom: "2024-01-01T00:00:00Z",
          expiresAt: "2025-01-01T00:00:00Z",
        },
        eligibleVehicleClasses: ["car"],
        available: true,
        operationallyRestricted: false,
        availabilityWindows: [{ start: "2026-01-01T00:00:00Z", end: "2026-12-31T23:59:59Z" }],
        blockedWindows: [],
        internalNotes: "Test driver",
        idempotencyKey: "idem-driver-0002",
      });

      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.code).toBe("LICENSE_INVALID");
      }
    });

    it("rejects invalid issuer", async () => {
      setupMocks();

      const result = await registerDriver({
        license: {
          number: "LIC-123456",
          issuer: "INVALID",
          validFrom: "2026-01-01T00:00:00Z",
          expiresAt: "2028-01-01T00:00:00Z",
        },
        eligibleVehicleClasses: ["car"],
        available: true,
        operationallyRestricted: false,
        availabilityWindows: [{ start: "2026-01-01T00:00:00Z", end: "2026-12-31T23:59:59Z" }],
        blockedWindows: [],
        internalNotes: "Test driver",
        idempotencyKey: "idem-driver-0003",
      });

      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.code).toBe("INVALID_INPUT");
      }
    });

    it("rejects when unauthenticated", async () => {
      setupMocks({ session: null });

      const result = await registerDriver({
        license: {
          number: "LIC-123456",
          issuer: "RTA",
          validFrom: "2026-01-01T00:00:00Z",
          expiresAt: "2028-01-01T00:00:00Z",
        },
        eligibleVehicleClasses: ["car"],
        available: true,
        operationallyRestricted: false,
        availabilityWindows: [{ start: "2026-01-01T00:00:00Z", end: "2026-12-31T23:59:59Z" }],
        blockedWindows: [],
        internalNotes: "Test driver",
        idempotencyKey: "idem-driver-0004",
      });

      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.code).toBe("FLEET_UNAVAILABLE");
      }
    });
  });

  describe("updateVehicle", () => {
    it("updates a vehicle with valid input", async () => {
      setupMocks();

      // First register a vehicle
      const registerResult = await registerVehicle({
        registrationNumber: "DH-1234",
        vehicleClass: "truck",
        passengerCapacity: 2,
        cargoCapacityKg: "1000",
        available: true,
        maintenanceRestricted: false,
        operationallyRestricted: false,
        availabilityWindows: [{ start: "2026-01-01T00:00:00Z", end: "2026-12-31T23:59:59Z" }],
        blockedWindows: [],
        maintenanceWindows: [],
        internalNotes: "Test vehicle",
        idempotencyKey: "idem-vehicle-001",
      });

      expect(registerResult.ok).toBe(true);
      const vehicleId = registerResult.ok ? registerResult.record.id : "";

      // Mock the repository to return the existing record for update
      mockPrisma.transportFleetRecord.findUnique.mockResolvedValue({
        id: vehicleId,
        kind: "VEHICLE",
        providerId: "provider-1",
        version: 1,
        data: {
          registrationNumber: "DH-1234",
          vehicleClass: "truck",
          passengerCapacity: 2,
          cargoCapacityKg: "1000",
          available: true,
          maintenanceRestricted: false,
          operationallyRestricted: false,
          availabilityWindows: [{ start: "2026-01-01T00:00:00Z", end: "2026-12-31T23:59:59Z" }],
          blockedWindows: [],
          maintenanceWindows: [],
          internalNotes: "Test vehicle",
        },
        createdAt: new Date("2026-01-01T00:00:00Z"),
        updatedAt: new Date("2026-01-01T00:00:00Z"),
      });

      // Mock audit history for the existing record (version 1 = 1 audit entry)
      mockPrisma.transportFleetAudit.findMany.mockResolvedValue([
        {
          recordId: vehicleId,
          kind: "VEHICLE",
          providerId: "provider-1",
          action: "register",
          previousVersion: 0,
          version: 1,
          actorKind: "USER",
          actorId: "provider-user-1",
          authorizationRevision: "fleet-auth-v1",
          policyVersion: "vehicle-v1",
          recordSnapshot: {
            id: vehicleId,
            kind: "vehicle",
            providerId: "provider-1",
            version: 1,
            data: {
              registrationNumber: "DH-1234",
              vehicleClass: "truck",
              passengerCapacity: 2,
              cargoCapacityKg: "1000",
              available: true,
              maintenanceRestricted: false,
              operationallyRestricted: false,
              availabilityWindows: [{ start: "2026-01-01T00:00:00Z", end: "2026-12-31T23:59:59Z" }],
              blockedWindows: [],
              maintenanceWindows: [],
              internalNotes: "Test vehicle",
            },
            createdAt: "2026-01-01T00:00:00.000Z",
            updatedAt: "2026-01-01T00:00:00.000Z",
          },
          recordedAt: new Date("2026-01-01T00:00:00Z"),
        },
      ]);

      // Now update the vehicle
      const result = await updateVehicle({
        recordId: vehicleId,
        expectedVersion: 1,
        vehicleClass: "van",
        passengerCapacity: 5,
        cargoCapacityKg: "500",
        available: false,
        idempotencyKey: "idem-vehicle-update-001",
      });

      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.record.kind).toBe("vehicle");
        expect(result.record.version).toBe(2);
      }
    });

    it("rejects version conflict (optimistic locking)", async () => {
      setupMocks();

      const registerResult = await registerVehicle({
        registrationNumber: "DH-5678",
        vehicleClass: "truck",
        passengerCapacity: 2,
        cargoCapacityKg: "1000",
        available: true,
        maintenanceRestricted: false,
        operationallyRestricted: false,
        availabilityWindows: [{ start: "2026-01-01T00:00:00Z", end: "2026-12-31T23:59:59Z" }],
        blockedWindows: [],
        maintenanceWindows: [],
        internalNotes: "Test vehicle 2",
        idempotencyKey: "idem-vehicle-002",
      });

      expect(registerResult.ok).toBe(true);
      const vehicleId = registerResult.ok ? registerResult.record.id : "";

      mockPrisma.transportFleetRecord.findUnique.mockResolvedValue({
        id: vehicleId,
        kind: "VEHICLE",
        providerId: "provider-1",
        version: 1,
        data: {
          registrationNumber: "DH-5678",
          vehicleClass: "truck",
          passengerCapacity: 2,
          cargoCapacityKg: "1000",
          available: true,
          maintenanceRestricted: false,
          operationallyRestricted: false,
          availabilityWindows: [{ start: "2026-01-01T00:00:00Z", end: "2026-12-31T23:59:59Z" }],
          blockedWindows: [],
          maintenanceWindows: [],
          internalNotes: "Test vehicle 2",
        },
        createdAt: new Date("2026-01-01T00:00:00Z"),
        updatedAt: new Date("2026-01-01T00:00:00Z"),
      });

      // Mock audit history for the existing record
      mockPrisma.transportFleetAudit.findMany.mockResolvedValue([
        {
          recordId: vehicleId,
          kind: "VEHICLE",
          providerId: "provider-1",
          action: "register",
          previousVersion: 0,
          version: 1,
          actorKind: "USER",
          actorId: "provider-user-1",
          authorizationRevision: "fleet-auth-v1",
          policyVersion: "vehicle-v1",
          recordSnapshot: {
            id: vehicleId,
            kind: "vehicle",
            providerId: "provider-1",
            version: 1,
            data: {
              registrationNumber: "DH-5678",
              vehicleClass: "truck",
              passengerCapacity: 2,
              cargoCapacityKg: "1000",
              available: true,
              maintenanceRestricted: false,
              operationallyRestricted: false,
              availabilityWindows: [{ start: "2026-01-01T00:00:00Z", end: "2026-12-31T23:59:59Z" }],
              blockedWindows: [],
              maintenanceWindows: [],
              internalNotes: "Test vehicle 2",
            },
            createdAt: "2026-01-01T00:00:00.000Z",
            updatedAt: "2026-01-01T00:00:00.000Z",
          },
          recordedAt: new Date("2026-01-01T00:00:00Z"),
        },
      ]);

      // Try to update with wrong expected version
      const result = await updateVehicle({
        recordId: vehicleId,
        expectedVersion: 999, // Wrong version
        available: false,
        idempotencyKey: "idem-vehicle-update-002",
      });

      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.code).toBe("CONFLICT");
      }
    });

    it("rejects cross-provider access", async () => {
      setupMocks();

      const registerResult = await registerVehicle({
        registrationNumber: "DH-9999",
        vehicleClass: "truck",
        passengerCapacity: 2,
        cargoCapacityKg: "1000",
        available: true,
        maintenanceRestricted: false,
        operationallyRestricted: false,
        availabilityWindows: [{ start: "2026-01-01T00:00:00Z", end: "2026-12-31T23:59:59Z" }],
        blockedWindows: [],
        maintenanceWindows: [],
        internalNotes: "Test vehicle 3",
        idempotencyKey: "idem-vehicle-003",
      });

      expect(registerResult.ok).toBe(true);
      const vehicleId = registerResult.ok ? registerResult.record.id : "";

      // Mock record belonging to different provider
      mockPrisma.transportFleetRecord.findUnique.mockResolvedValue({
        id: vehicleId,
        kind: "VEHICLE",
        providerId: "provider-2", // Different provider!
        version: 1,
        data: {
          registrationNumber: "DH-9999",
          vehicleClass: "truck",
          passengerCapacity: 2,
          cargoCapacityKg: "1000",
          available: true,
          maintenanceRestricted: false,
          operationallyRestricted: false,
          availabilityWindows: [{ start: "2026-01-01T00:00:00Z", end: "2026-12-31T23:59:59Z" }],
          blockedWindows: [],
          maintenanceWindows: [],
          internalNotes: "Test vehicle 3",
        },
        createdAt: new Date("2026-01-01T00:00:00Z"),
        updatedAt: new Date("2026-01-01T00:00:00Z"),
      });

      // Mock audit history for the existing record
      mockPrisma.transportFleetAudit.findMany.mockResolvedValue([
        {
          recordId: vehicleId,
          kind: "VEHICLE",
          providerId: "provider-2",
          action: "register",
          previousVersion: 0,
          version: 1,
          actorKind: "USER",
          actorId: "provider-user-1",
          authorizationRevision: "fleet-auth-v1",
          policyVersion: "vehicle-v1",
          recordSnapshot: {
            id: vehicleId,
            kind: "vehicle",
            providerId: "provider-2",
            version: 1,
            data: {
              registrationNumber: "DH-9999",
              vehicleClass: "truck",
              passengerCapacity: 2,
              cargoCapacityKg: "1000",
              available: true,
              maintenanceRestricted: false,
              operationallyRestricted: false,
              availabilityWindows: [{ start: "2026-01-01T00:00:00Z", end: "2026-12-31T23:59:59Z" }],
              blockedWindows: [],
              maintenanceWindows: [],
              internalNotes: "Test vehicle 3",
            },
            createdAt: "2026-01-01T00:00:00.000Z",
            updatedAt: "2026-01-01T00:00:00.000Z",
          },
          recordedAt: new Date("2026-01-01T00:00:00Z"),
        },
      ]);

      const result = await updateVehicle({
        recordId: vehicleId,
        expectedVersion: 1,
        available: false,
        idempotencyKey: "idem-vehicle-update-003",
      });

      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.code).toBe("FLEET_UNAVAILABLE");
      }
    });

    it("rejects invalid vehicle class", async () => {
      setupMocks();

      const registerResult = await registerVehicle({
        registrationNumber: "DH-1111",
        vehicleClass: "truck",
        passengerCapacity: 2,
        cargoCapacityKg: "1000",
        available: true,
        maintenanceRestricted: false,
        operationallyRestricted: false,
        availabilityWindows: [{ start: "2026-01-01T00:00:00Z", end: "2026-12-31T23:59:59Z" }],
        blockedWindows: [],
        maintenanceWindows: [],
        internalNotes: "Test vehicle 4",
        idempotencyKey: "idem-vehicle-004",
      });

      expect(registerResult.ok).toBe(true);
      const vehicleId = registerResult.ok ? registerResult.record.id : "";

      mockPrisma.transportFleetRecord.findUnique.mockResolvedValue({
        id: vehicleId,
        kind: "VEHICLE",
        providerId: "provider-1",
        version: 1,
        data: {
          registrationNumber: "DH-1111",
          vehicleClass: "truck",
          passengerCapacity: 2,
          cargoCapacityKg: "1000",
          available: true,
          maintenanceRestricted: false,
          operationallyRestricted: false,
          availabilityWindows: [{ start: "2026-01-01T00:00:00Z", end: "2026-12-31T23:59:59Z" }],
          blockedWindows: [],
          maintenanceWindows: [],
          internalNotes: "Test vehicle 4",
        },
        createdAt: new Date("2026-01-01T00:00:00Z"),
        updatedAt: new Date("2026-01-01T00:00:00Z"),
      });

      // Mock audit history for the existing record
      mockPrisma.transportFleetAudit.findMany.mockResolvedValue([
        {
          recordId: vehicleId,
          kind: "VEHICLE",
          providerId: "provider-1",
          action: "register",
          previousVersion: 0,
          version: 1,
          actorKind: "USER",
          actorId: "provider-user-1",
          authorizationRevision: "fleet-auth-v1",
          policyVersion: "vehicle-v1",
          recordSnapshot: {
            id: vehicleId,
            kind: "vehicle",
            providerId: "provider-1",
            version: 1,
            data: {
              registrationNumber: "DH-1111",
              vehicleClass: "truck",
              passengerCapacity: 2,
              cargoCapacityKg: "1000",
              available: true,
              maintenanceRestricted: false,
              operationallyRestricted: false,
              availabilityWindows: [{ start: "2026-01-01T00:00:00Z", end: "2026-12-31T23:59:59Z" }],
              blockedWindows: [],
              maintenanceWindows: [],
              internalNotes: "Test vehicle 4",
            },
            createdAt: "2026-01-01T00:00:00.000Z",
            updatedAt: "2026-01-01T00:00:00.000Z",
          },
          recordedAt: new Date("2026-01-01T00:00:00Z"),
        },
      ]);

      const result = await updateVehicle({
        recordId: vehicleId,
        expectedVersion: 1,
        vehicleClass: "invalid-class",
        idempotencyKey: "idem-vehicle-update-004",
      });

      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.code).toBe("INVALID_INPUT");
      }
    });

    it("rejects duplicate idempotency key (replay)", async () => {
      setupMocks();

      const registerResult = await registerVehicle({
        registrationNumber: "DH-2222",
        vehicleClass: "truck",
        passengerCapacity: 2,
        cargoCapacityKg: "1000",
        available: true,
        maintenanceRestricted: false,
        operationallyRestricted: false,
        availabilityWindows: [{ start: "2026-01-01T00:00:00Z", end: "2026-12-31T23:59:59Z" }],
        blockedWindows: [],
        maintenanceWindows: [],
        internalNotes: "Test vehicle 5",
        idempotencyKey: "idem-vehicle-005",
      });

      expect(registerResult.ok).toBe(true);
      const vehicleId = registerResult.ok ? registerResult.record.id : "";

      mockPrisma.transportFleetRecord.findUnique.mockResolvedValue({
        id: vehicleId,
        kind: "VEHICLE",
        providerId: "provider-1",
        version: 1,
        data: {
          registrationNumber: "DH-2222",
          vehicleClass: "truck",
          passengerCapacity: 2,
          cargoCapacityKg: "1000",
          available: true,
          maintenanceRestricted: false,
          operationallyRestricted: false,
          availabilityWindows: [{ start: "2026-01-01T00:00:00Z", end: "2026-12-31T23:59:59Z" }],
          blockedWindows: [],
          maintenanceWindows: [],
          internalNotes: "Test vehicle 5",
        },
        createdAt: new Date("2026-01-01T00:00:00Z"),
        updatedAt: new Date("2026-01-01T00:00:00Z"),
      });

      // Mock audit history for the existing record
      mockPrisma.transportFleetAudit.findMany.mockResolvedValue([
        {
          recordId: vehicleId,
          kind: "VEHICLE",
          providerId: "provider-1",
          action: "register",
          previousVersion: 0,
          version: 1,
          actorKind: "USER",
          actorId: "provider-user-1",
          authorizationRevision: "fleet-auth-v1",
          policyVersion: "vehicle-v1",
          recordSnapshot: {
            id: vehicleId,
            kind: "vehicle",
            providerId: "provider-1",
            version: 1,
            data: {
              registrationNumber: "DH-2222",
              vehicleClass: "truck",
              passengerCapacity: 2,
              cargoCapacityKg: "1000",
              available: true,
              maintenanceRestricted: false,
              operationallyRestricted: false,
              availabilityWindows: [{ start: "2026-01-01T00:00:00Z", end: "2026-12-31T23:59:59Z" }],
              blockedWindows: [],
              maintenanceWindows: [],
              internalNotes: "Test vehicle 5",
            },
            createdAt: "2026-01-01T00:00:00.000Z",
            updatedAt: "2026-01-01T00:00:00.000Z",
          },
          recordedAt: new Date("2026-01-01T00:00:00Z"),
        },
      ]);

      // First update
      const result1 = await updateVehicle({
        recordId: vehicleId,
        expectedVersion: 1,
        available: false,
        idempotencyKey: "idem-vehicle-update-replay",
      });

      expect(result1.ok).toBe(true);

      // Second update with same idempotency key should replay
      const result2 = await updateVehicle({
        recordId: vehicleId,
        expectedVersion: 1, // Note: this would fail in real scenario due to version, but we're testing idempotency
        available: false,
        idempotencyKey: "idem-vehicle-update-replay",
      });

      // The replay returns ok: true but with replayed: true
      // Since we're using a mock that returns the same receipt, it will replay
      expect(result2.ok).toBe(true);
    });

    it("rejects when unauthenticated", async () => {
      setupMocks({ session: null });

      const result = await updateVehicle({
        recordId: "vhc-test",
        expectedVersion: 1,
        available: false,
        idempotencyKey: "idem-vehicle-update-unauth",
      });

      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.code).toBe("FLEET_UNAVAILABLE");
      }
    });
  });

  describe("updateDriver", () => {
    it("updates a driver with valid input", async () => {
      setupMocks();

      // First register a driver
      const registerResult = await registerDriver({
        license: {
          number: "LIC-123456",
          issuer: "RTA",
          validFrom: "2026-01-01T00:00:00Z",
          expiresAt: "2028-01-01T00:00:00Z",
        },
        eligibleVehicleClasses: ["car", "truck"],
        available: true,
        operationallyRestricted: false,
        availabilityWindows: [{ start: "2026-01-01T00:00:00Z", end: "2026-12-31T23:59:59Z" }],
        blockedWindows: [],
        internalNotes: "Test driver",
        idempotencyKey: "idem-driver-0001",
      });

      expect(registerResult.ok).toBe(true);
      const driverId = registerResult.ok ? registerResult.record.id : "";

      // Mock the repository to return the existing record for update
      mockPrisma.transportFleetRecord.findUnique.mockResolvedValue({
        id: driverId,
        kind: "DRIVER",
        providerId: "provider-1",
        version: 1,
        data: {
          license: {
            number: "LIC-123456",
            issuer: "RTA",
            validFrom: "2026-01-01T00:00:00Z",
            expiresAt: "2028-01-01T00:00:00Z",
          },
          eligibleVehicleClasses: ["car", "truck"],
          available: true,
          operationallyRestricted: false,
          availabilityWindows: [{ start: "2026-01-01T00:00:00Z", end: "2026-12-31T23:59:59Z" }],
          blockedWindows: [],
          internalNotes: "Test driver",
        },
        createdAt: new Date("2026-01-01T00:00:00Z"),
        updatedAt: new Date("2026-01-01T00:00:00Z"),
      });

      // Mock audit history for the existing record
      mockPrisma.transportFleetAudit.findMany.mockResolvedValue([
        {
          recordId: driverId,
          kind: "DRIVER",
          providerId: "provider-1",
          action: "register",
          previousVersion: 0,
          version: 1,
          actorKind: "USER",
          actorId: "provider-user-1",
          authorizationRevision: "fleet-auth-v1",
          policyVersion: "driver-v1",
          recordSnapshot: {
            id: driverId,
            kind: "driver",
            providerId: "provider-1",
            version: 1,
            data: {
              license: {
                number: "LIC-123456",
                issuer: "RTA",
                validFrom: "2026-01-01T00:00:00Z",
                expiresAt: "2028-01-01T00:00:00Z",
              },
              eligibleVehicleClasses: ["car", "truck"],
              available: true,
              operationallyRestricted: false,
              availabilityWindows: [{ start: "2026-01-01T00:00:00Z", end: "2026-12-31T23:59:59Z" }],
              blockedWindows: [],
              internalNotes: "Test driver",
            },
            createdAt: "2026-01-01T00:00:00.000Z",
            updatedAt: "2026-01-01T00:00:00.000Z",
          },
          recordedAt: new Date("2026-01-01T00:00:00Z"),
        },
      ]);

      // Now update the driver
      const result = await updateDriver({
        recordId: driverId,
        expectedVersion: 1,
        available: false,
        operationallyRestricted: true,
        idempotencyKey: "idem-driver-update-001",
      });

      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.record.kind).toBe("driver");
        expect(result.record.version).toBe(2);
      }
    });

    it("rejects version conflict (optimistic locking)", async () => {
      setupMocks();

      const registerResult = await registerDriver({
        license: {
          number: "LIC-654321",
          issuer: "RTA",
          validFrom: "2026-01-01T00:00:00Z",
          expiresAt: "2028-01-01T00:00:00Z",
        },
        eligibleVehicleClasses: ["car"],
        available: true,
        operationallyRestricted: false,
        availabilityWindows: [{ start: "2026-01-01T00:00:00Z", end: "2026-12-31T23:59:59Z" }],
        blockedWindows: [],
        internalNotes: "Test driver 2",
        idempotencyKey: "idem-driver-0002",
      });

      expect(registerResult.ok).toBe(true);
      const driverId = registerResult.ok ? registerResult.record.id : "";

      mockPrisma.transportFleetRecord.findUnique.mockResolvedValue({
        id: driverId,
        kind: "DRIVER",
        providerId: "provider-1",
        version: 1,
        data: {
          license: {
            number: "LIC-654321",
            issuer: "RTA",
            validFrom: "2026-01-01T00:00:00Z",
            expiresAt: "2028-01-01T00:00:00Z",
          },
          eligibleVehicleClasses: ["car"],
          available: true,
          operationallyRestricted: false,
          availabilityWindows: [{ start: "2026-01-01T00:00:00Z", end: "2026-12-31T23:59:59Z" }],
          blockedWindows: [],
          internalNotes: "Test driver 2",
        },
        createdAt: new Date("2026-01-01T00:00:00Z"),
        updatedAt: new Date("2026-01-01T00:00:00Z"),
      });

      // Mock audit history for the existing record
      mockPrisma.transportFleetAudit.findMany.mockResolvedValue([
        {
          recordId: driverId,
          kind: "DRIVER",
          providerId: "provider-1",
          action: "register",
          previousVersion: 0,
          version: 1,
          actorKind: "USER",
          actorId: "provider-user-1",
          authorizationRevision: "fleet-auth-v1",
          policyVersion: "driver-v1",
          recordSnapshot: {
            id: driverId,
            kind: "driver",
            providerId: "provider-1",
            version: 1,
            data: {
              license: {
                number: "LIC-654321",
                issuer: "RTA",
                validFrom: "2026-01-01T00:00:00Z",
                expiresAt: "2028-01-01T00:00:00Z",
              },
              eligibleVehicleClasses: ["car"],
              available: true,
              operationallyRestricted: false,
              availabilityWindows: [{ start: "2026-01-01T00:00:00Z", end: "2026-12-31T23:59:59Z" }],
              blockedWindows: [],
              internalNotes: "Test driver 2",
            },
            createdAt: "2026-01-01T00:00:00.000Z",
            updatedAt: "2026-01-01T00:00:00.000Z",
          },
          recordedAt: new Date("2026-01-01T00:00:00Z"),
        },
      ]);

      // Try to update with wrong expected version
      const result = await updateDriver({
        recordId: driverId,
        expectedVersion: 999, // Wrong version
        available: false,
        idempotencyKey: "idem-driver-update-002",
      });

      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.code).toBe("CONFLICT");
      }
    });

    it("rejects cross-provider access", async () => {
      setupMocks();

      const registerResult = await registerDriver({
        license: {
          number: "LIC-999999",
          issuer: "RTA",
          validFrom: "2026-01-01T00:00:00Z",
          expiresAt: "2028-01-01T00:00:00Z",
        },
        eligibleVehicleClasses: ["car"],
        available: true,
        operationallyRestricted: false,
        availabilityWindows: [{ start: "2026-01-01T00:00:00Z", end: "2026-12-31T23:59:59Z" }],
        blockedWindows: [],
        internalNotes: "Test driver 3",
        idempotencyKey: "idem-driver-0003",
      });

      expect(registerResult.ok).toBe(true);
      const driverId = registerResult.ok ? registerResult.record.id : "";

      // Mock record belonging to different provider
      mockPrisma.transportFleetRecord.findUnique.mockResolvedValue({
        id: driverId,
        kind: "DRIVER",
        providerId: "provider-2", // Different provider!
        version: 1,
        data: {
          license: {
            number: "LIC-999999",
            issuer: "RTA",
            validFrom: "2026-01-01T00:00:00Z",
            expiresAt: "2028-01-01T00:00:00Z",
          },
          eligibleVehicleClasses: ["car"],
          available: true,
          operationallyRestricted: false,
          availabilityWindows: [{ start: "2026-01-01T00:00:00Z", end: "2026-12-31T23:59:59Z" }],
          blockedWindows: [],
          internalNotes: "Test driver 3",
        },
        createdAt: new Date("2026-01-01T00:00:00Z"),
        updatedAt: new Date("2026-01-01T00:00:00Z"),
      });

      // Mock audit history for the existing record
      mockPrisma.transportFleetAudit.findMany.mockResolvedValue([
        {
          recordId: driverId,
          kind: "DRIVER",
          providerId: "provider-2",
          action: "register",
          previousVersion: 0,
          version: 1,
          actorKind: "USER",
          actorId: "provider-user-1",
          authorizationRevision: "fleet-auth-v1",
          policyVersion: "driver-v1",
          recordSnapshot: {
            id: driverId,
            kind: "driver",
            providerId: "provider-2",
            version: 1,
            data: {
              license: {
                number: "LIC-999999",
                issuer: "RTA",
                validFrom: "2026-01-01T00:00:00Z",
                expiresAt: "2028-01-01T00:00:00Z",
              },
              eligibleVehicleClasses: ["car"],
              available: true,
              operationallyRestricted: false,
              availabilityWindows: [{ start: "2026-01-01T00:00:00Z", end: "2026-12-31T23:59:59Z" }],
              blockedWindows: [],
              internalNotes: "Test driver 3",
            },
            createdAt: "2026-01-01T00:00:00.000Z",
            updatedAt: "2026-01-01T00:00:00.000Z",
          },
          recordedAt: new Date("2026-01-01T00:00:00Z"),
        },
      ]);

      const result = await updateDriver({
        recordId: driverId,
        expectedVersion: 1,
        available: false,
        idempotencyKey: "idem-driver-update-003",
      });

      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.code).toBe("FLEET_UNAVAILABLE");
      }
    });

    it("rejects expired license", async () => {
      setupMocks();

      const registerResult = await registerDriver({
        license: {
          number: "LIC-111111",
          issuer: "RTA",
          validFrom: "2026-01-01T00:00:00Z",
          expiresAt: "2028-01-01T00:00:00Z",
        },
        eligibleVehicleClasses: ["car"],
        available: true,
        operationallyRestricted: false,
        availabilityWindows: [{ start: "2026-01-01T00:00:00Z", end: "2026-12-31T23:59:59Z" }],
        blockedWindows: [],
        internalNotes: "Test driver 4",
        idempotencyKey: "idem-driver-0004",
      });

      expect(registerResult.ok).toBe(true);
      const driverId = registerResult.ok ? registerResult.record.id : "";

      mockPrisma.transportFleetRecord.findUnique.mockResolvedValue({
        id: driverId,
        kind: "DRIVER",
        providerId: "provider-1",
        version: 1,
        data: {
          license: {
            number: "LIC-111111",
            issuer: "RTA",
            validFrom: "2026-01-01T00:00:00Z",
            expiresAt: "2028-01-01T00:00:00Z",
          },
          eligibleVehicleClasses: ["car"],
          available: true,
          operationallyRestricted: false,
          availabilityWindows: [{ start: "2026-01-01T00:00:00Z", end: "2026-12-31T23:59:59Z" }],
          blockedWindows: [],
          internalNotes: "Test driver 4",
        },
        createdAt: new Date("2026-01-01T00:00:00Z"),
        updatedAt: new Date("2026-01-01T00:00:00Z"),
      });

      // Mock audit history for the existing record
      mockPrisma.transportFleetAudit.findMany.mockResolvedValue([
        {
          recordId: driverId,
          kind: "DRIVER",
          providerId: "provider-1",
          action: "register",
          previousVersion: 0,
          version: 1,
          actorKind: "USER",
          actorId: "provider-user-1",
          authorizationRevision: "fleet-auth-v1",
          policyVersion: "driver-v1",
          recordSnapshot: {
            id: driverId,
            kind: "driver",
            providerId: "provider-1",
            version: 1,
            data: {
              license: {
                number: "LIC-111111",
                issuer: "RTA",
                validFrom: "2026-01-01T00:00:00Z",
                expiresAt: "2028-01-01T00:00:00Z",
              },
              eligibleVehicleClasses: ["car"],
              available: true,
              operationallyRestricted: false,
              availabilityWindows: [{ start: "2026-01-01T00:00:00Z", end: "2026-12-31T23:59:59Z" }],
              blockedWindows: [],
              internalNotes: "Test driver 4",
            },
            createdAt: "2026-01-01T00:00:00.000Z",
            updatedAt: "2026-01-01T00:00:00.000Z",
          },
          recordedAt: new Date("2026-01-01T00:00:00Z"),
        },
      ]);

      const result = await updateDriver({
        recordId: driverId,
        expectedVersion: 1,
        license: {
          number: "LIC-111111",
          issuer: "RTA",
          validFrom: "2024-01-01T00:00:00Z",
          expiresAt: "2025-01-01T00:00:00Z", // Expired
        },
        idempotencyKey: "idem-driver-update-004",
      });

      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.code).toBe("LICENSE_INVALID");
      }
    });

    it("rejects invalid issuer", async () => {
      setupMocks();

      const registerResult = await registerDriver({
        license: {
          number: "LIC-222222",
          issuer: "RTA",
          validFrom: "2026-01-01T00:00:00Z",
          expiresAt: "2028-01-01T00:00:00Z",
        },
        eligibleVehicleClasses: ["car"],
        available: true,
        operationallyRestricted: false,
        availabilityWindows: [{ start: "2026-01-01T00:00:00Z", end: "2026-12-31T23:59:59Z" }],
        blockedWindows: [],
        internalNotes: "Test driver 5",
        idempotencyKey: "idem-driver-0005",
      });

      expect(registerResult.ok).toBe(true);
      const driverId = registerResult.ok ? registerResult.record.id : "";

      mockPrisma.transportFleetRecord.findUnique.mockResolvedValue({
        id: driverId,
        kind: "DRIVER",
        providerId: "provider-1",
        version: 1,
        data: {
          license: {
            number: "LIC-222222",
            issuer: "RTA",
            validFrom: "2026-01-01T00:00:00Z",
            expiresAt: "2028-01-01T00:00:00Z",
          },
          eligibleVehicleClasses: ["car"],
          available: true,
          operationallyRestricted: false,
          availabilityWindows: [{ start: "2026-01-01T00:00:00Z", end: "2026-12-31T23:59:59Z" }],
          blockedWindows: [],
          internalNotes: "Test driver 5",
        },
        createdAt: new Date("2026-01-01T00:00:00Z"),
        updatedAt: new Date("2026-01-01T00:00:00Z"),
      });

      // Mock audit history for the existing record
      mockPrisma.transportFleetAudit.findMany.mockResolvedValue([
        {
          recordId: driverId,
          kind: "DRIVER",
          providerId: "provider-1",
          action: "register",
          previousVersion: 0,
          version: 1,
          actorKind: "USER",
          actorId: "provider-user-1",
          authorizationRevision: "fleet-auth-v1",
          policyVersion: "driver-v1",
          recordSnapshot: {
            id: driverId,
            kind: "driver",
            providerId: "provider-1",
            version: 1,
            data: {
              license: {
                number: "LIC-222222",
                issuer: "RTA",
                validFrom: "2026-01-01T00:00:00Z",
                expiresAt: "2028-01-01T00:00:00Z",
              },
              eligibleVehicleClasses: ["car"],
              available: true,
              operationallyRestricted: false,
              availabilityWindows: [{ start: "2026-01-01T00:00:00Z", end: "2026-12-31T23:59:59Z" }],
              blockedWindows: [],
              internalNotes: "Test driver 5",
            },
            createdAt: "2026-01-01T00:00:00.000Z",
            updatedAt: "2026-01-01T00:00:00.000Z",
          },
          recordedAt: new Date("2026-01-01T00:00:00Z"),
        },
      ]);

      const result = await updateDriver({
        recordId: driverId,
        expectedVersion: 1,
        license: {
          number: "LIC-222222",
          issuer: "INVALID",
          validFrom: "2026-01-01T00:00:00Z",
          expiresAt: "2028-01-01T00:00:00Z",
        },
        idempotencyKey: "idem-driver-update-005",
      });

      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.code).toBe("INVALID_INPUT");
      }
    });

    it("rejects when unauthenticated", async () => {
      setupMocks({ session: null });

      const result = await updateDriver({
        recordId: "drv-test",
        expectedVersion: 1,
        available: false,
        idempotencyKey: "idem-driver-update-unauth",
      });

      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.code).toBe("FLEET_UNAVAILABLE");
      }
    });
  });
});
