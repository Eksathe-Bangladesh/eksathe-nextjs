import { z } from "zod";

import { shipmentIdempotencyKeySchema } from "./logistics";
import {
  trackingActorSchema,
  trackingIdentifierSchema as id,
  trackingTimestampSchema as time,
  trackingVisibilitySchema,
  trackingPolicySchema,
  validateTrackingPolicy,
} from "./logistics-tracking";

export const deliveryActionSchema = z.enum([
  "attempt",
  "cancel-request",
  "return-request",
  "exception",
]);
export const proofKindSchema = z.enum(["OTP", "SIGNATURE", "PHOTO", "CONFIRMATION"]);
const proofHandleSchema = z.strictObject({ id, kind: proofKindSchema });
export const deliveryRequestSchema = z
  .strictObject({
    shipmentId: id,
    action: deliveryActionSchema,
    outcome: id,
    attemptId: id.nullable(),
    reason: z.string().trim().min(1).max(1000).nullable(),
    eventAt: time,
    idempotencyKey: shipmentIdempotencyKeySchema,
    expectedShipmentVersion: z.number().int().positive().max(2_147_483_646),
    expectedAssignmentVersion: z.number().int().min(0).max(2_147_483_647),
    expectedOperationsVersion: z.number().int().min(0).max(2_147_483_646),
    proofs: z.array(proofHandleSchema).max(4),
  })
  .refine(
    (r) =>
      (r.action === "attempt") === (r.attemptId !== null) &&
      (r.action === "attempt" || (r.reason !== null && r.proofs.length === 0)) &&
      new Set(r.proofs.map((p) => p.id)).size === r.proofs.length &&
      new Set(r.proofs.map((p) => p.kind)).size === r.proofs.length,
  );
export type DeliveryRequest = z.output<typeof deliveryRequestSchema>;
export const deliveryRuleSchema = z.strictObject({
  action: deliveryActionSchema,
  outcome: id,
  category: z.enum([
    "success",
    "recipient-unavailable",
    "incorrect-address",
    "refused",
    "other",
    "request",
  ]),
  allowedStatuses: z.array(id).min(1),
  targetStatus: id.nullable(),
  visibility: trackingVisibilitySchema,
  requiresAssignment: z.boolean(),
  allowedProofs: z.array(proofKindSchema),
  requiredProofs: z.array(proofKindSchema),
  notificationTemplates: z.array(id),
});
export const deliveryPolicySchema = z.strictObject({
  approval: z.literal("approved"),
  version: id,
  tracking: trackingPolicySchema,
  maxHistoryRecords: z.number().int().positive().max(10000),
  notificationsApproved: z.literal(true),
  rules: z.array(deliveryRuleSchema).min(1),
});
export type DeliveryPolicy = z.input<typeof deliveryPolicySchema>;
export function validateDeliveryPolicy(input: unknown) {
  const p = deliveryPolicySchema.parse(input);
  validateTrackingPolicy(p.tracking);
  const keys = p.rules.map((r) => `${r.action}:${r.outcome}`);
  if (new Set(keys).size !== keys.length) throw new Error("Ambiguous delivery policy");
  for (const r of p.rules) {
    const request = r.action === "cancel-request" || r.action === "return-request";
    if (
      r.requiredProofs.some((k) => !r.allowedProofs.includes(k)) ||
      new Set(r.allowedProofs).size !== r.allowedProofs.length ||
      new Set(r.requiredProofs).size !== r.requiredProofs.length ||
      new Set(r.notificationTemplates).size !== r.notificationTemplates.length ||
      (request && (r.category !== "request" || r.targetStatus !== null)) ||
      (r.action !== "attempt" && r.allowedProofs.length > 0) ||
      (r.action === "attempt" && (!r.requiresAssignment || r.category === "request")) ||
      (r.category === "success" && (r.action !== "attempt" || r.targetStatus === null)) ||
      !p.tracking.integrity.allowedVisibilities.includes(r.visibility) ||
      r.allowedStatuses.some(
        (s) => !Object.hasOwn(p.tracking.integrity.lifecycle.transitions, s),
      ) ||
      (r.targetStatus !== null &&
        !Object.hasOwn(p.tracking.integrity.lifecycle.transitions, r.targetStatus))
    )
      throw new Error("Invalid delivery policy");
  }
  return p;
}
export const verifiedProofSchema = z.strictObject({
  id,
  kind: proofKindSchema,
  shipmentId: id,
  attemptId: id,
  agentId: id,
  verified: z.literal(true),
  authorized: z.literal(true),
  used: z.literal(false),
  capturedAt: time,
  verifiedAt: time,
  expiresAt: time,
  integrityDigest: z.string().regex(/^[a-f0-9]{64}$/),
  revision: id,
});
export type VerifiedDeliveryProof = z.output<typeof verifiedProofSchema>;
export function validateDeliveryProof(
  input: unknown,
  handle: z.output<typeof proofHandleSchema>,
  shipmentId: string,
  attemptId: string,
  agentId: string,
  now: string,
) {
  const proof = verifiedProofSchema.parse(input);
  if (
    proof.id !== handle.id ||
    proof.kind !== handle.kind ||
    proof.shipmentId !== shipmentId ||
    proof.attemptId !== attemptId ||
    proof.agentId !== agentId ||
    proof.capturedAt > proof.verifiedAt ||
    proof.verifiedAt > now ||
    proof.expiresAt <= now
  )
    throw new Error("Invalid delivery proof");
  return proof;
}
export const deliveryRecordSchema = z.strictObject({
  id,
  shipmentId: id,
  version: z.number().int().positive().max(2_147_483_647),
  action: deliveryActionSchema,
  outcome: id,
  category: deliveryRuleSchema.shape.category,
  attemptId: id.nullable(),
  assignmentId: id.nullable(),
  agentId: id.nullable(),
  actor: trackingActorSchema,
  reason: z.string().trim().min(1).max(1000).nullable(),
  eventAt: time,
  recordedAt: time,
  policyVersion: id,
  authorizationRevision: id,
  visibility: trackingVisibilitySchema,
  decision: z
    .strictObject({
      state: z.literal("REQUESTED"),
      decidedAt: z.null(),
      decidedBy: z.null(),
      reason: z.null(),
    })
    .nullable(),
});
export type DeliveryRecord = z.output<typeof deliveryRecordSchema>;
export function orderDeliveryHistory(
  input: unknown,
  shipmentId: string,
  version: number,
  createdAt: string,
  now: string,
  max: number,
) {
  const rows = z
    .array(deliveryRecordSchema)
    .max(max)
    .parse(input)
    .sort((a, b) => a.version - b.version);
  const ids = new Set<string>();
  const attempts = new Set<string>();
  let last = createdAt;
  for (const [i, r] of rows.entries()) {
    const request = r.action === "cancel-request" || r.action === "return-request";
    if (
      r.version !== i + 1 ||
      r.shipmentId !== shipmentId ||
      ids.has(r.id) ||
      r.eventAt < createdAt ||
      r.eventAt > r.recordedAt ||
      r.recordedAt < last ||
      r.recordedAt > now ||
      (r.action === "attempt") !== (r.attemptId !== null) ||
      (r.action === "attempt" && (!r.agentId || !r.assignmentId || attempts.has(r.attemptId!))) ||
      request !== (r.decision !== null) ||
      (r.action !== "attempt" && r.reason === null) ||
      (r.category !== "success" && r.reason === null)
    )
      throw new Error("Invalid delivery history");
    ids.add(r.id);
    if (r.attemptId) attempts.add(r.attemptId);
    last = r.recordedAt;
  }
  if (rows.length !== version) throw new Error("Inconsistent delivery history");
  return rows;
}
