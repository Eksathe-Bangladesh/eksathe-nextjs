import { z } from "zod";

import {
  trackingIdentifierSchema as id,
  trackingTimestampSchema as time,
} from "./logistics-tracking";
import {
  evaluateTransportAvailability,
  transportWindowSchema,
  transportWindowsOverlap,
  type TransportSchedulingPolicy,
} from "./transport-availability";
import type { TransportJourney } from "./transport-booking";
import { validateTransportDriver, type DriverPolicy } from "./transport-driver";
import { validateTransportVehicle, type VehiclePolicy } from "./transport-vehicle";

export const transportReservationSchema = z.strictObject({
  id,
  bookingId: id,
  vehicleId: id,
  driverId: id,
  window: transportWindowSchema,
  expiresAt: time,
  releasedAt: time.nullable(),
});
export type TransportReservation = z.output<typeof transportReservationSchema>;
export function reservationActive(input: TransportReservation, now: string) {
  const r = transportReservationSchema.parse(input);
  return r.releasedAt === null && r.expiresAt > time.parse(now);
}
export function assertNoReservationConflict(
  requested: TransportReservation,
  existing: readonly TransportReservation[],
  now: string,
) {
  const r = transportReservationSchema.parse(requested);
  if (!reservationActive(r, now) || r.window.start < now) throw new Error("Invalid reservation");
  for (const raw of existing) {
    const other = transportReservationSchema.parse(raw);
    if (
      reservationActive(other, now) &&
      (other.vehicleId === r.vehicleId || other.driverId === r.driverId) &&
      transportWindowsOverlap(other.window, r.window)
    )
      throw new Error("Reservation conflict");
  }
}
export type ReservationFleetFacts = {
  vehicleId: string;
  driverId: string;
  vehicleProviderId: string;
  driverProviderId: string;
  vehicleVersion: number;
  driverVersion: number;
  revision: string;
  vehicle: unknown;
  driver: unknown;
};
export function validateReservationFleet(
  facts: ReservationFleetFacts,
  journey: TransportJourney,
  providerId: string,
  policies: { vehicle: VehiclePolicy; driver: DriverPolicy; scheduling: TransportSchedulingPolicy },
) {
  id.parse(facts.revision);
  id.parse(facts.vehicleId);
  id.parse(facts.driverId);
  z.number().int().positive().parse(facts.vehicleVersion);
  z.number().int().positive().parse(facts.driverVersion);
  const v = validateTransportVehicle(facts.vehicle, policies.vehicle);
  const d = validateTransportDriver(facts.driver, policies.driver);
  const check = evaluateTransportAvailability(
    {
      providerId: facts.vehicleProviderId,
      vehicleClass: v.vehicleClass,
      available: v.available,
      maintenanceRestricted: v.maintenanceRestricted,
      operationallyRestricted: v.operationallyRestricted,
      availabilityWindows: v.availabilityWindows,
      blockedWindows: v.blockedWindows,
      maintenanceWindows: v.maintenanceWindows,
    },
    {
      providerId: facts.driverProviderId,
      available: d.available,
      operationallyRestricted: d.operationallyRestricted,
      eligibleVehicleClasses: d.eligibleVehicleClasses,
      availabilityWindows: d.availabilityWindows,
      blockedWindows: d.blockedWindows,
      licenseWindow: { start: d.license.validFrom, end: d.license.expiresAt },
    },
    journey.window,
    policies.scheduling,
  );
  if (
    !check.eligible ||
    facts.vehicleProviderId !== providerId ||
    v.vehicleClass !== journey.vehicleClass ||
    (journey.passengers !== null &&
      (v.passengerCapacity === null || v.passengerCapacity < journey.passengers)) ||
    (journey.weightKg !== null &&
      (v.cargoCapacityKg === null || Number(v.cargoCapacityKg) < Number(journey.weightKg)))
  )
    throw new Error("Fleet not eligible");
  // Prompt 39 has no volume capacity. The authorization/eligibility gateway must
  // explicitly approve volume/special-load compatibility; never fabricate it.
  return { vehicle: v, driver: d };
}
