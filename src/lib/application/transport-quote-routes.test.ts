import { beforeEach, describe, expect, it, vi } from "bun:test";

// Route handlers are exercised against the real pricing/quote services with
// only their I/O boundaries mocked. This keeps the HTTP contract tests honest
// and avoids installing permanent module mocks for application services, which
// Bun does not restore between test files.
const getSession = vi.fn();
const headers = vi.fn(async () => new Headers());

const mockPrisma = {
  user: { findUnique: vi.fn() },
  providerProfile: { findUnique: vi.fn() },
  staffGrant: { findFirst: vi.fn() },
  transportBookingRecord: { findUnique: vi.fn() },
  marketplaceListing: { findUnique: vi.fn() },
  platformSetting: { findUnique: vi.fn() },
  transportQuoteRecord: {
    findUnique: vi.fn(),
    findFirst: vi.fn(),
    findMany: vi.fn(),
  },
  transportQuoteAudit: { findMany: vi.fn() },
  transportQuoteReceipt: { findUnique: vi.fn() },
};

void vi.mock("@/lib/auth", () => ({ auth: { api: { getSession } } }));
void vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));
void vi.mock("next/headers", () => ({ headers }));
void vi.mock("server-only", () => ({}));

const { POST: postEstimate } = await import("@/app/api/transport/estimate/route");
const { GET: getQuotes, POST: postQuote } = await import("@/app/api/transport/quotes/route");
const { GET: getQuote, POST: postSubmit } =
  await import("@/app/api/transport/quotes/[quoteId]/route");
const { POST: postAccept } = await import("@/app/api/transport/quotes/[quoteId]/accept/route");
const { POST: postReview } = await import("@/app/api/transport/quotes/[quoteId]/review/route");
const { POST: postExpire } = await import("@/app/api/transport/quotes/[quoteId]/expire/route");
const { GET: getHistory } = await import("@/app/api/transport/quotes/[quoteId]/history/route");

const ORIGIN = "https://eksathe.test";
const quoteContext = { params: Promise.resolve({ quoteId: "quote-1" }) };

const requestQuoteBody = {
  bookingId: "booking-1",
  goodsCategory: "goods-1",
  idempotencyKey: "synthetic-idempotency-0001",
};
const estimateBody = { bookingId: "booking-1", goodsCategory: "goods-1" };
const acceptBody = { expectedVersion: 0, idempotencyKey: "synthetic-idempotency-0001" };
const reviewBody = {
  decision: "APPROVE",
  expectedVersion: 0,
  idempotencyKey: "synthetic-idempotency-0001",
  reason: null,
};

function post(path: string, body: unknown = "{}") {
  return new Request(`${ORIGIN}${path}`, {
    method: "POST",
    headers: { origin: ORIGIN, "content-type": "application/json" },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

function resetMocks() {
  getSession.mockReset();
  headers.mockReset();
  for (const table of Object.values(mockPrisma)) {
    for (const fn of Object.values(table)) fn.mockReset();
  }
  headers.mockResolvedValue(new Headers());
  getSession.mockResolvedValue({ user: { id: "user-1" } });
  mockPrisma.user.findUnique.mockResolvedValue(null);
  mockPrisma.providerProfile.findUnique.mockResolvedValue(null);
  mockPrisma.staffGrant.findFirst.mockResolvedValue(null);
  mockPrisma.transportQuoteRecord.findMany.mockResolvedValue([]);
}

beforeEach(resetMocks);

describe("estimate route", () => {
  it("rejects unauthenticated, cross-origin, and non-JSON mutations", async () => {
    getSession.mockResolvedValue(null);
    const unauthenticated = await postEstimate(post("/api/transport/estimate", estimateBody));
    expect(unauthenticated.status).toBe(401);
    expect(unauthenticated.headers.get("cache-control")).toBe("private, no-store");

    resetMocks();
    const crossOrigin = await postEstimate(
      new Request(`${ORIGIN}/api/transport/estimate`, {
        method: "POST",
        headers: { origin: "https://attacker.test", "content-type": "application/json" },
        body: JSON.stringify(estimateBody),
      }),
    );
    expect(crossOrigin.status).toBe(403);

    const notJson = await postEstimate(
      new Request(`${ORIGIN}/api/transport/estimate`, {
        method: "POST",
        headers: { origin: ORIGIN, "content-type": "text/plain" },
        body: "{}",
      }),
    );
    expect(notJson.status).toBe(415);
  });

  it("maps validation, malformed JSON, and unavailable pricing to sanitized statuses", async () => {
    expect((await postEstimate(post("/api/transport/estimate", {}))).status).toBe(400);
    expect((await postEstimate(post("/api/transport/estimate", "{"))).status).toBe(400);

    const unavailable = await postEstimate(post("/api/transport/estimate", estimateBody));
    expect(unavailable.status).toBe(503);
    expect(unavailable.headers.get("cache-control")).toBe("private, no-store");
  });
});

describe("quote collection route", () => {
  it("requires a session and an active user to list quotes", async () => {
    getSession.mockResolvedValue(null);
    expect((await getQuotes(new Request(`${ORIGIN}/api/transport/quotes`))).status).toBe(401);

    resetMocks();
    mockPrisma.user.findUnique.mockResolvedValue({
      id: "user-1",
      status: "disabled",
      role: "user",
    });
    expect((await getQuotes(new Request(`${ORIGIN}/api/transport/quotes`))).status).toBe(403);
  });

  it("returns the actor-scoped list without caching", async () => {
    mockPrisma.user.findUnique.mockResolvedValue({
      id: "user-1",
      status: "active",
      role: "user",
    });
    const response = await getQuotes(new Request(`${ORIGIN}/api/transport/quotes`));
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(await response.json()).toEqual({ ok: true, quotes: [] });
  });

  it("maps quote request validation and ownership failures", async () => {
    expect((await postQuote(post("/api/transport/quotes", {}))).status).toBe(400);
    expect((await postQuote(post("/api/transport/quotes", requestQuoteBody))).status).toBe(404);
  });

  it("rejects cross-origin requests and sanitizes storage exceptions", async () => {
    const crossOrigin = await postQuote(
      new Request(`${ORIGIN}/api/transport/quotes`, {
        method: "POST",
        headers: { origin: "https://attacker.test", "content-type": "application/json" },
        body: JSON.stringify(requestQuoteBody),
      }),
    );
    expect(crossOrigin.status).toBe(403);

    mockPrisma.user.findUnique.mockRejectedValue(new Error("private database detail"));
    const failed = await postQuote(post("/api/transport/quotes", requestQuoteBody));
    expect(failed.status).toBe(503);
    expect(await failed.text()).not.toContain("private database detail");
  });
});

describe("single quote routes", () => {
  it("requires a session and hides unreadable quotes", async () => {
    getSession.mockResolvedValue(null);
    expect((await getQuote(post("/api/transport/quotes/quote-1"), quoteContext)).status).toBe(401);

    resetMocks();
    expect((await getQuote(post("/api/transport/quotes/quote-1"), quoteContext)).status).toBe(404);
  });

  it("maps malformed identifiers to a client error", async () => {
    expect(
      (
        await getQuote(post("/api/transport/quotes/quote-1"), {
          params: Promise.resolve({ quoteId: "" }),
        })
      ).status,
    ).toBe(400);
  });

  it("maps provider submissions for an unresolvable provider to 404", async () => {
    expect((await postSubmit(post("/api/transport/quotes/quote-1"), quoteContext)).status).toBe(
      404,
    );
  });

  it("maps accept, review, and expire failures", async () => {
    expect(
      (await postAccept(post("/api/transport/quotes/quote-1/accept", acceptBody), quoteContext))
        .status,
    ).toBe(404);
    expect(
      (
        await postAccept(post("/api/transport/quotes/accept", acceptBody), {
          params: Promise.resolve({ quoteId: "" }),
        })
      ).status,
    ).toBe(400);
    expect(
      (await postReview(post("/api/transport/quotes/quote-1/review", reviewBody), quoteContext))
        .status,
    ).toBe(404);
    expect(
      (await postReview(post("/api/transport/quotes/quote-1/review", {}), quoteContext)).status,
    ).toBe(400);
    expect(
      (await postExpire(post("/api/transport/quotes/quote-1/expire", acceptBody), quoteContext))
        .status,
    ).toBe(404);
    expect(
      (await postExpire(post("/api/transport/quotes/quote-1/expire", {}), quoteContext)).status,
    ).toBe(400);
  });

  it("maps missing quote history to a non-leaking 404", async () => {
    expect(
      (await getHistory(post("/api/transport/quotes/quote-1/history"), quoteContext)).status,
    ).toBe(404);
  });
});
