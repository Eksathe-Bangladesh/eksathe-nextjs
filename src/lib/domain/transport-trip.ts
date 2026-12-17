import { z } from "zod";

import {
  trackingIdentifierSchema as id,
  trackingTimestampSchema as time,
} from "./logistics-tracking";

export const transportTripActionSchema = z.enum([
  "confirm",
  "prepare",
  "initiate-pickup",
  "confirm-pickup",
  "depart",
  "in-transit",
  "arrive",
  "confirm-delivery",
  "complete",
  "cancel",
  "exception",
]);
// Separate identity/status from Shipment; no automatic shipment transition.
export const transportTripSchema = z.strictObject({
  id,
  status: id,
  version: z.number().int().positive().max(2147483647),
  reservationId: id,
  vehicleId: id,
  driverId: id,
  createdAt: time,
});
export type TransportTrip = z.output<typeof transportTripSchema>;
