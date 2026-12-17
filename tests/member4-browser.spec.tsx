import { expect, test } from "@playwright/test";
import { NextIntlClientProvider } from "next-intl";
import { renderToStaticMarkup } from "react-dom/server";

import bn from "../messages/bn.json";
import en from "../messages/en.json";
import { ComplaintForm } from "../src/components/transport/complaint-form";
import { ComplaintWorkspace } from "../src/components/transport/complaint-workspace";
import { DeliveryEvidenceWorkspace } from "../src/components/transport/delivery-evidence-workspace";
import { DriverWorkspace } from "../src/components/transport/driver-workspace";
import {
  TransportFinanceWorkspace,
  type TransportBookingFinanceData,
  type TransportFinanceWorkspaceData,
} from "../src/components/transport/transport-finance-workspace";

test("unauthenticated Member-4 API fail closed", async ({ request }) => {
  const response = await request.get("/api/transport/complaints");
  expect(response.status()).toBe(401);
  expect(response.headers()["cache-control"]).toContain("private");
});

test("cross-origin Member-4 complaint mutation is denied", async ({ request }) => {
  const response = await request.post("/api/transport/complaints", {
    headers: {
      origin: "https://untrusted.example",
      "content-type": "application/json",
    },
    data: {
      category: "damaged-goods",
      description: "Fixture description",
      bookingId: "booking_1",
      idempotencyKey: "synthetic-complaint-browser-001",
    },
  });
  expect(response.status()).toBe(403);
});

test("transport login surface renders at mobile width", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/en/login");
  await expect(page.locator("body")).toBeVisible();
  await page.screenshot({
    path: "test-results/member4-transport-login-390.png",
    fullPage: true,
  });
});

test("representative viewport login surfaces remain responsive", async ({ page }) => {
  for (const viewport of [
    { width: 360, height: 800 },
    { width: 390, height: 844 },
    { width: 768, height: 1024 },
    { width: 1024, height: 768 },
    { width: 1440, height: 900 },
    { width: 1920, height: 1080 },
  ]) {
    await page.setViewportSize(viewport);
    await page.goto("/en/login");
    await expect(page.locator("body")).toBeVisible();
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
    );
    expect(overflow).toBe(false);
  }
});

test("complaint interface renders with isolated fixture components", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/en/login");

  for (const locale of ["en", "bn"] as const) {
    const messages = locale === "en" ? en : bn;
    const markup = renderToStaticMarkup(
      <NextIntlClientProvider locale={locale} messages={messages}>
        <main className="mx-auto max-w-3xl space-y-6 p-4">
          <ComplaintForm bookings={[{ id: "fixture_booking_1", reference: "Fixture booking 1" }]} />
          <ComplaintWorkspace audience="customer" />
        </main>
      </NextIntlClientProvider>,
    );
    await page.setContent(markup);
    await expect(page.locator("form")).toBeVisible();
    await expect(page.locator("input#complaint-description")).toBeVisible();
    await expect(page.locator("select#complaint-category")).toBeVisible();
    await expect(page.locator("input#complaint-search")).toBeVisible();
    await page.screenshot({
      path: `test-results/member4-complaint-interface-${locale}-390.png`,
      fullPage: true,
    });
  }

  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
  );
  expect(overflow).toBe(false);
});

test("driver and service-area interfaces render with isolated fixtures", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/en/login");
  for (const locale of ["en", "bn"] as const) {
    const messages = locale === "en" ? en : bn;
    const markup = renderToStaticMarkup(
      <NextIntlClientProvider locale={locale} messages={messages}>
        <main className="mx-auto max-w-5xl space-y-6 p-4">
          <DriverWorkspace
            mode="provider"
            driverRecords={[{ id: "drv_fixture_1", version: 1 }]}
            initialAssociations={[
              {
                id: "association_fixture_1",
                userId: "driver_fixture_1",
                driverRecordId: "drv_fixture_1",
                status: "ACTIVE",
                version: 1,
              },
            ]}
            initialAreas={[{ id: "area_fixture_1", district: "Dhaka", active: true }]}
          />
          <DriverWorkspace
            mode="driver"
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
        </main>
      </NextIntlClientProvider>,
    );
    await page.setContent(markup);
    await expect(page.locator("input#association-user")).toBeVisible();
    await expect(page.locator("input#service-district")).toBeVisible();
    await page.screenshot({
      path: `test-results/member4-driver-service-area-interface-${locale}-390.png`,
      fullPage: true,
    });
  }
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
  );
  expect(overflow).toBe(false);
});

test("pickup, tracking and receiver confirmation interfaces render", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/en/login");

  for (const locale of ["en", "bn"] as const) {
    const messages = locale === "en" ? en : bn;
    const markup = renderToStaticMarkup(
      <NextIntlClientProvider locale={locale} messages={messages}>
        <main className="mx-auto max-w-5xl space-y-6 p-4">
          <DeliveryEvidenceWorkspace
            bookingId="booking_fixture_1"
            tripId="trip_fixture_1"
            tripVersion={1}
            audience="driver"
            initialTracking={[
              {
                id: "track_fixture_1",
                sequence: 1,
                status: "pickup-confirmed",
                eventAt: "2026-12-10T12:00:00.000Z",
              },
            ]}
          />
        </main>
      </NextIntlClientProvider>,
    );
    await page.setContent(markup);
    await expect(page.locator("body")).toContainText(
      locale === "en" ? "Delivery tracking timeline" : "ডেলিভারি ট্র্যাকিং সময়রেখা",
    );
    await page.screenshot({
      path:
        locale === "en"
          ? "test-results/member4-pickup-interface-en-390.png"
          : "test-results/member4-pickup-interface-bn-390.png",
      fullPage: true,
    });
  }

  await page.setViewportSize({ width: 1440, height: 900 });
  const trackingMarkup = renderToStaticMarkup(
    <NextIntlClientProvider locale="en" messages={en}>
      <main className="mx-auto max-w-5xl p-6">
        <DeliveryEvidenceWorkspace
          bookingId="booking_fixture_1"
          tripId="trip_fixture_1"
          tripVersion={1}
          audience="provider"
          initialTracking={[
            {
              id: "track_fixture_1",
              sequence: 1,
              status: "in-transit",
              eventAt: "2026-12-10T12:00:00.000Z",
            },
          ]}
        />
      </main>
    </NextIntlClientProvider>,
  );
  await page.setContent(trackingMarkup);
  await page.screenshot({
    path: "test-results/member4-delivery-tracking-interface-en-1440.png",
    fullPage: true,
  });

  const receiverMarkup = renderToStaticMarkup(
    <NextIntlClientProvider locale="en" messages={en}>
      <main className="mx-auto max-w-5xl p-6">
        <DeliveryEvidenceWorkspace
          bookingId="booking_fixture_1"
          tripId="trip_fixture_1"
          tripVersion={1}
          audience="customer"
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
      </main>
    </NextIntlClientProvider>,
  );
  await page.setContent(receiverMarkup);
  await page.screenshot({
    path: "test-results/member4-receiver-confirmation-interface-en-1440.png",
    fullPage: true,
  });

  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
  );
  expect(overflow).toBe(false);
});

const fixtureMoney = (amount: string) => ({ amount, currency: "BDT" as const });
const financeWorkspaceFixture: TransportFinanceWorkspaceData = {
  ok: true,
  audience: "customer",
  bookings: [
    {
      id: "booking_fixture_1",
      reference: "booking-ref-1",
      providerId: "provider_fixture_1",
      customerId: "customer_fixture_1",
    },
  ],
  payments: [],
  collections: [],
  settlements: [],
  earnings: null,
  discrepancies: [],
  reconciliationHistory: [],
  settlementAvailable: false,
  payoutVerificationAvailable: false,
};
const financeBookingFixture: TransportBookingFinanceData = {
  ok: true,
  bookingId: "booking_fixture_1",
  quoteId: "quote_fixture_1",
  currency: "BDT",
  permissions: { pay: true, verify: true, collect: false, refund: false },
  financialAudit: [],
  acceptedSnapshot: {
    snapshotVersion: "transport-quote-snapshot-v1",
    quoteId: "quote_fixture_1",
    policyVersion: "pricing_v1",
    policyRevision: "pricing_r1",
    calculationRevision: "calculation_1",
    currency: "BDT",
    lines: [{ code: "FARE", kind: "BASE_FARE", amount: fixtureMoney("110.00") }],
    total: fixtureMoney("110.00"),
    calculatedAt: "2026-12-01T00:00:00.000Z",
  },
  payment: null,
  paymentHistory: [],
  methods: [{ code: "test_method", available: false }],
  codAvailable: false,
  cod: null,
  reconciliation: null,
  discrepancies: [],
};

test("finance role fixtures render in English and Bangla without horizontal overflow", async ({
  page,
}) => {
  const audiences = [
    {
      audience: "customer" as const,
      permissions: { pay: true, verify: true, collect: false, refund: false },
      codAvailable: false,
    },
    {
      audience: "driver" as const,
      permissions: { pay: false, verify: false, collect: true, refund: false },
      codAvailable: true,
    },
    {
      audience: "provider" as const,
      permissions: { pay: false, verify: false, collect: false, refund: false },
      codAvailable: false,
    },
    {
      audience: "operations" as const,
      permissions: { pay: false, verify: false, collect: false, refund: false },
      codAvailable: false,
    },
    {
      audience: "finance" as const,
      permissions: { pay: false, verify: true, collect: false, refund: true },
      codAvailable: false,
    },
  ];
  for (const viewport of [
    { width: 360, height: 800 },
    { width: 390, height: 844 },
    { width: 768, height: 1024 },
    { width: 1024, height: 768 },
    { width: 1440, height: 900 },
    { width: 1920, height: 1080 },
  ]) {
    await page.setViewportSize(viewport);
    for (const locale of ["en", "bn"] as const) {
      const messages = locale === "en" ? en : bn;
      for (const role of audiences) {
        const markup = renderToStaticMarkup(
          <NextIntlClientProvider locale={locale} messages={messages} timeZone="Asia/Dhaka">
            <main className="mx-auto max-w-5xl p-4">
              <TransportFinanceWorkspace
                initialWorkspace={{ ...financeWorkspaceFixture, audience: role.audience }}
                initialBooking={{
                  ...financeBookingFixture,
                  permissions: role.permissions,
                  codAvailable: role.codAvailable,
                }}
              />
            </main>
          </NextIntlClientProvider>,
        );
        await page.setContent(markup);
        await expect(page.locator("body")).toContainText(messages.transport.payments.title);
        await expect(page.locator("body")).toContainText("BDT");
        const overflow = await page.evaluate(
          () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
        );
        expect(overflow).toBe(false);
      }
      await page.screenshot({
        path: `test-results/member4-finance-${locale}-${viewport.width}.png`,
        fullPage: true,
      });
    }
  }
});
