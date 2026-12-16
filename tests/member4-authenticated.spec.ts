import {
  expect,
  request as playwrightRequest,
  test,
  type APIRequestContext,
  type BrowserContext,
  type Page,
} from "@playwright/test";

type StorageState = Awaited<ReturnType<APIRequestContext["storageState"]>>;

const baseURL = process.env.PLAYWRIGHT_BASE_URL ?? "http://localhost:3000";
const password = "Member4-E2E-only-123!";

test.setTimeout(180_000);

const storageStateByEmail = new Map<string, StorageState>();

async function signedInPage(
  browser: import("@playwright/test").Browser,
  email: string,
): Promise<{ context: BrowserContext; page: Page }> {
  let storageState = storageStateByEmail.get(email);
  if (!storageState) {
    const api = await playwrightRequest.newContext({ baseURL });
    let response = await api.post("/api/auth/sign-in/email", {
      data: { email, password },
    });
    // Better Auth rate-limits credential sign-in; back off briefly on 429.
    for (let attempt = 0; response.status() === 429 && attempt < 6; attempt++) {
      await new Promise((resolve) => setTimeout(resolve, 12000));
      response = await api.post("/api/auth/sign-in/email", {
        data: { email, password },
      });
    }
    expect(response.ok(), `sign-in failed for ${email}: ${response.status()}`).toBe(true);
    storageState = await api.storageState();
    storageStateByEmail.set(email, storageState);
    await api.dispose();
  }
  const context = await browser.newContext({ storageState });
  const page = await context.newPage();
  return { context, page };
}

async function assertNoHorizontalOverflow(page: Page) {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
  );
  expect(overflow).toBe(false);
}

test("customer sees booking, unread notification badge and fail-closed payment state", async ({
  browser,
}) => {
  const { context, page } = await signedInPage(browser, "e2e.customer@example.com");
  await page.setViewportSize({ width: 360, height: 800 });
  await page.goto("/en/dashboard/transport");
  await expect(page.locator("body")).toContainText("e2e-booking-ref-1");
  await expect(page.locator("body")).toContainText("1 unread notifications");
  await assertNoHorizontalOverflow(page);
  await page.screenshot({
    path: "test-results/member4-auth/customer-en-360.png",
    fullPage: true,
  });

  // Real authenticated mutation attempt: production gateway registry is empty,
  // so initiation must fail closed and persist no payment.
  const api = await playwrightRequest.newContext({
    baseURL,
    storageState: await context.storageState(),
  });
  const initiate = await api.post("/api/transport/payments", {
    headers: { origin: baseURL },
    data: {
      bookingId: "e2e_booking_1",
      methodCode: "test_method",
      idempotencyKey: "e2e-payment-key-0001",
    },
  });
  const initiateBody = (await initiate.json()) as { ok: boolean; code?: string };
  expect(initiateBody).toMatchObject({ ok: false, code: "GATEWAY_UNAVAILABLE" });
  const payments = await api.get("/api/transport/payments");
  const paymentsBody = (await payments.json()) as { payments?: Array<{ bookingId: string }> };
  expect((paymentsBody.payments ?? []).some((p) => p.bookingId === "e2e_booking_1")).toBe(false);
  await api.dispose();
  await context.close();
});

test("customer Bangla dashboard renders localized labels at desktop width", async ({ browser }) => {
  const { context, page } = await signedInPage(browser, "e2e.customer@example.com");
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/bn/dashboard/transport");
  await expect(page.locator("body")).toContainText("অপঠিত বিজ্ঞপ্তি");
  await expect(page.locator("body")).toContainText("e2e-booking-ref-1");
  await assertNoHorizontalOverflow(page);
  await page.screenshot({
    path: "test-results/member4-auth/customer-bn-1440.png",
    fullPage: true,
  });
  await context.close();
});

test("provider sees fleet and booking management at mobile width", async ({ browser }) => {
  const { context, page } = await signedInPage(browser, "e2e.provider@example.com");
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/en/dashboard/transport");
  await expect(page.locator("body")).toContainText("e2e_vehicle_1");
  await expect(page.locator("body")).toContainText("e2e-booking-ref-1");
  await assertNoHorizontalOverflow(page);
  await page.screenshot({
    path: "test-results/member4-auth/provider-en-390.png",
    fullPage: true,
  });
  await context.close();
});

test("driver sees driver workspace without the customer unread badge", async ({ browser }) => {
  const { context, page } = await signedInPage(browser, "e2e.driver@example.com");
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/en/dashboard/transport");
  await expect(page.locator("body")).toContainText(/driver/i);
  await expect(page.locator("body")).not.toContainText("1 unread notifications");
  await assertNoHorizontalOverflow(page);
  await page.screenshot({
    path: "test-results/member4-auth/driver-en-390.png",
    fullPage: true,
  });
  await context.close();
});

test("operations sees transport monitoring summary", async ({ browser }) => {
  const { context, page } = await signedInPage(browser, "e2e.ops@example.com");
  await page.setViewportSize({ width: 1024, height: 768 });
  await page.goto("/en/dashboard/transport");
  await expect(page.locator("body")).toContainText(/operations/i);
  await assertNoHorizontalOverflow(page);
  await page.screenshot({
    path: "test-results/member4-auth/operations-en-1024.png",
    fullPage: true,
  });
  await context.close();
});

test("finance sees the finance workspace at desktop width", async ({ browser }) => {
  const { context, page } = await signedInPage(browser, "e2e.finance@example.com");
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/en/dashboard/transport/finance");
  await expect(page.locator("body")).toContainText(/payment/i);
  await assertNoHorizontalOverflow(page);
  await page.screenshot({
    path: "test-results/member4-auth/finance-en-1440.png",
    fullPage: true,
  });
  await context.close();
});

test("unauthenticated API access is rejected", async () => {
  const api = await playwrightRequest.newContext({ baseURL });
  const bookings = await api.get("/api/transport/bookings");
  expect(bookings.status()).toBe(401);
  await api.dispose();
});
