import { z } from "zod";

import { shipmentIdempotencyKeySchema } from "../domain/logistics";
import {
  validateShipmentActor,
  type TrustedShipmentActorContext,
} from "../domain/logistics-contracts";
import { validateDeliveryProof, type VerifiedDeliveryProof } from "../domain/logistics-delivery";
import {
  addBdtMoney,
  createLogisticsQuoteSnapshot,
  validateBdtMoney,
  validateLogisticsQuoteSnapshot,
  type TrustedLogisticsQuoteCalculation,
} from "../domain/logistics-pricing";
import {
  orderTrackingHistory,
  trackingActorSchema,
  trackingIdentifierSchema as id,
  trackingReferenceSchema,
  trackingTimestampSchema as time,
  type LogisticsTrackingPolicy,
  type TrackingShipment,
} from "../domain/logistics-tracking";
import { transportSchedulingPolicySchema } from "../domain/transport-availability";
import {
  journeyPolicySchema,
  journeySchema,
  transportBookingActionSchema,
  transportEventSchema,
  transportQuoteReferenceSchema,
  transportTransition,
  validateJourney,
  validateTransportLifecycle,
  type JourneyPolicy,
  type TransportLifecycle,
} from "../domain/transport-booking";
import { validateDriverPolicy } from "../domain/transport-driver";
import {
  assertNoReservationConflict,
  reservationActive,
  transportReservationSchema,
  validateReservationFleet,
  type ReservationFleetFacts,
  type TransportReservation,
} from "../domain/transport-reservation";
import { transportTripActionSchema, transportTripSchema } from "../domain/transport-trip";
import { validateVehiclePolicy } from "../domain/transport-vehicle";
import type { FleetPolicy } from "./transport-fleet";

type Actor = z.output<typeof trackingActorSchema>;
const version = z.number().int().min(0).max(2147483646);
const requestSchema = z
  .strictObject({
    bookingId: id.nullable(),
    expectedVersion: version,
    idempotencyKey: shipmentIdempotencyKeySchema,
    domain: z.enum(["booking", "trip"]),
    action: id,
    listingId: id.nullable(),
    requestId: id.nullable(),
    journey: journeySchema.nullable(),
    quote: transportQuoteReferenceSchema.nullable(),
    reservation: z.strictObject({ vehicleId: id, driverId: id, expiresAt: time }).nullable(),
    reason: z.string().trim().min(1).max(1000).nullable(),
  })
  .superRefine((r, ctx) => {
    const create = r.domain === "booking" && r.action === "create";
    if (
      (create
        ? r.bookingId !== null || r.expectedVersion !== 0 || !r.listingId || !r.journey
        : !r.bookingId || r.expectedVersion < 1 || r.listingId !== null || r.requestId !== null) ||
      (!create && (r.domain === "booking" && r.action === "update") !== (r.journey !== null)) ||
      (r.domain === "booking" && r.action === "accept-quote") !== (r.quote !== null) ||
      (r.domain === "booking" && r.action === "reserve") !== (r.reservation !== null)
    )
      ctx.addIssue({ code: "custom", message: "Invalid transport command" });
  });
export type TransportCommand = z.output<typeof requestSchema>;
const grantSchema = z.strictObject({
  operation: id,
  customerId: id,
  providerId: id,
  listingId: id,
  requestId: id.nullable(),
  revision: id,
  audience: z.enum(["customer", "provider", "driver", "operations"]),
  driverId: id.nullable(),
  driverUserId: id.nullable(),
  includePrivateNotes: z.boolean(),
});
export type TransportGrant = z.output<typeof grantSchema>;
const priceSchema = z.strictObject({
  quote: transportQuoteReferenceSchema,
  snapshot: z.unknown(),
  transportFee: z.unknown(),
  charges: z.array(z.strictObject({ code: id, amount: z.unknown() })).max(100),
  total: z.unknown(),
});
export type TransportPrice = z.output<typeof priceSchema>;
const stateSchema = z.strictObject({
  id,
  reference: trackingReferenceSchema,
  customerId: id,
  providerId: id,
  listingId: id,
  requestId: id.nullable(),
  version: z.number().int().positive().max(2147483647),
  status: id,
  createdAt: time,
  updatedAt: time,
  journey: journeySchema,
  price: priceSchema.nullable(),
  reservation: transportReservationSchema.nullable(),
  trip: transportTripSchema.nullable(),
});
export type TransportState = z.output<typeof stateSchema>;
const auditSchema = transportEventSchema.extend({
  reservationId: id.nullable(),
  vehicleId: id.nullable(),
  driverId: id.nullable(),
  actor: trackingActorSchema,
  authorizationRevision: id,
  reason: z.string().nullable(),
});
export type TransportAudit = z.output<typeof auditSchema>;
const scopeSchema = z.strictObject({
  actor: trackingActorSchema,
  operation: z.literal("transport.command.v1"),
  key: shipmentIdempotencyKeySchema,
});
type Scope = z.output<typeof scopeSchema>;
const summarySchema = z.strictObject({
  id,
  reference: trackingReferenceSchema,
  version: z.number().int().positive(),
  status: id,
  tripId: id.nullable(),
  tripStatus: id.nullable(),
});
const receiptSchema = z.strictObject({
  scope: scopeSchema,
  canonical: z.string().min(1),
  result: summarySchema,
});
export type TransportReceipt = z.output<typeof receiptSchema>;
export type TransportPolicy = {
  journey: JourneyPolicy;
  booking: TransportLifecycle;
  trip: TransportLifecycle;
  fleet: FleetPolicy;
  maxHistory: number;
  creationNotificationTemplates: string[];
  notificationsApproved: true;
  evidence: { approval: "approved"; version: string } | null;
};
export type TransportEvidence = {
  bookingId: string;
  tripId: string;
  revision: string;
  policyVersion: string;
  shipment: TrackingShipment;
  trackingPolicy: LogisticsTrackingPolicy;
  events: unknown;
  proof: { value: VerifiedDeliveryProof; agentId: string; attemptId: string } | null;
};
export type TransportCommit = {
  previous: TransportState | null;
  next: TransportState;
  audit: TransportAudit;
  receipt: TransportReceipt;
  authorization: { actor: Actor; grant: TransportGrant };
  fleet: ReservationFleetFacts | null;
  evidence: TransportEvidence | null;
  now: string;
  notificationIntents: {
    bookingId: string;
    sequence: number;
    template: string;
    policyVersion: string;
  }[];
};
export type TransportCommitResult =
  | { kind: "created" | "existing"; receipt: TransportReceipt }
  | { kind: "conflict" | "denied" };
export type TransportDependencies = {
  policy: TransportPolicy | null;
  identity: { getActor(): Promise<TrustedShipmentActorContext | null> };
  authorization: {
    authorize(input: {
      actor: Actor;
      operation: string;
      state: TransportState | null;
      command: TransportCommand | null;
    }): Promise<TransportGrant | null>;
  };
  identifiers: {
    generate(kind: "booking" | "reference" | "reservation" | "trip"): Promise<string>;
  };
  clock: { now(): string };
  fleet: {
    resolve(input: {
      state: TransportState;
      vehicleId: string;
      driverId: string;
      actor: Actor;
    }): Promise<(ReservationFleetFacts & { volumeApproved: boolean }) | null>;
  };
  pricing: {
    resolve(input: {
      state: TransportState;
      quote: { id: string; version: string };
      actor: Actor;
    }): Promise<{
      bookingId: string;
      quote: { id: string; version: string };
      revision: string;
      expiresAt: string;
      calculation: TrustedLogisticsQuoteCalculation;
      transportFee: unknown;
      charges: { code: string; amount: unknown }[];
    } | null>;
  };
  evidence: {
    resolve(input: {
      state: TransportState;
      actor: Actor;
      operation: string;
    }): Promise<TransportEvidence | null>;
  };
  repository: {
    resolve(id: string): Promise<TransportState | null>;
    history(id: string, version: number): Promise<readonly TransportAudit[]>;
    reservations(vehicleId: string, driverId: string): Promise<readonly TransportReservation[]>;
    findReceipt(scope: Scope): Promise<TransportReceipt | null>;
    // All-or-none: receipt first, reauthorize/recheck revisions, CAS aggregate,
    // unique reference/ID/business request, reservation exclusion + expiry,
    // append audit, proof consumption, price revision and outbox. No dispatch.
    commit(
      command: TransportCommit & { pricingRevision: string | null },
    ): Promise<TransportCommitResult>;
  };
};
type Code =
  | "INVALID_INPUT"
  | "POLICY_UNAVAILABLE"
  | "TRANSPORT_UNAVAILABLE"
  | "NOT_ALLOWED"
  | "CONFLICT"
  | "IDEMPOTENCY_CONFLICT";
class Failure extends Error {
  constructor(readonly code: Code) {
    super(code);
  }
}
function fail(code: Code): never {
  throw new Failure(code);
}
function failure(e: unknown) {
  return {
    ok: false as const,
    code: e instanceof Failure ? e.code : ("TRANSPORT_UNAVAILABLE" as Code),
  };
}

function validatedPrice(input: TransportPrice, now: string): TransportPrice {
  const raw = z.record(z.string(), z.unknown()).parse(input.snapshot);
  const { snapshotVersion: _version, ...calculation } = raw;
  const snapshot = validateLogisticsQuoteSnapshot(
    raw,
    calculation as TrustedLogisticsQuoteCalculation,
  );
  if (
    snapshot.sourceQuoteId !== input.quote.id ||
    snapshot.quoteStatus !== "ACCEPTED" ||
    snapshot.capturedAt > now
  )
    throw new Error("Invalid stored quote");
  const fee = validateBdtMoney(input.transportFee);
  const charges = input.charges.map((c) => ({
    code: id.parse(c.code),
    amount: validateBdtMoney(c.amount),
  }));
  if (new Set(charges.map((c) => c.code)).size !== charges.length)
    throw new Error("Duplicate charge");
  let total = addBdtMoney({ amount: snapshot.amount, currency: snapshot.currency }, fee);
  for (const c of charges) total = addBdtMoney(total, c.amount);
  if (JSON.stringify(total) !== JSON.stringify(validateBdtMoney(input.total)))
    throw new Error("Invalid stored total");
  return { quote: input.quote, snapshot, transportFee: fee, charges, total };
}

export function createTransportBookingService(deps: TransportDependencies) {
  function policy() {
    try {
      if (!deps.policy) fail("POLICY_UNAVAILABLE");
      const p = structuredClone(deps.policy);
      p.journey = journeyPolicySchema.parse(p.journey);
      // Validate limit policies even when the request has no cargo.
      validateJourney(
        {
          pickup: "check",
          destination: "check",
          window: { start: "2026-01-01T00:00:00Z", end: "2026-01-02T00:00:00Z" },
          cargoDescription: "check",
          weightKg: null,
          volumeM3: null,
          passengers: 1,
          vehicleClass: p.journey.categories[0],
        },
        p.journey,
      );
      p.booking = validateTransportLifecycle(
        p.booking,
        transportBookingActionSchema.options.filter((a) => a !== "create"),
      );
      p.trip = validateTransportLifecycle(p.trip, transportTripActionSchema.options);
      p.fleet.vehicle = validateVehiclePolicy(p.fleet.vehicle);
      p.fleet.driver = validateDriverPolicy(p.fleet.driver);
      p.fleet.scheduling = transportSchedulingPolicySchema.parse(p.fleet.scheduling);
      z.number().int().positive().max(10000).parse(p.maxHistory);
      z.literal(true).parse(p.notificationsApproved);
      z.array(id).parse(p.creationNotificationTemplates);
      if (new Set(p.creationNotificationTemplates).size !== p.creationNotificationTemplates.length)
        fail("POLICY_UNAVAILABLE");
      if (p.evidence)
        z.strictObject({ approval: z.literal("approved"), version: id }).parse(p.evidence);
      if (p.booking.rules.some((r) => r.evidence !== "none")) fail("POLICY_UNAVAILABLE");
      return p;
    } catch {
      return fail("POLICY_UNAVAILABLE");
    }
  }
  async function actor() {
    const a = await deps.identity.getActor();
    if (!a) fail("TRANSPORT_UNAVAILABLE");
    return validateShipmentActor(
      a.kind === "USER"
        ? { kind: "USER", userId: a.authenticatedUserId }
        : { kind: "SYSTEM", serviceId: a.executingServiceId },
      a,
    );
  }
  async function authorize(
    who: Actor,
    operation: string,
    state: TransportState | null,
    command: TransportCommand | null,
  ) {
    const authInput = structuredClone({ actor: who, operation, state, command });
    const grantResult = await deps.authorization.authorize(authInput);
    const g = grantSchema.parse(grantResult);

    if (
      g.operation !== operation ||
      (state &&
        (g.customerId !== state.customerId ||
          g.providerId !== state.providerId ||
          g.listingId !== state.listingId ||
          g.requestId !== state.requestId)) ||
      (g.audience === "customer" && (who.kind !== "USER" || who.userId !== g.customerId)) ||
      (g.includePrivateNotes && g.audience !== "operations") ||
      (g.audience === "driver" &&
        (who.kind !== "USER" ||
          who.userId !== g.driverUserId ||
          !state?.trip ||
          state.trip.driverId !== g.driverId ||
          (operation !== "read" && !operation.startsWith("trip."))))
    ) {
      fail("TRANSPORT_UNAVAILABLE");
    }
    return g;
  }
  async function load(bookingId: string, p: TransportPolicy) {
    const s = stateSchema.parse(await deps.repository.resolve(bookingId));
    if (
      s.id !== bookingId ||
      s.createdAt > s.updatedAt ||
      !p.booking.statuses.includes(s.status) ||
      (s.trip && !p.trip.statuses.includes(s.trip.status))
    )
      fail("TRANSPORT_UNAVAILABLE");
    s.journey = validateJourney(s.journey, p.journey);
    if (s.price) s.price = validatedPrice(s.price, time.parse(deps.clock.now()));
    if (
      s.reservation &&
      (s.reservation.bookingId !== s.id ||
        JSON.stringify(s.reservation.window) !== JSON.stringify(s.journey.window))
    )
      fail("TRANSPORT_UNAVAILABLE");
    if (
      s.trip &&
      (!s.reservation ||
        s.trip.reservationId !== s.reservation.id ||
        s.trip.vehicleId !== s.reservation.vehicleId ||
        s.trip.driverId !== s.reservation.driverId)
    )
      fail("TRANSPORT_UNAVAILABLE");
    return s;
  }
  async function history(s: TransportState, p: TransportPolicy, now: string) {
    const rows = z
      .array(auditSchema)
      .max(p.maxHistory)
      .parse(await deps.repository.history(s.id, s.version));
    let status: string | null = null,
      tripStatus: string | null = null,
      last = s.createdAt;
    for (const [i, e] of rows.entries()) {
      if (
        e.sequence !== i + 1 ||
        e.previousStatus !== status ||
        e.tripPreviousStatus !== tripStatus ||
        e.recordedAt < last ||
        e.recordedAt > now ||
        (i === 0 &&
          (e.action !== "booking.create" ||
            e.resultingStatus !== p.booking.initialStatus ||
            e.tripResultingStatus !== null))
      )
        fail("TRANSPORT_UNAVAILABLE");
      if (i > 0) {
        const isTrip = e.action.startsWith("trip."),
          config = isTrip ? p.trip : p.booking;
        const action = e.action.slice(isTrip ? 5 : 8);
        if ((!isTrip && !e.action.startsWith("booking.")) || e.policyVersion !== config.version)
          fail("TRANSPORT_UNAVAILABLE");
        const rule = transportTransition(config, action, (isTrip ? tripStatus : status) ?? "");
        if (
          isTrip
            ? e.tripResultingStatus !== rule.to || e.resultingStatus !== status
            : e.resultingStatus !== rule.to ||
              e.tripResultingStatus !==
                (action === "create-trip" ? p.trip.initialStatus : tripStatus)
        )
          fail("TRANSPORT_UNAVAILABLE");
      }
      status = e.resultingStatus;
      tripStatus = e.tripResultingStatus;
      last = e.recordedAt;
    }
    if (
      rows.length !== s.version ||
      status !== s.status ||
      tripStatus !== (s.trip?.status ?? null) ||
      last !== s.updatedAt ||
      rows.at(-1)?.reservationId !== (s.reservation?.id ?? null) ||
      rows.at(-1)?.vehicleId !== (s.reservation?.vehicleId ?? null) ||
      rows.at(-1)?.driverId !== (s.reservation?.driverId ?? null)
    )
      fail("TRANSPORT_UNAVAILABLE");
    return rows;
  }
  function replay(
    raw: unknown,
    scope: Scope,
    canonical: string,
    request: TransportCommand,
    replayed: boolean,
  ) {
    const r = receiptSchema.parse(raw);
    if (JSON.stringify(r.scope) !== JSON.stringify(scope)) fail("TRANSPORT_UNAVAILABLE");
    if (r.canonical !== canonical) fail("IDEMPOTENCY_CONFLICT");
    if (
      r.result.version !== request.expectedVersion + 1 ||
      (request.bookingId && r.result.id !== request.bookingId)
    )
      fail("TRANSPORT_UNAVAILABLE");
    return { ok: true as const, replayed, booking: r.result };
  }
  return {
    async execute(input: unknown) {
      try {
        const p = policy();
        const parsed = requestSchema.safeParse(input);
        if (!parsed.success) fail("INVALID_INPUT");
        const r = parsed.data;
        if (
          !(
            r.domain === "booking" ? transportBookingActionSchema : transportTripActionSchema
          ).safeParse(r.action).success
        )
          fail("INVALID_INPUT");
        if (r.journey) {
          try {
            r.journey = validateJourney(r.journey, p.journey);
          } catch {
            fail("INVALID_INPUT");
          }
        }
        const now = time.parse(deps.clock.now()),
          who = await actor(),
          operation = `${r.domain}.${r.action}`;
        const current = r.bookingId ? await load(r.bookingId, p) : null;
        const grant = await authorize(who, operation, current, r);
        if (
          !current &&
          (grant.listingId !== r.listingId ||
            grant.requestId !== r.requestId ||
            who.kind !== "USER" ||
            who.userId !== grant.customerId)
        )
          fail("TRANSPORT_UNAVAILABLE");
        const scope: Scope = {
          actor: who,
          operation: "transport.command.v1",
          key: r.idempotencyKey,
        };
        const canonical = JSON.stringify({
          contract: "transport-command-v1",
          bookingPolicy: p.booking.version,
          tripPolicy: p.trip.version,
          journeyPolicy: p.journey.version,
          fleetPolicy: [
            p.fleet.vehicle.version,
            p.fleet.driver.version,
            p.fleet.scheduling.version,
          ],
          evidencePolicy: p.evidence?.version ?? null,
          customerId: grant.customerId,
          providerId: grant.providerId,
          command: r,
        });
        const existing = await deps.repository.findReceipt(scope);
        if (existing) return replay(existing, scope, canonical, r, true);
        if (current && current.version !== r.expectedVersion) fail("CONFLICT");
        if (current) await history(current, p, now);
        if (r.expectedVersion >= p.maxHistory || (current?.trip && r.domain === "booking"))
          fail("NOT_ALLOWED");
        if (
          r.domain === "trip" &&
          !["cancel", "exception"].includes(r.action) &&
          (!current?.reservation || !reservationActive(current.reservation, now))
        )
          fail("NOT_ALLOWED");
        const rule = current
          ? transportTransition(
              r.domain === "booking" ? p.booking : p.trip,
              r.action,
              r.domain === "booking" ? current.status : (current.trip?.status ?? ""),
            )
          : null;
        if (rule?.requiresReason && !r.reason) fail("NOT_ALLOWED");
        const next: TransportState = current
          ? structuredClone(current)
          : {
              id: id.parse(await deps.identifiers.generate("booking")),
              reference: trackingReferenceSchema.parse(
                await deps.identifiers.generate("reference"),
              ),
              customerId: grant.customerId,
              providerId: grant.providerId,
              listingId: grant.listingId,
              requestId: grant.requestId,
              journey: r.journey!,
              version: 0,
              status: p.booking.initialStatus,
              createdAt: now,
              updatedAt: now,
              price: null,
              reservation: null,
              trip: null,
            };
        if (r.journey) {
          if (r.journey.window.start < now || current?.reservation || current?.trip)
            fail("NOT_ALLOWED");
          next.journey = r.journey;
          next.price = null;
        }
        let pricingRevision: string | null = null;
        if (r.quote) {
          const q = await deps.pricing.resolve({
            state: structuredClone(next),
            quote: r.quote,
            actor: who,
          });
          if (
            !q ||
            q.bookingId !== next.id ||
            JSON.stringify(q.quote) !== JSON.stringify(r.quote) ||
            time.parse(q.expiresAt) <= now
          )
            fail("NOT_ALLOWED");
          pricingRevision = id.parse(q.revision);
          const snapshot = createLogisticsQuoteSnapshot(q.calculation);
          if (
            snapshot.sourceQuoteId !== r.quote.id ||
            snapshot.quoteStatus !== "ACCEPTED" ||
            snapshot.capturedAt > now
          )
            fail("NOT_ALLOWED");
          const fee = validateBdtMoney(q.transportFee);
          const charges = z
            .array(z.strictObject({ code: id, amount: z.unknown() }))
            .max(100)
            .parse(q.charges)
            .map((c) => ({ code: c.code, amount: validateBdtMoney(c.amount) }));
          if (new Set(charges.map((c) => c.code)).size !== charges.length) fail("NOT_ALLOWED");
          let total = addBdtMoney({ amount: snapshot.amount, currency: snapshot.currency }, fee);
          for (const c of charges) total = addBdtMoney(total, c.amount);
          next.price = { quote: r.quote, snapshot, transportFee: fee, charges, total };
        }
        if (rule?.requiresQuote && !next.price) fail("NOT_ALLOWED");
        let fleet: ReservationFleetFacts | null = null;
        if (r.reservation) {
          if (next.trip || (next.reservation && reservationActive(next.reservation, now)))
            fail("CONFLICT");
          const f = await deps.fleet.resolve({
            state: structuredClone(next),
            ...r.reservation,
            actor: who,
          });
          if (
            !f ||
            f.vehicleId !== r.reservation.vehicleId ||
            f.driverId !== r.reservation.driverId ||
            (next.journey.volumeM3 !== null && f.volumeApproved !== true)
          )
            fail("NOT_ALLOWED");
          validateReservationFleet(f, next.journey, next.providerId, p.fleet);
          fleet = f;
          const reservation: TransportReservation = {
            ...r.reservation,
            id: id.parse(await deps.identifiers.generate("reservation")),
            bookingId: next.id,
            window: next.journey.window,
            releasedAt: null,
          };
          assertNoReservationConflict(
            reservation,
            await deps.repository.reservations(reservation.vehicleId, reservation.driverId),
            now,
          );
          next.reservation = reservation;
        }
        if (
          rule?.requiresReservation &&
          (!next.reservation || !reservationActive(next.reservation, now))
        )
          fail("NOT_ALLOWED");
        if (
          (r.domain === "booking" && r.action === "create-trip") ||
          (r.domain === "trip" && !["cancel", "exception"].includes(r.action))
        ) {
          if (!next.reservation || !reservationActive(next.reservation, now)) fail("NOT_ALLOWED");
          const f = await deps.fleet.resolve({
            state: structuredClone(next),
            vehicleId: next.reservation.vehicleId,
            driverId: next.reservation.driverId,
            actor: who,
          });
          if (
            !f ||
            f.vehicleId !== next.reservation.vehicleId ||
            f.driverId !== next.reservation.driverId ||
            (next.journey.volumeM3 !== null && f.volumeApproved !== true)
          )
            fail("NOT_ALLOWED");
          validateReservationFleet(f, next.journey, next.providerId, p.fleet);
          fleet = f;
        }
        if (
          r.domain === "booking" &&
          (r.action === "release" || r.action === "expire-reservation")
        ) {
          if (
            !next.reservation ||
            next.reservation.releasedAt ||
            next.trip ||
            (r.action === "expire-reservation" && next.reservation.expiresAt > now)
          )
            fail("NOT_ALLOWED");
          next.reservation.releasedAt = now;
        }
        if (r.domain === "booking" && r.action === "create-trip") {
          if (
            next.trip ||
            !next.reservation ||
            !reservationActive(next.reservation, now) ||
            next.reservation.expiresAt < next.journey.window.end
          )
            fail("NOT_ALLOWED");
          next.trip = {
            id: id.parse(await deps.identifiers.generate("trip")),
            status: p.trip.initialStatus,
            version: 1,
            reservationId: next.reservation.id,
            vehicleId: next.reservation.vehicleId,
            driverId: next.reservation.driverId,
            createdAt: now,
          };
        }
        let evidence: TransportEvidence | null = null;
        if (rule && rule.evidence !== "none") {
          if (!p.evidence || !next.trip) fail("POLICY_UNAVAILABLE");
          evidence = await deps.evidence.resolve({
            state: structuredClone(next),
            actor: who,
            operation,
          });
          if (
            !evidence ||
            evidence.bookingId !== next.id ||
            evidence.tripId !== next.trip.id ||
            evidence.policyVersion !== p.evidence.version ||
            evidence.shipment.customerId !== next.customerId ||
            evidence.shipment.providerId !== next.providerId
          )
            fail("NOT_ALLOWED");
          id.parse(evidence.revision);
          orderTrackingHistory(evidence.events, evidence.shipment, evidence.trackingPolicy, now);
          if (rule.evidence === "delivery") {
            const proof = evidence.proof;
            if (!proof) fail("NOT_ALLOWED");
            validateDeliveryProof(
              proof.value,
              { id: proof.value.id, kind: proof.value.kind },
              evidence.shipment.id,
              proof.attemptId,
              proof.agentId,
              now,
            );
          }
        }
        if (rule) {
          if (r.domain === "trip") {
            if (!next.trip) fail("NOT_ALLOWED");
            next.trip.status = rule.to;
            next.trip.version++;
          } else next.status = rule.to;
          if (rule.releasesReservation) {
            if (next.reservation) next.reservation.releasedAt = now;
          }
        }
        next.version++;
        next.updatedAt = now;
        const result = {
          id: next.id,
          reference: next.reference,
          version: next.version,
          status: next.status,
          tripId: next.trip?.id ?? null,
          tripStatus: next.trip?.status ?? null,
        };
        const receipt: TransportReceipt = { scope, canonical, result };
        const committed = await deps.repository.commit(
          structuredClone({
            previous: current,
            next,
            receipt,
            authorization: { actor: who, grant },
            fleet,
            evidence,
            pricingRevision,
            now,
            audit: {
              reservationId: next.reservation?.id ?? null,
              vehicleId: next.reservation?.vehicleId ?? null,
              driverId: next.reservation?.driverId ?? null,
              sequence: next.version,
              action: operation,
              previousStatus: current?.status ?? null,
              resultingStatus: next.status,
              tripPreviousStatus: current?.trip?.status ?? null,
              tripResultingStatus: next.trip?.status ?? null,
              actor: who,
              authorizationRevision: grant.revision,
              recordedAt: now,
              policyVersion: r.domain === "booking" ? p.booking.version : p.trip.version,
              reason: r.reason,
            },
            notificationIntents: (
              rule?.notificationTemplates ?? p.creationNotificationTemplates
            ).map((template) => ({
              bookingId: next.id,
              sequence: next.version,
              template,
              policyVersion: r.domain === "booking" ? p.booking.version : p.trip.version,
            })),
          }),
        );
        if (committed.kind === "conflict") fail("CONFLICT");
        if (committed.kind !== "created" && committed.kind !== "existing")
          fail("TRANSPORT_UNAVAILABLE");
        if (
          committed.kind === "created" &&
          JSON.stringify(committed.receipt.result) !== JSON.stringify(result)
        )
          fail("TRANSPORT_UNAVAILABLE");
        return replay(committed.receipt, scope, canonical, r, committed.kind === "existing");
      } catch (e) {
        return failure(e);
      }
    },
    async get(input: unknown) {
      try {
        const p = policy(),
          bookingId = id.parse(input),
          who = await actor();
        const s = await load(bookingId, p),
          g = await authorize(who, "read", s, null);
        const rows = await history(s, p, time.parse(deps.clock.now()));
        return {
          ok: true as const,
          booking: {
            id: s.id,
            reference: s.reference,
            version: s.version,
            status: s.status,
            journey: s.journey,
            trip: s.trip,
            ...(g.audience !== "driver" ? { price: s.price } : {}),
            history: rows
              .filter((e) => g.audience !== "driver" || e.action.startsWith("trip."))
              .map((e) => ({
                action: e.action,
                reservationId: e.reservationId,
                vehicleId: e.vehicleId,
                driverId: e.driverId,
                status: e.resultingStatus,
                tripStatus: e.tripResultingStatus,
                recordedAt: e.recordedAt,
                ...(g.includePrivateNotes ? { reason: e.reason } : {}),
              })),
          },
        };
      } catch (e) {
        return failure(e);
      }
    },
  };
}
