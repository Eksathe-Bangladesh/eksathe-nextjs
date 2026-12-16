import { expect, it, vi } from "bun:test";

void vi.mock("@/lib/auth", () => ({
  auth: { api: { getSession: vi.fn(async () => ({ user: { id: "customer_1" } })) } },
}));
void vi.mock("@/lib/application/goods-complaints-server", () => ({
  operateTransportComplaint: vi.fn(async () => ({
    ok: false,
    code: "NOT_ALLOWED",
  })),
}));

const { POST } = await import("./route");

it("rejects malformed complaint operations", async () => {
  const response = await POST(
    new Request("https://eksathe.test/api/transport/complaints/complaint_1/operation", {
      method: "POST",
      headers: { origin: "https://eksathe.test", "content-type": "application/json" },
      body: JSON.stringify({
        operation: "record-findings",
        expectedVersion: 1,
        idempotencyKey: "synthetic-complaint-operation-001",
      }),
    }),
    { params: Promise.resolve({ complaintId: "complaint_1" }) },
  );
  expect(response.status).toBe(400);
});

it("uses the complaint operation route with private no-store responses", async () => {
  const response = await POST(
    new Request("https://eksathe.test/api/transport/complaints/complaint_1/operation", {
      method: "POST",
      headers: { origin: "https://eksathe.test", "content-type": "application/json" },
      body: JSON.stringify({
        operation: "review",
        expectedVersion: 1,
        idempotencyKey: "synthetic-complaint-operation-002",
      }),
    }),
    { params: Promise.resolve({ complaintId: "complaint_1" }) },
  );
  expect([403, 503]).toContain(response.status);
  expect(response.headers.get("cache-control")).toBe("private, no-store");
});
