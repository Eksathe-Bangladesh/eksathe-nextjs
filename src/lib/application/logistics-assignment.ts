import { z } from "zod";

import { shipmentIdempotencyKeySchema } from "../domain/logistics";
import {
  assignmentGrantSchema,
  assignmentRecordSchema,
  assignmentRequestSchema,
  orderAssignmentHistory,
  projectAssignment,
  validateAssignmentEligibility,
  validateAssignmentPolicy,
  validateAssignmentState,
  type AssignmentEligibility,
  type AssignmentGrant,
  type AssignmentPolicy,
  type AssignmentRecord,
  type AssignmentRequest,
  type AssignmentState,
} from "../domain/logistics-assignment";
import {
  validateShipmentActor,
  type TrustedShipmentActorContext,
} from "../domain/logistics-contracts";
import {
  trackingActorSchema,
  trackingIdentifierSchema as id,
  trackingTimestampSchema as timestamp,
} from "../domain/logistics-tracking";

type Actor = z.output<typeof trackingActorSchema>;
const scopeSchema = z.strictObject({
  actor: trackingActorSchema,
  shipmentId: id,
  operation: z.literal("shipment.assignment.v1"),
  key: shipmentIdempotencyKeySchema,
});
export type AssignmentScope = z.output<typeof scopeSchema>;
const resultSchema = z.strictObject({
  shipmentId: id,
  assignmentId: id,
  agentId: id,
  version: z.number().int().positive().max(2_147_483_647),
  assignedAt: timestamp,
});
const receiptSchema = z.strictObject({
  scope: scopeSchema,
  canonicalRequest: z.string().min(1),
  result: resultSchema,
});
export type AssignmentReceipt = z.output<typeof receiptSchema>;
export type AssignmentNotificationIntent = {
  shipmentId: string;
  assignmentId: string;
  assignmentVersion: number;
  recipient: { kind: "customer" | "provider" | "agent" | "previous-agent"; id: string };
  templateKey: string;
  policyVersion: string;
};
export type AssignmentCommitCommand = {
  expected: AssignmentState;
  authorization: { actor: Actor; grant: AssignmentGrant };
  eligibility: AssignmentEligibility;
  assignment: AssignmentRecord;
  audit: {
    assignmentId: string;
    shipmentId: string;
    sequence: number;
    action: "assign" | "reassign";
    actor: Actor;
    previousAssignmentId: string | null;
    reason: string | null;
    recordedAt: string;
    policyVersion: string;
  };
  receipt: AssignmentReceipt;
  notificationIntents: AssignmentNotificationIntent[];
};
export type AssignmentCommitResult =
  | { kind: "created" | "existing"; receipt: AssignmentReceipt }
  | { kind: "conflict" | "denied" | "missing" | "id-collision" };
export interface AssignmentRepository {
  resolve(shipmentId: string): Promise<AssignmentState | null>;
  history(
    shipmentId: string,
    expectedAssignmentVersion: number,
  ): Promise<readonly AssignmentRecord[]>;
  findReceipt(scope: AssignmentScope): Promise<AssignmentReceipt | null>;
  // One transaction: recheck identity/grant revision, eligibility revision,
  // shipment version/status AND assignment version/current pointer; enforce
  // unique active assignment, ID, version and scope; append record/audit, update
  // pointer, persist receipt/outbox or write nothing. Raced receipts win before
  // CAS checks. Never mutate shipment lifecycle or previous assignment records.
  commit(command: AssignmentCommitCommand): Promise<AssignmentCommitResult>;
}
export type AssignmentDependencies = {
  identity: { getActor(): Promise<TrustedShipmentActorContext | null> };
  authorization: {
    authorize(input: {
      actor: Actor | null;
      state: AssignmentState;
      action: "read" | "assign" | "reassign";
      request: AssignmentRequest | null;
    }): Promise<AssignmentGrant | null>;
  };
  eligibility: {
    check(input: {
      state: AssignmentState;
      request: AssignmentRequest;
      policy: AssignmentPolicy;
    }): Promise<AssignmentEligibility | null>;
  };
  repository: AssignmentRepository;
  identifiers: { generateAssignmentId(): Promise<string> };
  clock: { now(): string };
  policy: AssignmentPolicy | null;
};
type Code =
  | "INVALID_INPUT"
  | "POLICY_UNAVAILABLE"
  | "ASSIGNMENT_UNAVAILABLE"
  | "ASSIGNMENT_NOT_ALLOWED"
  | "CONFLICT"
  | "IDEMPOTENCY_CONFLICT";
type Failure = { ok: false; code: Code };
class AssignmentFailure extends Error {
  constructor(readonly code: Code) {
    super(code);
  }
}
function fail(code: Code): never {
  throw new AssignmentFailure(code);
}
function failure(error: unknown): Failure {
  return {
    ok: false,
    code: error instanceof AssignmentFailure ? error.code : "ASSIGNMENT_UNAVAILABLE",
  };
}

export function createLogisticsAssignmentService(deps: AssignmentDependencies) {
  function policy() {
    try {
      return validateAssignmentPolicy(deps.policy);
    } catch {
      return fail("POLICY_UNAVAILABLE");
    }
  }
  async function context(shipmentId: string, request: AssignmentRequest | null) {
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
    if (request && !actor) fail("ASSIGNMENT_UNAVAILABLE");
    const state = validateAssignmentState(await deps.repository.resolve(shipmentId));
    if (state.shipment.id !== shipmentId) fail("ASSIGNMENT_UNAVAILABLE");
    const grant = assignmentGrantSchema.safeParse(
      await deps.authorization.authorize(
        structuredClone({ actor, state, action: request?.action ?? "read", request }),
      ),
    );
    if (!grant.success || grant.data.action !== (request?.action ?? "read"))
      fail("ASSIGNMENT_UNAVAILABLE");
    const g = grant.data;
    if (
      g.audience === "customer" &&
      (actor?.kind !== "USER" || actor.userId !== state.shipment.customerId)
    )
      fail("ASSIGNMENT_UNAVAILABLE");
    if (
      g.audience === "agent" &&
      (actor?.kind !== "USER" ||
        actor.userId !== g.agentUserId ||
        state.current?.agentId !== g.agentId)
    )
      fail("ASSIGNMENT_UNAVAILABLE");
    if (g.audience === "operations" && !actor) fail("ASSIGNMENT_UNAVAILABLE");
    if (request && g.audience !== "operations") fail("ASSIGNMENT_UNAVAILABLE");
    return { actor, state, grant: g };
  }
  function replay(
    input: unknown,
    scope: AssignmentScope,
    canonicalRequest: string,
    request: AssignmentRequest,
    replayed: boolean,
    expected?: AssignmentReceipt["result"],
  ) {
    const parsed = receiptSchema.safeParse(input);
    if (!parsed.success || JSON.stringify(parsed.data.scope) !== JSON.stringify(scope))
      fail("ASSIGNMENT_UNAVAILABLE");
    const r = parsed.data;
    if (r.canonicalRequest !== canonicalRequest) fail("IDEMPOTENCY_CONFLICT");
    if (
      r.result.shipmentId !== request.shipmentId ||
      r.result.agentId !== request.agentId ||
      r.result.version !== request.expectedAssignmentVersion + 1 ||
      (expected && JSON.stringify(expected) !== JSON.stringify(r.result))
    )
      fail("ASSIGNMENT_UNAVAILABLE");
    return { ok: true as const, replayed, assignment: { ...r.result } };
  }
  return {
    async get(
      input: unknown,
    ): Promise<{ ok: true; assignment: Record<string, unknown> } | Failure> {
      try {
        const p = policy();
        const request = z.strictObject({ shipmentId: id }).safeParse(input);
        if (!request.success) fail("INVALID_INPUT");
        const ctx = await context(request.data.shipmentId, null);
        const history = orderAssignmentHistory(
          await deps.repository.history(ctx.state.shipment.id, ctx.state.assignmentVersion),
          ctx.state,
          p,
          deps.clock.now(),
        );
        return { ok: true, assignment: projectAssignment(ctx.state, history, ctx.grant) };
      } catch (error) {
        return failure(error);
      }
    },
    async assign(
      input: unknown,
    ): Promise<{ ok: true; replayed: boolean; assignment: AssignmentReceipt["result"] } | Failure> {
      try {
        const p = policy();
        const parsed = assignmentRequestSchema.safeParse(input);
        if (!parsed.success) fail("INVALID_INPUT");
        const request = parsed.data;
        const ctx = await context(request.shipmentId, request);
        if (!ctx.actor) fail("ASSIGNMENT_UNAVAILABLE");
        const scope: AssignmentScope = {
          actor: ctx.actor,
          shipmentId: request.shipmentId,
          operation: "shipment.assignment.v1",
          key: request.idempotencyKey,
        };
        const canonicalRequest = JSON.stringify({
          version: "assignment-command-v1",
          policyVersion: p.version,
          notificationPolicyVersion: p.notifications.version,
          action: request.action,
          agentId: request.agentId,
          expectedShipmentVersion: request.expectedShipmentVersion,
          expectedAssignmentVersion: request.expectedAssignmentVersion,
          reason: request.reason,
        });
        const existing = await deps.repository.findReceipt(structuredClone(scope));
        if (existing !== null) return replay(existing, scope, canonicalRequest, request, true);
        if (
          ctx.state.shipment.version !== request.expectedShipmentVersion ||
          ctx.state.assignmentVersion !== request.expectedAssignmentVersion ||
          (request.action === "assign") !== (ctx.state.current === null) ||
          ctx.state.current?.agentId === request.agentId
        )
          fail("CONFLICT");
        let eligibility;
        const checked = await deps.eligibility.check(
          structuredClone({ state: ctx.state, request, policy: p }),
        );
        try {
          eligibility = validateAssignmentEligibility(checked, request, ctx.state, p);
        } catch {
          fail("ASSIGNMENT_NOT_ALLOWED");
        }
        const now = timestamp.parse(deps.clock.now());
        const history = orderAssignmentHistory(
          await deps.repository.history(request.shipmentId, ctx.state.assignmentVersion),
          ctx.state,
          p,
          now,
        );
        const assignment = assignmentRecordSchema.parse({
          id: await deps.identifiers.generateAssignmentId(),
          shipmentId: request.shipmentId,
          agentId: request.agentId,
          version: request.expectedAssignmentVersion + 1,
          previousAssignmentId: ctx.state.current?.id ?? null,
          action: request.action,
          reason: request.reason,
          assignedAt: now,
          actor: ctx.actor,
          policyVersion: p.version,
        });
        orderAssignmentHistory(
          [...history, assignment],
          { ...ctx.state, assignmentVersion: assignment.version, current: assignment },
          p,
          now,
        );
        const result = {
          shipmentId: assignment.shipmentId,
          assignmentId: assignment.id,
          agentId: assignment.agentId,
          version: assignment.version,
          assignedAt: assignment.assignedAt,
        };
        const command: AssignmentCommitCommand = {
          expected: ctx.state,
          authorization: { actor: ctx.actor, grant: ctx.grant },
          eligibility,
          assignment,
          audit: {
            assignmentId: assignment.id,
            shipmentId: assignment.shipmentId,
            sequence: assignment.version,
            action: assignment.action,
            actor: ctx.actor,
            previousAssignmentId: assignment.previousAssignmentId,
            reason: assignment.reason,
            recordedAt: now,
            policyVersion: p.version,
          },
          receipt: { scope, canonicalRequest, result },
          notificationIntents: p.notifications.intents
            .filter((i) => i.action === request.action)
            .map((i) => ({
              shipmentId: assignment.shipmentId,
              assignmentId: assignment.id,
              assignmentVersion: assignment.version,
              recipient: {
                kind: i.audience,
                id:
                  i.audience === "customer"
                    ? ctx.state.shipment.customerId
                    : i.audience === "provider"
                      ? ctx.state.shipment.providerId
                      : i.audience === "previous-agent"
                        ? ctx.state.current!.agentId
                        : assignment.agentId,
              },
              templateKey: i.templateKey,
              policyVersion: p.notifications.version,
            })),
        };
        const committed = await deps.repository.commit(structuredClone(command));
        if (committed.kind === "conflict") fail("CONFLICT");
        if (committed.kind !== "created" && committed.kind !== "existing")
          fail("ASSIGNMENT_UNAVAILABLE");
        return replay(
          committed.receipt,
          scope,
          canonicalRequest,
          request,
          committed.kind === "existing",
          committed.kind === "created" ? result : undefined,
        );
      } catch (error) {
        return failure(error);
      }
    },
  };
}
