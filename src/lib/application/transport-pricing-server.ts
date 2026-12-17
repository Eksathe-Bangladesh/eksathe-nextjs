import "server-only";
import { headers } from "next/headers";
import { z } from "zod";

import type { Prisma } from "@/generated/prisma/client";
import { auth } from "@/lib/auth";
import { trackingIdentifierSchema as id } from "@/lib/domain/logistics-tracking";
import { journeySchema } from "@/lib/domain/transport-booking";
import {
  calculateTransportFare,
  validateTransportPricingPolicy,
  type TransportPricingPolicy,
} from "@/lib/domain/transport-pricing";
import {
  providerPricingConstraintSchema,
  type ProviderPricingConstraint,
} from "@/lib/domain/transport-pricing-finance";
import { prisma } from "@/lib/prisma";

export type PricingPolicyDb = Pick<Prisma.TransactionClient, "platformSetting">;

const measurementSchema = z
  .string()
  .regex(/^(?:0|[1-9]\d{0,8})(?:\.\d{1,3})?$/)
  .transform((value) => {
    const [whole, fraction = ""] = value.split(".");
    return `${whole}.${fraction.padEnd(3, "0")}`;
  });

const routeDistancePolicySchema = z.strictObject({
  approval: z.literal("approved"),
  version: id,
  routes: z
    .array(
      z.strictObject({
        pickup: z.string().trim().min(1).max(200),
        destination: z.string().trim().min(1).max(200),
        distanceKm: measurementSchema,
      }),
    )
    .min(1)
    .max(5000),
});

export type TransportRouteDistancePolicy = z.output<typeof routeDistancePolicySchema>;

const quoteExpiryPolicySchema = z.strictObject({
  approval: z.literal("approved"),
  version: id,
  defaultTtlHours: z.number().int().min(1).max(720),
});

const pricingSettingWrapperSchema = z.strictObject({
  policy: z.unknown(),
  approval: z.unknown(),
});

async function getSetting<T>(key: string, db: PricingPolicyDb = prisma): Promise<T | null> {
  const row = await db.platformSetting.findUnique({ where: { key } });
  if (!row) return null;
  return row.value as T;
}

export async function getTransportPricingPolicy(
  db: PricingPolicyDb = prisma,
  evaluatedAt: string = new Date().toISOString(),
  providerId?: string | null,
): Promise<{
  policy: TransportPricingPolicy;
  rawPolicy: unknown;
  rawApproval: unknown;
} | null> {
  const raw =
    (providerId ? await getSetting<unknown>(`transport.pricing.policy.${providerId}`, db) : null) ??
    (await getSetting<unknown>("transport.pricing.policy", db));
  const wrapped = pricingSettingWrapperSchema.safeParse(raw);
  if (!wrapped.success) return null;

  try {
    const policy = validateTransportPricingPolicy(
      wrapped.data.policy,
      wrapped.data.approval,
      evaluatedAt,
    );
    return {
      policy,
      rawPolicy: wrapped.data.policy,
      rawApproval: wrapped.data.approval,
    };
  } catch {
    return null;
  }
}

export async function getTransportRouteDistancePolicy(
  db: PricingPolicyDb = prisma,
): Promise<TransportRouteDistancePolicy | null> {
  const raw = await getSetting<unknown>("transport.pricing.route.policy", db);
  const parsed = routeDistancePolicySchema.safeParse(raw);
  return parsed.success ? parsed.data : null;
}

function normalizePlace(value: string): string {
  return value.trim().replace(/\s+/g, " ").toLowerCase();
}

export function resolveAuthoritativeRouteDistance(
  policy: TransportRouteDistancePolicy,
  pickup: string,
  destination: string,
): string | null {
  const normalizedPickup = normalizePlace(pickup);
  const normalizedDestination = normalizePlace(destination);
  const match = policy.routes.find(
    (route) =>
      normalizePlace(route.pickup) === normalizedPickup &&
      normalizePlace(route.destination) === normalizedDestination,
  );
  return match ? match.distanceKm : null;
}

export async function getTransportQuoteExpiryPolicy(db: PricingPolicyDb = prisma): Promise<{
  version: string;
  resolve(input: { now: string; mode: string }): string;
} | null> {
  const raw = await getSetting<unknown>("transport.quote.expiry.policy", db);
  const parsed = quoteExpiryPolicySchema.safeParse(raw);
  if (!parsed.success) return null;

  const ttlMs = parsed.data.defaultTtlHours * 60 * 60 * 1000;
  return {
    version: parsed.data.version,
    resolve({ now, mode }) {
      if (mode !== "TRANSPORT_QUOTE") {
        throw new Error("Unsupported quote expiry mode");
      }
      const timestamp = Date.parse(now);
      if (!Number.isFinite(timestamp)) {
        throw new Error("Invalid evaluation timestamp");
      }
      return new Date(timestamp + ttlMs).toISOString();
    },
  };
}

export async function getProviderPricingConstraint(
  providerId: string,
  db: PricingPolicyDb = prisma,
): Promise<ProviderPricingConstraint | null> {
  const raw =
    (await getSetting<unknown>(`transport.pricing.provider.constraint.${providerId}`, db)) ??
    (await getSetting<unknown>("transport.pricing.provider.constraint", db));
  const parsed = providerPricingConstraintSchema.safeParse(raw);
  if (!parsed.success || !parsed.data.enabled || parsed.data.providerId !== providerId) {
    return null;
  }
  return parsed.data;
}

const estimateInputSchema = z.strictObject({
  bookingId: id,
  goodsCategory: id,
  vehicleCategory: id.optional(),
  distanceKm: measurementSchema.optional(),
  weightKg: measurementSchema.optional(),
});

export async function calculateBookingEstimate(raw: unknown) {
  const parsed = estimateInputSchema.safeParse(raw);
  if (!parsed.success) {
    return { ok: false as const, code: "INVALID_INPUT" as const };
  }

  let userId: string;
  try {
    const session = await auth.api.getSession({ headers: await headers() });
    const parsedId = id.safeParse(session?.user?.id);
    if (!parsedId.success) {
      return { ok: false as const, code: "UNAUTHENTICATED" as const };
    }
    userId = parsedId.data;
  } catch {
    return { ok: false as const, code: "PRICING_UNAVAILABLE" as const };
  }

  const [user, booking] = await Promise.all([
    prisma.user.findUnique({ where: { id: userId }, select: { id: true, status: true } }),
    prisma.transportBookingRecord.findUnique({
      where: { id: parsed.data.bookingId },
      include: { provider: { select: { id: true, userId: true, status: true } } },
    }),
  ]);
  if (!user || user.status !== "active" || !booking) {
    return { ok: false as const, code: "PRICING_UNAVAILABLE" as const };
  }

  const isCustomer = booking.customerId === user.id;
  const isProvider = booking.provider.userId === user.id && booking.provider.status === "APPROVED";
  if (!isCustomer && !isProvider) {
    return { ok: false as const, code: "PRICING_UNAVAILABLE" as const };
  }

  const parsedJourney = journeySchema.safeParse(booking.journey);
  if (!parsedJourney.success) {
    return { ok: false as const, code: "PRICING_UNAVAILABLE" as const };
  }
  const journey = parsedJourney.data;
  const authoritativeWeight = journey.weightKg ?? "0.000";
  const authoritativeVehicle = journey.vehicleClass;

  const now = new Date().toISOString();
  const [pricingBundle, routePolicy] = await Promise.all([
    getTransportPricingPolicy(prisma, now),
    getTransportRouteDistancePolicy(prisma),
  ]);
  if (!pricingBundle || !routePolicy) {
    return { ok: false as const, code: "PRICING_UNAVAILABLE" as const };
  }

  const authoritativeDistance = resolveAuthoritativeRouteDistance(
    routePolicy,
    journey.pickup,
    journey.destination,
  );
  if (!authoritativeDistance) {
    return { ok: false as const, code: "PRICING_UNAVAILABLE" as const };
  }

  if (
    (parsed.data.vehicleCategory !== undefined &&
      parsed.data.vehicleCategory !== authoritativeVehicle) ||
    (parsed.data.weightKg !== undefined && parsed.data.weightKg !== authoritativeWeight) ||
    (parsed.data.distanceKm !== undefined && parsed.data.distanceKm !== authoritativeDistance)
  ) {
    return { ok: false as const, code: "NOT_ALLOWED" as const };
  }

  try {
    const fare = calculateTransportFare({
      policy: pricingBundle.policy,
      evaluatedAt: now,
      goodsCategory: parsed.data.goodsCategory,
      vehicleCategory: authoritativeVehicle,
      distanceKm: authoritativeDistance,
      weightKg: authoritativeWeight,
    });
    return {
      ok: true as const,
      estimate: {
        bookingId: booking.id,
        policyVersion: fare.policyVersion,
        policyRevision: fare.policyRevision,
        calculationRevision: fare.calculationRevision,
        mode: fare.mode,
        goodsCategory: fare.goodsCategory,
        vehicleCategory: fare.vehicleCategory,
        distanceKm: fare.distanceKm,
        weightKg: fare.weightKg,
        baseFare: fare.baseFare,
        distanceFare: fare.distanceFare,
        weightFare: fare.weightFare,
        dimensions: fare.dimensions,
        coreFare: fare.coreFare,
        minimumFareApplied: fare.minimumFareApplied,
        charges: fare.charges,
        total: fare.total,
        currency: fare.currency,
        evaluatedAt: fare.evaluatedAt,
      },
    };
  } catch {
    return { ok: false as const, code: "PRICING_UNAVAILABLE" as const };
  }
}
