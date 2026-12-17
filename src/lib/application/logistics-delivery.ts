import { z } from "zod";

import { shipmentIdempotencyKeySchema } from "../domain/logistics";
import { validateAssignmentState, type AssignmentState } from "../domain/logistics-assignment";
import {
  validateShipmentActor,
  type TrustedShipmentActorContext,
} from "../domain/logistics-contracts";
import {
  deliveryActionSchema,
  deliveryRequestSchema,
  deliveryRecordSchema,
  orderDeliveryHistory,
  validateDeliveryPolicy,
  validateDeliveryProof,
  type DeliveryPolicy,
  type DeliveryRecord,
  type DeliveryRequest,
  type VerifiedDeliveryProof,
} from "../domain/logistics-delivery";
import {
  orderTrackingHistory,
  trackingActorSchema,
  trackingIdentifierSchema as id,
  trackingTimestampSchema as time,
  type LogisticsTrackingEvent,
} from "../domain/logistics-tracking";

type Actor = z.output<typeof trackingActorSchema>;
export type DeliveryState = { assignment: AssignmentState; operationsVersion: number };
const grantSchema = z.strictObject({
  action: z.union([deliveryActionSchema, z.literal("read")]),
  audience: z.enum(["public", "customer", "agent", "operations"]),
  agentId: id.nullable(),
  agentUserId: id.nullable(),
  revision: id,
  includeHistory: z.boolean(),
  includeNotes: z.boolean(),
});
export type DeliveryGrant = z.output<typeof grantSchema>;
const scopeSchema = z.strictObject({
  actor: trackingActorSchema,
  shipmentId: id,
  operation: z.literal("delivery.operation.v1"),
  key: shipmentIdempotencyKeySchema,
});
export type DeliveryScope = z.output<typeof scopeSchema>;
const resultSchema = z.strictObject({
  recordId: id,
  shipmentId: id,
  version: z.number().int().positive(),
  action: deliveryActionSchema,
  outcome: id,
});
const receiptSchema = z.strictObject({
  scope: scopeSchema,
  canonicalRequest: z.string().min(1),
  result: resultSchema,
});
export type DeliveryReceipt = z.output<typeof receiptSchema>;
export type DeliveryCommit = {
  expected: DeliveryState;
  authorization: { actor: Actor; grant: DeliveryGrant };
  record: DeliveryRecord;
  trackingEvent: LogisticsTrackingEvent | null;
  // Private proof metadata, NEVER mixed into audit, public history or notifications.
  proofs: VerifiedDeliveryProof[];
  audit: {
    recordId: string;
    shipmentId: string;
    actor: Actor;
    action: string;
    authorizationRevision: string;
    recordedAt: string;
  };
  receipt: DeliveryReceipt;
  notificationIntents: {
    recordId: string;
    shipmentId: string;
    templateKey: string;
    policyVersion: string;
  }[];
};
export type DeliveryCommitResult =
  | { kind: "created" | "existing"; receipt: DeliveryReceipt }
  | {
      kind:
        | "conflict"
        | "denied"
        | "missing"
        | "proof-conflict"
        | "attempt-conflict"
        | "id-collision";
    };
export type DeliveryDependencies = {
  policy: DeliveryPolicy | null;
  identity: { getActor(): Promise<TrustedShipmentActorContext | null> };
  authorization: {
    authorize(input: {
      actor: Actor | null;
      state: DeliveryState;
      request: DeliveryRequest | null;
    }): Promise<DeliveryGrant | null>;
  };
  proofVerifier: {
    verify(input: {
      handle: DeliveryRequest["proofs"][number];
      shipmentId: string;
      attemptId: string;
      agentId: string;
      actor: Actor;
    }): Promise<VerifiedDeliveryProof | null>;
  };
  identifiers: { generateRecordId(): Promise<string> };
  clock: { now(): string };
  repository: {
    resolve(shipmentId: string): Promise<DeliveryState | null>;
    history(shipmentId: string, expectedVersion: number): Promise<readonly DeliveryRecord[]>;
    tracking(
      shipmentId: string,
      expectedVersion: number,
    ): Promise<readonly LogisticsTrackingEvent[]>;
    findReceipt(scope: DeliveryScope): Promise<DeliveryReceipt | null>;
    // One transaction: reauthorize; CAS shipment, assignment pointer/version and
    // operations version; consume proofs with revision/expiry/reuse checks;
    // enforce unique attempt ID/receipt/record/version; append all or write none.
    // Existing same-scope receipts precede CAS; no external calls in transaction.
    commit(command: DeliveryCommit): Promise<DeliveryCommitResult>;
  };
};
type Code =
  | "INVALID_INPUT"
  | "POLICY_UNAVAILABLE"
  | "DELIVERY_UNAVAILABLE"
  | "NOT_ALLOWED"
  | "PROOF_INVALID"
  | "CONFLICT"
  | "IDEMPOTENCY_CONFLICT";
type Failure = { ok: false; code: Code };
class DeliveryFailure extends Error {
  constructor(readonly code: Code) {
    super(code);
  }
}
function fail(code: Code): never {
  throw new DeliveryFailure(code);
}
function failure(e: unknown): Failure {
  return { ok: false, code: e instanceof DeliveryFailure ? e.code : "DELIVERY_UNAVAILABLE" };
}

export function createLogisticsDeliveryService(deps: DeliveryDependencies) {
  function policy() {
    try {
      return validateDeliveryPolicy(deps.policy);
    } catch {
      return fail("POLICY_UNAVAILABLE");
    }
  }
  async function context(shipmentId: string, request: DeliveryRequest | null) {
    const identity = await deps.identity.getActor();
    const actor =
      identity === null
        ? null
        : validateShipmentActor(
            identity.kind === "USER"
              ? { kind: "USER", userId: identity.authenticatedUserId }
              : { kind: "SYSTEM", serviceId: identity.executingServiceId },
            identity,
          );
    if (request && !actor) fail("DELIVERY_UNAVAILABLE");
    const raw = await deps.repository.resolve(shipmentId);
    if (!raw) fail("DELIVERY_UNAVAILABLE");
    const state: DeliveryState = {
      assignment: validateAssignmentState(raw.assignment),
      operationsVersion: z.number().int().min(0).max(2_147_483_647).parse(raw.operationsVersion),
    };
    if (state.assignment.shipment.id !== shipmentId) fail("DELIVERY_UNAVAILABLE");
    const parsed = grantSchema.safeParse(
      await deps.authorization.authorize(structuredClone({ actor, state, request })),
    );
    if (!parsed.success || parsed.data.action !== (request?.action ?? "read"))
      fail("DELIVERY_UNAVAILABLE");
    const grant = parsed.data;
    if (
      grant.audience === "agent" &&
      (actor?.kind !== "USER" ||
        actor.userId !== grant.agentUserId ||
        !grant.agentId ||
        state.assignment.current?.agentId !== grant.agentId)
    )
      fail("DELIVERY_UNAVAILABLE");
    if (
      grant.audience === "customer" &&
      (actor?.kind !== "USER" || actor.userId !== state.assignment.shipment.customerId)
    )
      fail("DELIVERY_UNAVAILABLE");
    if (grant.audience === "operations" && !actor) fail("DELIVERY_UNAVAILABLE");
    if (
      request &&
      (grant.audience === "public" || (request.action === "attempt" && grant.audience !== "agent"))
    )
      fail("DELIVERY_UNAVAILABLE");
    if (grant.includeNotes && grant.audience !== "operations") fail("DELIVERY_UNAVAILABLE");
    return { actor, state, grant };
  }
  function replay(
    input: unknown,
    scope: DeliveryScope,
    canonical: string,
    request: DeliveryRequest,
    replayed: boolean,
    expected?: DeliveryReceipt["result"],
  ) {
    const parsed = receiptSchema.safeParse(input);
    if (!parsed.success || JSON.stringify(parsed.data.scope) !== JSON.stringify(scope))
      fail("DELIVERY_UNAVAILABLE");
    const r = parsed.data;
    if (r.canonicalRequest !== canonical) fail("IDEMPOTENCY_CONFLICT");
    if (
      r.result.shipmentId !== request.shipmentId ||
      r.result.version !== request.expectedOperationsVersion + 1 ||
      r.result.action !== request.action ||
      r.result.outcome !== request.outcome ||
      (expected && JSON.stringify(r.result) !== JSON.stringify(expected))
    )
      fail("DELIVERY_UNAVAILABLE");
    return { ok: true as const, replayed, operation: { ...r.result } };
  }
  return {
    async get(input: unknown): Promise<{ ok: true; history: Record<string, unknown>[] } | Failure> {
      try {
        const p = policy();
        const request = z.strictObject({ shipmentId: id }).safeParse(input);
        if (!request.success) fail("INVALID_INPUT");
        const ctx = await context(request.data.shipmentId, null);
        const shipment = ctx.state.assignment.shipment;
        const now = time.parse(deps.clock.now());
        const rows = orderDeliveryHistory(
          await deps.repository.history(shipment.id, ctx.state.operationsVersion),
          shipment.id,
          ctx.state.operationsVersion,
          shipment.createdAt,
          now,
          p.maxHistoryRecords,
        );
        const visible = ctx.grant.includeHistory
          ? rows.filter(
              (r) =>
                ctx.grant.audience === "operations" ||
                (ctx.grant.audience === "agent"
                  ? r.agentId === ctx.grant.agentId &&
                    (r.visibility === "provider" || r.visibility === "public")
                  : r.visibility === "public" || r.visibility === ctx.grant.audience),
            )
          : [];
        return {
          ok: true,
          history: visible.map((r) => ({
            action: r.action,
            outcome: r.outcome,
            eventAt: r.eventAt,
            recordedAt: r.recordedAt,
            ...(ctx.grant.includeNotes ? { reason: r.reason } : {}),
          })),
        };
      } catch (e) {
        return failure(e);
      }
    },
    async record(
      input: unknown,
    ): Promise<{ ok: true; replayed: boolean; operation: DeliveryReceipt["result"] } | Failure> {
      try {
        const p = policy();
        const parsed = deliveryRequestSchema.safeParse(input);
        if (!parsed.success) fail("INVALID_INPUT");
        const request = parsed.data;
        const rule = p.rules.find(
          (r) => r.action === request.action && r.outcome === request.outcome,
        );
        if (!rule) fail("NOT_ALLOWED");
        if (rule.category !== "success" && request.reason === null) fail("INVALID_INPUT");
        const ctx = await context(request.shipmentId, request);
        if (!ctx.actor) fail("DELIVERY_UNAVAILABLE");
        const shipment = ctx.state.assignment.shipment;
        const assignment = ctx.state.assignment.current;
        const scope: DeliveryScope = {
          actor: ctx.actor,
          shipmentId: shipment.id,
          operation: "delivery.operation.v1",
          key: request.idempotencyKey,
        };
        const canonical = JSON.stringify({
          version: "delivery-command-v1",
          policyVersion: p.version,
          request: {
            ...request,
            proofs: [...request.proofs].sort((a, b) => a.kind.localeCompare(b.kind)),
          },
        });
        const receipt = await deps.repository.findReceipt(structuredClone(scope));
        if (receipt !== null) return replay(receipt, scope, canonical, request, true);
        if (
          shipment.version !== request.expectedShipmentVersion ||
          ctx.state.assignment.assignmentVersion !== request.expectedAssignmentVersion ||
          ctx.state.operationsVersion !== request.expectedOperationsVersion
        )
          fail("CONFLICT");
        if (
          !rule.allowedStatuses.includes(shipment.status) ||
          (rule.requiresAssignment && !assignment)
        )
          fail("NOT_ALLOWED");
        const now = time.parse(deps.clock.now());
        if (
          request.eventAt < shipment.createdAt ||
          request.eventAt > now ||
          (ctx.grant.audience === "agent" && assignment && request.eventAt < assignment.assignedAt)
        )
          fail("INVALID_INPUT");
        const rows = orderDeliveryHistory(
          await deps.repository.history(shipment.id, ctx.state.operationsVersion),
          shipment.id,
          ctx.state.operationsVersion,
          shipment.createdAt,
          now,
          p.maxHistoryRecords,
        );
        if (request.attemptId && rows.some((r) => r.attemptId === request.attemptId))
          fail("CONFLICT");
        if (
          rule.requiredProofs.some((k) => !request.proofs.some((h) => h.kind === k)) ||
          request.proofs.some((h) => !rule.allowedProofs.includes(h.kind))
        )
          fail("PROOF_INVALID");
        const proofs: VerifiedDeliveryProof[] = [];
        for (const handle of request.proofs) {
          if (!request.attemptId || !assignment) fail("PROOF_INVALID");
          const verified = await deps.proofVerifier.verify(
            structuredClone({
              handle,
              shipmentId: shipment.id,
              attemptId: request.attemptId,
              agentId: assignment.agentId,
              actor: ctx.actor,
            }),
          );
          try {
            const proof = validateDeliveryProof(
              verified,
              handle,
              shipment.id,
              request.attemptId,
              assignment.agentId,
              now,
            );
            if (proof.capturedAt < shipment.createdAt || proof.capturedAt < assignment.assignedAt)
              fail("PROOF_INVALID");
            proofs.push(proof);
          } catch {
            fail("PROOF_INVALID");
          }
        }
        let trackingEvent: LogisticsTrackingEvent | null = null;
        if (rule.targetStatus !== null) {
          const history = orderTrackingHistory(
            await deps.repository.tracking(shipment.id, shipment.version),
            shipment,
            p.tracking,
            now,
          );
          trackingEvent = {
            shipmentId: shipment.id,
            sequence: shipment.version + 1,
            previousStatus: shipment.status,
            resultingStatus: rule.targetStatus,
            visibility: rule.visibility,
            actor: ctx.actor,
            eventAt: request.eventAt,
            recordedAt: now,
          };
          try {
            orderTrackingHistory(
              [...history, trackingEvent],
              { ...shipment, version: shipment.version + 1, status: rule.targetStatus },
              p.tracking,
              now,
            );
          } catch {
            fail("NOT_ALLOWED");
          }
        }
        const record = deliveryRecordSchema.parse({
          id: await deps.identifiers.generateRecordId(),
          shipmentId: shipment.id,
          version: ctx.state.operationsVersion + 1,
          action: request.action,
          outcome: request.outcome,
          category: rule.category,
          attemptId: request.attemptId,
          assignmentId: assignment?.id ?? null,
          agentId: assignment?.agentId ?? null,
          actor: ctx.actor,
          reason: request.reason,
          eventAt: request.eventAt,
          recordedAt: now,
          policyVersion: p.version,
          authorizationRevision: ctx.grant.revision,
          visibility: rule.visibility,
          decision:
            request.action === "cancel-request" || request.action === "return-request"
              ? { state: "REQUESTED", decidedAt: null, decidedBy: null, reason: null }
              : null,
        });
        orderDeliveryHistory(
          [...rows, record],
          shipment.id,
          record.version,
          shipment.createdAt,
          now,
          p.maxHistoryRecords,
        );
        const result = {
          recordId: record.id,
          shipmentId: shipment.id,
          version: record.version,
          action: record.action,
          outcome: record.outcome,
        };
        const command: DeliveryCommit = {
          expected: ctx.state,
          authorization: { actor: ctx.actor, grant: ctx.grant },
          record,
          trackingEvent,
          proofs,
          audit: {
            recordId: record.id,
            shipmentId: shipment.id,
            actor: ctx.actor,
            action: record.action,
            authorizationRevision: ctx.grant.revision,
            recordedAt: now,
          },
          receipt: { scope, canonicalRequest: canonical, result },
          notificationIntents: rule.notificationTemplates.map((templateKey) => ({
            recordId: record.id,
            shipmentId: shipment.id,
            templateKey,
            policyVersion: p.version,
          })),
        };
        const committed = await deps.repository.commit(structuredClone(command));
        if (committed.kind === "conflict" || committed.kind === "attempt-conflict")
          fail("CONFLICT");
        if (committed.kind === "proof-conflict") fail("PROOF_INVALID");
        if (committed.kind !== "created" && committed.kind !== "existing")
          fail("DELIVERY_UNAVAILABLE");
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
  };
}
