import { beforeEach, describe, expect, it, mock } from "bun:test";

const getSession = mock(
  async () => ({ user: { id: "customer-1" } }) as { user: { id: string } } | null,
);
void mock.module("@/lib/auth", () => ({ auth: { api: { getSession } } }));
const { handleTransportMutation, transportErrorStatus } = await import("./transport-http");

describe("transport error status mapping", () => {
  it("maps known codes and fails closed for unknown codes", () => {
    const cases = [
      ["INVALID_INPUT", 400],
      ["UNAUTHENTICATED", 401],
      ["NOT_ALLOWED", 403],
      ["QUOTE_UNAVAILABLE", 404],
      ["CONFLICT", 409],
      ["IDEMPOTENCY_CONFLICT", 409],
      ["PRICING_UNAVAILABLE", 503],
      ["SOMETHING_UNEXPECTED", 503],
    ] as const;
    for (const [code, expected] of cases) {
      expect(transportErrorStatus(code)).toBe(expected);
    }
    expect(transportErrorStatus(undefined)).toBe(503);
  });
});

describe("transport mutation HTTP boundary", () => {
  beforeEach(() => {
    getSession.mockReset();
    getSession.mockResolvedValue({ user: { id: "customer-1" } });
  });
  const request = (body = "{}", origin = "https://example.test") =>
    new Request("https://example.test/api/transport/fleet/vehicles", {
      method: "POST",
      headers: { origin, "content-type": "application/json" },
      body,
    });
  it("rejects cross-origin mutations before execution", async () => {
    const mutate = mock(async () => ({ ok: true }));
    expect(
      (await handleTransportMutation(request("{}", "https://attacker.test"), mutate)).status,
    ).toBe(403);
    expect(mutate).not.toHaveBeenCalled();
  });
  it("rejects missing authentication before execution", async () => {
    getSession.mockResolvedValue(null);
    const mutate = mock(async () => ({ ok: true }));
    expect((await handleTransportMutation(request(), mutate)).status).toBe(401);
    expect(mutate).not.toHaveBeenCalled();
  });
  it("rejects malformed JSON before execution", async () => {
    const mutate = mock(async () => ({ ok: true }));
    expect((await handleTransportMutation(request("{"), mutate)).status).toBe(400);
    expect(mutate).not.toHaveBeenCalled();
  });
  it("returns conflicts without caching", async () => {
    const response = await handleTransportMutation(request(), async () => ({
      ok: false,
      code: "IDEMPOTENCY_CONFLICT",
    }));
    expect(response.status).toBe(409);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
  });
  it("sanitizes dependency exceptions", async () => {
    const response = await handleTransportMutation(request(), async () => {
      throw new Error("private database detail");
    });
    expect(response.status).toBe(503);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(await response.text()).not.toContain("private database detail");
  });
  it("rejects missing origin header with private no-store", async () => {
    const mutate = mock(async () => ({ ok: true }));
    const req = new Request("https://example.test/api/transport/bookings", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    });
    const response = await handleTransportMutation(req, mutate);
    expect(response.status).toBe(403);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(await response.json()).toEqual({ ok: false, code: "NOT_ALLOWED" });
    expect(mutate).not.toHaveBeenCalled();
  });
  it("rejects non-JSON content-type before execution", async () => {
    const mutate = mock(async () => ({ ok: true }));
    const req = new Request("https://example.test/api/transport/bookings", {
      method: "POST",
      headers: { origin: "https://example.test", "content-type": "text/plain" },
      body: "{}",
    });
    const response = await handleTransportMutation(req, mutate);
    expect(response.status).toBe(415);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(mutate).not.toHaveBeenCalled();
  });
  it("accepts case-insensitive application/json charset header", async () => {
    const req = new Request("https://example.test/api/transport/bookings", {
      method: "POST",
      headers: {
        origin: "https://example.test",
        "content-type": "Application/JSON; charset=utf-8",
      },
      body: JSON.stringify({ hello: "world" }),
    });
    const response = await handleTransportMutation(req, async () => ({ ok: true }));
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
  });
  it("maps domain error codes to safe HTTP statuses without caching", async () => {
    const cases = [
      { code: "INVALID_INPUT", expectedStatus: 400 },
      { code: "NOT_ALLOWED", expectedStatus: 403 },
      { code: "CONFLICT", expectedStatus: 409 },
      { code: "TRANSPORT_UNAVAILABLE", expectedStatus: 503 },
    ] as const;
    for (const item of cases) {
      const response = await handleTransportMutation(request(), async () => ({
        ok: false,
        code: item.code,
      }));
      expect(response.status).toBe(item.expectedStatus);
      expect(response.headers.get("cache-control")).toBe("private, no-store");
      expect(await response.json()).toEqual({ ok: false, code: item.code });
    }
  });
});
