import { z } from "zod";

import {
  trackingIdentifierSchema as id,
  trackingTimestampSchema as time,
} from "./logistics-tracking";
import { transportWindowsSchema } from "./transport-availability";

export const driverPolicySchema = z.strictObject({
  approval: z.literal("approved"),
  version: id,
  licensePattern: z.instanceof(RegExp),
  licenseCase: z.enum(["preserve", "upper"]),
  approvedIssuers: z.array(id).min(1),
  vehicleCategories: z.array(id).min(1),
});
export type DriverPolicy = z.input<typeof driverPolicySchema>;
export function validateDriverPolicy(input: unknown) {
  const p = driverPolicySchema.parse(input);
  if (
    !p.licensePattern.source.startsWith("^") ||
    !p.licensePattern.source.endsWith("$") ||
    p.licensePattern.flags.includes("m")
  )
    throw new Error("Invalid driver license policy");
  p.licensePattern = new RegExp(
    p.licensePattern.source,
    p.licensePattern.flags.replace(/[gy]/g, ""),
  );
  return p;
}
export const driverDataSchema = z.strictObject({
  license: z.strictObject({
    number: z.string().trim().min(1).max(100),
    issuer: id,
    validFrom: time,
    expiresAt: time,
  }),
  eligibleVehicleClasses: z.array(id).min(1),
  available: z.boolean(),
  operationallyRestricted: z.boolean(),
  availabilityWindows: transportWindowsSchema,
  blockedWindows: transportWindowsSchema,
  internalNotes: z.string().trim().max(1000).nullable(),
});
export type TransportDriverData = z.output<typeof driverDataSchema>;
export function validateTransportDriver(
  input: unknown,
  policyInput: DriverPolicy,
): TransportDriverData {
  const p = validateDriverPolicy(policyInput);
  const d = driverDataSchema.parse(input);
  d.license.number = p.licenseCase === "upper" ? d.license.number.toUpperCase() : d.license.number;
  if (
    !p.licensePattern.test(d.license.number) ||
    !p.approvedIssuers.includes(d.license.issuer) ||
    d.license.validFrom >= d.license.expiresAt ||
    d.eligibleVehicleClasses.some((c) => !p.vehicleCategories.includes(c)) ||
    new Set(d.eligibleVehicleClasses).size !== d.eligibleVehicleClasses.length
  )
    throw new Error("Invalid driver data");
  d.eligibleVehicleClasses.sort();
  return d;
}
export function isDriverLicenseCurrent(driver: TransportDriverData, nowInput: string): boolean {
  const now = time.parse(nowInput);
  const d = driverDataSchema.parse(driver);
  return d.license.validFrom <= now && now < d.license.expiresAt;
}
