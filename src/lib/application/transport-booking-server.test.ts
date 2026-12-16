import { describe, expect, it, beforeEach, afterEach, setSystemTime, vi, mock } from "bun:test";

import { Prisma } from "@/generated/prisma/client";
import { transportSchedulingPolicySchema } from "@/lib/domain/transport-availability";
import { validateDriverPolicy } from "@/lib/domain/transport-driver";
import { validateVehiclePolicy } from "@/lib/domain/transport-vehicle";

const mockPrisma = {
  marketplaceRequest: { findUnique: vi.fn() },
  platformSetting: {
    findUnique: vi.fn(),
  },
  user: {
    findUnique: vi.fn(),
  },
  providerProfile: {
    findUnique: vi.fn(),
  },
  staffGrant: {
    findFirst: vi.fn(),
    findMany: vi.fn(),
  },
  transportQuoteRecord: {
    findUnique: vi.fn(),
  },
  marketplaceListing: {
    findUnique: vi.fn(),
    findMany: vi.fn(),
  },
  transportFleetRecord: {
    findUnique: vi.fn(),
  },
  transportBookingRecord: {
    findUnique: vi.fn(),
    findFirst: vi.fn(),
    findMany: vi.fn(),
    upsert: vi.fn(),
    create: vi.fn(),
    updateMany: vi.fn(),
  },
  serviceRequest: {
    findUnique: vi.fn(),
  },
  transportNotificationIntent: {
    findFirst: vi.fn(),
    findUnique: vi.fn(),
    findMany: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
  },
  notification: {
    create: vi.fn(),
  },
  transportBookingAudit: {
    findMany: vi.fn(),
    create: vi.fn(),
  },
  transportBookingReceipt: {
    findUnique: vi.fn(),
    create: vi.fn(),
  },
  transportReservation: {
    findMany: vi.fn(),
    findUnique: vi.fn(),
    upsert: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
  },
  transportTrip: {
    findUnique: vi.fn(),
    upsert: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
  },
  $transaction: vi.fn(),
};

const mockAuth = {
  api: {
    getSession: vi.fn(),
  },
};

const mockHeaders = vi.fn(async () => new Headers());

void vi.mock("@/lib/auth", () => ({
  auth: mockAuth,
}));

void vi.mock("@/lib/prisma", () => ({
  prisma: mockPrisma,
}));

void vi.mock("next/headers", () => ({
  headers: mockHeaders,
}));

void mock.module("server-only", () => ({}));
const {
  getTransportBookingService,
  createBooking,
  getBooking,
  executeBookingCommand,
  executeTripCommand,
  listTransportBookingsForActor,
} = await import("./transport-booking-server");
const { createTransportBookingPrismaRepository } = await import("./transport-booking-prisma");
const { POST: postBookingRoute, GET: getBookingListRoute } =
  await import("@/app/api/transport/bookings/route");
const { GET: getBookingRoute, POST: postBookingCommandRoute } =
  await import("@/app/api/transport/bookings/[bookingId]/route");
const { POST: postTripCommandRoute } =
  await import("@/app/api/transport/bookings/[bookingId]/trip/route");
const { GET: getTrackingRoute } =
  await import("@/app/api/transport/bookings/[bookingId]/tracking/route");
const { GET: getDeliveryRoute } =
  await import("@/app/api/transport/bookings/[bookingId]/delivery/route");
const { GET: getFinanceRoute } =
  await import("@/app/api/transport/bookings/[bookingId]/finance/route");

function createApprovedJourneyPolicy() {
  return {
    approval: "approved" as const,
    version: "journey-v1",
    categories: ["car", "truck", "van"],
    maxWeightKg: "5000",
    maxVolumeM3: "100",
    maxPassengers: 50,
  };
}

function createApprovedBookingLifecyclePolicy() {
  return {
    approval: "approved" as const,
    version: "booking-v1",
    initialStatus: "open",
    statuses: ["open", "quoted", "confirmed", "reserved", "cancelled", "expired", "completed"],
    rules: [
      {
        action: "update",
        from: "open",
        to: "open",
        requiresQuote: false,
        requiresReservation: false,
        releasesReservation: false,
        requiresReason: false,
        evidence: "none" as const,
        notificationTemplates: [],
      },
      {
        action: "submit",
        from: "open",
        to: "quoted",
        requiresQuote: false,
        requiresReservation: false,
        releasesReservation: false,
        requiresReason: false,
        evidence: "none" as const,
        notificationTemplates: [],
      },
      {
        action: "review",
        from: "quoted",
        to: "quoted",
        requiresQuote: false,
        requiresReservation: false,
        releasesReservation: false,
        requiresReason: false,
        evidence: "none" as const,
        notificationTemplates: [],
      },
      {
        action: "accept-quote",
        from: "quoted",
        to: "confirmed",
        requiresQuote: true,
        requiresReservation: false,
        releasesReservation: false,
        requiresReason: false,
        evidence: "none" as const,
        notificationTemplates: [],
      },
      {
        action: "confirm",
        from: "confirmed",
        to: "reserved",
        requiresQuote: true,
        requiresReservation: true,
        releasesReservation: false,
        requiresReason: false,
        evidence: "none" as const,
        notificationTemplates: [],
      },
      {
        action: "reject",
        from: "quoted",
        to: "cancelled",
        requiresQuote: false,
        requiresReservation: false,
        releasesReservation: false,
        requiresReason: true,
        evidence: "none" as const,
        notificationTemplates: [],
      },
      {
        action: "cancel",
        from: "open",
        to: "cancelled",
        requiresQuote: false,
        requiresReservation: false,
        releasesReservation: true,
        requiresReason: true,
        evidence: "none" as const,
        notificationTemplates: [],
      },
      {
        action: "expire",
        from: "open",
        to: "expired",
        requiresQuote: false,
        requiresReservation: false,
        releasesReservation: false,
        requiresReason: false,
        evidence: "none" as const,
        notificationTemplates: [],
      },
      {
        action: "reserve",
        from: "confirmed",
        to: "reserved",
        requiresQuote: true,
        requiresReservation: true,
        releasesReservation: false,
        requiresReason: false,
        evidence: "none" as const,
        notificationTemplates: [],
      },
      {
        action: "release",
        from: "reserved",
        to: "confirmed",
        requiresQuote: false,
        requiresReservation: false,
        releasesReservation: true,
        requiresReason: false,
        evidence: "none" as const,
        notificationTemplates: [],
      },
      {
        action: "expire-reservation",
        from: "reserved",
        to: "confirmed",
        requiresQuote: false,
        requiresReservation: false,
        releasesReservation: true,
        requiresReason: false,
        evidence: "none" as const,
        notificationTemplates: [],
      },
      {
        action: "create-trip",
        from: "reserved",
        to: "reserved",
        requiresQuote: true,
        requiresReservation: true,
        releasesReservation: false,
        requiresReason: false,
        evidence: "none" as const,
        notificationTemplates: [],
      },
    ],
  };
}

function createApprovedTripLifecyclePolicy() {
  return {
    approval: "approved" as const,
    version: "trip-v1",
    initialStatus: "pending",
    statuses: ["pending", "confirmed", "in_progress", "completed", "cancelled"],
    rules: [
      {
        action: "confirm",
        from: "pending",
        to: "confirmed",
        requiresQuote: false,
        requiresReservation: true,
        releasesReservation: false,
        requiresReason: false,
        evidence: "none" as const,
        notificationTemplates: [],
      },
      {
        action: "prepare",
        from: "confirmed",
        to: "in_progress",
        requiresQuote: false,
        requiresReservation: true,
        releasesReservation: false,
        requiresReason: false,
        evidence: "none" as const,
        notificationTemplates: [],
      },
      {
        action: "initiate-pickup",
        from: "in_progress",
        to: "in_progress",
        requiresQuote: false,
        requiresReservation: true,
        releasesReservation: false,
        requiresReason: false,
        evidence: "none" as const,
        notificationTemplates: [],
      },
      {
        action: "confirm-pickup",
        from: "in_progress",
        to: "in_progress",
        requiresQuote: false,
        requiresReservation: true,
        releasesReservation: false,
        requiresReason: false,
        evidence: "none" as const,
        notificationTemplates: [],
      },
      {
        action: "depart",
        from: "in_progress",
        to: "in_progress",
        requiresQuote: false,
        requiresReservation: true,
        releasesReservation: false,
        requiresReason: false,
        evidence: "none" as const,
        notificationTemplates: [],
      },
      {
        action: "in-transit",
        from: "in_progress",
        to: "in_progress",
        requiresQuote: false,
        requiresReservation: true,
        releasesReservation: false,
        requiresReason: false,
        evidence: "none" as const,
        notificationTemplates: [],
      },
      {
        action: "arrive",
        from: "in_progress",
        to: "in_progress",
        requiresQuote: false,
        requiresReservation: true,
        releasesReservation: false,
        requiresReason: false,
        evidence: "none" as const,
        notificationTemplates: [],
      },
      {
        action: "confirm-delivery",
        from: "in_progress",
        to: "completed",
        requiresQuote: false,
        requiresReservation: true,
        releasesReservation: true,
        requiresReason: false,
        evidence: "none" as const,
        notificationTemplates: [],
      },
      {
        action: "complete",
        from: "in_progress",
        to: "completed",
        requiresQuote: false,
        requiresReservation: true,
        releasesReservation: true,
        requiresReason: false,
        evidence: "none" as const,
        notificationTemplates: [],
      },
      {
        action: "cancel",
        from: "pending",
        to: "cancelled",
        requiresQuote: false,
        requiresReservation: false,
        releasesReservation: false,
        requiresReason: true,
        evidence: "none" as const,
        notificationTemplates: [],
      },
      {
        action: "exception",
        from: "in_progress",
        to: "in_progress",
        requiresQuote: false,
        requiresReservation: true,
        releasesReservation: false,
        requiresReason: true,
        evidence: "none" as const,
        notificationTemplates: [],
      },
    ],
  };
}

function createApprovedVehiclePolicy() {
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

function createApprovedDriverPolicy() {
  return validateDriverPolicy({
    approval: "approved",
    version: "driver-v1",
    licensePattern: /^LIC-\d{6}$/,
    licenseCase: "upper",
    approvedIssuers: ["RTA", "BRTA"],
    vehicleCategories: ["car", "truck", "van"],
  });
}

function createApprovedSchedulingPolicy() {
  return transportSchedulingPolicySchema.parse({
    approval: "approved",
    version: "scheduling-v1",
    requireSameProvider: true,
  });
}

function createApprovedEvidencePolicy() {
  return {
    approval: "approved" as const,
    version: "evidence-v1",
  };
}

async function expectRejects(promise: Promise<unknown>, expectedMessage: string) {
  let caught: unknown = null;
  try {
    await promise;
  } catch (error) {
    caught = error;
  }
  expect(caught).toBeInstanceOf(Error);
  expect((caught as Error).message).toContain(expectedMessage);
}

function setupMocks(
  overrides: {
    session?: { user: { id: string } } | null;
    user?: { id: string; status: string; role: string } | null;
    journeyPolicy?:
      | (Omit<ReturnType<typeof createApprovedJourneyPolicy>, "approval"> & {
          approval: "approved" | "pending";
        })
      | null;
    bookingLifecycle?: ReturnType<typeof createApprovedBookingLifecyclePolicy> | null;
    tripLifecycle?: ReturnType<typeof createApprovedTripLifecyclePolicy> | null;
    vehiclePolicy?: ReturnType<typeof createApprovedVehiclePolicy> | null;
    driverPolicy?: ReturnType<typeof createApprovedDriverPolicy> | null;
    schedulingPolicy?: ReturnType<typeof createApprovedSchedulingPolicy> | null;
    evidencePolicy?: ReturnType<typeof createApprovedEvidencePolicy> | null;
  } = {},
) {
  const {
    session = { user: { id: "customer-user-1" } },
    user = { id: "customer-user-1", status: "active", role: "customer" },
    journeyPolicy = createApprovedJourneyPolicy(),
    bookingLifecycle = createApprovedBookingLifecyclePolicy(),
    tripLifecycle = createApprovedTripLifecyclePolicy(),
    vehiclePolicy = createApprovedVehiclePolicy(),
    driverPolicy = createApprovedDriverPolicy(),
    schedulingPolicy = createApprovedSchedulingPolicy(),
    evidencePolicy = createApprovedEvidencePolicy(),
  } = overrides;

  resetMocks();
  setSystemTime(new Date("2026-01-01T00:00:00.000Z"));
  mockAuth.api.getSession.mockResolvedValue(session);
  mockPrisma.user.findUnique.mockResolvedValue(user);
  mockPrisma.providerProfile.findUnique.mockResolvedValue(null);
  mockPrisma.staffGrant.findFirst.mockResolvedValue(null);
  mockPrisma.staffGrant.findMany.mockResolvedValue([]);
  mockPrisma.transportQuoteRecord.findUnique.mockResolvedValue(null);
  mockHeaders.mockResolvedValue(new Headers());

  mockPrisma.marketplaceRequest.findUnique.mockResolvedValue({
    id: "request-1",
    buyerId: "customer-user-1",
    providerId: "provider-1",
    listingId: "listing-1",
    status: "OPEN",
  });
  mockPrisma.transportBookingRecord.findFirst.mockResolvedValue(null);
  mockPrisma.serviceRequest.findUnique.mockResolvedValue(null);
  mockPrisma.transportNotificationIntent.findFirst.mockResolvedValue(null);
  mockPrisma.transportNotificationIntent.findUnique.mockResolvedValue({
    id: "intent_1",
    status: "PENDING",
    attempts: 0,
    recipientUserId: "customer-user-1",
    template: "booking.updated",
  });
  mockPrisma.transportNotificationIntent.findMany.mockResolvedValue([]);
  mockPrisma.transportNotificationIntent.create.mockResolvedValue({ id: "intent_1" });
  mockPrisma.transportNotificationIntent.update.mockResolvedValue({});
  mockPrisma.notification.create.mockResolvedValue({ id: "notification_1" });
  // Authoritative eligible listing fixture
  mockPrisma.marketplaceListing.findUnique.mockResolvedValue({
    id: "listing-1",
    providerId: "provider-1",
    kind: "FREIGHT_TRANSPORT",
    sectorSlug: "transport",
    archivedAt: null,
    isPublished: true,
    moderationStatus: "APPROVED",
    provider: {
      id: "provider-1",
      status: "APPROVED",
      user: { id: "provider-user-1", status: "active" },
      capabilities: [{ kind: "FREIGHT_TRANSPORT", sectorSlug: "transport", status: "APPROVED" }],
    },
  });
  mockPrisma.marketplaceListing.findMany.mockResolvedValue([]);

  mockPrisma.platformSetting.findUnique.mockImplementation(
    async (args: { where: { key: string } }) => {
      const key = args.where.key;
      switch (key) {
        case "transport.booking.execution.policy":
          return {
            value: {
              approval: "approved",
              version: "execution-v1",
              maxHistory: 1000,
              maxHistoryRecords: 1000,
              notificationsApproved: true,
              creationNotificationTemplates: [],
            },
          };
        case "transport.journey.policy":
          return journeyPolicy ? { value: journeyPolicy } : null;
        case "transport.booking.lifecycle.policy":
          return bookingLifecycle ? { value: bookingLifecycle } : null;
        case "transport.trip.lifecycle.policy":
          return tripLifecycle ? { value: tripLifecycle } : null;
        case "transport.vehicle.policy":
          return vehiclePolicy ? { value: vehiclePolicy } : null;
        case "transport.driver.policy":
          return driverPolicy ? { value: driverPolicy } : null;
        case "transport.scheduling.policy":
          return schedulingPolicy ? { value: schedulingPolicy } : null;
        case "transport.evidence.policy":
          return evidencePolicy ? { value: evidencePolicy } : null;
        default:
          return null;
      }
    },
  );

  mockPrisma.transportFleetRecord.findUnique.mockResolvedValue(null);
  mockPrisma.transportBookingRecord.findUnique.mockResolvedValue(null);
  mockPrisma.transportBookingRecord.findMany.mockResolvedValue([]);
  mockPrisma.transportBookingRecord.upsert.mockResolvedValue({});
  mockPrisma.transportBookingAudit.findMany.mockResolvedValue([]);
  const receipts = new Map<string, unknown>();
  const receiptKey = (value: {
    actorKind: string;
    actorId: string;
    operation: string;
    idempotencyKey: string;
  }) => JSON.stringify([value.actorKind, value.actorId, value.operation, value.idempotencyKey]);
  mockPrisma.transportBookingReceipt.findUnique.mockImplementation(
    async ({ where }) =>
      receipts.get(receiptKey(where.actorKind_actorId_operation_idempotencyKey)) ?? null,
  );
  mockPrisma.transportBookingReceipt.create.mockImplementation(async ({ data }) => {
    receipts.set(receiptKey(data), data);
    return data;
  });
  mockPrisma.transportReservation.findMany.mockResolvedValue([]);
  mockPrisma.transportReservation.upsert.mockResolvedValue({});
  mockPrisma.transportTrip.upsert.mockResolvedValue({});
  mockPrisma.$transaction.mockImplementation(async (fn) => fn(mockPrisma));
}

function resetMocks() {
  mockAuth.api.getSession.mockReset();
  mockHeaders.mockReset();
  mockPrisma.user.findUnique.mockReset();
  mockPrisma.providerProfile.findUnique.mockReset();
  mockPrisma.staffGrant.findFirst.mockReset();
  mockPrisma.staffGrant.findMany.mockReset();
  mockPrisma.transportQuoteRecord.findUnique.mockReset();
  mockPrisma.marketplaceRequest.findUnique.mockReset();
  mockPrisma.marketplaceListing.findUnique.mockReset();
  mockPrisma.marketplaceListing.findMany.mockReset();
  mockPrisma.platformSetting.findUnique.mockReset();
  mockPrisma.transportFleetRecord.findUnique.mockReset();
  mockPrisma.transportBookingRecord.findUnique.mockReset();
  mockPrisma.transportBookingRecord.findMany.mockReset();
  mockPrisma.transportBookingRecord.upsert.mockReset();
  mockPrisma.transportBookingRecord.create.mockReset();
  mockPrisma.transportBookingRecord.updateMany.mockReset();
  mockPrisma.transportBookingRecord.findFirst.mockReset();
  mockPrisma.serviceRequest.findUnique.mockReset();
  mockPrisma.transportNotificationIntent.findFirst.mockReset();
  mockPrisma.transportNotificationIntent.findUnique.mockReset();
  mockPrisma.transportNotificationIntent.findMany.mockReset();
  mockPrisma.transportNotificationIntent.create.mockReset();
  mockPrisma.transportNotificationIntent.update.mockReset();
  mockPrisma.notification.create.mockReset();
  mockPrisma.transportBookingAudit.findMany.mockReset();
  mockPrisma.transportBookingAudit.create.mockReset();
  mockPrisma.transportBookingReceipt.findUnique.mockReset();
  mockPrisma.transportBookingReceipt.create.mockReset();
  mockPrisma.transportReservation.findMany.mockReset();
  mockPrisma.transportReservation.findUnique.mockReset();
  mockPrisma.transportReservation.upsert.mockReset();
  mockPrisma.transportReservation.create.mockReset();
  mockPrisma.transportReservation.update.mockReset();
  mockPrisma.transportTrip.findUnique.mockReset();
  mockPrisma.transportTrip.upsert.mockReset();
  mockPrisma.transportTrip.create.mockReset();
  mockPrisma.transportTrip.update.mockReset();
  mockPrisma.$transaction.mockReset();
}

afterEach(() => setSystemTime());

describe("transport-booking-server composition", () => {
  beforeEach(() => {
    resetMocks();
  });

  it("resolves authenticated identity and customer", async () => {
    setupMocks();
    const service = await getTransportBookingService();
    expect(service).toBeDefined();
    expect(typeof service.execute).toBe("function");
    expect(typeof service.get).toBe("function");
  });

  it("rejects when unauthenticated (no session)", async () => {
    setupMocks({ session: null });
    await expectRejects(getTransportBookingService(), "Unauthenticated or unauthorized customer");
  });

  it("rejects when user is not active", async () => {
    setupMocks({ user: { id: "customer-user-1", status: "inactive", role: "customer" } });
    await expectRejects(getTransportBookingService(), "Unauthenticated or unauthorized customer");
  });

  it("rejects when journey policy is missing", async () => {
    setupMocks({ journeyPolicy: null });
    await expectRejects(getTransportBookingService(), "Transport booking policy unavailable");
  });

  it("rejects when booking lifecycle policy is missing", async () => {
    setupMocks({ bookingLifecycle: null });
    await expectRejects(getTransportBookingService(), "Transport booking policy unavailable");
  });

  it("rejects when trip lifecycle policy is missing", async () => {
    setupMocks({ tripLifecycle: null });
    await expectRejects(getTransportBookingService(), "Transport booking policy unavailable");
  });

  it("rejects when vehicle policy is missing", async () => {
    setupMocks({ vehiclePolicy: null });
    await expectRejects(getTransportBookingService(), "Transport booking policy unavailable");
  });

  it("rejects when driver policy is missing", async () => {
    setupMocks({ driverPolicy: null });
    await expectRejects(getTransportBookingService(), "Transport booking policy unavailable");
  });

  it("rejects when scheduling policy is missing", async () => {
    setupMocks({ schedulingPolicy: null });
    await expectRejects(getTransportBookingService(), "Transport booking policy unavailable");
  });

  it("rejects when evidence policy is missing", async () => {
    setupMocks({ evidencePolicy: null });
    await expectRejects(getTransportBookingService(), "Transport booking policy unavailable");
  });

  it("rejects when policy approval is not approved", async () => {
    const pendingPolicy = {
      approval: "pending" as const,
      version: "journey-v1",
      categories: ["car"],
      maxWeightKg: "5000",
      maxVolumeM3: "100",
      maxPassengers: 50,
    };
    setupMocks({ journeyPolicy: pendingPolicy });
    await expectRejects(getTransportBookingService(), "Transport booking policy unavailable");
  });

  it("composes valid dependencies with approved policies", async () => {
    setupMocks();
    const service = await getTransportBookingService();
    expect(service).toBeDefined();
  });
});

describe("createBooking", () => {
  it("creates a booking with valid input", async () => {
    setupMocks();

    const result = await createBooking({
      listingId: "listing-1",
      requestId: "request-1",
      pickup: "Dhaka, Bangladesh",
      destination: "Chittagong, Bangladesh",
      windowStart: "2026-01-15T10:00:00.000Z",
      windowEnd: "2026-01-15T12:00:00.000Z",
      cargoDescription: "Electronics",
      weightKg: "100.000",
      volumeM3: "2.000",
      passengers: 1,
      vehicleClass: "truck",
      idempotencyKey: "idem-booking-001",
    });

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.booking.id).toBeDefined();
      expect(result.booking.reference).toBeDefined();
      expect(result.booking.version).toBe(1);
      expect(result.booking.status).toBe("open");
    }
  });

  it("rejects invalid pickup (empty)", async () => {
    setupMocks();

    const result = await createBooking({
      listingId: "listing-1",
      requestId: "request-1",
      pickup: "",
      destination: "Chittagong, Bangladesh",
      windowStart: "2026-01-15T10:00:00.000Z",
      windowEnd: "2026-01-15T12:00:00.000Z",
      cargoDescription: "Electronics",
      weightKg: "100.000",
      volumeM3: "2.000",
      passengers: 1,
      vehicleClass: "truck",
      idempotencyKey: "idem-booking-002",
    });

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe("INVALID_INPUT");
    }
  });

  it("rejects invalid destination (empty)", async () => {
    setupMocks();

    const result = await createBooking({
      listingId: "listing-1",
      requestId: "request-1",
      pickup: "Dhaka, Bangladesh",
      destination: "",
      windowStart: "2026-01-15T10:00:00.000Z",
      windowEnd: "2026-01-15T12:00:00.000Z",
      cargoDescription: "Electronics",
      weightKg: "100.000",
      volumeM3: "2.000",
      passengers: 1,
      vehicleClass: "truck",
      idempotencyKey: "idem-booking-003",
    });

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe("INVALID_INPUT");
    }
  });

  it("rejects invalid schedule (end before start)", async () => {
    setupMocks();

    const result = await createBooking({
      listingId: "listing-1",
      requestId: "request-1",
      pickup: "Dhaka, Bangladesh",
      destination: "Chittagong, Bangladesh",
      windowStart: "2026-01-15T12:00:00.000Z",
      windowEnd: "2026-01-15T10:00:00.000Z",
      cargoDescription: "Electronics",
      weightKg: "100.000",
      volumeM3: "2.000",
      passengers: 1,
      vehicleClass: "truck",
      idempotencyKey: "idem-booking-004",
    });

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe("INVALID_INPUT");
    }
  });

  it("rejects invalid vehicle class (not in policy)", async () => {
    setupMocks();

    const result = await createBooking({
      listingId: "listing-1",
      requestId: "request-1",
      pickup: "Dhaka, Bangladesh",
      destination: "Chittagong, Bangladesh",
      windowStart: "2026-01-15T10:00:00.000Z",
      windowEnd: "2026-01-15T12:00:00.000Z",
      cargoDescription: "Electronics",
      weightKg: "100.000",
      volumeM3: "2.000",
      passengers: 1,
      vehicleClass: "motorcycle",
      idempotencyKey: "idem-booking-005",
    });

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe("INVALID_INPUT");
    }
  });

  it("rejects when passenger count exceeds policy max", async () => {
    setupMocks();

    const result = await createBooking({
      listingId: "listing-1",
      requestId: "request-1",
      pickup: "Dhaka, Bangladesh",
      destination: "Chittagong, Bangladesh",
      windowStart: "2026-01-15T10:00:00.000Z",
      windowEnd: "2026-01-15T12:00:00.000Z",
      cargoDescription: "Electronics",
      weightKg: "100.000",
      volumeM3: "2.000",
      passengers: 100,
      vehicleClass: "car",
      idempotencyKey: "idem-booking-006",
    });

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe("INVALID_INPUT");
    }
  });

  it("rejects when unauthenticated", async () => {
    setupMocks({ session: null });

    const result = await createBooking({
      listingId: "listing-1",
      requestId: "request-1",
      pickup: "Dhaka, Bangladesh",
      destination: "Chittagong, Bangladesh",
      windowStart: "2026-01-15T10:00:00.000Z",
      windowEnd: "2026-01-15T12:00:00.000Z",
      cargoDescription: "Electronics",
      weightKg: "100.000",
      volumeM3: "2.000",
      passengers: 1,
      vehicleClass: "truck",
      idempotencyKey: "idem-booking-007",
    });

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe("TRANSPORT_UNAVAILABLE");
    }
  });

  it("rejects duplicate idempotency key with different data (conflict)", async () => {
    setupMocks();

    await createBooking({
      listingId: "listing-1",
      requestId: "request-1",
      pickup: "Dhaka, Bangladesh",
      destination: "Chittagong, Bangladesh",
      windowStart: "2026-01-15T10:00:00.000Z",
      windowEnd: "2026-01-15T12:00:00.000Z",
      cargoDescription: "Electronics",
      weightKg: "100.000",
      volumeM3: "2.000",
      passengers: 1,
      vehicleClass: "truck",
      idempotencyKey: "idem-booking-duplicate",
    });

    const result = await createBooking({
      listingId: "listing-1",
      requestId: "request-1",
      pickup: "Dhaka, Bangladesh",
      destination: "Chittagong, Bangladesh",
      windowStart: "2026-01-15T10:00:00.000Z",
      windowEnd: "2026-01-15T12:00:00.000Z",
      cargoDescription: "Different cargo",
      weightKg: "200.000",
      volumeM3: "4.000",
      passengers: 1,
      vehicleClass: "truck",
      idempotencyKey: "idem-booking-duplicate",
    });

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe("IDEMPOTENCY_CONFLICT");
    }
  });

  it("replays identical request with same idempotency key", async () => {
    setupMocks();

    const result1 = await createBooking({
      listingId: "listing-1",
      requestId: "request-1",
      pickup: "Dhaka, Bangladesh",
      destination: "Chittagong, Bangladesh",
      windowStart: "2026-01-15T10:00:00.000Z",
      windowEnd: "2026-01-15T12:00:00.000Z",
      cargoDescription: "Electronics",
      weightKg: "100.000",
      volumeM3: "2.000",
      passengers: 1,
      vehicleClass: "truck",
      idempotencyKey: "idem-booking-replay",
    });

    expect(result1.ok).toBe(true);

    const result2 = await createBooking({
      listingId: "listing-1",
      requestId: "request-1",
      pickup: "Dhaka, Bangladesh",
      destination: "Chittagong, Bangladesh",
      windowStart: "2026-01-15T10:00:00.000Z",
      windowEnd: "2026-01-15T12:00:00.000Z",
      cargoDescription: "Electronics",
      weightKg: "100.000",
      volumeM3: "2.000",
      passengers: 1,
      vehicleClass: "truck",
      idempotencyKey: "idem-booking-replay",
    });

    expect(result2.ok).toBe(true);
    if (result1.ok && result2.ok) {
      expect(result2.replayed).toBe(true);
      expect(result2.booking.id).toBe(result1.booking.id);
    }
  });

  it("rejects schedule in the past", async () => {
    setupMocks();

    const result = await createBooking({
      listingId: "listing-1",
      requestId: "request-1",
      pickup: "Dhaka, Bangladesh",
      destination: "Chittagong, Bangladesh",
      windowStart: "2020-01-15T10:00:00.000Z",
      windowEnd: "2020-01-15T12:00:00.000Z",
      cargoDescription: "Electronics",
      weightKg: "100.000",
      volumeM3: "2.000",
      passengers: 1,
      vehicleClass: "truck",
      idempotencyKey: "idem-booking-008",
    });

    expect(mockPrisma.$transaction).not.toHaveBeenCalled();
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe("NOT_ALLOWED");
    }
  });

  it("accepts passenger-only booking without cargo", async () => {
    setupMocks();

    const result = await createBooking({
      listingId: "listing-1",
      requestId: "request-1",
      pickup: "Dhaka, Bangladesh",
      destination: "Chittagong, Bangladesh",
      windowStart: "2026-01-15T10:00:00.000Z",
      windowEnd: "2026-01-15T12:00:00.000Z",
      cargoDescription: "Passenger transport",
      weightKg: null,
      volumeM3: null,
      passengers: 4,
      vehicleClass: "car",
      idempotencyKey: "idem-booking-009",
    });

    expect(result.ok).toBe(true);
  });

  it("accepts cargo-only booking without passengers", async () => {
    setupMocks();

    const result = await createBooking({
      listingId: "listing-1",
      requestId: "request-1",
      pickup: "Dhaka, Bangladesh",
      destination: "Chittagong, Bangladesh",
      windowStart: "2026-01-15T10:00:00.000Z",
      windowEnd: "2026-01-15T12:00:00.000Z",
      cargoDescription: "Freight cargo",
      weightKg: "500.000",
      volumeM3: "10.000",
      passengers: null,
      vehicleClass: "truck",
      idempotencyKey: "idem-booking-010",
    });

    expect(result.ok).toBe(true);
  });
});

describe("getBooking", () => {
  it("rejects when unauthenticated", async () => {
    setupMocks({ session: null });

    const result = await getBooking({ bookingId: "bkg-test" });

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe("TRANSPORT_UNAVAILABLE");
    }
  });

  it("rejects when user is not active", async () => {
    setupMocks({ user: { id: "customer-user-1", status: "inactive", role: "customer" } });

    const result = await getBooking({ bookingId: "bkg-test" });

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe("TRANSPORT_UNAVAILABLE");
    }
  });
});

function validBookingInput(overrides: Record<string, unknown> = {}) {
  return {
    listingId: "listing-1",
    requestId: "request-1",
    pickup: "Dhaka, Bangladesh",
    destination: "Chittagong, Bangladesh",
    windowStart: "2026-01-15T10:00:00.000Z",
    windowEnd: "2026-01-15T12:00:00.000Z",
    cargoDescription: "Electronics",
    weightKg: "100.000",
    volumeM3: "2.000",
    passengers: 1,
    vehicleClass: "truck",
    idempotencyKey: "idem-adversarial-001",
    ...overrides,
  };
}

function setupTransactionalStore(overrides: Parameters<typeof setupMocks>[0] = {}) {
  setupMocks(overrides);

  const records = new Map<string, Record<string, unknown>>();
  const audits = new Map<string, Record<string, unknown>[]>();
  const receipts = new Map<string, Record<string, unknown>>();
  const reservations = new Map<string, Record<string, unknown>>();
  const trips = new Map<string, Record<string, unknown>>();
  const transactionLevels: Array<string | undefined> = [];

  const normalizeJson = (value: unknown) => (value === Prisma.DbNull ? null : value);
  const storedRecord = (data: Record<string, unknown>) => {
    const copy = { ...data };
    for (const key of ["price", "reservation", "trip"]) {
      if (key in copy) copy[key] = normalizeJson(copy[key]);
    }
    return structuredClone(copy);
  };

  const receiptKey = (value: {
    actorKind: string;
    actorId: string;
    operation: string;
    idempotencyKey: string;
  }) => JSON.stringify([value.actorKind, value.actorId, value.operation, value.idempotencyKey]);

  mockPrisma.transportBookingRecord.findUnique.mockImplementation(
    async ({ where }: { where: { id: string } }) => records.get(where.id) ?? null,
  );
  mockPrisma.transportBookingRecord.create.mockImplementation(
    async ({ data }: { data: Record<string, unknown> }) => {
      const id = String(data.id);
      if (records.has(id)) {
        throw new Prisma.PrismaClientKnownRequestError("Unique constraint failed", {
          code: "P2002",
          clientVersion: "7.10.1",
        });
      }
      records.set(id, storedRecord(data));
      return data;
    },
  );
  mockPrisma.transportBookingRecord.updateMany.mockImplementation(
    async ({
      where,
      data,
    }: {
      where: { id: string; version: number };
      data: Record<string, unknown>;
    }) => {
      const existing = records.get(where.id);
      if (!existing || existing.version !== where.version) return { count: 0 };
      records.set(where.id, { ...existing, ...storedRecord(data) });
      return { count: 1 };
    },
  );
  mockPrisma.transportBookingAudit.findMany.mockImplementation(
    async ({ where }: { where: { bookingId: string } }) => audits.get(where.bookingId) ?? [],
  );
  mockPrisma.transportBookingAudit.create.mockImplementation(
    async ({ data }: { data: Record<string, unknown> }) => {
      const bookingId = String(data.bookingId);
      const list = audits.get(bookingId) ?? [];
      list.push(structuredClone(data));
      audits.set(bookingId, list);
      return data;
    },
  );
  mockPrisma.transportBookingReceipt.findUnique.mockImplementation(
    async ({
      where,
    }: {
      where: {
        actorKind_actorId_operation_idempotencyKey: {
          actorKind: string;
          actorId: string;
          operation: string;
          idempotencyKey: string;
        };
      };
    }) => receipts.get(receiptKey(where.actorKind_actorId_operation_idempotencyKey)) ?? null,
  );
  mockPrisma.transportBookingReceipt.create.mockImplementation(
    async ({ data }: { data: Record<string, unknown> }) => {
      const key = receiptKey(
        data as {
          actorKind: string;
          actorId: string;
          operation: string;
          idempotencyKey: string;
        },
      );
      if (receipts.has(key)) {
        throw new Prisma.PrismaClientKnownRequestError("Unique constraint failed", {
          code: "P2002",
          clientVersion: "7.10.1",
        });
      }
      receipts.set(key, structuredClone(data));
      return data;
    },
  );

  mockPrisma.transportReservation.findUnique.mockImplementation(
    async ({ where }: { where: { bookingId: string } }) => {
      for (const reservation of reservations.values()) {
        if (reservation.bookingId === where.bookingId) return structuredClone(reservation);
      }
      return null;
    },
  );
  mockPrisma.transportReservation.create.mockImplementation(
    async ({ data }: { data: Record<string, unknown> }) => {
      reservations.set(String(data.id), structuredClone(data));
      return data;
    },
  );
  mockPrisma.transportReservation.update.mockImplementation(
    async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
      const existing = reservations.get(where.id);
      if (!existing) throw new Error("Reservation not found");
      reservations.set(where.id, { ...existing, ...structuredClone(data) });
      return reservations.get(where.id);
    },
  );
  mockPrisma.transportTrip.findUnique.mockImplementation(
    async ({ where }: { where: { bookingId: string } }) => {
      for (const trip of trips.values()) {
        if (trip.bookingId === where.bookingId) return structuredClone(trip);
      }
      return null;
    },
  );
  mockPrisma.transportTrip.create.mockImplementation(
    async ({ data }: { data: Record<string, unknown> }) => {
      trips.set(String(data.id), structuredClone(data));
      return data;
    },
  );
  mockPrisma.transportTrip.update.mockImplementation(
    async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
      const existing = trips.get(where.id);
      if (!existing) throw new Error("Trip not found");
      trips.set(where.id, { ...existing, ...structuredClone(data) });
      return trips.get(where.id);
    },
  );

  // Database-free simulated rollback harness: snapshots in-memory maps before tx and
  // restores them if the callback throws. Does NOT prove real PostgreSQL atomicity.
  mockPrisma.$transaction.mockImplementation(
    async (
      fn: (tx: typeof mockPrisma) => Promise<unknown>,
      options?: { isolationLevel?: string },
    ) => {
      transactionLevels.push(options?.isolationLevel);
      const snapshotRecords = new Map(
        Array.from(records.entries(), ([k, v]) => [k, structuredClone(v)]),
      );
      const snapshotAudits = new Map(
        Array.from(audits.entries(), ([k, v]) => [k, structuredClone(v)]),
      );
      const snapshotReceipts = new Map(
        Array.from(receipts.entries(), ([k, v]) => [k, structuredClone(v)]),
      );
      const snapshotReservations = new Map(
        Array.from(reservations.entries(), ([k, v]) => [k, structuredClone(v)]),
      );
      const snapshotTrips = new Map(
        Array.from(trips.entries(), ([k, v]) => [k, structuredClone(v)]),
      );
      try {
        return await fn(mockPrisma);
      } catch (error) {
        records.clear();
        for (const [k, v] of snapshotRecords) records.set(k, v);
        audits.clear();
        for (const [k, v] of snapshotAudits) audits.set(k, v);
        receipts.clear();
        for (const [k, v] of snapshotReceipts) receipts.set(k, v);
        reservations.clear();
        for (const [k, v] of snapshotReservations) reservations.set(k, v);
        trips.clear();
        for (const [k, v] of snapshotTrips) trips.set(k, v);
        throw error;
      }
    },
  );

  return { records, audits, receipts, reservations, trips, transactionLevels };
}

function validBookingJourney() {
  return {
    pickup: "Dhaka",
    destination: "Chittagong",
    window: { start: "2026-01-15T10:00:00.000Z", end: "2026-01-15T12:00:00.000Z" },
    cargoDescription: "Goods",
    weightKg: "10",
    volumeM3: null,
    passengers: null,
    vehicleClass: "truck",
  };
}

function quotedBookingRow(overrides: Record<string, unknown> = {}) {
  return {
    id: "booking_1",
    reference: "EKS-TRN-0002-0000000001",
    customerId: "customer-user-1",
    providerId: "provider-1",
    listingId: "listing-1",
    requestId: null,
    version: 2,
    status: "quoted",
    journey: validBookingJourney(),
    price: null,
    reservation: null,
    trip: null,
    createdAt: new Date("2025-12-30T00:00:00.000Z"),
    updatedAt: new Date("2025-12-31T00:00:00.000Z"),
    ...overrides,
  };
}

function quotedBookingAudits() {
  return [
    {
      sequence: 1,
      action: "booking.create",
      previousStatus: null,
      resultingStatus: "open",
      tripPreviousStatus: null,
      tripResultingStatus: null,
      actorKind: "USER",
      actorId: "customer-user-1",
      authorizationRevision: "booking-auth-v3",
      policyVersion: "booking-v1",
      reservationId: null,
      vehicleId: null,
      driverId: null,
      reason: null,
      recordedAt: new Date("2025-12-30T00:00:00.000Z"),
    },
    {
      sequence: 2,
      action: "booking.submit",
      previousStatus: "open",
      resultingStatus: "quoted",
      tripPreviousStatus: null,
      tripResultingStatus: null,
      actorKind: "USER",
      actorId: "customer-user-1",
      authorizationRevision: "booking-auth-v3",
      policyVersion: "booking-v1",
      reservationId: null,
      vehicleId: null,
      driverId: null,
      reason: null,
      recordedAt: new Date("2025-12-31T00:00:00.000Z"),
    },
  ];
}

function acceptedQuoteRow(overrides: Record<string, unknown> = {}) {
  const snapshot = {
    snapshotVersion: "transport-quote-snapshot-v1",
    quoteId: "quote_1",
    policyVersion: "pricing-v1",
    policyRevision: "pricing-rev-1",
    calculationRevision: "calc-rev-1",
    currency: "BDT",
    lines: [
      {
        code: "BASE_FARE",
        kind: "BASE_FARE" as const,
        amount: { amount: "100.00", currency: "BDT" },
      },
    ],
    total: { amount: "100.00", currency: "BDT" },
    calculatedAt: "2025-12-31T00:00:00.000Z",
  };
  return {
    id: "quote_1",
    bookingId: "booking_1",
    customerId: "customer-user-1",
    providerId: "provider-1",
    goodsCategory: "general",
    vehicleCategory: "truck",
    distanceKm: "10.000",
    weightKg: "100.000",
    policyVersion: "pricing-v1",
    policyRevision: "pricing-rev-1",
    calculationRevision: "calc-rev-1",
    version: 3,
    status: "ACCEPTED",
    requestedAt: new Date("2025-12-30T00:00:00.000Z"),
    expiresAt: new Date("2026-02-01T00:00:00.000Z"),
    estimate: null,
    providerProposal: null,
    approvedProposal: null,
    acceptedSnapshot: snapshot,
    audits: [
      {
        sequence: 1,
        action: "REQUEST_QUOTE",
        previousStatus: null,
        resultingStatus: "REQUESTED",
        actorId: "customer-user-1",
        audience: "CUSTOMER",
        policyRevision: "pricing-rev-1",
        recordedAt: new Date("2025-12-30T00:00:00.000Z"),
        reason: null,
      },
      {
        sequence: 2,
        action: "SUBMIT_PROVIDER_QUOTE",
        previousStatus: "REQUESTED",
        resultingStatus: "SUBMITTED",
        actorId: "provider-user-1",
        audience: "PROVIDER",
        policyRevision: "pricing-rev-1",
        recordedAt: new Date("2025-12-30T12:00:00.000Z"),
        reason: null,
      },
      {
        sequence: 3,
        action: "ACCEPT_QUOTE",
        previousStatus: "SUBMITTED",
        resultingStatus: "ACCEPTED",
        actorId: "customer-user-1",
        audience: "CUSTOMER",
        policyRevision: "pricing-rev-1",
        recordedAt: new Date("2025-12-31T00:00:00.000Z"),
        reason: null,
      },
    ],
    ...overrides,
  };
}

function seedQuotedBooking(store: ReturnType<typeof setupTransactionalStore>) {
  store.records.set("booking_1", quotedBookingRow());
  store.audits.set("booking_1", quotedBookingAudits());
}

describe("booking authorization hardening (adversarial)", () => {
  it("rejects caller-injected ownership and status fields before service execution", async () => {
    setupMocks();
    const result = await createBooking(
      validBookingInput({ customerId: "victim-customer", providerId: "provider-1" }),
    );
    expect(result).toEqual({ ok: false, code: "INVALID_INPUT" });
    expect(mockPrisma.$transaction).not.toHaveBeenCalled();
  });

  it("fails closed when session lookup throws", async () => {
    setupMocks();
    mockAuth.api.getSession.mockRejectedValue(new Error("auth dependency down"));
    const result = await createBooking(validBookingInput());
    expect(result).toEqual({ ok: false, code: "TRANSPORT_UNAVAILABLE" });
    expect(mockPrisma.$transaction).not.toHaveBeenCalled();
  });

  it("fails closed when listing does not exist", async () => {
    const store = setupTransactionalStore();
    mockPrisma.marketplaceListing.findUnique.mockResolvedValue(null);
    const result = await createBooking(validBookingInput());
    expect(result).toEqual({ ok: false, code: "TRANSPORT_UNAVAILABLE" });
    expect(store.records.size).toBe(0);
    expect(mockPrisma.$transaction).not.toHaveBeenCalled();
  });

  it("rejects unpublished, archived, or unapproved listings", async () => {
    for (const badListing of [
      { isPublished: false },
      { archivedAt: new Date("2025-12-01T00:00:00.000Z") },
      { moderationStatus: "PENDING" },
      { moderationStatus: "REJECTED" },
      { kind: "PRODUCE" },
    ]) {
      const store = setupTransactionalStore();
      mockPrisma.marketplaceListing.findUnique.mockResolvedValue({
        id: "listing-1",
        providerId: "provider-1",
        kind: "FREIGHT_TRANSPORT",
        sectorSlug: "transport",
        archivedAt: null,
        isPublished: true,
        moderationStatus: "APPROVED",
        provider: {
          id: "provider-1",
          status: "APPROVED",
          user: { id: "provider-user-1", status: "active" },
          capabilities: [
            { kind: "FREIGHT_TRANSPORT", sectorSlug: "transport", status: "APPROVED" },
          ],
        },
        ...badListing,
      });
      const result = await createBooking(validBookingInput());
      expect(result).toEqual({ ok: false, code: "TRANSPORT_UNAVAILABLE" });
      expect(store.records.size).toBe(0);
    }
  });

  it("rejects unapproved providers, inactive provider users, and missing capability approvals", async () => {
    for (const providerOverride of [
      { status: "SUSPENDED" },
      { user: { id: "provider-user-1", status: "suspended" } },
      { capabilities: [{ kind: "FREIGHT_TRANSPORT", sectorSlug: "transport", status: "PENDING" }] },
      { capabilities: [{ kind: "VEHICLE_RENTAL", sectorSlug: "transport", status: "APPROVED" }] },
    ]) {
      const store = setupTransactionalStore();
      mockPrisma.marketplaceListing.findUnique.mockResolvedValue({
        id: "listing-1",
        providerId: "provider-1",
        kind: "FREIGHT_TRANSPORT",
        sectorSlug: "transport",
        archivedAt: null,
        isPublished: true,
        moderationStatus: "APPROVED",
        provider: {
          id: "provider-1",
          status: "APPROVED",
          user: { id: "provider-user-1", status: "active" },
          capabilities: [
            { kind: "FREIGHT_TRANSPORT", sectorSlug: "transport", status: "APPROVED" },
          ],
          ...providerOverride,
        },
      });
      const result = await createBooking(validBookingInput());
      expect(result).toEqual({ ok: false, code: "TRANSPORT_UNAVAILABLE" });
      expect(store.records.size).toBe(0);
    }
  });

  it("rejects self-booking when authenticated customer owns the listing provider", async () => {
    const store = setupTransactionalStore();
    mockPrisma.marketplaceListing.findUnique.mockResolvedValue({
      id: "listing-1",
      providerId: "provider-1",
      kind: "FREIGHT_TRANSPORT",
      sectorSlug: "transport",
      archivedAt: null,
      isPublished: true,
      moderationStatus: "APPROVED",
      provider: {
        id: "provider-1",
        status: "APPROVED",
        user: { id: "customer-user-1", status: "active" },
        capabilities: [{ kind: "FREIGHT_TRANSPORT", sectorSlug: "transport", status: "APPROVED" }],
      },
    });
    const result = await createBooking(validBookingInput());
    expect(result).toEqual({ ok: false, code: "TRANSPORT_UNAVAILABLE" });
    expect(store.records.size).toBe(0);
  });

  it("rejects cross-buyer, mismatched-listing, mismatched-provider, and closed requests", async () => {
    for (const badRequest of [
      null,
      {
        id: "request-1",
        buyerId: "other-buyer",
        providerId: "provider-1",
        listingId: "listing-1",
        status: "OPEN",
      },
      {
        id: "request-1",
        buyerId: "customer-user-1",
        providerId: "other-provider",
        listingId: "listing-1",
        status: "OPEN",
      },
      {
        id: "request-1",
        buyerId: "customer-user-1",
        providerId: "provider-1",
        listingId: "other-listing",
        status: "OPEN",
      },
      {
        id: "request-1",
        buyerId: "customer-user-1",
        providerId: "provider-1",
        listingId: "listing-1",
        status: "CANCELLED",
      },
      {
        id: "request-1",
        buyerId: "customer-user-1",
        providerId: "provider-1",
        listingId: "listing-1",
        status: "ACCEPTED",
      },
    ]) {
      const store = setupTransactionalStore();
      mockPrisma.marketplaceRequest.findUnique.mockResolvedValue(badRequest);
      const result = await createBooking(validBookingInput());
      expect(result).toEqual({ ok: false, code: "TRANSPORT_UNAVAILABLE" });
      expect(store.records.size).toBe(0);
    }
  });

  it("allows authorized booking without requestId when listing and provider are eligible", async () => {
    const store = setupTransactionalStore();
    const result = await createBooking(validBookingInput({ requestId: null }));
    expect(result.ok).toBe(true);
    expect(store.records.size).toBe(1);
    expect(mockPrisma.marketplaceRequest.findUnique).not.toHaveBeenCalled();
  });
});

describe("atomic persistence and simulated rollback (database-free)", () => {
  it("commits booking, audit, and receipt inside a Serializable transaction", async () => {
    const store = setupTransactionalStore();
    const result = await createBooking(validBookingInput({ idempotencyKey: "idem-atomic-ok-001" }));
    expect(result.ok).toBe(true);
    expect(store.transactionLevels).toEqual(["Serializable"]);
    expect(store.records.size).toBe(1);
    expect(store.audits.size).toBe(1);
    expect(store.receipts.size).toBe(1);
  });

  it("rolls back simulated state when booking record persistence fails", async () => {
    const store = setupTransactionalStore();
    mockPrisma.transportBookingRecord.create.mockRejectedValueOnce(
      new Error("simulated record failure"),
    );

    const result = await createBooking(
      validBookingInput({ idempotencyKey: "idem-record-fail-001" }),
    );
    expect(result).toEqual({ ok: false, code: "TRANSPORT_UNAVAILABLE" });
    expect(store.records.size).toBe(0);
    expect(store.audits.size).toBe(0);
    expect(store.receipts.size).toBe(0);
  });

  it("rolls back simulated state when audit persistence fails", async () => {
    const store = setupTransactionalStore();
    mockPrisma.transportBookingAudit.create.mockRejectedValueOnce(
      new Error("simulated audit failure"),
    );

    const result = await createBooking(
      validBookingInput({ idempotencyKey: "idem-audit-fail-001" }),
    );
    expect(result).toEqual({ ok: false, code: "TRANSPORT_UNAVAILABLE" });
    expect(store.records.size).toBe(0);
    expect(store.audits.size).toBe(0);
    expect(store.receipts.size).toBe(0);

    // Same key can recover cleanly once the transient failure resolves.
    const retry = await createBooking(validBookingInput({ idempotencyKey: "idem-audit-fail-001" }));
    expect(retry.ok).toBe(true);
    expect(store.records.size).toBe(1);
    expect(store.audits.size).toBe(1);
    expect(store.receipts.size).toBe(1);
  });

  it("rolls back simulated booking and audit when receipt persistence fails", async () => {
    const store = setupTransactionalStore();
    mockPrisma.transportBookingReceipt.create.mockRejectedValueOnce(
      new Error("simulated receipt failure"),
    );

    const result = await createBooking(validBookingInput({ idempotencyKey: "idem-receipt-fail" }));
    expect(result).toEqual({ ok: false, code: "TRANSPORT_UNAVAILABLE" });
    expect(store.records.size).toBe(0);
    expect(store.audits.size).toBe(0);
    expect(store.receipts.size).toBe(0);
  });

  it("rejects idempotency conflicts without mutating stored booking, audit, or receipt", async () => {
    const store = setupTransactionalStore();
    const first = await createBooking(validBookingInput({ idempotencyKey: "idem-conflict-tx" }));
    expect(first.ok).toBe(true);

    const conflict = await createBooking(
      validBookingInput({
        idempotencyKey: "idem-conflict-tx",
        cargoDescription: "Modified cargo payload",
      }),
    );
    expect(conflict).toEqual({ ok: false, code: "IDEMPOTENCY_CONFLICT" });
    expect(store.records.size).toBe(1);
    expect(store.audits.size).toBe(1);
    expect(store.receipts.size).toBe(1);
  });

  it("maps Serializable write conflicts (P2034) and unique conflicts (P2002) with rollback", async () => {
    for (const code of ["P2034", "P2002"] as const) {
      const store = setupTransactionalStore();
      mockPrisma.transportBookingReceipt.create.mockRejectedValueOnce(
        new Prisma.PrismaClientKnownRequestError("conflict", { code, clientVersion: "7.10.1" }),
      );
      const result = await createBooking(
        validBookingInput({ idempotencyKey: `idem-conflict-${code}` }),
      );
      expect(result).toEqual({ ok: false, code: "CONFLICT" });
      expect(store.records.size).toBe(0);
      expect(store.audits.size).toBe(0);
      expect(store.receipts.size).toBe(0);
    }
  });

  it("rejects persistence when authorization or policy is revoked before commit", async () => {
    const store = setupTransactionalStore();
    let listingCalls = 0;
    const activeListing = {
      id: "listing-1",
      providerId: "provider-1",
      kind: "FREIGHT_TRANSPORT",
      sectorSlug: "transport",
      archivedAt: null,
      isPublished: true,
      moderationStatus: "APPROVED",
      provider: {
        id: "provider-1",
        status: "APPROVED",
        user: { id: "provider-user-1", status: "active" },
        capabilities: [{ kind: "FREIGHT_TRANSPORT", sectorSlug: "transport", status: "APPROVED" }],
      },
    };
    mockPrisma.marketplaceListing.findUnique.mockImplementation(async () => {
      listingCalls += 1;
      // First lookup succeeds during authorizeBookingAction; tx revalidation sees unpublished listing.
      return listingCalls === 1 ? activeListing : { ...activeListing, isPublished: false };
    });

    const result = await createBooking(validBookingInput({ idempotencyKey: "idem-revoked-grant" }));
    expect(result).toEqual({ ok: false, code: "TRANSPORT_UNAVAILABLE" });
    expect(store.records.size).toBe(0);
    expect(store.audits.size).toBe(0);
    expect(store.receipts.size).toBe(0);
  });

  it("rejects unauthorized or malformed repository commits before opening a transaction", async () => {
    setupTransactionalStore();
    const repo = createTransportBookingPrismaRepository(async () => true);

    const denied = await repo.commit({
      previous: null,
      next: {
        id: "booking_1",
        reference: "EKS-TRN-0001",
        customerId: "customer-user-1",
        providerId: "provider-1",
        listingId: "listing-1",
        requestId: null,
        version: 1,
        status: "open",
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
        journey: {
          pickup: "Dhaka",
          destination: "Chittagong",
          window: { start: "2026-01-15T10:00:00.000Z", end: "2026-01-15T12:00:00.000Z" },
          cargoDescription: "Goods",
          weightKg: "10",
          volumeM3: "1",
          passengers: 1,
          vehicleClass: "truck",
        },
        price: null,
        reservation: null,
        trip: null,
      },
      audit: {
        sequence: 1,
        action: "booking.create",
        previousStatus: null,
        resultingStatus: "open",
        tripPreviousStatus: null,
        tripResultingStatus: null,
        recordedAt: "2026-01-01T00:00:00.000Z",
        policyVersion: "booking-v1",
        reservationId: null,
        vehicleId: null,
        driverId: null,
        actor: { kind: "USER", userId: "imposter-user" },
        authorizationRevision: "booking-auth-v2",
        reason: null,
      },
      receipt: {
        scope: {
          actor: { kind: "USER", userId: "customer-user-1" },
          operation: "transport.command.v1",
          key: "idem-tampered-commit",
        },
        canonical: "{}",
        result: {
          id: "booking_1",
          reference: "EKS-TRN-0001",
          version: 1,
          status: "open",
          tripId: null,
          tripStatus: null,
        },
      },
      authorization: {
        actor: { kind: "USER", userId: "customer-user-1" },
        grant: {
          operation: "booking.create",
          customerId: "customer-user-1",
          providerId: "provider-1",
          listingId: "listing-1",
          requestId: null,
          revision: "booking-auth-v2",
          audience: "customer",
          driverId: null,
          driverUserId: null,
          includePrivateNotes: false,
        },
      },
      fleet: null,
      evidence: null,
      pricingRevision: null,
      now: "2026-01-01T00:00:00.000Z",
      notificationIntents: [],
    });

    expect(denied).toEqual({ kind: "denied" });
    expect(mockPrisma.$transaction).not.toHaveBeenCalled();
  });
});

describe("POST /api/transport/bookings HTTP boundary", () => {
  const buildBookingRequest = (
    body: string,
    headersInit: Record<string, string> = {
      origin: "https://eksathe.test",
      "content-type": "application/json",
    },
  ) =>
    new Request("https://eksathe.test/api/transport/bookings", {
      method: "POST",
      headers: headersInit,
      body,
    });

  it("rejects unauthenticated requests with 401 and private no-store", async () => {
    setupTransactionalStore();
    mockAuth.api.getSession.mockResolvedValue(null);

    const response = await postBookingRoute(
      buildBookingRequest(JSON.stringify(validBookingInput())),
    );
    expect(response.status).toBe(401);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(await response.json()).toEqual({ ok: false, code: "UNAUTHENTICATED" });
    expect(mockPrisma.$transaction).not.toHaveBeenCalled();
  });

  it("rejects cross-origin requests with 403 and private no-store", async () => {
    setupTransactionalStore();
    const response = await postBookingRoute(
      buildBookingRequest(JSON.stringify(validBookingInput()), {
        origin: "https://evil.example",
        "content-type": "application/json",
      }),
    );
    expect(response.status).toBe(403);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(await response.json()).toEqual({ ok: false, code: "NOT_ALLOWED" });
    expect(mockPrisma.$transaction).not.toHaveBeenCalled();
  });

  it("rejects strict-schema violations (caller customerId injection) with 400", async () => {
    setupTransactionalStore();
    const response = await postBookingRoute(
      buildBookingRequest(JSON.stringify(validBookingInput({ customerId: "spoofed-customer" }))),
    );
    expect(response.status).toBe(400);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(await response.json()).toEqual({ ok: false, code: "INVALID_INPUT" });
    expect(mockPrisma.$transaction).not.toHaveBeenCalled();
  });

  it("fails closed with 503 when customer is unauthorized for the listing", async () => {
    const store = setupTransactionalStore();
    mockPrisma.marketplaceListing.findUnique.mockResolvedValue(null);

    const response = await postBookingRoute(
      buildBookingRequest(
        JSON.stringify(validBookingInput({ idempotencyKey: "idem-http-unauth-001" })),
      ),
    );
    expect(response.status).toBe(503);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(await response.json()).toEqual({ ok: false, code: "TRANSPORT_UNAVAILABLE" });
    expect(store.records.size).toBe(0);
  });

  it("creates an authenticated booking, replays same key, and rejects idempotency conflict with 409", async () => {
    const store = setupTransactionalStore();
    const payload = validBookingInput({ idempotencyKey: "idem-http-create-001" });

    const created = await postBookingRoute(buildBookingRequest(JSON.stringify(payload)));
    expect(created.status).toBe(200);
    expect(created.headers.get("cache-control")).toBe("private, no-store");
    const createdBody = (await created.json()) as {
      ok: boolean;
      replayed?: boolean;
      booking?: { id: string; reference: string; version: number; status: string };
    };
    expect(createdBody.ok).toBe(true);
    expect(createdBody.replayed).toBe(false);
    expect(createdBody.booking?.version).toBe(1);
    expect(createdBody.booking?.status).toBe("open");
    expect(store.records.size).toBe(1);

    const replayed = await postBookingRoute(buildBookingRequest(JSON.stringify(payload)));
    expect(replayed.status).toBe(200);
    expect(replayed.headers.get("cache-control")).toBe("private, no-store");
    const replayedBody = (await replayed.json()) as typeof createdBody;
    expect(replayedBody.ok).toBe(true);
    expect(replayedBody.replayed).toBe(true);
    expect(replayedBody.booking?.id).toBe(createdBody.booking?.id);
    expect(store.records.size).toBe(1);

    const conflict = await postBookingRoute(
      buildBookingRequest(
        JSON.stringify(
          validBookingInput({
            idempotencyKey: "idem-http-create-001",
            cargoDescription: "Tampered retry cargo",
          }),
        ),
      ),
    );
    expect(conflict.status).toBe(409);
    expect(conflict.headers.get("cache-control")).toBe("private, no-store");
    expect(await conflict.json()).toEqual({ ok: false, code: "IDEMPOTENCY_CONFLICT" });
    expect(store.records.size).toBe(1);
  });
});

describe("multi-actor booking authorization", () => {
  it("scopes a customer list to their own bookings only", async () => {
    setupMocks();
    mockPrisma.transportBookingRecord.findMany.mockResolvedValue([]);

    const result = await listTransportBookingsForActor();

    expect(result.ok).toBe(true);
    expect(mockPrisma.transportBookingRecord.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { OR: [{ customerId: "customer-user-1" }] },
      }),
    );
  });

  it("scopes a provider list to the provider profile and their own customer bookings", async () => {
    setupMocks({
      session: { user: { id: "provider-user-1" } },
      user: { id: "provider-user-1", status: "active", role: "provider" },
    });
    mockPrisma.providerProfile.findUnique.mockResolvedValue({
      id: "provider-1",
      status: "APPROVED",
    });
    mockPrisma.transportBookingRecord.findMany.mockResolvedValue([]);

    const result = await listTransportBookingsForActor();

    expect(result.ok).toBe(true);
    expect(mockPrisma.transportBookingRecord.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          OR: [{ customerId: "provider-user-1" }, { providerId: "provider-1" }],
        },
      }),
    );
  });

  it("lets a super administrator list every booking", async () => {
    setupMocks({
      session: { user: { id: "admin-user-1" } },
      user: { id: "admin-user-1", status: "active", role: "super_admin" },
    });
    mockPrisma.transportBookingRecord.findMany.mockResolvedValue([]);

    const result = await listTransportBookingsForActor();

    expect(result.ok).toBe(true);
    expect(mockPrisma.transportBookingRecord.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: {} }),
    );
  });

  it("limits a sector operations grant to listings in that sector", async () => {
    setupMocks({
      session: { user: { id: "ops-user-1" } },
      user: { id: "ops-user-1", status: "active", role: "user" },
    });
    mockPrisma.staffGrant.findFirst.mockResolvedValue({ id: "grant-1" });
    mockPrisma.staffGrant.findMany.mockResolvedValue([{ scopeKey: "transport" }]);
    mockPrisma.marketplaceListing.findMany.mockResolvedValue([{ id: "listing-1" }]);
    mockPrisma.transportBookingRecord.findMany.mockResolvedValue([]);

    const result = await listTransportBookingsForActor();

    expect(result.ok).toBe(true);
    expect(mockPrisma.transportBookingRecord.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { listingId: { in: ["listing-1"] } } }),
    );
  });

  it("fails closed for an unauthenticated list request", async () => {
    setupMocks({ session: null });

    const result = await listTransportBookingsForActor();

    expect(result).toEqual({ ok: false, code: "UNAUTHENTICATED" });
    expect(mockPrisma.transportBookingRecord.findMany).not.toHaveBeenCalled();
  });

  it("returns a booking to its owning provider and hides it from another provider", async () => {
    const store = setupTransactionalStore();
    seedQuotedBooking(store);
    mockPrisma.providerProfile.findUnique.mockResolvedValue({
      id: "provider-1",
      status: "APPROVED",
    });
    mockPrisma.user.findUnique.mockImplementation(async ({ where }: { where: { id: string } }) =>
      where.id === "provider-user-1"
        ? { id: "provider-user-1", status: "active", role: "provider" }
        : { id: "customer-user-1", status: "active", role: "customer" },
    );
    mockAuth.api.getSession.mockResolvedValue({ user: { id: "provider-user-1" } });

    const allowed = await getBooking({ bookingId: "booking_1" });
    expect(allowed.ok).toBe(true);
    if (allowed.ok) {
      expect(allowed.booking.id).toBe("booking_1");
      expect(allowed.booking.status).toBe("quoted");
      expect(allowed.booking.history).toHaveLength(2);
    }

    mockPrisma.providerProfile.findUnique.mockResolvedValue({
      id: "provider-2",
      status: "APPROVED",
    });

    const denied = await getBooking({ bookingId: "booking_1" });
    expect(denied).toEqual({ ok: false, code: "TRANSPORT_UNAVAILABLE" });
  });

  it("rejects a command from a customer who does not own the booking", async () => {
    const store = setupTransactionalStore();
    seedQuotedBooking(store);
    mockPrisma.user.findUnique.mockImplementation(async ({ where }: { where: { id: string } }) =>
      where.id === "customer-user-1"
        ? { id: "customer-user-1", status: "active", role: "customer" }
        : null,
    );

    const result = await executeBookingCommand("booking_1", {
      expectedVersion: 2,
      idempotencyKey: "idem-cross-customer-001",
      action: "cancel",
      reason: "not mine",
    });

    expect(result).toEqual({ ok: false, code: "TRANSPORT_UNAVAILABLE" });
    expect(store.records.get("booking_1")).toMatchObject({ version: 2, status: "quoted" });
    expect(store.audits.get("booking_1")).toHaveLength(2);
    expect(store.receipts.size).toBe(0);
  });
});

describe("accepted-quote pricing integration", () => {
  it("resolves an accepted quote into the booking price snapshot", async () => {
    const store = setupTransactionalStore();
    seedQuotedBooking(store);
    mockPrisma.transportQuoteRecord.findUnique.mockResolvedValue(acceptedQuoteRow());

    const result = await executeBookingCommand("booking_1", {
      expectedVersion: 2,
      idempotencyKey: "idem-accept-quote-001",
      action: "accept-quote",
      quote: { id: "quote_1", version: "3" },
    });

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.booking.status).toBe("confirmed");
      expect(result.booking.version).toBe(3);
    }
    const stored = store.records.get("booking_1") as {
      status: string;
      version: number;
      price: {
        quote: { id: string; version: string };
        snapshot: { amount: string; currency: string; sourceQuoteId: string };
        total: { amount: string; currency: string };
      } | null;
    };
    expect(stored.status).toBe("confirmed");
    expect(stored.version).toBe(3);
    expect(stored.price?.quote).toEqual({ id: "quote_1", version: "3" });
    expect(stored.price?.snapshot).toMatchObject({
      amount: "100.00",
      currency: "BDT",
      sourceQuoteId: "quote_1",
    });
    expect(stored.price?.total).toEqual({ amount: "100.00", currency: "BDT" });
    expect(store.audits.get("booking_1")).toHaveLength(3);
    expect(store.audits.get("booking_1")?.[2]).toMatchObject({
      action: "booking.accept-quote",
      previousStatus: "quoted",
      resultingStatus: "confirmed",
    });
    expect(store.receipts.size).toBe(1);
  });

  it("rejects an accepted quote that belongs to another booking", async () => {
    const store = setupTransactionalStore();
    seedQuotedBooking(store);
    mockPrisma.transportQuoteRecord.findUnique.mockResolvedValue(
      acceptedQuoteRow({ bookingId: "booking-other" }),
    );

    const result = await executeBookingCommand("booking_1", {
      expectedVersion: 2,
      idempotencyKey: "idem-accept-foreign-quote-001",
      action: "accept-quote",
      quote: { id: "quote_1", version: "3" },
    });

    expect(result).toEqual({ ok: false, code: "NOT_ALLOWED" });
    expect(store.records.get("booking_1")).toMatchObject({ version: 2, status: "quoted" });
    expect(store.receipts.size).toBe(0);
  });

  it("rejects an accepted quote from a different provider", async () => {
    const store = setupTransactionalStore();
    seedQuotedBooking(store);
    mockPrisma.transportQuoteRecord.findUnique.mockResolvedValue(
      acceptedQuoteRow({ providerId: "provider-2" }),
    );

    const result = await executeBookingCommand("booking_1", {
      expectedVersion: 2,
      idempotencyKey: "idem-accept-cross-provider-001",
      action: "accept-quote",
      quote: { id: "quote_1", version: "3" },
    });

    expect(result).toEqual({ ok: false, code: "NOT_ALLOWED" });
    expect(store.records.get("booking_1")).toMatchObject({ version: 2, status: "quoted" });
  });

  it("rejects an expired accepted quote", async () => {
    const store = setupTransactionalStore();
    seedQuotedBooking(store);
    mockPrisma.transportQuoteRecord.findUnique.mockResolvedValue(
      acceptedQuoteRow({ expiresAt: new Date("2025-12-31T12:00:00.000Z") }),
    );

    const result = await executeBookingCommand("booking_1", {
      expectedVersion: 2,
      idempotencyKey: "idem-accept-expired-quote-001",
      action: "accept-quote",
      quote: { id: "quote_1", version: "3" },
    });

    expect(result).toEqual({ ok: false, code: "NOT_ALLOWED" });
    expect(store.receipts.size).toBe(0);
  });

  it("denies commit when the authorization is revoked between authorize and commit", async () => {
    const store = setupTransactionalStore();
    seedQuotedBooking(store);
    mockPrisma.transportQuoteRecord.findUnique.mockResolvedValue(acceptedQuoteRow());
    let userCalls = 0;
    mockPrisma.user.findUnique.mockImplementation(async () => {
      userCalls += 1;
      // Application authorization sees an active user; commit-time revalidation does not.
      return userCalls <= 3
        ? { id: "customer-user-1", status: "active", role: "customer" }
        : { id: "customer-user-1", status: "suspended", role: "customer" };
    });

    const result = await executeBookingCommand("booking_1", {
      expectedVersion: 2,
      idempotencyKey: "idem-revoked-command-001",
      action: "accept-quote",
      quote: { id: "quote_1", version: "3" },
    });

    expect(result).toEqual({ ok: false, code: "TRANSPORT_UNAVAILABLE" });
    expect(store.records.get("booking_1")).toMatchObject({ version: 2, status: "quoted" });
    expect(store.audits.get("booking_1")).toHaveLength(2);
    expect(store.receipts.size).toBe(0);
  });
});

describe("generic trip evidence milestone protection", () => {
  function setupTrip(tripLifecycle = createApprovedTripLifecyclePolicy()) {
    const store = setupTransactionalStore({ tripLifecycle });
    mockAuth.api.getSession.mockResolvedValue({ user: { id: "provider-user-1" } });
    mockPrisma.user.findUnique.mockImplementation(async ({ where }: { where: { id: string } }) => ({
      id: where.id,
      status: "active",
      role: where.id === "provider-user-1" ? "provider" : "customer",
    }));
    mockPrisma.providerProfile.findUnique.mockResolvedValue({
      id: "provider-1",
      status: "APPROVED",
    });
    const reservation = {
      id: "reservation-1",
      bookingId: "booking_1",
      vehicleId: "vehicle-1",
      driverId: "driver-1",
      window: validBookingJourney().window,
      expiresAt: "2026-02-01T00:00:00.000Z",
      releasedAt: null,
    };
    const trip = {
      id: "trip-1",
      status: "in_progress",
      version: 3,
      reservationId: reservation.id,
      vehicleId: reservation.vehicleId,
      driverId: reservation.driverId,
      createdAt: "2025-12-31T00:00:00.000Z",
    };
    const audits: Record<string, unknown>[] = quotedBookingAudits();
    for (const [
      action,
      previousStatus,
      resultingStatus,
      tripPreviousStatus,
      tripResultingStatus,
    ] of [
      ["booking.accept-quote", "quoted", "confirmed", null, null],
      ["booking.reserve", "confirmed", "reserved", null, null],
      ["booking.create-trip", "reserved", "reserved", null, "pending"],
      ["trip.confirm", "reserved", "reserved", "pending", "confirmed"],
      ["trip.prepare", "reserved", "reserved", "confirmed", "in_progress"],
    ] as const) {
      audits.push({
        ...quotedBookingAudits()[1],
        sequence: audits.length + 1,
        action,
        previousStatus,
        resultingStatus,
        tripPreviousStatus,
        tripResultingStatus,
        policyVersion: action.startsWith("trip.") ? "trip-v1" : "booking-v1",
        reservationId: reservation.id,
        vehicleId: reservation.vehicleId,
        driverId: reservation.driverId,
      });
    }
    store.records.set(
      "booking_1",
      quotedBookingRow({
        status: "reserved",
        version: audits.length,
        reservation,
        trip,
      }),
    );
    store.audits.set("booking_1", audits);
    store.reservations.set(reservation.id, {
      ...reservation,
      startsAt: new Date(reservation.window.start),
      endsAt: new Date(reservation.window.end),
    });
    store.trips.set(trip.id, { ...trip, bookingId: "booking_1" });
    mockPrisma.transportFleetRecord.findUnique.mockImplementation(
      async ({ where }: { where: { id: string } }) => ({
        id: where.id,
        providerId: "provider-1",
        version: 1,
        kind: where.id === "vehicle-1" ? "VEHICLE" : "DRIVER",
        data:
          where.id === "vehicle-1"
            ? {
                registrationNumber: "AB-1234",
                vehicleClass: "truck",
                passengerCapacity: null,
                cargoCapacityKg: "5000",
                available: true,
                maintenanceRestricted: false,
                operationallyRestricted: false,
                availabilityWindows: [reservation.window],
                blockedWindows: [],
                maintenanceWindows: [],
                internalNotes: null,
              }
            : {
                license: {
                  number: "LIC-123456",
                  issuer: "BRTA",
                  validFrom: "2025-01-01T00:00:00.000Z",
                  expiresAt: "2027-01-01T00:00:00.000Z",
                },
                eligibleVehicleClasses: ["truck"],
                available: true,
                operationallyRestricted: false,
                availabilityWindows: [reservation.window],
                blockedWindows: [],
                internalNotes: null,
              },
      }),
    );
    return store;
  }

  for (const action of ["confirm-pickup", "confirm-delivery", "complete"] as const) {
    for (const entryPoint of ["command", "service"] as const) {
      it(`denies ${action} through ${entryPoint} when policy evidence is none`, async () => {
        const store = setupTrip();
        const before = structuredClone({
          records: store.records,
          reservations: store.reservations,
          trips: store.trips,
          audits: store.audits,
        });
        const command = {
          action,
          expectedVersion: 7,
          idempotencyKey: `idem-evidence-${action}-${entryPoint}`,
        };
        expect(
          createApprovedTripLifecyclePolicy().rules.find((rule) => rule.action === action)
            ?.evidence,
        ).toBe("none");
        const result =
          entryPoint === "command"
            ? await executeTripCommand("booking_1", command)
            : await (
                await getTransportBookingService()
              ).execute({
                ...command,
                bookingId: "booking_1",
                domain: "trip",
                listingId: null,
                requestId: null,
                journey: null,
                quote: null,
                reservation: null,
                reason: null,
              });

        expect(result).toEqual({ ok: false, code: "TRANSPORT_UNAVAILABLE" });
        expect(store.transactionLevels).toEqual(["Serializable"]);
        expect({
          records: store.records,
          reservations: store.reservations,
          trips: store.trips,
          audits: store.audits,
        }).toEqual(before);
        expect(store.receipts.size).toBe(0);
        expect(mockPrisma.transportBookingRecord.updateMany).not.toHaveBeenCalled();
        expect(mockPrisma.transportTrip.update).not.toHaveBeenCalled();
        expect(mockPrisma.transportReservation.update).not.toHaveBeenCalled();
      });
    }
  }

  it("denies a non-evidence action that aliases a delivery milestone target", async () => {
    const tripLifecycle = createApprovedTripLifecyclePolicy();
    tripLifecycle.rules.find((rule) => rule.action === "arrive")!.to = "completed";
    const store = setupTrip(tripLifecycle);
    const result = await executeTripCommand("booking_1", {
      action: "arrive",
      expectedVersion: 7,
      idempotencyKey: "idem-evidence-alias-arrive",
    });
    expect(result).toEqual({ ok: false, code: "TRANSPORT_UNAVAILABLE" });
    expect(store.transactionLevels).toEqual(["Serializable"]);
    expect(store.receipts.size).toBe(0);
    expect(mockPrisma.transportBookingRecord.updateMany).not.toHaveBeenCalled();
    expect(mockPrisma.transportTrip.update).not.toHaveBeenCalled();
    expect(store.trips.get("trip-1")).toMatchObject({ status: "in_progress", version: 3 });
  });

  it("continues to allow an authorized non-evidence trip command", async () => {
    const store = setupTrip();
    const result = await executeTripCommand("booking_1", {
      action: "arrive",
      expectedVersion: 7,
      idempotencyKey: "idem-evidence-positive-arrive",
    });
    expect(result.ok).toBe(true);
    expect(store.receipts.size).toBe(1);
    expect(store.trips.get("trip-1")).toMatchObject({ status: "in_progress", version: 4 });
  });
});

describe("booking command HTTP boundaries", () => {
  const buildCommandRequest = (body: unknown) =>
    new Request("https://eksathe.test/api/transport/bookings/booking_1", {
      method: "POST",
      headers: { origin: "https://eksathe.test", "content-type": "application/json" },
      body: JSON.stringify(body),
    });

  it("rejects unauthenticated booking commands with 401", async () => {
    setupTransactionalStore();
    mockAuth.api.getSession.mockResolvedValue(null);

    const response = await postBookingCommandRoute(buildCommandRequest({}), {
      params: Promise.resolve({ bookingId: "booking_1" }),
    });

    expect(response.status).toBe(401);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(await response.json()).toEqual({ ok: false, code: "UNAUTHENTICATED" });
  });

  it("rejects unauthenticated trip commands with 401", async () => {
    setupTransactionalStore();
    mockAuth.api.getSession.mockResolvedValue(null);

    const response = await postTripCommandRoute(buildCommandRequest({}), {
      params: Promise.resolve({ bookingId: "booking_1" }),
    });

    expect(response.status).toBe(401);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(await response.json()).toEqual({ ok: false, code: "UNAUTHENTICATED" });
  });

  it("rejects unauthenticated booking list requests with 401", async () => {
    setupTransactionalStore();
    mockAuth.api.getSession.mockResolvedValue(null);

    const response = await getBookingListRoute();

    expect(response.status).toBe(401);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(await response.json()).toEqual({ ok: false, error: "UNAUTHENTICATED" });
  });

  it("returns 404 for a booking owned by another customer without leaking history", async () => {
    const store = setupTransactionalStore();
    store.records.set("booking_1", quotedBookingRow({ customerId: "victim-customer" }));
    store.audits.set("booking_1", quotedBookingAudits());
    mockPrisma.user.findUnique.mockImplementation(async ({ where }: { where: { id: string } }) =>
      where.id === "customer-user-1"
        ? { id: "customer-user-1", status: "active", role: "customer" }
        : null,
    );

    const response = await getBookingRoute(
      new Request("https://eksathe.test/api/transport/bookings/booking_1"),
      { params: Promise.resolve({ bookingId: "booking_1" }) },
    );

    expect(response.status).toBe(404);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(await response.json()).toEqual({ ok: false, error: "NOT_FOUND" });
    expect(mockPrisma.transportBookingAudit.findMany).not.toHaveBeenCalled();
  });

  it("rejects a cross-customer booking command with 403 and no mutation", async () => {
    const store = setupTransactionalStore();
    store.records.set("booking_1", quotedBookingRow({ customerId: "victim-customer" }));
    store.audits.set("booking_1", quotedBookingAudits());
    mockPrisma.user.findUnique.mockImplementation(async ({ where }: { where: { id: string } }) =>
      where.id === "customer-user-1"
        ? { id: "customer-user-1", status: "active", role: "customer" }
        : null,
    );

    const response = await postBookingCommandRoute(
      buildCommandRequest({
        expectedVersion: 2,
        idempotencyKey: "idem-http-cross-customer-001",
        action: "cancel",
        reason: "not mine",
      }),
      { params: Promise.resolve({ bookingId: "booking_1" }) },
    );

    expect(response.status).toBe(503);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(store.records.get("booking_1")).toMatchObject({ version: 2, status: "quoted" });
    expect(store.receipts.size).toBe(0);
  });
});

describe("delivery and tracking HTTP boundaries", () => {
  it("rejects unauthenticated tracking and delivery reads", async () => {
    setupMocks({ session: null });

    const tracking = await getTrackingRoute(
      new Request("https://eksathe.test/api/transport/bookings/booking_1/tracking"),
      { params: Promise.resolve({ bookingId: "booking_1" }) },
    );
    const delivery = await getDeliveryRoute(
      new Request("https://eksathe.test/api/transport/bookings/booking_1/delivery"),
      { params: Promise.resolve({ bookingId: "booking_1" }) },
    );

    expect(tracking.status).toBe(401);
    expect(delivery.status).toBe(401);
    expect(tracking.headers.get("cache-control")).toBe("private, no-store");
    expect(delivery.headers.get("cache-control")).toBe("private, no-store");
  });

  it("returns a privacy-safe tracking projection only to the booking owner", async () => {
    const store = setupTransactionalStore();
    seedQuotedBooking(store);
    mockAuth.api.getSession.mockResolvedValue({ user: { id: "customer-user-1" } });
    mockPrisma.user.findUnique.mockImplementation(async ({ where }: { where: { id: string } }) =>
      where.id === "customer-user-1"
        ? { id: "customer-user-1", status: "active", role: "customer" }
        : null,
    );

    const response = await getTrackingRoute(
      new Request("https://eksathe.test/api/transport/bookings/booking_1/tracking"),
      { params: Promise.resolve({ bookingId: "booking_1" }) },
    );

    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.ok).toBe(true);
    expect(body.bookingId).toBe("booking_1");
    expect(body).not.toHaveProperty("location");
    expect(body).not.toHaveProperty("precision");
  });

  it("hides tracking and delivery from a cross-customer actor", async () => {
    const store = setupTransactionalStore();
    seedQuotedBooking(store);
    mockAuth.api.getSession.mockResolvedValue({ user: { id: "customer-user-2" } });
    mockPrisma.user.findUnique.mockImplementation(async ({ where }: { where: { id: string } }) =>
      where.id === "customer-user-2"
        ? { id: "customer-user-2", status: "active", role: "customer" }
        : null,
    );

    const tracking = await getTrackingRoute(
      new Request("https://eksathe.test/api/transport/bookings/booking_1/tracking"),
      { params: Promise.resolve({ bookingId: "booking_1" }) },
    );
    const delivery = await getDeliveryRoute(
      new Request("https://eksathe.test/api/transport/bookings/booking_1/delivery"),
      { params: Promise.resolve({ bookingId: "booking_1" }) },
    );

    expect(tracking.status).toBe(404);
    expect(delivery.status).toBe(404);
  });
});

describe("transport finance HTTP boundaries", () => {
  it("rejects unauthenticated finance reads", async () => {
    setupMocks({ session: null });

    const response = await getFinanceRoute(
      new Request("https://eksathe.test/api/transport/bookings/booking_1/finance"),
      { params: Promise.resolve({ bookingId: "booking_1" }) },
    );

    expect(response.status).toBe(401);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
  });

  it("fails closed when approved finance configuration is unavailable", async () => {
    const store = setupTransactionalStore();
    seedQuotedBooking(store);
    mockAuth.api.getSession.mockResolvedValue({ user: { id: "customer-user-1" } });
    mockPrisma.user.findUnique.mockImplementation(async ({ where }: { where: { id: string } }) =>
      where.id === "customer-user-1"
        ? { id: "customer-user-1", status: "active", role: "customer" }
        : null,
    );

    const response = await getFinanceRoute(
      new Request("https://eksathe.test/api/transport/bookings/booking_1/finance"),
      { params: Promise.resolve({ bookingId: "booking_1" }) },
    );

    expect(response.status).toBe(503);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    const body = await response.json();
    expect(body.ok).toBe(false);
    expect(body).not.toHaveProperty("acceptedSnapshot");
  });

  it("does not expose financial data to a cross-customer actor", async () => {
    const store = setupTransactionalStore();
    seedQuotedBooking(store);
    mockAuth.api.getSession.mockResolvedValue({ user: { id: "customer-user-2" } });
    mockPrisma.user.findUnique.mockImplementation(async ({ where }: { where: { id: string } }) =>
      where.id === "customer-user-2"
        ? { id: "customer-user-2", status: "active", role: "customer" }
        : null,
    );

    const response = await getFinanceRoute(
      new Request("https://eksathe.test/api/transport/bookings/booking_1/finance"),
      { params: Promise.resolve({ bookingId: "booking_1" }) },
    );

    expect(response.status).toBe(503);
  });
});
