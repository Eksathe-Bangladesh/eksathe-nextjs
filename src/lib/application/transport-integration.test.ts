import { describe, expect, it } from "bun:test";

import {
  getTransportDeliveryStatus,
  resolveCrossPanelReference,
  validateBookingCrossPanelRequest,
} from "./transport-integration";

type Row = Record<string, unknown>;

function fakeTx() {
  const data: Record<string, Row[]> = {
    marketplaceRequest: [{ id: "request_1", buyerId: "customer_1", providerId: "provider_1" }],
    order: [
      { id: "order_1", buyerId: "customer_1", providerId: "provider_1", requestId: "request_1" },
    ],
    serviceRequest: [{ id: 7, userId: "customer_1" }],
    marketplaceListing: [
      { id: "listing_1", providerId: "provider_1", provider: { userId: "provider_user" } },
    ],
    transportBookingRecord: [
      {
        id: "booking_1",
        reference: "EKS-1",
        requestId: "request_1",
        status: "in-transit",
        trips: [{ status: "in-transit" }],
      },
    ],
  };
  const delegate = (name: string) => ({
    findUnique: async ({ where }: { where: Row }) =>
      structuredClone(
        data[name].find((r) => Object.entries(where).every(([k, v]) => r[k] === v)) ?? null,
      ),
    findFirst: async ({ where }: { where: Row }) =>
      structuredClone(
        data[name].find((r) => Object.entries(where).every(([k, v]) => r[k] === v)) ?? null,
      ),
  });
  const tx = {
    marketplaceRequest: delegate("marketplaceRequest"),
    order: delegate("order"),
    serviceRequest: delegate("serviceRequest"),
    marketplaceListing: delegate("marketplaceListing"),
    transportBookingRecord: delegate("transportBookingRecord"),
  };
  return tx as never;
}

describe("cross-panel reference resolution", () => {
  it("resolves owner-authorized marketplace, order, agriculture and listing references", async () => {
    const tx = fakeTx();
    expect(
      await resolveCrossPanelReference(tx, "customer_1", "marketplace_request", "request_1"),
    ).toMatchObject({
      ok: true,
      providerId: "provider_1",
      bookingId: "booking_1",
    });
    expect(await resolveCrossPanelReference(tx, "customer_1", "order", "order_1")).toMatchObject({
      ok: true,
      bookingId: "booking_1",
    });
    expect(
      await resolveCrossPanelReference(tx, "customer_1", "agriculture_service_request", "7"),
    ).toMatchObject({ ok: true, ownerUserId: "customer_1" });
    expect(
      await resolveCrossPanelReference(tx, "provider_user", "marketplace_listing", "listing_1"),
    ).toMatchObject({
      ok: true,
      providerId: "provider_1",
    });
  });

  it("fails closed for other users, missing references and invalid agriculture ids", async () => {
    const tx = fakeTx();
    expect(
      await resolveCrossPanelReference(tx, "customer_2", "marketplace_request", "request_1"),
    ).toEqual({
      ok: false,
      code: "NOT_ALLOWED",
    });
    expect(await resolveCrossPanelReference(tx, "customer_1", "order", "missing")).toEqual({
      ok: false,
      code: "NOT_FOUND",
    });
    expect(
      await resolveCrossPanelReference(tx, "customer_1", "agriculture_service_request", "abc"),
    ).toEqual({
      ok: false,
      code: "NOT_FOUND",
    });
    expect(await resolveCrossPanelReference(tx, "", "order", "order_1")).toEqual({
      ok: false,
      code: "NOT_ALLOWED",
    });
  });

  it("validates booking cross-panel requests and projects delivery status read-only", async () => {
    const tx = fakeTx();
    expect(await validateBookingCrossPanelRequest(tx, "customer_1", null)).toBe(true);
    expect(await validateBookingCrossPanelRequest(tx, "customer_1", "request_1")).toBe(true);
    expect(await validateBookingCrossPanelRequest(tx, "customer_1", "7")).toBe(true);
    expect(await validateBookingCrossPanelRequest(tx, "customer_2", "request_1")).toBe(false);
    expect(await validateBookingCrossPanelRequest(tx, "customer_1", "missing")).toBe(false);
    expect(await getTransportDeliveryStatus(tx, "customer_1", "order", "order_1")).toEqual({
      ok: true,
      bookingId: "booking_1",
      reference: "EKS-1",
      status: "in-transit",
      tripStatus: "in-transit",
    });
    expect(await getTransportDeliveryStatus(tx, "customer_2", "order", "order_1")).toEqual({
      ok: false,
      code: "NOT_ALLOWED",
    });
  });
});
