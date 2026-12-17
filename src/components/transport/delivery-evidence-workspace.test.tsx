import { expect, test } from "bun:test";

import { NextIntlClientProvider } from "next-intl";
import { renderToStaticMarkup } from "react-dom/server";

import bn from "../../../messages/bn.json";
import en from "../../../messages/en.json";
import { DeliveryEvidenceWorkspace } from "./delivery-evidence-workspace";

function render(locale: "en" | "bn", audience: "customer" | "driver") {
  return renderToStaticMarkup(
    <NextIntlClientProvider locale={locale} messages={locale === "en" ? en : bn}>
      <DeliveryEvidenceWorkspace
        bookingId="booking_fixture_1"
        tripId="trip_fixture_1"
        tripVersion={1}
        audience={audience}
        initialEvidence={[
          {
            id: "evidence_fixture_1",
            kind: "OTP",
            status: "PENDING",
            ownershipReference: "receiver-fixture",
            createdAt: "2026-12-10T12:00:00.000Z",
          },
        ]}
        initialTracking={[
          {
            id: "track_fixture_1",
            sequence: 1,
            status: "receiver-confirmation-pending",
            eventAt: "2026-12-10T12:00:00.000Z",
          },
        ]}
      />
    </NextIntlClientProvider>,
  );
}

test("delivery workspace renders receiver controls in English", () => {
  const html = render("en", "customer");
  expect(html).toContain("Receiver confirmation");
  expect(html).toContain("One-time code");
});

test("delivery workspace renders pickup controls in Bangla", () => {
  const html = render("bn", "driver");
  expect(html).toContain("পিকআপ প্রমাণ");
  expect(html).toContain("ট্রিপ অগ্রগতি");
});
