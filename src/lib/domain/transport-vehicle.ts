import { z } from "zod";

import { createShipmentMeasurementSchema } from "./logistics-measurements";
import { trackingIdentifierSchema as id } from "./logistics-tracking";
import { transportWindowsSchema } from "./transport-availability";

export const vehiclePolicySchema = z.strictObject({
  approval: z.literal("approved"),
  version: id,
  registrationPattern: z.instanceof(RegExp),
  registrationCase: z.enum(["preserve", "upper"]),
  registrationUniqueness: z.enum(["global", "provider"]),
  categories: z.array(id).min(1),
  maxPassengers: z.number().int().positive().max(2_147_483_647),
  maxCargoKg: z.string(),
  requireCapacity: z.boolean(),
});
export type VehiclePolicy = z.input<typeof vehiclePolicySchema>;
export function validateVehiclePolicy(input: unknown) {
  const p = vehiclePolicySchema.parse(input);
  if (
    !p.registrationPattern.source.startsWith("^") ||
    !p.registrationPattern.source.endsWith("$") ||
    p.registrationPattern.flags.includes("m")
  )
    throw new Error("Invalid vehicle registration policy");
  p.registrationPattern = new RegExp(
    p.registrationPattern.source,
    p.registrationPattern.flags.replace(/[gy]/g, ""),
  );
  createShipmentMeasurementSchema({ maximum: p.maxCargoKg });
  return p;
}
export const vehicleDataSchema = z.strictObject({
  registrationNumber: z.string().trim().min(1).max(100),
  vehicleClass: id,
  passengerCapacity: z.number().int().positive().max(2_147_483_647).nullable(),
  cargoCapacityKg: z.string().nullable(),
  available: z.boolean(),
  maintenanceRestricted: z.boolean(),
  operationallyRestricted: z.boolean(),
  availabilityWindows: transportWindowsSchema,
  blockedWindows: transportWindowsSchema,
  maintenanceWindows: transportWindowsSchema,
  internalNotes: z.string().trim().max(1000).nullable(),
});
export type TransportVehicleData = z.output<typeof vehicleDataSchema>;
export function validateTransportVehicle(
  input: unknown,
  policyInput: VehiclePolicy,
): TransportVehicleData {
  const p = validateVehiclePolicy(policyInput);
  const d = vehicleDataSchema.parse(input);
  d.registrationNumber =
    p.registrationCase === "upper" ? d.registrationNumber.toUpperCase() : d.registrationNumber;
  if (
    !p.registrationPattern.test(d.registrationNumber) ||
    !p.categories.includes(d.vehicleClass) ||
    (d.passengerCapacity !== null && d.passengerCapacity > p.maxPassengers) ||
    (p.requireCapacity && d.passengerCapacity === null && d.cargoCapacityKg === null)
  )
    throw new Error("Invalid vehicle data");
  if (d.cargoCapacityKg !== null)
    d.cargoCapacityKg = createShipmentMeasurementSchema({ maximum: p.maxCargoKg })
      .parse(d.cargoCapacityKg)
      .toString();
  return d;
}
