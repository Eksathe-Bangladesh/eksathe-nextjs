import { z } from "zod";

import {
  trackingActorSchema,
  trackingIdentifierSchema as id,
  trackingTimestampSchema as timestamp,
} from "./logistics-tracking";

export const complaintCategorySchema = z.enum([
  "lost-goods",
  "damaged-goods",
  "missing-goods",
  "quantity-shortage",
  "quantity-excess",
  "incorrect-goods",
  "failed-delivery",
  "pickup-discrepancy",
  "warehouse-discrepancy",
  "transport-incident",
  "custody-incident",
]);
export const complaintReferenceSchema = z.strictObject({
  kind: z.enum(["booking", "shipment", "trip", "pickup", "receiving", "custody"]),
  id,
});
export const goodsComplaintInputSchema = z.strictObject({
  category: complaintCategorySchema,
  description: z.string().trim().min(1).max(4000),
  references: z.array(complaintReferenceSchema).min(1).max(12),
  idempotencyKey: id,
});
export type GoodsComplaintInput = z.output<typeof goodsComplaintInputSchema>;

export const goodsComplaintSchema = z.strictObject({
  id,
  reference: id,
  category: complaintCategorySchema,
  description: z.string().trim().min(1).max(4000),
  references: z.array(complaintReferenceSchema).min(1).max(12),
  createdAt: timestamp,
  complainant: trackingActorSchema,
  version: z.number().int().positive().max(2_147_483_647),
  policyVersion: id,
});
export type GoodsComplaint = z.output<typeof goodsComplaintSchema>;

export const complaintHistoryEventSchema = z.strictObject({
  complaintId: id,
  sequence: z.number().int().positive().max(2_147_483_647),
  kind: id,
  occurredAt: timestamp,
  recordedAt: timestamp,
  actor: trackingActorSchema,
  payload: z.record(z.string(), z.unknown()),
});
export type ComplaintHistoryEvent = z.output<typeof complaintHistoryEventSchema>;

export const complaintOperationSchema = z.enum([
  "review",
  "assign-investigator",
  "record-findings",
  "review-evidence",
  "escalate",
  "propose-resolution",
  "approve-resolution",
  "reject-resolution",
  "close",
  "reopen",
]);
export const complaintAudienceSchema = z.enum([
  "customer",
  "provider",
  "driver",
  "delivery-agent",
  "warehouse",
  "operations",
]);
export const complaintProjectionFieldSchema = z.enum([
  "id",
  "reference",
  "category",
  "description",
  "createdAt",
  "status",
  "version",
  "linkedReferences",
  "history",
  "investigationFindings",
  "resolutionProposal",
  "evidenceReferences",
  "investigatorId",
  "reason",
  "decision",
]);
export const complaintProjectionPolicySchema = z.strictObject({
  audience: complaintAudienceSchema,
  version: id,
  fields: z.array(complaintProjectionFieldSchema).min(2),
  historyOperations: z.array(z.union([z.literal("registered"), complaintOperationSchema])),
  historyFields: z.array(complaintProjectionFieldSchema),
});
export type ComplaintProjectionPolicy = z.input<typeof complaintProjectionPolicySchema>;

export function validateComplaintProjectionPolicy(input: unknown) {
  const policy = complaintProjectionPolicySchema.parse(input);
  if (
    new Set(policy.fields).size !== policy.fields.length ||
    new Set(policy.historyOperations).size !== policy.historyOperations.length ||
    new Set(policy.historyFields).size !== policy.historyFields.length ||
    !policy.fields.includes("id") ||
    !policy.fields.includes("version")
  )
    throw new Error("Invalid complaint projection policy");
  return policy;
}
export const complaintEvidenceHandleSchema = z.strictObject({
  kind: z.enum(["proof", "inspection", "delivery", "receiving", "handover"]),
  id,
});
export const complaintOperationInputSchema = z
  .strictObject({
    complaintId: id,
    operation: complaintOperationSchema,
    expectedVersion: z.number().int().positive().max(2_147_483_646),
    idempotencyKey: id,
    reason: z.string().trim().min(1).max(2000).nullable(),
    investigatorId: id.nullable(),
    findings: z.string().trim().min(1).max(8000).nullable(),
    evidence: z.array(complaintEvidenceHandleSchema).max(20),
    resolutionProposal: z.string().trim().min(1).max(4000).nullable(),
  })
  .refine(
    (input) =>
      (input.operation === "assign-investigator") === (input.investigatorId !== null) &&
      (input.operation === "record-findings") === (input.findings !== null) &&
      (input.operation === "propose-resolution") === (input.resolutionProposal !== null) &&
      (input.operation === "review-evidence") === input.evidence.length > 0,
  );
export type ComplaintOperationInput = z.output<typeof complaintOperationInputSchema>;
export const complaintOperationRuleSchema = z.strictObject({
  operation: complaintOperationSchema,
  allowedStates: z.array(id).min(1),
  targetState: id.nullable(),
  notificationTemplates: z.array(id),
});

export const goodsComplaintPolicySchema = z.strictObject({
  approval: z.literal("approved"),
  version: id,
  allowedCategories: z.array(complaintCategorySchema).min(1),
  lifecycle: z.record(id, z.array(id)),
  initialLifecycleState: id,
  maxHistoryEvents: z.number().int().positive().max(10000),
  operations: z.array(complaintOperationRuleSchema).min(1),
});
export type GoodsComplaintPolicy = z.input<typeof goodsComplaintPolicySchema>;

export function validateGoodsComplaintPolicy(input: unknown) {
  const policy = goodsComplaintPolicySchema.parse(input);
  if (
    new Set(policy.allowedCategories).size !== policy.allowedCategories.length ||
    !Object.hasOwn(policy.lifecycle, policy.initialLifecycleState) ||
    new Set(policy.operations.map((rule) => rule.operation)).size !== policy.operations.length
  )
    throw new Error("Invalid goods complaint policy");
  for (const [state, nextStates] of Object.entries(policy.lifecycle)) {
    if (
      new Set(nextStates).size !== nextStates.length ||
      nextStates.some((next) => !Object.hasOwn(policy.lifecycle, next)) ||
      !Object.hasOwn(policy.lifecycle, state)
    )
      throw new Error("Invalid goods complaint lifecycle policy");
    void state;
  }
  for (const rule of policy.operations) {
    if (
      rule.allowedStates.some((state) => !Object.hasOwn(policy.lifecycle, state)) ||
      (rule.targetState !== null && !Object.hasOwn(policy.lifecycle, rule.targetState)) ||
      new Set(rule.notificationTemplates).size !== rule.notificationTemplates.length ||
      (rule.targetState !== null &&
        rule.allowedStates.some((state) => !policy.lifecycle[state]?.includes(rule.targetState!)))
    )
      throw new Error("Invalid goods complaint operation policy");
  }
  return policy;
}

// Validates a complete append-only event stream. Transitions and event kinds
// are supplied by trusted policy; this module does not decide their meaning.
export function orderComplaintHistory(
  input: unknown,
  complaintId: string,
  policyInput: GoodsComplaintPolicy,
  nowInput: string,
) {
  const policy = validateGoodsComplaintPolicy(policyInput);
  const now = timestamp.parse(nowInput);
  const events = z.array(complaintHistoryEventSchema).max(policy.maxHistoryEvents).parse(input);
  if (events.length === 0) throw new Error("Complaint history must include registration");
  let state: string | null = null;
  let previousRecordedAt: string | null = null;
  let investigatorId: string | null = null;
  const ids = new Set<string>();
  for (const [index, event] of events.entries()) {
    if (
      event.complaintId !== complaintId ||
      event.sequence !== index + 1 ||
      event.occurredAt > event.recordedAt ||
      event.recordedAt > now ||
      (previousRecordedAt !== null && event.recordedAt < previousRecordedAt) ||
      ids.has(`${event.sequence}:${event.kind}`)
    )
      throw new Error("Invalid complaint history");
    const nextState = event.payload.state;
    if (typeof nextState !== "string" || !Object.hasOwn(policy.lifecycle, nextState))
      throw new Error("Invalid complaint history state");
    if (state === null) {
      const initialPayload = z
        .strictObject({ state: id, category: complaintCategorySchema })
        .safeParse(event.payload);
      if (
        event.sequence !== 1 ||
        event.kind !== "registered" ||
        !initialPayload.success ||
        nextState !== policy.initialLifecycleState
      )
        throw new Error("Invalid complaint initial history event");
    } else {
      const operation = complaintOperationSchema.safeParse(event.payload.operation);
      if (!operation.success || event.kind !== operation.data)
        throw new Error("Invalid complaint operation history");
      const rule = policy.operations.find((item) => item.operation === operation.data);
      if (!rule || !rule.allowedStates.includes(state) || nextState !== (rule.targetState ?? state))
        throw new Error("Complaint operation policy mismatch");
      const common = {
        state: id,
        operation: complaintOperationSchema,
        reason: z.string().trim().min(1).max(2000).nullable(),
      };
      let payloadIsValid = false;
      switch (operation.data) {
        case "assign-investigator":
          payloadIsValid = z
            .strictObject({ ...common, investigatorId: id })
            .safeParse(event.payload).success;
          break;
        case "record-findings":
          payloadIsValid = z
            .strictObject({ ...common, findings: z.string().trim().min(1).max(8000) })
            .safeParse(event.payload).success;
          break;
        case "review-evidence":
          payloadIsValid = z
            .strictObject({
              ...common,
              evidence: z
                .array(
                  z.strictObject({
                    kind: complaintEvidenceHandleSchema.shape.kind,
                    id,
                    revision: id,
                  }),
                )
                .min(1)
                .max(20),
            })
            .safeParse(event.payload).success;
          break;
        case "propose-resolution":
          payloadIsValid = z
            .strictObject({ ...common, resolutionProposal: z.string().trim().min(1).max(4000) })
            .safeParse(event.payload).success;
          break;
        case "approve-resolution":
          payloadIsValid = z
            .strictObject({ ...common, decision: z.literal("approved") })
            .safeParse(event.payload).success;
          break;
        case "reject-resolution":
          payloadIsValid = z
            .strictObject({ ...common, decision: z.literal("rejected") })
            .safeParse(event.payload).success;
          break;
        case "review":
        case "escalate":
        case "close":
        case "reopen":
          payloadIsValid = z.strictObject(common).safeParse(event.payload).success;
          break;
      }
      if (!payloadIsValid) throw new Error("Invalid complaint history payload");
      if (
        ["escalate", "reject-resolution", "reopen"].includes(operation.data) &&
        !event.payload.reason
      )
        throw new Error("Complaint operation requires a reason");
      if (
        operation.data === "assign-investigator" &&
        investigatorId !== null &&
        investigatorId !== event.payload.investigatorId &&
        !event.payload.reason
      )
        throw new Error("Investigator reassignment requires a reason");
      if (operation.data === "assign-investigator")
        investigatorId = String(event.payload.investigatorId);
      if (state !== nextState && !policy.lifecycle[state]?.includes(nextState))
        throw new Error("Complaint lifecycle transition denied");
    }
    state = nextState;
    previousRecordedAt = event.recordedAt;
    ids.add(`${event.sequence}:${event.kind}`);
  }
  return events;
}
