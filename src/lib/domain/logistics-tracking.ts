import { z } from "zod";

import { validateShipmentEventAppend } from "./logistics-contracts";

export const trackingIdentifierSchema = z
  .string()
  .min(1)
  .max(128)
  .regex(/^[A-Za-z0-9][A-Za-z0-9_.:-]*$/);
// Matches the existing booking generator contract. Syntax cannot prove entropy.
export const trackingReferenceSchema = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{21,127}$/);
export const trackingTimestampSchema = z.iso
  .datetime({ offset: true })
  .refine((value) => /(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.test(value) && !/\.\d{4}/.test(value))
  .transform((value) => new Date(value).toISOString());
export const trackingVisibilitySchema = z.enum(["public", "customer", "provider", "internal"]);
export const trackingActorSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("USER"), userId: trackingIdentifierSchema }),
  z.strictObject({ kind: z.literal("SYSTEM"), serviceId: trackingIdentifierSchema }),
]);
export const trackingPolicySchema = z.strictObject({
  version: trackingIdentifierSchema,
  maxHistoryEvents: z.number().int().positive().max(10000),
  integrity: z.strictObject({
    lifecycle: z.strictObject({
      approval: z.literal("approved"),
      transitions: z.record(trackingIdentifierSchema, z.array(trackingIdentifierSchema)),
    }),
    initialStatus: trackingIdentifierSchema,
    allowedVisibilities: z.array(trackingVisibilitySchema).min(1),
    allowUnchangedStatusEvents: z.boolean(),
  }),
});
export type LogisticsTrackingPolicy = z.input<typeof trackingPolicySchema>;
export const trackingShipmentSchema = z.object({
  id: trackingIdentifierSchema,
  trackingReference: trackingReferenceSchema,
  customerId: trackingIdentifierSchema,
  providerId: trackingIdentifierSchema,
  status: trackingIdentifierSchema,
  version: z.number().int().positive().max(2_147_483_647),
  createdAt: trackingTimestampSchema,
});
export type TrackingShipment = z.output<typeof trackingShipmentSchema>;
export const trackingEventSchema = z.strictObject({
  shipmentId: trackingIdentifierSchema,
  sequence: z.number().int().positive().max(2_147_483_647),
  previousStatus: trackingIdentifierSchema.nullable(),
  resultingStatus: trackingIdentifierSchema,
  visibility: trackingVisibilitySchema,
  actor: trackingActorSchema,
  eventAt: trackingTimestampSchema,
  recordedAt: trackingTimestampSchema,
});
export type LogisticsTrackingEvent = z.output<typeof trackingEventSchema>;

export function validateTrackingPolicy(input: unknown) {
  const policy = trackingPolicySchema.parse(input);
  validateShipmentEventAppend(
    {
      shipmentId: "policy-check",
      sequence: 1,
      previousStatus: null,
      resultingStatus: policy.integrity.initialStatus,
      visibility: policy.integrity.allowedVisibilities[0],
    },
    null,
    policy.integrity,
  );
  return policy;
}

// Full, consistent repository history only. Identical repeated rows collapse;
// differing rows at the same sequence are corruption, not last-write-wins.
export function orderTrackingHistory(
  input: unknown,
  shipmentInput: TrackingShipment,
  policyInput: LogisticsTrackingPolicy,
  nowInput: string,
): LogisticsTrackingEvent[] {
  const policy = validateTrackingPolicy(policyInput);
  const shipment = trackingShipmentSchema.parse(shipmentInput);
  const now = trackingTimestampSchema.parse(nowInput);
  const events = z.array(trackingEventSchema).min(1).max(policy.maxHistoryEvents).parse(input);
  if (shipment.createdAt > now) throw new Error("Invalid tracking history");
  const unique = new Map<number, LogisticsTrackingEvent>();
  for (const event of events) {
    const previous = unique.get(event.sequence);
    if (previous && JSON.stringify(previous) !== JSON.stringify(event))
      throw new Error("Conflicting tracking event");
    unique.set(event.sequence, event);
  }
  const ordered = [...unique.values()].sort((a, b) => a.sequence - b.sequence);
  let snapshot: { shipmentId: string; version: number; status: string } | null = null;
  let lastRecordedAt = shipment.createdAt;
  for (const event of ordered) {
    if (
      event.shipmentId !== shipment.id ||
      event.eventAt < shipment.createdAt ||
      event.eventAt > event.recordedAt ||
      event.recordedAt < lastRecordedAt ||
      event.recordedAt > now
    )
      throw new Error("Invalid tracking timestamp or ownership");
    validateShipmentEventAppend(
      {
        shipmentId: event.shipmentId,
        sequence: event.sequence,
        previousStatus: event.previousStatus,
        resultingStatus: event.resultingStatus,
        visibility: event.visibility,
      },
      snapshot,
      policy.integrity,
    );
    snapshot = { shipmentId: shipment.id, version: event.sequence, status: event.resultingStatus };
    lastRecordedAt = event.recordedAt;
  }
  if (snapshot?.version !== shipment.version || snapshot.status !== shipment.status)
    throw new Error("Inconsistent tracking snapshot");
  return ordered;
}

// Unlike the original display helper, derive status from the last permitted
// event: an internal-only current status must not leak to public/customers.
export function projectTrackingHistory(
  reference: string,
  events: readonly LogisticsTrackingEvent[],
  audience: "public" | "customer" | "provider",
) {
  const visible = events.filter(
    (event) => event.visibility === "public" || event.visibility === audience,
  );
  return {
    trackingReference: reference,
    status: visible.at(-1)?.resultingStatus ?? null,
    events: visible.map((event) => ({
      status: event.resultingStatus,
      eventAt: event.eventAt,
      recordedAt: event.recordedAt,
    })),
  };
}
