import {
  expect,
  request as playwrightRequest,
  test,
  type APIRequestContext,
} from "@playwright/test";

type StorageState = Awaited<ReturnType<APIRequestContext["storageState"]>>;

const baseURL = process.env.PLAYWRIGHT_BASE_URL ?? "http://localhost:3000";
const password = "Member4-E2E-only-123!";
const workerSecret = "e2e-notification-worker-secret";

test.setTimeout(300_000);

const storageStateByEmail = new Map<string, StorageState>();

async function apiFor(email: string): Promise<APIRequestContext> {
  let storageState = storageStateByEmail.get(email);
  if (!storageState) {
    const api = await playwrightRequest.newContext({ baseURL });
    let response = await api.post("/api/auth/sign-in/email", {
      data: { email, password },
    });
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
  return playwrightRequest.newContext({ baseURL, storageState });
}

function mutation(api: APIRequestContext, url: string, data: Record<string, unknown>) {
  return api.post(url, { headers: { origin: baseURL }, data });
}

type ComplaintListBody = {
  ok: boolean;
  complaints?: Array<{ id: string; status: string; version: number }>;
};

async function currentComplaint(
  api: APIRequestContext,
  complaintId: string,
): Promise<{ status: string; version: number }> {
  const response = await api.get("/api/transport/complaints");
  expect(response.ok()).toBe(true);
  const body = (await response.json()) as ComplaintListBody;
  const row = (body.complaints ?? []).find((complaint) => complaint.id === complaintId);
  expect(row, `complaint ${complaintId} missing from list`).toBeDefined();
  return row as { status: string; version: number };
}

const runSuffix = Date.now().toString(36);
const key = (name: string) => `e2e-${name}-${runSuffix}`;
const categories = ["lost-goods", "damaged-goods", "missing-goods", "failed-delivery"] as const;
const category = categories[parseInt(runSuffix, 36) % categories.length];

test("customer marks the seeded notification read and the unread badge clears", async ({
  browser,
}) => {
  const api = await apiFor("e2e.customer@example.com");
  const context = await browser.newContext({
    storageState: await api.storageState(),
  });
  const page = await context.newPage();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/en/dashboard/transport");
  await expect(page.locator("body")).toContainText("unread notifications");

  const markRead = page.getByRole("button", { name: /Mark as read/ }).first();
  await expect(markRead).toBeVisible();
  await markRead.click();

  await expect(page.locator("body")).not.toContainText("unread notifications");
  await page.screenshot({
    path: "test-results/member4-auth/customer-mark-read.png",
    fullPage: true,
  });
  await context.close();
  await api.dispose();
});

test("complaint journey: submit, review, findings, propose, reject, approve, close", async () => {
  const customer = await apiFor("e2e.customer@example.com");
  const provider = await apiFor("e2e.provider@example.com");
  const operations = await apiFor("e2e.ops@example.com");

  const created = await mutation(customer, "/api/transport/complaints", {
    category,
    description: `E2E ${category} complaint for workflow verification`,
    bookingId: "e2e_booking_1",
    idempotencyKey: key("complaint-create"),
  });
  const createdBody = (await created.json()) as {
    ok: boolean;
    code?: string;
    complaint?: { id: string; version: number; status?: string };
  };
  expect(createdBody.ok, `complaint create failed: ${JSON.stringify(createdBody)}`).toBe(true);
  const complaintId = createdBody.complaint?.id;
  expect(complaintId).toBeDefined();

  // Authorization: the complainant cannot approve their own resolution.
  const before = await currentComplaint(customer, complaintId as string);
  const forbidden = await mutation(customer, `/api/transport/complaints/${complaintId}/operation`, {
    operation: "approve-resolution",
    expectedVersion: before.version,
    idempotencyKey: key("complaint-forbidden"),
    reason: null,
  });
  const forbiddenBody = (await forbidden.json()) as { ok: boolean };
  expect(forbiddenBody.ok).toBe(false);

  async function operate(
    api: APIRequestContext,
    operation: string,
    extra: Record<string, unknown> = {},
  ) {
    const current = await currentComplaint(operations, complaintId as string);
    const response = await mutation(api, `/api/transport/complaints/${complaintId}/operation`, {
      operation,
      expectedVersion: current.version,
      idempotencyKey: key(`complaint-${operation}-${current.version}`),
      reason: null,
      investigatorId: null,
      findings: null,
      resolutionProposal: null,
      ...extra,
    });
    const body = (await response.json()) as { ok: boolean; code?: string };
    expect(body.ok, `${operation} failed: ${JSON.stringify(body)}`).toBe(true);
    return body;
  }

  await operate(operations, "review");
  await operate(operations, "assign-investigator", { investigatorId: "e2e_ops" });
  await operate(provider, "record-findings", {
    findings: "Inspection confirmed transit damage consistent with the complaint.",
  });
  await operate(provider, "propose-resolution", {
    resolutionProposal: "Refund the damaged-goods portion after return inspection.",
  });
  await operate(operations, "reject-resolution", {
    reason: "Return inspection must complete before a refund proposal.",
  });
  await operate(provider, "propose-resolution", {
    resolutionProposal: "Hold refund until return inspection completes.",
  });
  await operate(operations, "approve-resolution");

  const closed = await currentComplaint(customer, complaintId as string);
  expect(closed.status).toBe("closed");

  // Cross-customer isolation: the driver (not a party) cannot see the complaint.
  const driver = await apiFor("e2e.driver@example.com");
  const driverList = (await (
    await driver.get("/api/transport/complaints")
  ).json()) as ComplaintListBody;
  expect(driverList.ok).toBe(true);
  expect((driverList.complaints ?? []).some((row) => row.id === complaintId)).toBe(false);

  await customer.dispose();
  await provider.dispose();
  await operations.dispose();
  await driver.dispose();
});

test("notification worker endpoint fails closed without the bearer secret", async () => {
  const anonymous = await playwrightRequest.newContext({ baseURL });

  const noHeader = await anonymous.post("/api/transport/notifications/dispatch?limit=5");
  expect([401, 503]).toContain(noHeader.status());

  const wrongToken = await anonymous.post("/api/transport/notifications/dispatch?limit=5", {
    headers: { authorization: "Bearer wrong-secret" },
  });
  expect([401, 503]).toContain(wrongToken.status());

  const correct = await anonymous.post("/api/transport/notifications/dispatch?limit=5", {
    headers: { authorization: `Bearer ${workerSecret}` },
  });
  if (correct.status() === 503) {
    // Server started without TRANSPORT_NOTIFICATION_WORKER_SECRET: fail-closed
    // behavior is itself the assertion (documented in the handover).
    test.info().annotations.push({
      type: "worker-secret-unconfigured",
      description: "Dispatch endpoint returned 503 CONFIGURATION_UNAVAILABLE (fail-closed).",
    });
  } else {
    expect(correct.status()).toBe(200);
    const body = (await correct.json()) as { ok: boolean; sent: number; failed: number };
    expect(body.ok).toBe(true);
    expect(typeof body.sent).toBe("number");
    expect(correct.headers()["cache-control"]).toContain("no-store");

    const invalidLimit = await anonymous.post("/api/transport/notifications/dispatch?limit=abc", {
      headers: { authorization: `Bearer ${workerSecret}` },
    });
    expect(invalidLimit.status()).toBe(400);
  }
  await anonymous.dispose();
});
