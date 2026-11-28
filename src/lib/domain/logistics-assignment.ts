import { z } from "zod";

import { shipmentIdempotencyKeySchema } from "./logistics";
import {
  trackingActorSchema,
  trackingIdentifierSchema as id,
  trackingShipmentSchema,
  trackingTimestampSchema as timestamp,
} from "./logistics-tracking";

export const assignmentPolicySchema = z.strictObject({
  approval: z.literal("approved"),
  version: id,
  eligibleShipmentStatuses: z.array(id).min(1),
  maxHistoryRecords: z.number().int().positive().max(10000),
  notifications: z.strictObject({
    approval: z.literal("approved"),
    version: id,
    intents: z.array(
      z.strictObject({
        action: z.enum(["assign", "reassign"]),
        audience: z.enum(["customer", "provider", "agent", "previous-agent"]),
        templateKey: id,
      }),
    ),
  }),
});
export type AssignmentPolicy = z.input<typeof assignmentPolicySchema>;
export function validateAssignmentPolicy(input: unknown) {
  const p = assignmentPolicySchema.parse(input);
  const keys = p.notifications.intents.map((i) => `${i.action}:${i.audience}:${i.templateKey}`);
  if (
    new Set(keys).size !== keys.length ||
    p.notifications.intents.some((i) => i.action === "assign" && i.audience === "previous-agent")
  )
    throw new Error("Invalid assignment notification policy");
  return p;
}
export const assignmentRequestSchema = z
  .strictObject({
    action: z.enum(["assign", "reassign"]),
    shipmentId: id,
    agentId: id,
    expectedShipmentVersion: z.number().int().positive().max(2_147_483_647),
    expectedAssignmentVersion: z.number().int().min(0).max(2_147_483_646),
    idempotencyKey: shipmentIdempotencyKeySchema,
    reason: z.string().trim().min(1).max(1000).nullable(),
  })
  .refine((r) => r.action !== "reassign" || r.reason !== null);
export type AssignmentRequest = z.output<typeof assignmentRequestSchema>;
export const assignmentRecordSchema = z.strictObject({
  id,
  shipmentId: id,
  agentId: id,
  version: z.number().int().positive().max(2_147_483_647),
  previousAssignmentId: id.nullable(),
  action: z.enum(["assign", "reassign"]),
  reason: z.string().trim().min(1).max(1000).nullable(),
  assignedAt: timestamp,
  actor: trackingActorSchema,
  policyVersion: id,
});
export type AssignmentRecord = z.output<typeof assignmentRecordSchema>;
export const assignmentStateSchema = z.strictObject({
  shipment: trackingShipmentSchema,
  assignmentVersion: z.number().int().min(0).max(2_147_483_647),
  current: assignmentRecordSchema.nullable(),
});
export type AssignmentState = z.output<typeof assignmentStateSchema>;
export const assignmentEligibilitySchema = z.strictObject({
  shipmentId: id,
  agentId: id,
  policyVersion: id,
  revision: id,
  agentEligible: z.boolean(),
  agentAvailable: z.boolean(),
  serviceAreaCompatible: z.boolean(),
  shipmentEligible: z.boolean(),
});
export type AssignmentEligibility = z.output<typeof assignmentEligibilitySchema>;
export function validateAssignmentEligibility(
  input: unknown,
  request: AssignmentRequest,
  state: AssignmentState,
  policy: AssignmentPolicy,
) {
  const p = validateAssignmentPolicy(policy);
  const facts = assignmentEligibilitySchema.parse(input);
  if (
    facts.shipmentId !== request.shipmentId ||
    facts.agentId !== request.agentId ||
    facts.policyVersion !== p.version ||
    !facts.agentEligible ||
    !facts.agentAvailable ||
    !facts.serviceAreaCompatible ||
    !facts.shipmentEligible ||
    !p.eligibleShipmentStatuses.includes(state.shipment.status)
  )
    throw new Error("Assignment eligibility denied");
  return facts;
}

export function validateAssignmentState(input: unknown): AssignmentState {
  const state = assignmentStateSchema.parse(input);
  if (
    (state.assignmentVersion === 0) !== (state.current === null) ||
    (state.current &&
      (state.current.shipmentId !== state.shipment.id ||
        state.current.version !== state.assignmentVersion))
  )
    throw new Error("Invalid assignment state");
  return state;
}

// Assignment history is a separate immutable stream. Latest record is active;
// reassignment appends, never edits the previous record. No release/cancel policy
// or shipment status transition is invented here.
export function orderAssignmentHistory(
  input: unknown,
  stateInput: AssignmentState,
  policyInput: AssignmentPolicy,
  nowInput: string,
) {
  const state = validateAssignmentState(stateInput);
  const policy = validateAssignmentPolicy(policyInput);
  const now = timestamp.parse(nowInput);
  if (state.shipment.createdAt > now) throw new Error("Invalid assignment time");
  const rows = z.array(assignmentRecordSchema).max(policy.maxHistoryRecords).parse(input);
  const ordered = [...rows].sort((a, b) => a.version - b.version);
  const ids = new Set<string>();
  let previous: AssignmentRecord | null = null;
  for (const record of ordered) {
    if (
      ids.has(record.id) ||
      record.shipmentId !== state.shipment.id ||
      record.version !== (previous?.version ?? 0) + 1 ||
      record.previousAssignmentId !== (previous?.id ?? null) ||
      record.assignedAt < (previous?.assignedAt ?? state.shipment.createdAt) ||
      record.assignedAt > now ||
      record.action !== (previous ? "reassign" : "assign") ||
      (previous && (record.reason === null || previous.agentId === record.agentId))
    )
      throw new Error("Invalid assignment history");
    ids.add(record.id);
    previous = record;
  }
  if (
    (previous?.version ?? 0) !== state.assignmentVersion ||
    JSON.stringify(previous) !== JSON.stringify(state.current)
  )
    throw new Error("Inconsistent assignment history");
  return ordered;
}

const fields = z.enum([
  "assigned",
  "assignedAt",
  "assignmentId",
  "agentId",
  "reason",
  "actor",
  "history",
]);
export const assignmentGrantSchema = z
  .strictObject({
    action: z.enum(["read", "assign", "reassign"]),
    audience: z.enum(["public", "customer", "agent", "operations"]),
    revision: id,
    agentId: id.nullable(),
    agentUserId: id.nullable(),
    fields: z.array(fields),
  })
  .refine((g) =>
    g.audience === "agent"
      ? g.agentId !== null && g.agentUserId !== null
      : g.agentId === null && g.agentUserId === null,
  );
export type AssignmentGrant = z.output<typeof assignmentGrantSchema>;

export function projectAssignment(
  state: AssignmentState,
  history: readonly AssignmentRecord[],
  grant: AssignmentGrant,
): Record<string, unknown> {
  const allowed = new Set(grant.fields);
  // Hard privacy ceilings; grants may narrow, never expand these boundaries.
  if (grant.audience === "public" && [...allowed].some((f) => f !== "assigned"))
    throw new Error("Invalid public assignment projection");
  if (
    grant.audience === "customer" &&
    [...allowed].some((f) => f !== "assigned" && f !== "assignedAt")
  )
    throw new Error("Invalid customer assignment projection");
  if (grant.audience === "agent" && (allowed.has("actor") || allowed.has("reason")))
    throw new Error("Invalid agent assignment projection");
  function row(record: AssignmentRecord | null) {
    const result: Record<string, unknown> = {};
    if (allowed.has("assigned")) result.assigned = record !== null;
    if (allowed.has("assignedAt")) result.assignedAt = record?.assignedAt ?? null;
    if (allowed.has("assignmentId")) result.assignmentId = record?.id ?? null;
    if (allowed.has("agentId")) result.agentId = record?.agentId ?? null;
    if (allowed.has("reason")) result.reason = record?.reason ?? null;
    if (allowed.has("actor")) result.actor = record ? { ...record.actor } : null;
    return result;
  }
  const result = row(state.current);
  if (allowed.has("history"))
    result.history = history
      .filter((r) => grant.audience !== "agent" || r.agentId === grant.agentId)
      .map(row);
  return result;
}
