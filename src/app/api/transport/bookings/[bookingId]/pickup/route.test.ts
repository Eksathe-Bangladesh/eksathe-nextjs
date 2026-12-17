import { expect, it, mock, vi } from "bun:test";

void vi.mock("@/lib/auth", () => ({
  auth: { api: { getSession: vi.fn(async () => ({ user: { id: "driver_1" } })) } },
}));
void mock.module("server-only", () => ({}));
void vi.mock("@/lib/application/transport-evidence-server", () => ({
  submitTransportEvidence: vi.fn(async () => ({
    ok: false,
    code: "NOT_ALLOWED",
  })),
}));

const { POST } = await import("./route");

it("rejects malformed pickup evidence requests", async () => {
  const response = await POST(
    new Request("https://eksathe.test/api/transport/bookings/booking_1/pickup", {
      method: "POST",
      headers: { origin: "https://eksathe.test", "content-type": "application/json" },
      body: JSON.stringify({
        tripId: "",
        ownershipReference: "",
        idempotencyKey: "short",
        eventAt: "not-a-date",
      }),
    }),
    { params: Promise.resolve({ bookingId: "booking_1" }) },
  );
  expect(response.status).toBe(400);
  expect(response.headers.get("cache-control")).toBe("private, no-store");
});
