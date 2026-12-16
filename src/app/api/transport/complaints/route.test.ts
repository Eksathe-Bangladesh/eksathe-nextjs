import { beforeEach, expect, it, mock, vi } from "bun:test";

const mockAuth = {
  api: {
    getSession: vi.fn(),
  },
};

void vi.mock("@/lib/auth", () => ({ auth: mockAuth }));
void vi.mock("next/headers", () => ({ headers: vi.fn(async () => new Headers()) }));
void mock.module("server-only", () => ({}));
void vi.mock("@/lib/application/goods-complaints-server", () => ({
  createTransportComplaint: vi.fn(async () => ({
    ok: false,
    code: "COMPLAINT_POLICY_UNAVAILABLE",
  })),
}));

const { GET, POST } = await import("./route");

beforeEach(() => {
  vi.clearAllMocks();
});

it("requires authentication for complaint reads", async () => {
  mockAuth.api.getSession.mockResolvedValue(null);
  const response = await GET();
  expect(response.status).toBe(401);
  expect(response.headers.get("cache-control")).toBe("private, no-store");
});

it("fails closed for complaint mutations until policy is approved", async () => {
  mockAuth.api.getSession.mockResolvedValue({ user: { id: "customer_1" } });
  const response = await POST(
    new Request("https://eksathe.test/api/transport/complaints", {
      method: "POST",
      headers: {
        origin: "https://eksathe.test",
        "content-type": "application/json",
      },
      body: JSON.stringify({
        category: "damaged-goods",
        description: "Goods were damaged",
        bookingId: "booking_1",
        idempotencyKey: "synthetic-complaint-key-001",
      }),
    }),
  );
  expect(response.status).toBe(503);
  expect(response.headers.get("cache-control")).toBe("private, no-store");
});

it("rejects strict-schema violations", async () => {
  mockAuth.api.getSession.mockResolvedValue({ user: { id: "customer_1" } });
  const response = await POST(
    new Request("https://eksathe.test/api/transport/complaints", {
      method: "POST",
      headers: {
        origin: "https://eksathe.test",
        "content-type": "application/json",
      },
      body: JSON.stringify({
        category: "damaged-goods",
        description: "",
        bookingId: "booking_1",
        idempotencyKey: "synthetic-complaint-key-002",
        customerId: "forged",
      }),
    }),
  );
  expect(response.status).toBe(400);
});
