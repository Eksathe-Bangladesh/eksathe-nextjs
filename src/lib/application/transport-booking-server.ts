import "server-only";
import { randomUUID, createHash } from "node:crypto";

import { headers } from "next/headers";
import { z } from "zod";

import type { Prisma } from "@/generated/prisma/client";
import { auth } from "@/lib/auth";
import { shipmentIdempotencyKeySchema } from "@/lib/domain/logistics";
import {
  trackingActorSchema,
  trackingIdentifierSchema as id,
  trackingTimestampSchema as time,
} from "@/lib/domain/logistics-tracking";
import { isMobilityListingKind } from "@/lib/domain/marketplace-rules";
import {
  transportSchedulingPolicySchema,
  type TransportSchedulingPolicy,
} from "@/lib/domain/transport-availability";
import {
  journeyPolicySchema,
  journeySchema,
  transportLifecycleSchema,
  type JourneyPolicy,
  type TransportLifecycle,
} from "@/lib/domain/transport-booking";
import { type DriverPolicy } from "@/lib/domain/transport-driver";
import type { ReservationFleetFacts } from "@/lib/domain/transport-reservation";
import { type VehiclePolicy } from "@/lib/domain/transport-vehicle";
import { prisma } from "@/lib/prisma";

import {
  createTransportBookingService,
  type TransportDependencies,
  type TransportPolicy,
  type TransportGrant,
  type TransportState,
} from "./transport-booking";
import { createTransportBookingPrismaRepository } from "./transport-booking-prisma";
import { parseTransportVehiclePolicy, parseTransportDriverPolicy } from "./transport-policy-json";
import { createTransportBookingPricingResolution } from "./transport-quotes";
import { mapPrismaQuoteRecord } from "./transport-quotes-prisma";

type Actor = z.output<typeof trackingActorSchema>;

type PolicyDb = Pick<Prisma.TransactionClient, "platformSetting">;
async function getPlatformSetting<T>(key: string, db: PolicyDb = prisma): Promise<T | null> {
  const row = await db.platformSetting.findUnique({ where: { key } });
  if (!row) return null;
  return row.value as T;
}

async function getJourneyPolicy(db: PolicyDb = prisma): Promise<JourneyPolicy | null> {
  const raw = await getPlatformSetting<JourneyPolicy>("transport.journey.policy", db);
  if (!raw) return null;
  try {
    return journeyPolicySchema.parse(raw);
  } catch {
    return null;
  }
}

async function getBookingLifecyclePolicy(
  db: PolicyDb = prisma,
): Promise<TransportLifecycle | null> {
  const raw = await getPlatformSetting<TransportLifecycle>(
    "transport.booking.lifecycle.policy",
    db,
  );
  if (!raw) return null;
  try {
    return transportLifecycleSchema.parse(raw);
  } catch {
    return null;
  }
}

async function getTripLifecyclePolicy(db: PolicyDb = prisma): Promise<TransportLifecycle | null> {
  const raw = await getPlatformSetting<TransportLifecycle>("transport.trip.lifecycle.policy", db);
  if (!raw) return null;
  try {
    return transportLifecycleSchema.parse(raw);
  } catch {
    return null;
  }
}

async function getFleetPolicies(db: PolicyDb = prisma): Promise<{
  vehicle: VehiclePolicy;
  driver: DriverPolicy;
  scheduling: TransportSchedulingPolicy;
} | null> {
  const [vehicle, driver, scheduling] = await Promise.all([
    getTransportVehiclePolicy(db),
    getTransportDriverPolicy(db),
    getTransportSchedulingPolicy(db),
  ]);
  if (!vehicle || !driver || !scheduling) return null;
  return { vehicle, driver, scheduling };
}

async function getTransportVehiclePolicy(db: PolicyDb = prisma): Promise<VehiclePolicy | null> {
  const raw = await getPlatformSetting<VehiclePolicy>("transport.vehicle.policy", db);
  if (!raw) return null;
  try {
    return parseTransportVehiclePolicy(raw);
  } catch {
    return null;
  }
}

async function getTransportDriverPolicy(db: PolicyDb = prisma): Promise<DriverPolicy | null> {
  const raw = await getPlatformSetting<DriverPolicy>("transport.driver.policy", db);
  if (!raw) return null;
  try {
    return parseTransportDriverPolicy(raw);
  } catch {
    return null;
  }
}

async function getTransportSchedulingPolicy(
  db: PolicyDb = prisma,
): Promise<TransportSchedulingPolicy | null> {
  const raw = await getPlatformSetting<TransportSchedulingPolicy>(
    "transport.scheduling.policy",
    db,
  );
  if (!raw) return null;
  try {
    return transportSchedulingPolicySchema.parse(raw);
  } catch {
    return null;
  }
}

async function getEvidencePolicy(
  db: PolicyDb = prisma,
): Promise<{ approval: "approved"; version: string } | null> {
  const raw = await getPlatformSetting<{ approval: string; version: string }>(
    "transport.evidence.policy",
    db,
  );
  if (!raw) return null;
  try {
    const parsed = z
      .strictObject({ approval: z.literal("approved"), version: z.string() })
      .parse(raw);
    return parsed;
  } catch {
    return null;
  }
}

async function getTransportPolicy(db: PolicyDb = prisma): Promise<TransportPolicy | null> {
  const [journey, booking, trip, fleet, evidence] = await Promise.all([
    getJourneyPolicy(db),
    getBookingLifecyclePolicy(db),
    getTripLifecyclePolicy(db),
    getFleetPolicies(db),
    getEvidencePolicy(db),
  ]);
  const execution = z
    .strictObject({
      approval: z.literal("approved"),
      version: id,
      maxHistory: z.number().int().positive().max(10000),
      maxHistoryRecords: z.number().int().positive().max(10000),
      notificationsApproved: z.literal(true),
      creationNotificationTemplates: z.array(id).max(0),
    })
    .safeParse(await getPlatformSetting("transport.booking.execution.policy", db));
  if (!journey || !booking || !trip || !fleet || !evidence || !execution.success) return null;
  return {
    journey,
    booking,
    trip,
    fleet: {
      vehicle: fleet.vehicle,
      driver: fleet.driver,
      scheduling: fleet.scheduling,
      maxHistoryRecords: execution.data.maxHistoryRecords,
    },
    maxHistory: execution.data.maxHistory,
    creationNotificationTemplates: execution.data.creationNotificationTemplates,
    notificationsApproved: execution.data.notificationsApproved,
    evidence,
  };
}

type ActorContext = {
  userId: string;
  role: string;
  providerId: string | null;
  isOperations: boolean;
  driverAssociation: {
    providerId: string;
    driverRecordId: string;
  } | null;
};

type AuthorityDb = Pick<
  Prisma.TransactionClient,
  "user" | "marketplaceListing" | "marketplaceRequest" | "providerProfile" | "staffGrant"
> & {
  transportDriverAssociation?: {
    findUnique(input: unknown): Promise<{
      providerId: string;
      driverRecordId: string;
      status: "PENDING" | "ACTIVE" | "REVOKED";
    } | null>;
  };
};

async function loadAuthority(db: AuthorityDb, userId: string): Promise<ActorContext | null> {
  const user = await db.user.findUnique({
    where: { id: userId },
    select: { id: true, status: true, role: true },
  });
  if (!user || user.id !== userId || user.status !== "active") return null;

  const [provider, staffGrant, driverAssociation] = await Promise.all([
    db.providerProfile.findUnique({ where: { userId }, select: { id: true, status: true } }),
    db.staffGrant.findFirst({
      where: { userId, permission: "OPERATIONS" },
      select: { id: true },
    }),
    db.transportDriverAssociation?.findUnique({
      where: { userId },
      select: { providerId: true, driverRecordId: true, status: true },
    }) ?? Promise.resolve(null),
  ]);

  return {
    userId,
    role: user.role,
    providerId: provider?.status === "APPROVED" ? provider.id : null,
    isOperations: user.role === "super_admin" || Boolean(staffGrant),
    driverAssociation:
      driverAssociation?.status === "ACTIVE"
        ? {
            providerId: driverAssociation.providerId,
            driverRecordId: driverAssociation.driverRecordId,
          }
        : null,
  };
}

async function getAuthenticatedActor(): Promise<ActorContext | null> {
  try {
    const session = await auth.api.getSession({ headers: await headers() });
    const parsedUserId = id.safeParse(session?.user?.id);
    if (!parsedUserId.success) return null;
    return await loadAuthority(prisma, parsedUserId.data);
  } catch {
    return null;
  }
}

async function resolveGrant(
  db: AuthorityDb,
  actor: ActorContext,
  operation: string,
  listingId: string,
  requestId: string | null,
  customerIdOverride?: string,
  state?: TransportState | null,
): Promise<TransportGrant | null> {
  const customerId = customerIdOverride ?? actor.userId;

  const customer = await db.user.findUnique({
    where: { id: customerId },
    select: { id: true, status: true },
  });
  if (!customer || customer.id !== customerId || customer.status !== "active") return null;

  const listing = await db.marketplaceListing.findUnique({
    where: { id: listingId },
    select: {
      id: true,
      providerId: true,
      kind: true,
      sectorSlug: true,
      archivedAt: true,
      isPublished: true,
      moderationStatus: true,
      provider: {
        select: {
          id: true,
          status: true,
          user: { select: { id: true, status: true } },
          capabilities: { select: { kind: true, sectorSlug: true, status: true } },
        },
      },
    },
  });

  if (
    !listing ||
    listing.id !== listingId ||
    !isMobilityListingKind(listing.kind) ||
    !listing.provider ||
    listing.provider.id !== listing.providerId ||
    !listing.provider.user?.id ||
    listing.provider.user.id === customerId
  ) {
    return null;
  }

  let audience: TransportGrant["audience"];
  if (actor.userId === customerId) {
    audience = "customer";
  } else if (actor.providerId !== null && actor.providerId === listing.providerId) {
    audience = "provider";
  } else if (actor.isOperations) {
    if (actor.role !== "super_admin") {
      const scope = await db.staffGrant.findFirst({
        where: {
          userId: actor.userId,
          permission: "OPERATIONS",
          scopeKey: { in: [listing.sectorSlug, "global"] },
        },
        select: { id: true },
      });
      if (!scope) return null;
    }
    audience = "operations";
  } else if (
    operation.startsWith("trip.") &&
    actor.driverAssociation &&
    actor.driverAssociation.providerId === listing.providerId &&
    state?.providerId === listing.providerId &&
    state.trip?.driverId === actor.driverAssociation.driverRecordId
  ) {
    audience = "driver";
  } else {
    return null;
  }

  // Action-specific audiences are fail-closed. This is deliberately narrower
  // than the lifecycle itself: an action absent here must not mutate a booking.
  const actionAudiences: Readonly<Record<string, readonly TransportGrant["audience"][]>> = {
    read: ["customer", "provider", "driver", "operations"],
    "booking.create": ["customer"],
    "booking.update": ["customer"],
    "booking.accept-quote": ["customer"],
    "booking.reject": ["customer"],
    "booking.cancel": ["customer"],
    "booking.confirm": ["provider", "operations"],
    "booking.reserve": ["provider", "operations"],
    "booking.release": ["provider", "operations"],
    "booking.expire-reservation": ["provider", "operations"],
    "booking.create-trip": ["provider", "operations"],
    "booking.review": ["operations"],
    "booking.expire": ["customer", "operations"],
  };
  const tripAudiences: Readonly<Record<string, readonly TransportGrant["audience"][]>> = {
    "trip.confirm": ["provider", "driver", "operations"],
    "trip.prepare": ["provider", "driver", "operations"],
    "trip.initiate-pickup": ["provider", "driver", "operations"],
    "trip.confirm-pickup": ["provider", "driver", "operations"],
    "trip.depart": ["provider", "driver", "operations"],
    "trip.in-transit": ["provider", "driver", "operations"],
    "trip.arrive": ["provider", "driver", "operations"],
    "trip.confirm-delivery": ["provider", "operations"],
    "trip.complete": ["provider", "driver", "operations"],
    "trip.cancel": ["provider", "operations"],
    "trip.exception": ["provider", "driver", "operations"],
  };
  const supportedTripAction =
    operation.startsWith("trip.") && tripAudiences[operation]?.includes(audience) === true;
  if (!supportedTripAction && !actionAudiences[operation]?.includes(audience)) return null;

  if (operation === "booking.create") {
    if (audience !== "customer") return null;
    if (
      listing.archivedAt !== null ||
      !listing.isPublished ||
      listing.moderationStatus !== "APPROVED" ||
      listing.provider.status !== "APPROVED" ||
      listing.provider.user.status !== "active" ||
      !listing.provider.capabilities.some(
        (c) =>
          c.kind === listing.kind && c.sectorSlug === listing.sectorSlug && c.status === "APPROVED",
      )
    ) {
      return null;
    }
  }

  if (requestId) {
    const request = await db.marketplaceRequest.findUnique({
      where: { id: requestId },
      select: { id: true, buyerId: true, providerId: true, listingId: true, status: true },
    });
    if (
      !request ||
      request.id !== requestId ||
      request.buyerId !== customerId ||
      request.providerId !== listing.providerId ||
      request.listingId !== listingId ||
      (operation === "booking.create" && !["OPEN", "QUOTED"].includes(request.status))
    ) {
      return null;
    }
  }

  return {
    operation,
    customerId,
    providerId: listing.providerId,
    listingId,
    requestId,
    revision: "booking-auth-v3",
    audience,
    driverId: audience === "driver" ? (actor.driverAssociation?.driverRecordId ?? null) : null,
    driverUserId: audience === "driver" ? actor.userId : null,
    includePrivateNotes: audience === "operations",
  };
}

async function authorizeBookingAction(
  input: Parameters<TransportDependencies["authorization"]["authorize"]>[0],
) {
  const context = await getAuthenticatedActor();
  if (!context || input.actor.kind !== "USER" || input.actor.userId !== context.userId) {
    return null;
  }

  if (input.operation === "booking.create") {
    if (
      input.state !== null ||
      !input.command ||
      input.command.domain !== "booking" ||
      input.command.action !== "create" ||
      !input.command.listingId
    ) {
      return null;
    }
    return resolveGrant(
      prisma,
      context,
      input.operation,
      input.command.listingId,
      input.command.requestId,
    );
  }

  if (!input.state) return null;
  if (input.operation === "read") {
    if (input.command !== null) return null;
  } else if (
    !input.command ||
    `${input.command.domain}.${input.command.action}` !== input.operation
  ) {
    return null;
  }

  return resolveGrant(
    prisma,
    context,
    input.operation,
    input.state.listingId,
    input.state.requestId,
    input.state.customerId,
    input.state,
  );
}
function policyFingerprint(policy: TransportPolicy) {
  return createHash("sha256")
    .update(
      JSON.stringify(policy, (_key, value) =>
        value instanceof RegExp ? { source: value.source, flags: value.flags } : value,
      ),
    )
    .digest("hex");
}
function createIdGenerator() {
  return {
    async generate(kind: "booking" | "reference" | "reservation" | "trip") {
      return kind + "_" + randomUUID();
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

function createFleetResolver() {
  return {
    async resolve(input: {
      state: TransportState;
      vehicleId: string;
      driverId: string;
      actor: Actor;
    }): Promise<(ReservationFleetFacts & { volumeApproved: boolean }) | null> {
      const [vehicleRecord, driverRecord] = await Promise.all([
        prisma.transportFleetRecord.findUnique({ where: { id: input.vehicleId } }),
        prisma.transportFleetRecord.findUnique({ where: { id: input.driverId } }),
      ]);

      if (!vehicleRecord || !driverRecord) return null;
      if (vehicleRecord.kind !== "VEHICLE" || driverRecord.kind !== "DRIVER") return null;
      if (
        vehicleRecord.providerId !== input.state.providerId ||
        driverRecord.providerId !== input.state.providerId
      )
        return null;
      const prismaWithDriverAreas = prisma as typeof prisma & {
        transportDriverAssociation?: {
          findFirst(input: unknown): Promise<{ id: string } | null>;
        };
        transportServiceArea?: {
          findMany(
            input: unknown,
          ): Promise<readonly { district: string; upazila: string | null }[]>;
        };
        transportVehicleServiceArea?: {
          findMany(
            input: unknown,
          ): Promise<readonly { district: string; upazila: string | null }[]>;
        };
      };
      const association =
        (await prismaWithDriverAreas.transportDriverAssociation?.findFirst({
          where: {
            providerId: input.state.providerId,
            driverRecordId: input.driverId,
            status: "ACTIVE",
          },
          select: { id: true },
        })) ?? null;
      const providerAreas =
        (await prismaWithDriverAreas.transportServiceArea?.findMany({
          where: { providerId: input.state.providerId, active: true },
          select: { district: true, upazila: true },
        })) ?? [];
      const vehicleAreas =
        (await prismaWithDriverAreas.transportVehicleServiceArea?.findMany({
          where: { providerId: input.state.providerId, vehicleId: input.vehicleId, active: true },
          select: { district: true, upazila: true },
        })) ?? [];
      const adaptersAvailable =
        prismaWithDriverAreas.transportDriverAssociation !== undefined &&
        prismaWithDriverAreas.transportServiceArea !== undefined &&
        prismaWithDriverAreas.transportVehicleServiceArea !== undefined;
      if (
        adaptersAvailable &&
        (!association || providerAreas.length === 0 || vehicleAreas.length === 0)
      )
        return null;
      if (adaptersAvailable) {
        const journeyText =
          `${input.state.journey.pickup} ${input.state.journey.destination}`.toLowerCase();
        const providerEligible = providerAreas.some(
          (area) =>
            journeyText.includes(area.district.toLowerCase()) ||
            (area.upazila ? journeyText.includes(area.upazila.toLowerCase()) : false),
        );
        const vehicleEligible = vehicleAreas.some(
          (area) =>
            journeyText.includes(area.district.toLowerCase()) ||
            (area.upazila ? journeyText.includes(area.upazila.toLowerCase()) : false),
        );
        if (!providerEligible || !vehicleEligible) return null;
      }

      return {
        vehicleId: vehicleRecord.id,
        driverId: driverRecord.id,
        vehicleProviderId: vehicleRecord.providerId,
        driverProviderId: driverRecord.providerId,
        vehicleVersion: vehicleRecord.version,
        driverVersion: driverRecord.version,
        revision: "fleet-v1",
        vehicle: vehicleRecord.data,
        driver: driverRecord.data,
        volumeApproved: false,
      };
    },
  };
}

function createPricingResolver() {
  return {
    async resolve(input: {
      state: TransportState;
      quote: { id: string; version: string };
      actor: Actor;
    }): Promise<{
      bookingId: string;
      quote: { id: string; version: string };
      revision: string;
      expiresAt: string;
      calculation: import("@/lib/domain/logistics-pricing").TrustedLogisticsQuoteCalculation;
      transportFee: unknown;
      charges: { code: string; amount: unknown }[];
    } | null> {
      const row = await prisma.transportQuoteRecord.findUnique({
        where: { id: input.quote.id },
        include: { audits: { orderBy: { sequence: "asc" } } },
      });
      if (!row || row.bookingId !== input.state.id) return null;

      const record = mapPrismaQuoteRecord(row, row.audits);
      if (
        record.status !== "ACCEPTED" ||
        !record.acceptedSnapshot ||
        record.customerId !== input.state.customerId ||
        (record.providerId !== null && record.providerId !== input.state.providerId)
      ) {
        return null;
      }

      let resolution;
      try {
        resolution = createTransportBookingPricingResolution(record);
      } catch {
        return null;
      }
      if (
        resolution.bookingId !== input.state.id ||
        resolution.quote.id !== input.quote.id ||
        resolution.quote.version !== input.quote.version
      ) {
        return null;
      }

      // The booking service re-creates the immutable snapshot from a trusted
      // calculation; strip the stored snapshot version before handing it over.
      return {
        bookingId: resolution.bookingId,
        quote: resolution.quote,
        revision: resolution.revision,
        expiresAt: resolution.expiresAt,
        calculation: {
          sourceQuoteId: resolution.calculation.sourceQuoteId,
          amount: resolution.calculation.amount,
          currency: resolution.calculation.currency,
          calculationBasis: resolution.calculation.calculationBasis,
          calculationVersion: resolution.calculation.calculationVersion,
          classification: resolution.calculation.classification,
          quoteStatus: resolution.calculation.quoteStatus,
          capturedAt: resolution.calculation.capturedAt,
        },
        transportFee: resolution.transportFee,
        charges: [...resolution.charges],
      };
    },
  };
}

function createEvidenceResolver() {
  return {
    async resolve(_input: {
      state: TransportState;
      actor: Actor;
      operation: string;
    }): Promise<import("./transport-booking").TransportEvidence | null> {
      return null;
    },
  };
}

export async function getTransportBookingService() {
  const policy = await getTransportPolicy();
  if (!policy) {
    throw new Error("Transport booking policy unavailable");
  }

  const actorContext = await getAuthenticatedActor();
  if (!actorContext) {
    throw new Error("Unauthenticated or unauthorized customer");
  }

  const deps: TransportDependencies = {
    policy,
    identity: {
      getActor: async () => ({
        kind: "USER",
        authenticatedUserId: actorContext.userId,
      }),
    },
    authorization: {
      authorize: authorizeBookingAction,
    },
    identifiers: createIdGenerator(),
    clock: createClock(),
    fleet: createFleetResolver(),
    pricing: createPricingResolver(),
    evidence: createEvidenceResolver(),
    repository: createTransportBookingPrismaRepository(async (tx, command) => {
      // The generic evidence resolver has no production consumption adapter.
      // Keep evidence milestones disabled even when a lifecycle rule says
      // evidence: "none". This gate also covers callers of the exported service.
      if (
        ["trip.confirm-pickup", "trip.confirm-delivery", "trip.complete"].includes(
          command.audit.action,
        )
      )
        return false;
      const freshPolicy = await getTransportPolicy(tx);
      if (!freshPolicy || policyFingerprint(freshPolicy) !== policyFingerprint(policy))
        return false;
      // Another action must not enter an evidence milestone's destination.
      // A self-loop milestone does not define a distinct protected status.
      if (
        command.audit.action.startsWith("trip.") &&
        command.previous?.trip?.status !== command.next.trip?.status &&
        freshPolicy.trip.rules.some(
          (rule) =>
            ["confirm-pickup", "confirm-delivery", "complete"].includes(rule.action) &&
            rule.from !== rule.to &&
            rule.to === command.next.trip?.status,
        )
      )
        return false;
      if (
        command.authorization.actor.kind !== "USER" ||
        command.authorization.actor.userId !== actorContext.userId ||
        command.next.customerId !== command.authorization.grant.customerId
      )
        return false;

      const freshAuthority = await loadAuthority(tx, actorContext.userId);
      if (!freshAuthority) return false;
      const fresh = await resolveGrant(
        tx,
        freshAuthority,
        command.audit.action,
        command.next.listingId,
        command.next.requestId,
        command.next.customerId,
        command.next,
      );
      return (
        fresh !== null && JSON.stringify(fresh) === JSON.stringify(command.authorization.grant)
      );
    }),
  };

  return createTransportBookingService(deps);
}

const createBookingSchema = z.strictObject({
  listingId: id,
  requestId: id.nullable(),
  pickup: journeySchema.shape.pickup,
  destination: journeySchema.shape.destination,
  windowStart: time,
  windowEnd: time,
  cargoDescription: journeySchema.shape.cargoDescription,
  weightKg: journeySchema.shape.weightKg,
  volumeM3: journeySchema.shape.volumeM3,
  passengers: journeySchema.shape.passengers,
  vehicleClass: id,
  idempotencyKey: shipmentIdempotencyKeySchema,
});
export async function createBooking(raw: unknown) {
  const parsed = createBookingSchema.safeParse(raw);
  if (!parsed.success) return { ok: false as const, code: "INVALID_INPUT" as const };
  const input = parsed.data;
  let service;
  try {
    service = await getTransportBookingService();
  } catch {
    return { ok: false as const, code: "TRANSPORT_UNAVAILABLE" as const };
  }

  const journey = {
    pickup: input.pickup,
    destination: input.destination,
    window: { start: input.windowStart, end: input.windowEnd },
    cargoDescription: input.cargoDescription,
    weightKg: input.weightKg,
    volumeM3: input.volumeM3,
    passengers: input.passengers,
    vehicleClass: input.vehicleClass,
  };

  const result = await service.execute({
    bookingId: null,
    expectedVersion: 0,
    idempotencyKey: input.idempotencyKey,
    domain: "booking",
    action: "create",
    listingId: input.listingId,
    requestId: input.requestId,
    journey,
    quote: null,
    reservation: null,
    reason: null,
  });

  return result;
}

export async function getBooking(input: { bookingId: string }) {
  let service;
  try {
    service = await getTransportBookingService();
  } catch {
    return { ok: false as const, code: "TRANSPORT_UNAVAILABLE" as const };
  }

  const result = await service.get(input.bookingId);
  return result;
}

const bookingCommandSchema = z.strictObject({
  expectedVersion: z.number().int().min(1).max(2147483646),
  idempotencyKey: shipmentIdempotencyKeySchema,
  action: id,
  journey: z.unknown().nullable().optional(),
  quote: z
    .strictObject({ id, version: z.string().min(1).max(128) })
    .nullable()
    .optional(),
  reservation: z
    .strictObject({ vehicleId: id, driverId: id, expiresAt: time })
    .nullable()
    .optional(),
  reason: z.string().trim().min(1).max(1000).nullable().optional(),
});

export async function executeBookingCommand(bookingId: string, raw: unknown) {
  const parsedBookingId = id.safeParse(bookingId);
  const parsed = bookingCommandSchema.safeParse(raw);
  if (!parsedBookingId.success || !parsed.success) {
    return { ok: false as const, code: "INVALID_INPUT" as const };
  }
  let service;
  try {
    service = await getTransportBookingService();
  } catch {
    return { ok: false as const, code: "TRANSPORT_UNAVAILABLE" as const };
  }

  return service.execute({
    bookingId: parsedBookingId.data,
    expectedVersion: parsed.data.expectedVersion,
    idempotencyKey: parsed.data.idempotencyKey,
    domain: "booking",
    action: parsed.data.action,
    listingId: null,
    requestId: null,
    journey: parsed.data.journey ?? null,
    quote: parsed.data.quote ?? null,
    reservation: parsed.data.reservation ?? null,
    reason: parsed.data.reason ?? null,
  });
}

const tripCommandSchema = z.strictObject({
  expectedVersion: z.number().int().min(1).max(2147483646),
  idempotencyKey: shipmentIdempotencyKeySchema,
  action: id,
  reason: z.string().trim().min(1).max(1000).nullable().optional(),
});

export async function executeTripCommand(bookingId: string, raw: unknown) {
  const parsedBookingId = id.safeParse(bookingId);
  const parsed = tripCommandSchema.safeParse(raw);
  if (!parsedBookingId.success || !parsed.success) {
    return { ok: false as const, code: "INVALID_INPUT" as const };
  }
  let service;
  try {
    service = await getTransportBookingService();
  } catch {
    return { ok: false as const, code: "TRANSPORT_UNAVAILABLE" as const };
  }

  return service.execute({
    bookingId: parsedBookingId.data,
    expectedVersion: parsed.data.expectedVersion,
    idempotencyKey: parsed.data.idempotencyKey,
    domain: "trip",
    action: parsed.data.action,
    listingId: null,
    requestId: null,
    journey: null,
    quote: null,
    reservation: null,
    reason: parsed.data.reason ?? null,
  });
}

/**
 * Read-side projection scoped to the authenticated actor. Owners see their own
 * bookings; operations see the sector they are granted (or everything for a
 * super administrator). The query never trusts a caller-supplied owner id.
 */
export async function listTransportBookingsForActor() {
  const actor = await getAuthenticatedActor();
  if (!actor) {
    return { ok: false as const, code: "UNAUTHENTICATED" as const };
  }

  let where: Prisma.TransportBookingRecordWhereInput;
  if (actor.isOperations) {
    if (actor.role === "super_admin") {
      where = {};
    } else {
      const grants = await prisma.staffGrant.findMany({
        where: { userId: actor.userId, permission: "OPERATIONS" },
        select: { scopeKey: true },
      });
      const scopeKeys = grants.map((grant) => grant.scopeKey);
      if (scopeKeys.includes("global")) {
        where = {};
      } else {
        const listings = await prisma.marketplaceListing.findMany({
          where: { sectorSlug: { in: scopeKeys } },
          select: { id: true },
        });
        where = { listingId: { in: listings.map((listing) => listing.id) } };
      }
    }
  } else {
    const ownership: Prisma.TransportBookingRecordWhereInput[] = [{ customerId: actor.userId }];
    if (actor.providerId) ownership.push({ providerId: actor.providerId });
    where = { OR: ownership };
  }

  const bookings = await prisma.transportBookingRecord.findMany({
    where,
    select: {
      id: true,
      reference: true,
      status: true,
      version: true,
      customerId: true,
      providerId: true,
      journey: true,
      price: true,
      reservation: true,
      trip: true,
      createdAt: true,
      updatedAt: true,
    },
    orderBy: { updatedAt: "desc" },
    take: 50,
  });

  return { ok: true as const, bookings };
}
