import { z } from "zod";

import { shipmentIdempotencyKeySchema } from "../domain/logistics";
import {
  validateShipmentActor,
  validateShipmentEventAppend,
  type TrustedShipmentActorContext,
} from "../domain/logistics-contracts";
import {
  orderTrackingHistory,
  projectTrackingHistory,
  trackingActorSchema,
  trackingEventSchema,
  trackingIdentifierSchema as id,
  trackingReferenceSchema,
  trackingShipmentSchema,
  trackingTimestampSchema,
  trackingVisibilitySchema,
  validateTrackingPolicy,
  type LogisticsTrackingEvent,
  type LogisticsTrackingPolicy,
  type TrackingShipment,
} from "../domain/logistics-tracking";

const transitionSchema = z.strictObject({
  trackingReference: trackingReferenceSchema,
  idempotencyKey: shipmentIdempotencyKeySchema,
  expectedVersion: z.number().int().positive().max(2_147_483_646),
  expectedStatus: id,
  resultingStatus: id,
  visibility: trackingVisibilitySchema,
  eventAt: trackingTimestampSchema,
});
export type TrackingTransitionRequest = z.output<typeof transitionSchema>;
const grantSchema = z.discriminatedUnion("audience", [
  z.strictObject({ audience: z.literal("customer"), revision: id }),
  z.strictObject({ audience: z.literal("provider"), providerId: id, revision: id }),
  z.strictObject({ audience: z.literal("public"), revision: id }),
]);
export type TrackingGrant = z.infer<typeof grantSchema>;
type Actor = z.output<typeof trackingActorSchema>;
export type TrackingScope = {
  actor: Actor;
  shipmentId: string;
  operation: "shipment.transition.v1";
  key: string;
};
const scopeSchema = z.strictObject({
  actor: trackingActorSchema,
  shipmentId: id,
  operation: z.literal("shipment.transition.v1"),
  key: shipmentIdempotencyKeySchema,
});
const acknowledgementSchema = z.strictObject({
  trackingReference: trackingReferenceSchema,
  sequence: z.number().int().positive(),
  status: id,
});
export type TrackingAcknowledgement = z.infer<typeof acknowledgementSchema>;
const receiptSchema = z.strictObject({
  scope: scopeSchema,
  canonicalRequest: z.string().min(1),
  result: acknowledgementSchema,
});
export type TrackingReceipt = z.infer<typeof receiptSchema>;
export type TrackingCommitCommand = {
  shipment: TrackingShipment;
  authorization: { actor: Actor; grant: TrackingGrant; policyVersion: string };
  event: LogisticsTrackingEvent;
  receipt: TrackingReceipt;
};
export type TrackingCommitResult =
  | { kind: "created" | "existing"; receipt: TrackingReceipt }
  | { kind: "conflict" | "missing" | "denied" };
export interface LogisticsTrackingRepository {
  // Resolve the existing booking reference, without loading private details.
  resolve(reference: string): Promise<TrackingShipment | null>;
  // Return a full consistent history matching the resolved version, or fail.
  events(shipmentId: string, expectedVersion: number): Promise<readonly LogisticsTrackingEvent[]>;
  findReceipt(scope: TrackingScope): Promise<TrackingReceipt | null>;
  // Atomically recheck authorization/revision, ownership, policy, expected
  // version/status; append event + update shipment + insert receipt or write none.
  // Check an existing receipt FIRST, even when current version has advanced.
  // Unique scope and sequence are database adapter obligations. Exceptions may
  // mean unknown commit: retry SAME key, never automatically change it.
  commitTransition(command: TrackingCommitCommand): Promise<TrackingCommitResult>;
}
export type LogisticsTrackingDependencies = {
  identity: { getActor(): Promise<TrustedShipmentActorContext | null> };
  authorization: {
    // Request-bound trusted adapter; deny unavailable policies. For transitions,
    // approve this exact target status/visibility, not merely general read access.
    authorize(input: {
      actor: Actor | null;
      shipment: TrackingShipment;
      action: "read" | "transition";
      transition: TrackingTransitionRequest | null;
    }): Promise<TrackingGrant | null>;
  };
  repository: LogisticsTrackingRepository;
  clock: { now(): string };
  policy: LogisticsTrackingPolicy | null;
};
type ErrorCode =
  | "INVALID_INPUT"
  | "POLICY_UNAVAILABLE"
  | "TRACKING_UNAVAILABLE"
  | "INVALID_TRANSITION"
  | "CONFLICT"
  | "IDEMPOTENCY_CONFLICT";
type Failure = { ok: false; code: ErrorCode };
class TrackingFailure extends Error {
  constructor(readonly code: ErrorCode) {
    super(code);
  }
}
function fail(code: ErrorCode): never {
  throw new TrackingFailure(code);
}
function failure(error: unknown): Failure {
  return {
    ok: false,
    code: error instanceof TrackingFailure ? error.code : "TRACKING_UNAVAILABLE",
  };
}

export function createLogisticsTrackingService(deps: LogisticsTrackingDependencies) {
  function policy() {
    try {
      return validateTrackingPolicy(deps.policy);
    } catch {
      return fail("POLICY_UNAVAILABLE");
    }
  }
  async function context(reference: string, transition: TrackingTransitionRequest | null) {
    const identity = await deps.identity.getActor();
    let actor: Actor | null = null;
    if (identity !== null) {
      actor = validateShipmentActor(
        identity.kind === "USER"
          ? { kind: "USER", userId: identity.authenticatedUserId }
          : { kind: "SYSTEM", serviceId: identity.executingServiceId },
        identity,
      );
    }
    if (transition && !actor) fail("TRACKING_UNAVAILABLE");
    const shipment = trackingShipmentSchema.safeParse(await deps.repository.resolve(reference));
    if (!shipment.success || shipment.data.trackingReference !== reference)
      fail("TRACKING_UNAVAILABLE");
    const grant = grantSchema.safeParse(
      await deps.authorization.authorize(
        structuredClone({
          actor,
          shipment: shipment.data,
          action: transition ? ("transition" as const) : ("read" as const),
          transition,
        }),
      ),
    );
    if (!grant.success) fail("TRACKING_UNAVAILABLE");
    if (
      grant.data.audience === "customer" &&
      (actor?.kind !== "USER" || actor.userId !== shipment.data.customerId)
    )
      fail("TRACKING_UNAVAILABLE");
    if (
      grant.data.audience === "provider" &&
      (!actor || grant.data.providerId !== shipment.data.providerId)
    )
      fail("TRACKING_UNAVAILABLE");
    if (transition && grant.data.audience === "public") fail("TRACKING_UNAVAILABLE");
    return { actor, shipment: shipment.data, grant: grant.data };
  }
  function receiptResult(
    input: unknown,
    scope: TrackingScope,
    canonicalRequest: string,
    expected: TrackingAcknowledgement,
    replayed: boolean,
  ) {
    const parsed = receiptSchema.safeParse(input);
    if (!parsed.success || JSON.stringify(parsed.data.scope) !== JSON.stringify(scope))
      fail("TRACKING_UNAVAILABLE");
    if (parsed.data.canonicalRequest !== canonicalRequest) fail("IDEMPOTENCY_CONFLICT");
    if (JSON.stringify(parsed.data.result) !== JSON.stringify(expected))
      fail("TRACKING_UNAVAILABLE");
    return { ok: true as const, replayed, tracking: { ...parsed.data.result } };
  }
  return {
    async lookup(
      input: unknown,
    ): Promise<{ ok: true; tracking: ReturnType<typeof projectTrackingHistory> } | Failure> {
      try {
        const configuration = policy();
        const request = z
          .strictObject({ trackingReference: trackingReferenceSchema })
          .safeParse(input);
        if (!request.success) fail("INVALID_INPUT");
        const ctx = await context(request.data.trackingReference, null);
        const history = orderTrackingHistory(
          await deps.repository.events(ctx.shipment.id, ctx.shipment.version),
          ctx.shipment,
          configuration,
          deps.clock.now(),
        );
        return {
          ok: true,
          tracking: projectTrackingHistory(
            ctx.shipment.trackingReference,
            history,
            ctx.grant.audience,
          ),
        };
      } catch (error) {
        return failure(error);
      }
    },
    async transition(
      input: unknown,
    ): Promise<{ ok: true; replayed: boolean; tracking: TrackingAcknowledgement } | Failure> {
      try {
        const configuration = policy();
        const parsed = transitionSchema.safeParse(input);
        if (!parsed.success) fail("INVALID_INPUT");
        const request = parsed.data;
        const ctx = await context(request.trackingReference, request);
        if (!ctx.actor) fail("TRACKING_UNAVAILABLE");
        const scope: TrackingScope = {
          actor: ctx.actor,
          shipmentId: ctx.shipment.id,
          operation: "shipment.transition.v1",
          key: request.idempotencyKey,
        };
        const canonicalRequest = JSON.stringify({
          version: "tracking-command-v1",
          policyVersion: configuration.version,
          expectedVersion: request.expectedVersion,
          expectedStatus: request.expectedStatus,
          resultingStatus: request.resultingStatus,
          visibility: request.visibility,
          eventAt: request.eventAt,
        });
        const result = {
          trackingReference: request.trackingReference,
          sequence: request.expectedVersion + 1,
          status: request.resultingStatus,
        };
        const existing = await deps.repository.findReceipt(structuredClone(scope));
        if (existing !== null)
          return receiptResult(existing, scope, canonicalRequest, result, true);
        if (
          ctx.shipment.version !== request.expectedVersion ||
          ctx.shipment.status !== request.expectedStatus
        )
          fail("CONFLICT");
        const now = trackingTimestampSchema.parse(deps.clock.now());
        const history = orderTrackingHistory(
          await deps.repository.events(ctx.shipment.id, ctx.shipment.version),
          ctx.shipment,
          configuration,
          now,
        );
        const event = trackingEventSchema.parse({
          shipmentId: ctx.shipment.id,
          sequence: result.sequence,
          previousStatus: ctx.shipment.status,
          resultingStatus: request.resultingStatus,
          visibility: request.visibility,
          actor: ctx.actor,
          eventAt: request.eventAt,
          recordedAt: now,
        });
        try {
          // Reuses the existing integrity validator, then checks whole-history
          // timestamp consistency and snapshot agreement for the proposed append.
          validateShipmentEventAppend(
            {
              shipmentId: event.shipmentId,
              sequence: event.sequence,
              previousStatus: event.previousStatus,
              resultingStatus: event.resultingStatus,
              visibility: event.visibility,
            },
            {
              shipmentId: ctx.shipment.id,
              version: ctx.shipment.version,
              status: ctx.shipment.status,
            },
            configuration.integrity,
          );
          orderTrackingHistory(
            [...history, event],
            { ...ctx.shipment, status: event.resultingStatus, version: event.sequence },
            configuration,
            now,
          );
        } catch {
          fail("INVALID_TRANSITION");
        }
        const command: TrackingCommitCommand = {
          shipment: ctx.shipment,
          authorization: {
            actor: ctx.actor,
            grant: ctx.grant,
            policyVersion: configuration.version,
          },
          event,
          receipt: { scope, canonicalRequest, result },
        };
        const committed = await deps.repository.commitTransition(structuredClone(command));
        if (committed.kind === "conflict") fail("CONFLICT");
        if (committed.kind === "missing" || committed.kind === "denied")
          fail("TRACKING_UNAVAILABLE");
        if (committed.kind !== "created" && committed.kind !== "existing")
          fail("TRACKING_UNAVAILABLE");
        return receiptResult(
          committed.receipt,
          scope,
          canonicalRequest,
          result,
          committed.kind === "existing",
        );
      } catch (error) {
        return failure(error);
      }
    },
  };
}
