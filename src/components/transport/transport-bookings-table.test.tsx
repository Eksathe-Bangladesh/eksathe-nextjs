import { expect, test } from "bun:test";

import { NextIntlClientProvider } from "next-intl";
import { renderToStaticMarkup } from "react-dom/server";

import bn from "../../../messages/bn.json";
import en from "../../../messages/en.json";
import { TransportBookingsTable } from "./transport-bookings-table";

function render(locale: "en" | "bn") {
  return renderToStaticMarkup(
    <NextIntlClientProvider locale={locale} messages={locale === "en" ? en : bn}>
      <TransportBookingsTable
        bookings={[
          {
            id: "booking_1",
            reference: "EKS-TRN-0001-0000000001",
            status: "confirmed",
            trip: { status: "pending" },
            providerId: "provider-1",
          },
        ]}
      />
    </NextIntlClientProvider>,
  );
}

test("transport booking table renders authoritative reference and status", () => {
  const html = render("en");
  expect(html).toContain("EKS-TRN-0001-0000000001");
  expect(html).toContain("confirmed");
  expect(html).toContain("pending");
  expect(html).toContain("Search");
});

test("transport booking table supports the matching Bangla contract", () => {
  const html = render("bn");
  expect(html).toContain("EKS-TRN-0001-0000000001");
  expect(html).toContain(bn.transport.list.search);
  expect(html).toContain(bn.transport.list.status);
});
