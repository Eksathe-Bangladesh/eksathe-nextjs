import { z } from "zod";

import {
  trackingIdentifierSchema as id,
  trackingTimestampSchema as time,
} from "./logistics-tracking";

// Half-open UTC intervals [start,end). Equal endpoints are adjacent, not overlap.
export const transportWindowSchema = z
  .strictObject({ start: time, end: time })
  .refine((w) => w.start < w.end);
export type TransportWindow = z.output<typeof transportWindowSchema>;
export const transportWindowsSchema = z
  .array(transportWindowSchema)
  .max(1000)
  .transform((w) => w.sort((a, b) => a.start.localeCompare(b.start) || a.end.localeCompare(b.end)));
export function transportWindowsOverlap(left: unknown, right: unknown): boolean {
  const a = transportWindowSchema.parse(left),
    b = transportWindowSchema.parse(right);
  return a.start < b.end && b.start < a.end;
}
export function isTransportWindowCovered(request: unknown, available: unknown): boolean {
  const w = transportWindowSchema.parse(request);
  const windows = transportWindowsSchema.parse(available);
  let cursor = w.start;
  for (const slot of windows) {
    if (slot.end <= cursor) continue;
    if (slot.start > cursor) return false;
    cursor = slot.end;
    if (cursor >= w.end) return true;
  }
  return false;
}
export const transportSchedulingPolicySchema = z.strictObject({
  approval: z.literal("approved"),
  version: id,
  requireSameProvider: z.boolean(),
});
export type TransportSchedulingPolicy = z.input<typeof transportSchedulingPolicySchema>;
const common = {
  providerId: id,
  available: z.boolean(),
  availabilityWindows: transportWindowsSchema,
  blockedWindows: transportWindowsSchema,
};
const vehicleFacts = z.strictObject({
  ...common,
  vehicleClass: id,
  maintenanceRestricted: z.boolean(),
  operationallyRestricted: z.boolean(),
  maintenanceWindows: transportWindowsSchema,
});
const driverFacts = z.strictObject({
  ...common,
  eligibleVehicleClasses: z.array(id).min(1),
  operationallyRestricted: z.boolean(),
  licenseWindow: transportWindowSchema,
});
export type TransportVehicleAvailability = z.input<typeof vehicleFacts>;
export type TransportDriverAvailability = z.input<typeof driverFacts>;

// Availability snapshot only: no booking reservation or cross-request locking.
export function evaluateTransportAvailability(
  vehicleInput: TransportVehicleAvailability,
  driverInput: TransportDriverAvailability,
  windowInput: unknown,
  policyInput: TransportSchedulingPolicy,
) {
  const policy = transportSchedulingPolicySchema.parse(policyInput);
  const vehicle = vehicleFacts.parse(vehicleInput),
    driver = driverFacts.parse(driverInput);
  const window = transportWindowSchema.parse(windowInput);
  const reasons: string[] = [];
  if (policy.requireSameProvider && vehicle.providerId !== driver.providerId)
    reasons.push("provider-incompatible");
  if (!driver.eligibleVehicleClasses.includes(vehicle.vehicleClass))
    reasons.push("category-incompatible");
  if (!vehicle.available || vehicle.operationallyRestricted) reasons.push("vehicle-unavailable");
  if (!driver.available || driver.operationallyRestricted) reasons.push("driver-unavailable");
  if (
    vehicle.maintenanceRestricted ||
    vehicle.maintenanceWindows.some((w) => transportWindowsOverlap(w, window))
  )
    reasons.push("vehicle-maintenance");
  if (
    !isTransportWindowCovered(window, vehicle.availabilityWindows) ||
    vehicle.blockedWindows.some((w) => transportWindowsOverlap(w, window))
  )
    reasons.push("vehicle-schedule-conflict");
  if (
    !isTransportWindowCovered(window, driver.availabilityWindows) ||
    driver.blockedWindows.some((w) => transportWindowsOverlap(w, window))
  )
    reasons.push("driver-schedule-conflict");
  if (driver.licenseWindow.start > window.start || driver.licenseWindow.end < window.end)
    reasons.push("license-invalid-for-window");
  return { eligible: reasons.length === 0, reasons };
}
