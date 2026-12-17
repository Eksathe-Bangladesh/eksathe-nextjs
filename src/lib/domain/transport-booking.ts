import { z } from "zod";

import { createShipmentMeasurementSchema } from "./logistics-measurements";
import {
  trackingIdentifierSchema as id,
  trackingTimestampSchema as time,
} from "./logistics-tracking";
import { transportWindowSchema } from "./transport-availability";

export const transportBookingActionSchema = z.enum([
  "create",
  "update",
  "submit",
  "review",
  "accept-quote",
  "confirm",
  "reject",
  "cancel",
  "expire",
  "reserve",
  "release",
  "expire-reservation",
  "create-trip",
]);
export const journeySchema = z.strictObject({
  pickup: z.string().trim().min(1).max(1000),
  destination: z.string().trim().min(1).max(1000),
  window: transportWindowSchema,
  cargoDescription: z.string().trim().min(1).max(1000).nullable(),
  weightKg: z.string().nullable(),
  volumeM3: z.string().nullable(),
  passengers: z.number().int().positive().max(2147483647).nullable(),
  vehicleClass: id,
});
export type TransportJourney = z.output<typeof journeySchema>;
export const journeyPolicySchema = z.strictObject({
  approval: z.literal("approved"),
  version: id,
  categories: z.array(id).min(1),
  maxWeightKg: z.string(),
  maxVolumeM3: z.string(),
  maxPassengers: z.number().int().positive().max(2147483647),
});
export type JourneyPolicy = z.input<typeof journeyPolicySchema>;
export function validateJourney(input: unknown, policyInput: JourneyPolicy): TransportJourney {
  const p = journeyPolicySchema.parse(policyInput);
  const weight = createShipmentMeasurementSchema({ maximum: p.maxWeightKg });
  const volume = createShipmentMeasurementSchema({ maximum: p.maxVolumeM3 });
  const d = journeySchema.parse(input);
  if (
    !p.categories.includes(d.vehicleClass) ||
    (d.passengers !== null && d.passengers > p.maxPassengers) ||
    (d.passengers === null && d.weightKg === null && d.volumeM3 === null) ||
    ((d.weightKg !== null || d.volumeM3 !== null) && d.cargoDescription === null)
  )
    throw new Error("Invalid transport journey");
  if (d.weightKg !== null) d.weightKg = weight.parse(d.weightKg).toString();
  if (d.volumeM3 !== null) d.volumeM3 = volume.parse(d.volumeM3).toString();
  return d;
}

// These are operation names, not stakeholder-approved persisted statuses.
export const transportLifecycleSchema = z.strictObject({
  approval: z.literal("approved"),
  version: id,
  initialStatus: id,
  statuses: z.array(id).min(1),
  rules: z
    .array(
      z.strictObject({
        action: id,
        from: id,
        to: id,
        requiresQuote: z.boolean(),
        requiresReservation: z.boolean(),
        releasesReservation: z.boolean(),
        requiresReason: z.boolean(),
        evidence: z.enum(["none", "tracking", "delivery"]),
        notificationTemplates: z.array(id),
      }),
    )
    .min(1),
});
export type TransportLifecycle = z.input<typeof transportLifecycleSchema>;
export function validateTransportLifecycle(input: unknown, actions: readonly string[]) {
  const p = transportLifecycleSchema.parse(input);
  if (
    !p.statuses.includes(p.initialStatus) ||
    new Set(p.statuses).size !== p.statuses.length ||
    new Set(p.rules.map((r) => `${r.action}:${r.from}`)).size !== p.rules.length ||
    p.rules.some(
      (r) =>
        !actions.includes(r.action) ||
        !p.statuses.includes(r.from) ||
        !p.statuses.includes(r.to) ||
        new Set(r.notificationTemplates).size !== r.notificationTemplates.length,
    )
  )
    throw new Error("Invalid transport lifecycle policy");
  return p;
}
export function transportTransition(policy: TransportLifecycle, action: string, status: string) {
  const rule = policy.rules.find((r) => r.action === action && r.from === status);
  if (!rule) throw new Error("Transport transition denied");
  return rule;
}
export const transportQuoteReferenceSchema = z.strictObject({ id, version: id });
export const transportEventSchema = z.strictObject({
  sequence: z.number().int().positive().max(2147483647),
  action: id,
  previousStatus: id.nullable(),
  resultingStatus: id,
  tripPreviousStatus: id.nullable(),
  tripResultingStatus: id.nullable(),
  recordedAt: time,
  policyVersion: id,
});
