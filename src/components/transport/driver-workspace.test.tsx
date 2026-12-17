import { expect, test } from "bun:test";

import { NextIntlClientProvider } from "next-intl";
import { renderToStaticMarkup } from "react-dom/server";

import bn from "../../../messages/bn.json";
import en from "../../../messages/en.json";
import { DriverWorkspace } from "./driver-workspace";

function render(locale: "en" | "bn", mode: "provider" | "driver") {
  const messages = locale === "en" ? en : bn;
  return renderToStaticMarkup(
    <NextIntlClientProvider locale={locale} messages={messages}>
      <DriverWorkspace
        mode={mode}
        driverRecords={[{ id: "drv_fixture_1", version: 1 }]}
        initialAssociations={[
          {
            id: "association_fixture_1",
            userId: "driver_fixture",
            driverRecordId: "drv_fixture_1",
            status: "ACTIVE",
            version: 1,
          },
        ]}
        initialAreas={[{ id: "area_fixture_1", district: "Dhaka", active: true }]}
        initialAssignments={[
          {
            tripId: "trip_fixture_1",
            bookingReference: "EKS-BKG-FIXTURE",
            status: "in-transit",
            version: 2,
            journey: null,
          },
        ]}
      />
    </NextIntlClientProvider>,
  );
}

test("provider driver workspace renders fixture controls in English", () => {
  const html = render("en", "provider");
  expect(html).toContain("Trusted user ID");
  expect(html).toContain("Dhaka");
});

test("driver workspace renders assigned trips in Bangla", () => {
  const html = render("bn", "driver");
  expect(html).toContain("EKS-BKG-FIXTURE");
});
