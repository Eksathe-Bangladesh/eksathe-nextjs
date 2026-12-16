import "server-only";
import { randomUUID } from "node:crypto";

import { headers } from "next/headers";
import { z } from "zod";

import type { Prisma } from "@/generated/prisma/client";
import { auth } from "@/lib/auth";
import { trackingIdentifierSchema as id } from "@/lib/domain/logistics-tracking";
import { isMobilityListingKind } from "@/lib/domain/marketplace-rules";
import { journeySchema } from "@/lib/domain/transport-booking";
import { prisma } from "@/lib/prisma";

import {
  getProviderPricingConstraint,
  getTransportPricingPolicy,
  getTransportQuoteExpiryPolicy,
  getTransportRouteDistancePolicy,
  resolveAuthoritativeRouteDistance,
} from "./transport-pricing-server";
import {
  createTransportQuoteService,
  type QuoteOperation,
  type TransportQuoteRecord,
} from "./transport-quotes";
import {
  createTransportQuotePrismaRepository,
  mapPrismaQuoteRecord,
} from "./transport-quotes-prisma";

const idemKeySchema = z
  .string()
  .min(16)
  .max(128)
  .regex(/^[A-Za-z0-9_-]+$/);

const measurementSchema = z
  .string()
  .regex(/^(?:0|[1-9]\d{0,8})(?:\.\d{1,3})?$/)
  .transform((value) => {
    const [whole, fraction = ""] = value.split(".");
    return `${whole}.${fraction.padEnd(3, "0")}`;
  });

type QuoteActorContext =
  | { kind: "CUSTOMER"; id: string; userId: string }
  | { kind: "PROVIDER"; id: string; userId: string; providerId: string }
  | { kind: "OPERATIONS"; id: string; userId: string; role: string };

type AuthDb = Pick<
  Prisma.TransactionClient,
  "user" | "providerProfile" | "staffGrant" | "transportBookingRecord" | "marketplaceListing"
>;

async function getAuthenticatedUserId(): Promise<string | null> {
  try {
    const session = await auth.api.getSession({ headers: await headers() });
    const parsed = id.safeParse(session?.user?.id);
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

async function resolveQuoteActor(
  expectedKind: "CUSTOMER" | "PROVIDER" | "OPERATIONS",
  db: AuthDb = prisma,
): Promise<QuoteActorContext | null> {
  const userId = await getAuthenticatedUserId();
  if (!userId) return null;

  const user = await db.user.findUnique({
    where: { id: userId },
    select: { id: true, status: true, role: true },
  });
  if (!user || user.id !== userId || user.status !== "active") return null;

  if (expectedKind === "CUSTOMER") {
    return { kind: "CUSTOMER", id: user.id, userId: user.id };
  }

  if (expectedKind === "PROVIDER") {
    const provider = await db.providerProfile.findUnique({
      where: { userId: user.id },
      select: { id: true, status: true },
    });
    if (!provider || provider.status !== "APPROVED") return null;
    return { kind: "PROVIDER", id: provider.id, userId: user.id, providerId: provider.id };
  }

  if (user.role === "super_admin") {
    return { kind: "OPERATIONS", id: user.id, userId: user.id, role: user.role };
  }

  const grant = await db.staffGrant.findFirst({
    where: { userId: user.id, permission: "OPERATIONS" },
    select: { id: true },
  });
  if (!grant) return null;
  return { kind: "OPERATIONS", id: user.id, userId: user.id, role: user.role };
}

async function resolveQuoteReadActor(
  quoteId: string,
  db: AuthDb = prisma,
): Promise<QuoteActorContext | null> {
  const userId = await getAuthenticatedUserId();
  if (!userId) return null;

  const user = await db.user.findUnique({
    where: { id: userId },
    select: { id: true, status: true, role: true },
  });
  if (!user || user.id !== userId || user.status !== "active") return null;

  const quote = await prisma.transportQuoteRecord.findUnique({
    where: { id: quoteId },
    select: {
      customerId: true,
      providerId: true,
      booking: {
        select: {
          providerId: true,
          listingId: true,
          provider: { select: { userId: true, status: true } },
        },
      },
    },
  });
  if (!quote) return null;

  if (quote.customerId === user.id) {
    return { kind: "CUSTOMER", id: user.id, userId: user.id };
  }

  if (
    quote.booking.provider.userId === user.id &&
    quote.booking.provider.status === "APPROVED" &&
    (quote.providerId === null || quote.providerId === quote.booking.providerId)
  ) {
    return {
      kind: "PROVIDER",
      id: quote.booking.providerId,
      userId: user.id,
      providerId: quote.booking.providerId,
    };
  }

  if (user.role === "super_admin") {
    return { kind: "OPERATIONS", id: user.id, userId: user.id, role: user.role };
  }

  const listing = await db.marketplaceListing.findUnique({
    where: { id: quote.booking.listingId },
    select: { sectorSlug: true },
  });
  if (!listing) return null;

  const staffGrant = await db.staffGrant.findFirst({
    where: {
      userId: user.id,
      permission: "OPERATIONS",
      scopeKey: { in: [listing.sectorSlug, "global"] },
    },
    select: { id: true },
  });
  if (!staffGrant) return null;
  return { kind: "OPERATIONS", id: user.id, userId: user.id, role: user.role };
}

async function authorizeQuoteOperation(
  db: AuthDb,
  actorContext: QuoteActorContext,
  input: {
    actor: { id: string; kind: "CUSTOMER" | "PROVIDER" | "OPERATIONS" | "SYSTEM" };
    action: QuoteOperation;
    bookingId: string;
    quote: TransportQuoteRecord | null;
  },
) {
  if (input.actor.kind !== actorContext.kind || input.actor.id !== actorContext.id) {
    return null;
  }

  const booking = await db.transportBookingRecord.findUnique({
    where: { id: input.bookingId },
    select: {
      id: true,
      customerId: true,
      providerId: true,
      listingId: true,
      status: true,
      provider: {
        select: {
          id: true,
          userId: true,
          status: true,
          user: { select: { id: true, status: true } },
          capabilities: { select: { kind: true, sectorSlug: true, status: true } },
        },
      },
      customer: { select: { id: true, status: true } },
    },
  });
  if (
    !booking ||
    booking.id !== input.bookingId ||
    booking.customer.status !== "active" ||
    booking.provider.id !== booking.providerId ||
    booking.provider.status !== "APPROVED" ||
    booking.provider.user.status !== "active" ||
    booking.provider.user.id === booking.customerId
  ) {
    return null;
  }

  const listing = await db.marketplaceListing.findUnique({
    where: { id: booking.listingId },
    select: {
      id: true,
      providerId: true,
      kind: true,
      sectorSlug: true,
    },
  });
  if (
    !listing ||
    listing.providerId !== booking.providerId ||
    !isMobilityListingKind(listing.kind) ||
    !booking.provider.capabilities.some(
      (c) =>
        c.kind === listing.kind && c.sectorSlug === listing.sectorSlug && c.status === "APPROVED",
    )
  ) {
    return null;
  }

  const makeGrant = () => ({
    allowed: true as const,
    actorId: actorContext.id,
    action: input.action,
    resourceId: input.quote?.id ?? booking.id,
    ownerId: input.quote?.customerId ?? booking.customerId,
    audience: actorContext.kind,
    authorizationRevision: "quote-auth-v1",
  });

  switch (input.action) {
    case "REQUEST_QUOTE": {
      if (
        actorContext.kind !== "CUSTOMER" ||
        input.quote !== null ||
        booking.customerId !== actorContext.id ||
        !["open", "quoted"].includes(booking.status)
      ) {
        return null;
      }
      return makeGrant();
    }
    case "SUBMIT_PROVIDER_QUOTE": {
      if (
        actorContext.kind !== "PROVIDER" ||
        !input.quote ||
        booking.providerId !== actorContext.id ||
        (input.quote.providerId !== null && input.quote.providerId !== actorContext.id) ||
        actorContext.userId === booking.customerId
      ) {
        return null;
      }
      return makeGrant();
    }
    case "APPROVE_PROVIDER_QUOTE":
    case "REJECT_PROVIDER_QUOTE": {
      if (
        actorContext.kind !== "OPERATIONS" ||
        !input.quote ||
        actorContext.userId === booking.customerId ||
        actorContext.userId === booking.provider.userId
      ) {
        return null;
      }
      if (actorContext.role !== "super_admin") {
        const staffGrant = await db.staffGrant.findFirst({
          where: {
            userId: actorContext.userId,
            permission: "OPERATIONS",
            scopeKey: { in: [listing.sectorSlug, "global"] },
          },
          select: { id: true },
        });
        if (!staffGrant) return null;
      }
      return makeGrant();
    }
    case "ACCEPT_QUOTE": {
      if (
        actorContext.kind !== "CUSTOMER" ||
        !input.quote ||
        booking.customerId !== actorContext.id ||
        input.quote.customerId !== actorContext.id ||
        (input.quote.providerId !== null && input.quote.providerId !== booking.providerId)
      ) {
        return null;
      }
      return makeGrant();
    }
    case "EXPIRE_QUOTE": {
      if (!input.quote) return null;
      const authorized =
        (actorContext.kind === "CUSTOMER" && booking.customerId === actorContext.id) ||
        (actorContext.kind === "PROVIDER" && booking.providerId === actorContext.id) ||
        actorContext.kind === "OPERATIONS";
      return authorized ? makeGrant() : null;
    }
    case "READ_QUOTE": {
      if (!input.quote) return null;
      if (actorContext.kind === "CUSTOMER" && input.quote.customerId === actorContext.id) {
        return makeGrant();
      }
      if (
        actorContext.kind === "PROVIDER" &&
        booking.providerId === actorContext.id &&
        (input.quote.providerId === null || input.quote.providerId === actorContext.id)
      ) {
        return makeGrant();
      }
      if (actorContext.kind === "OPERATIONS") {
        if (actorContext.role !== "super_admin") {
          const staffGrant = await db.staffGrant.findFirst({
            where: {
              userId: actorContext.userId,
              permission: "OPERATIONS",
              scopeKey: { in: [listing.sectorSlug, "global"] },
            },
            select: { id: true },
          });
          if (!staffGrant) return null;
        }
        return makeGrant();
      }
      return null;
    }
    default:
      return null;
  }
}

export async function getTransportQuoteService(actorContext: QuoteActorContext) {
  const service = createTransportQuoteService({
    identity: {
      async getActor() {
        return { id: actorContext.id, kind: actorContext.kind };
      },
    },
    authorization: {
      authorize(input) {
        return authorizeQuoteOperation(prisma, actorContext, input);
      },
    },
    identifiers: {
      async generate() {
        return `quote_${randomUUID()}`;
      },
    },
    clock: {
      now() {
        return new Date().toISOString();
      },
    },
    pricing: {
      async resolve({ actor, bookingId }) {
        const now = new Date().toISOString();
        const booking = await prisma.transportBookingRecord.findUnique({
          where: { id: bookingId },
          select: { providerId: true },
        });
        if (!booking) return null;

        const providerScope = actor.kind === "PROVIDER" ? actor.id : null;
        const [pricingBundle, expiryPolicy] = await Promise.all([
          getTransportPricingPolicy(prisma, now, providerScope),
          getTransportQuoteExpiryPolicy(prisma),
        ]);
        if (!pricingBundle || !expiryPolicy) return null;

        return {
          policy: pricingBundle.rawPolicy,
          approval: pricingBundle.rawApproval,
          expiryPolicy,
        };
      },
      async providerConstraint({ actor }) {
        if (actor.kind !== "PROVIDER") return null;
        return getProviderPricingConstraint(actor.id, prisma);
      },
    },
    repository: createTransportQuotePrismaRepository(async (tx, command) => {
      const freshGrant = await authorizeQuoteOperation(tx, actorContext, {
        actor: { id: actorContext.id, kind: actorContext.kind },
        action: command.event.action as QuoteOperation,
        bookingId: command.next.bookingId,
        quote: command.previous,
      });
      if (!freshGrant || JSON.stringify(freshGrant) !== JSON.stringify(command.grant)) {
        return false;
      }

      if (command.event.action !== "EXPIRE_QUOTE") {
        const providerScope = actorContext.kind === "PROVIDER" ? actorContext.providerId : null;
        const freshPricing = await getTransportPricingPolicy(
          tx,
          command.event.recordedAt,
          providerScope,
        );
        if (
          !freshPricing ||
          freshPricing.policy.version !== command.next.policyVersion ||
          freshPricing.policy.revision !== command.next.policyRevision ||
          freshPricing.policy.calculationRevision !== command.next.calculationRevision
        ) {
          return false;
        }
      }

      return true;
    }),
  });

  return service;
}

const requestQuoteInputSchema = z.strictObject({
  bookingId: id,
  goodsCategory: id,
  idempotencyKey: idemKeySchema,
  vehicleCategory: id.optional(),
  distanceKm: measurementSchema.optional(),
  weightKg: measurementSchema.optional(),
});

export async function requestTransportQuote(raw: unknown) {
  const parsed = requestQuoteInputSchema.safeParse(raw);
  if (!parsed.success) {
    return { ok: false as const, code: "INVALID_INPUT" as const };
  }

  const actorContext = await resolveQuoteActor("CUSTOMER");
  if (!actorContext) {
    return { ok: false as const, code: "QUOTE_UNAVAILABLE" as const };
  }

  const booking = await prisma.transportBookingRecord.findUnique({
    where: { id: parsed.data.bookingId },
    select: { id: true, customerId: true, journey: true },
  });
  if (!booking || booking.customerId !== actorContext.id) {
    return { ok: false as const, code: "QUOTE_UNAVAILABLE" as const };
  }

  const parsedJourney = journeySchema.safeParse(booking.journey);
  if (!parsedJourney.success) {
    return { ok: false as const, code: "QUOTE_UNAVAILABLE" as const };
  }
  const journey = parsedJourney.data;
  const authoritativeWeight = journey.weightKg ?? "0.000";
  const authoritativeVehicle = journey.vehicleClass;

  const routePolicy = await getTransportRouteDistancePolicy(prisma);
  if (!routePolicy) {
    return { ok: false as const, code: "QUOTE_UNAVAILABLE" as const };
  }
  const authoritativeDistance = resolveAuthoritativeRouteDistance(
    routePolicy,
    journey.pickup,
    journey.destination,
  );
  if (!authoritativeDistance) {
    return { ok: false as const, code: "QUOTE_UNAVAILABLE" as const };
  }

  if (
    (parsed.data.vehicleCategory !== undefined &&
      parsed.data.vehicleCategory !== authoritativeVehicle) ||
    (parsed.data.weightKg !== undefined && parsed.data.weightKg !== authoritativeWeight) ||
    (parsed.data.distanceKm !== undefined && parsed.data.distanceKm !== authoritativeDistance)
  ) {
    return { ok: false as const, code: "NOT_ALLOWED" as const };
  }

  const service = await getTransportQuoteService(actorContext);
  return service.request({
    bookingId: booking.id,
    expectedVersion: 0,
    idempotencyKey: parsed.data.idempotencyKey,
    goodsCategory: parsed.data.goodsCategory,
    vehicleCategory: authoritativeVehicle,
    distanceKm: authoritativeDistance,
    weightKg: authoritativeWeight,
  });
}

export async function submitProviderQuote(quoteId: string, raw: unknown) {
  const parsedQuoteId = id.safeParse(quoteId);
  if (!parsedQuoteId.success) {
    return { ok: false as const, code: "INVALID_INPUT" as const };
  }
  const actorContext = await resolveQuoteActor("PROVIDER");
  if (!actorContext) {
    return { ok: false as const, code: "QUOTE_UNAVAILABLE" as const };
  }

  const service = await getTransportQuoteService(actorContext);
  return service.submitProvider({ quoteId: parsedQuoteId.data, command: raw });
}

const reviewRouteSchema = z.strictObject({
  decision: z.enum(["APPROVE", "REJECT"]),
  expectedVersion: z.number().int().nonnegative().max(2147483646),
  idempotencyKey: idemKeySchema,
  reason: z.string().trim().min(1).max(1000).nullable(),
});

export async function reviewTransportQuote(quoteId: string, raw: unknown) {
  const parsedQuoteId = id.safeParse(quoteId);
  const parsedBody = reviewRouteSchema.safeParse(raw);
  if (!parsedQuoteId.success || !parsedBody.success) {
    return { ok: false as const, code: "INVALID_INPUT" as const };
  }

  const actorContext = await resolveQuoteActor("OPERATIONS");
  if (!actorContext) {
    return { ok: false as const, code: "QUOTE_UNAVAILABLE" as const };
  }

  const service = await getTransportQuoteService(actorContext);
  return service.review({
    quoteId: parsedQuoteId.data,
    decision: parsedBody.data.decision,
    command: {
      expectedVersion: parsedBody.data.expectedVersion,
      idempotencyKey: parsedBody.data.idempotencyKey,
      reason: parsedBody.data.reason,
    },
  });
}

export async function acceptTransportQuote(quoteId: string, raw: unknown) {
  const parsedQuoteId = id.safeParse(quoteId);
  if (!parsedQuoteId.success) {
    return { ok: false as const, code: "INVALID_INPUT" as const };
  }

  const actorContext = await resolveQuoteActor("CUSTOMER");
  if (!actorContext) {
    return { ok: false as const, code: "QUOTE_UNAVAILABLE" as const };
  }

  const service = await getTransportQuoteService(actorContext);
  return service.accept({ quoteId: parsedQuoteId.data, command: raw });
}

const expireRouteSchema = z.strictObject({
  expectedVersion: z.number().int().nonnegative().max(2147483646),
  idempotencyKey: idemKeySchema,
});

export async function expireTransportQuote(quoteId: string, raw: unknown) {
  const parsedQuoteId = id.safeParse(quoteId);
  const parsedBody = expireRouteSchema.safeParse(raw);
  if (!parsedQuoteId.success || !parsedBody.success) {
    return { ok: false as const, code: "INVALID_INPUT" as const };
  }

  const actorContext = await resolveQuoteReadActor(parsedQuoteId.data);
  if (!actorContext) {
    return { ok: false as const, code: "QUOTE_UNAVAILABLE" as const };
  }

  const service = await getTransportQuoteService(actorContext);
  return service.expire({
    quoteId: parsedQuoteId.data,
    expectedVersion: parsedBody.data.expectedVersion,
    idempotencyKey: parsedBody.data.idempotencyKey,
  });
}

export async function getTransportQuote(quoteId: string) {
  const parsedQuoteId = id.safeParse(quoteId);
  if (!parsedQuoteId.success) {
    return { ok: false as const, code: "INVALID_INPUT" as const };
  }

  const actorContext = await resolveQuoteReadActor(parsedQuoteId.data);
  if (!actorContext) {
    return { ok: false as const, code: "QUOTE_UNAVAILABLE" as const };
  }

  const service = await getTransportQuoteService(actorContext);
  return service.get(parsedQuoteId.data);
}

export async function getTransportQuoteHistory(quoteId: string) {
  const result = await getTransportQuote(quoteId);
  if (!result.ok) return result;
  return {
    ok: true as const,
    quoteId,
    history: result.history,
  };
}

export async function listTransportQuotesForActor() {
  const userId = await getAuthenticatedUserId();
  if (!userId) {
    return { ok: false as const, code: "UNAUTHENTICATED" as const };
  }

  const [user, provider, operationsGrant] = await Promise.all([
    prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, status: true, role: true },
    }),
    prisma.providerProfile.findUnique({
      where: { userId },
      select: { id: true, status: true },
    }),
    prisma.staffGrant.findFirst({
      where: { userId, permission: "OPERATIONS" },
      select: { id: true },
    }),
  ]);
  if (!user || user.status !== "active") {
    return { ok: false as const, code: "QUOTE_UNAVAILABLE" as const };
  }

  const isOperations = user.role === "super_admin" || Boolean(operationsGrant);
  const approvedProviderId = provider?.status === "APPROVED" ? provider.id : null;

  const whereClause = isOperations
    ? {}
    : approvedProviderId
      ? {
          OR: [{ customerId: user.id }, { booking: { providerId: approvedProviderId } }],
        }
      : { customerId: user.id };

  const rows = await prisma.transportQuoteRecord.findMany({
    where: whereClause,
    include: { audits: { orderBy: { sequence: "asc" } } },
    orderBy: { updatedAt: "desc" },
    take: 50,
  });

  const quotes = rows.map((row) => {
    const parsed = mapPrismaQuoteRecord(row, row.audits);
    const audience =
      row.customerId === user.id
        ? "CUSTOMER"
        : approvedProviderId && row.providerId === approvedProviderId
          ? "PROVIDER"
          : isOperations
            ? "OPERATIONS"
            : "PROVIDER";
    return {
      id: parsed.id,
      bookingId: parsed.bookingId,
      status: parsed.status,
      version: parsed.version,
      goodsCategory: parsed.goodsCategory,
      vehicleCategory: parsed.vehicleCategory,
      distanceKm: parsed.distanceKm,
      weightKg: parsed.weightKg,
      expiresAt: parsed.expiresAt,
      policyRevision: parsed.policyRevision,
      estimate: parsed.estimate,
      providerProposal:
        audience === "CUSTOMER"
          ? parsed.approvedProposal
          : audience === "PROVIDER" && row.providerId === approvedProviderId
            ? parsed.providerProposal
            : audience === "OPERATIONS"
              ? parsed.providerProposal
              : null,
      approvedProposal:
        audience === "CUSTOMER" || audience === "OPERATIONS" ? parsed.approvedProposal : null,
      acceptedSnapshot: parsed.acceptedSnapshot,
      audience,
      history:
        audience === "OPERATIONS"
          ? parsed.history.map(({ sequence, action, recordedAt, policyRevision, reason }) => ({
              sequence,
              action,
              recordedAt,
              policyRevision,
              reason,
            }))
          : parsed.history.map(({ sequence, action, recordedAt }) => ({
              sequence,
              action,
              recordedAt,
            })),
    };
  });

  return { ok: true as const, quotes };
}
