import { expect, mock, test } from "bun:test";

const update = mock(async () => {
  throw new Error("A stale booking must not write");
});
const tx = {
  transportBookingReceipt: { findUnique: mock(async () => null) },
  transportBookingRecord: {
    findUnique: mock(async () => ({ id: "booking_1", version: 1 })),
    updateMany: update,
  },
  transportTrip: {
    findUnique: mock(async () => ({ id: "trip_1", version: 2, status: "pickup-completed" })),
    update,
  },
};
void mock.module("@/lib/prisma", () => ({
  prisma: { $transaction: async (run: (client: typeof tx) => Promise<unknown>) => run(tx) },
}));
const { createTransportBookingPrismaRepository } = await import("./transport-booking-prisma");

test("booking persistence cannot overwrite a separately consumed pickup milestone", async () => {
  const repository = createTransportBookingPrismaRepository(async () => true);
  const actor = { kind: "USER", userId: "provider_user" };
  const previous = {
    id: "booking_1",
    customerId: "customer_1",
    providerId: "provider_1",
    listingId: "listing_1",
    requestId: null,
    version: 1,
    status: "confirmed",
    trip: { id: "trip_1", status: "arrived", version: 1 },
  };
  const command = {
    previous,
    next: { ...previous, version: 2 },
    audit: {
      sequence: 2,
      resultingStatus: "confirmed",
      tripResultingStatus: "arrived",
      tripPreviousStatus: "arrived",
      action: "trip.confirm",
      actor,
      authorizationRevision: "revision_1",
      previousStatus: "confirmed",
    },
    authorization: {
      actor,
      grant: {
        operation: "trip.confirm",
        revision: "revision_1",
        customerId: "customer_1",
        providerId: "provider_1",
        listingId: "listing_1",
        requestId: null,
      },
    },
    receipt: {
      scope: { actor, operation: "transport.booking.v1", key: "booking-idempotency-key-001" },
      result: { id: "booking_1", version: 2 },
    },
    pricingRevision: null,
  };
  // Only the persisted-version boundary is under test; a successful command
  // would additionally require the domain service's full validated payload.
  expect(
    await repository.commit(command as unknown as Parameters<typeof repository.commit>[0]),
  ).toEqual({ kind: "conflict" });
  expect(update).not.toHaveBeenCalled();
});
