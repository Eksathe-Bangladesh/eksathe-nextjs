import { expect, test } from "bun:test";

import { NextIntlClientProvider } from "next-intl";
import { renderToStaticMarkup } from "react-dom/server";

import { DeliveryEvidenceWorkspace } from "@/components/transport/delivery-evidence-workspace";
import {
  WarehouseWorkspace,
  type WarehouseWorkspaceData,
} from "@/components/transport/warehouse-workspace";

import bn from "../../../messages/bn.json";
import en from "../../../messages/en.json";

const data: WarehouseWorkspaceData = {
  handovers: [],
  bookings: [
    {
      bookingId: "booking_1",
      tripId: "trip_1",
      locationId: "location_1",
      scheduledAt: "2026-01-01T09:00:00.000Z",
    },
  ],
  assignments: [
    { warehouseId: "warehouse_1", storageLocationIds: ["shelf_1"], custodianIds: ["driver_1"] },
  ],
  conditions: ["intact"],
  packagingConditions: ["intact"],
  inspectionOutcomes: ["observed"],
  rules: [],
};
for (const locale of ["en", "bn"] as const) {
  const messages = locale === "en" ? en : bn;
  test(`warehouse workspace exposes localized create controls in ${locale}`, () => {
    const html = renderToStaticMarkup(
      <NextIntlClientProvider locale={locale} messages={messages}>
        <WarehouseWorkspace initialData={data} />
      </NextIntlClientProvider>,
    );
    expect(html).toContain(messages.transport.warehouse.title);
    expect(html).toContain(messages.transport.warehouse.expected);
    expect(html).toContain(messages.transport.warehouse.save);
    expect(html).toContain('name="trip"');
    expect(html).toContain('name="collected"');
  });
  test(`pickup confirmation controls require verified evidence in ${locale}`, () => {
    const render = (status: string) =>
      renderToStaticMarkup(
        <NextIntlClientProvider locale={locale} messages={messages}>
          <DeliveryEvidenceWorkspace
            bookingId="booking_1"
            tripId="trip_1"
            audience="driver"
            initialTracking={[]}
            initialEvidence={[
              {
                id: "proof_1",
                kind: "PICKUP",
                status,
                ownershipReference: "proof_1",
                createdAt: "2026-01-01T09:00:00.000Z",
              },
            ]}
          />
        </NextIntlClientProvider>,
      );
    expect(render("VERIFIED")).toContain(messages.transport.delivery.confirmPickup);
    expect(render("REVOKED")).not.toContain(messages.transport.delivery.confirmPickup);
  });
}
