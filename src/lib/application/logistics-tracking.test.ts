import { describe, expect, it } from "bun:test";

import {
  orderTrackingHistory,
  trackingReferenceSchema,
  type LogisticsTrackingEvent,
  type LogisticsTrackingPolicy,
  type TrackingShipment,
} from "../domain/logistics-tracking";
import {
  createLogisticsTrackingService,
  type LogisticsTrackingDependencies,
  type TrackingCommitCommand,
  type TrackingReceipt,
} from "./logistics-tracking";

const reference = "synthetic-tracking-reference-0001";
const time = "2026-01-01T00:00:00.000Z";
const later = "2026-01-01T00:01:00.000Z";
function policy(): LogisticsTrackingPolicy {
  return {
    version: "synthetic-v1",
    maxHistoryEvents: 100,
    integrity: {
      lifecycle: {
        approval: "approved",
        transitions: { syntheticA: ["syntheticB"], syntheticB: ["syntheticC"], syntheticC: [] },
      },
      initialStatus: "syntheticA",
      allowedVisibilities: ["internal", "customer", "provider", "public"],
      allowUnchangedStatusEvents: false,
    },
  };
}
function shipment(): TrackingShipment {
  return {
    id: "shipment-a",
    trackingReference: reference,
    customerId: "customer-a",
    providerId: "provider-a",
    status: "syntheticA",
    version: 1,
    createdAt: time,
  };
}
function initial(): LogisticsTrackingEvent {
  return {
    shipmentId: "shipment-a",
    sequence: 1,
    previousStatus: null,
    resultingStatus: "syntheticA",
    visibility: "public",
    actor: { kind: "USER", userId: "customer-a" },
    eventAt: time,
    recordedAt: time,
  };
}
function request() {
  return {
    trackingReference: reference,
    idempotencyKey: "synthetic-transition-key-0001",
    expectedVersion: 1,
    expectedStatus: "syntheticA",
    resultingStatus: "syntheticB",
    visibility: "customer",
    eventAt: later,
  };
}
function fixture() {
  const state = {
    shipment: shipment() as TrackingShipment | null,
    history: [initial()],
    receipts: new Map<string, TrackingReceipt>(),
    commits: 0,
    reads: 0,
    failAfterCommit: false,
  };
  const key = (scope: TrackingReceipt["scope"]) => JSON.stringify(scope);
  const deps: LogisticsTrackingDependencies = {
    policy: policy(),
    clock: { now: () => later },
    identity: { getActor: async () => ({ kind: "USER", authenticatedUserId: "customer-a" }) },
    authorization: {
      authorize: async ({ actor, shipment }) =>
        actor?.kind === "USER" && actor.userId === shipment.customerId
          ? { audience: "customer", revision: "revision-a" }
          : null,
    },
    repository: {
      resolve: async (ref) => (ref === reference ? structuredClone(state.shipment) : null),
      events: async () => {
        state.reads++;
        return structuredClone(state.history);
      },
      findReceipt: async (scope) => structuredClone(state.receipts.get(key(scope)) ?? null),
      commitTransition: async (command) => {
        const existing = state.receipts.get(key(command.receipt.scope));
        if (existing) return { kind: "existing", receipt: structuredClone(existing) };
        if (!state.shipment) return { kind: "missing" };
        if (
          state.shipment.version !== command.shipment.version ||
          state.shipment.status !== command.shipment.status
        )
          return { kind: "conflict" };
        if (command.authorization.grant.revision !== "revision-a") return { kind: "denied" };
        state.shipment.status = command.event.resultingStatus;
        state.shipment.version = command.event.sequence;
        state.history.push(structuredClone(command.event));
        state.receipts.set(key(command.receipt.scope), structuredClone(command.receipt));
        state.commits++;
        if (state.failAfterCommit) throw new Error("PRIVATE database details");
        return { kind: "created", receipt: structuredClone(command.receipt) };
      },
    },
  };
  return { state, deps, service: createLogisticsTrackingService(deps) };
}

describe("tracking domain integrity", () => {
  it("accepts booking-compatible references", () =>
    expect(trackingReferenceSchema.safeParse(reference).success).toBe(true));
  for (const [label, value] of [
    ["missing", undefined],
    ["short", "123"],
    ["whitespace", ` ${reference}`],
    ["path", `${reference}/x`],
    ["oversized", "x".repeat(129)],
    ["unicode", "৳".repeat(22)],
  ] as const)
    it(`rejects ${label} reference`, () =>
      expect(trackingReferenceSchema.safeParse(value).success).toBe(false));
  const second = (): LogisticsTrackingEvent => ({
    ...initial(),
    sequence: 2,
    previousStatus: "syntheticA",
    resultingStatus: "syntheticB",
    eventAt: later,
    recordedAt: later,
  });
  it("orders by sequence and collapses identical duplicate events without mutation", () => {
    const rows = [second(), initial(), second()];
    const before = JSON.stringify(rows);
    expect(
      orderTrackingHistory(
        rows,
        { ...shipment(), status: "syntheticB", version: 2 },
        policy(),
        later,
      ).map((e) => e.sequence),
    ).toEqual([1, 2]);
    expect(JSON.stringify(rows)).toBe(before);
  });
  it("rejects conflicting duplicate sequence rows", () =>
    expect(() =>
      orderTrackingHistory(
        [initial(), { ...initial(), visibility: "internal" }],
        shipment(),
        policy(),
        later,
      ),
    ).toThrow());
  it("rejects missing, foreign, invalid and out-of-order status chains", () => {
    for (const rows of [
      [],
      [second()],
      [{ ...initial(), shipmentId: "other" }],
      [initial(), { ...second(), sequence: 3 }],
      [initial(), { ...second(), previousStatus: "syntheticC" }],
    ])
      expect(() => orderTrackingHistory(rows, shipment(), policy(), later)).toThrow();
  });
  for (const [label, change] of [
    ["invalid date", { eventAt: "2026-02-30T00:00:00Z" }],
    ["missing timezone", { eventAt: "2026-01-01T00:00:00" }],
    ["unsupported precision", { eventAt: "2026-01-01T00:00:00.0001Z" }],
    ["future", { recordedAt: "2027-01-01T00:00:00Z" }],
    ["operation after recording", { eventAt: later }],
    ["before creation", { eventAt: "2025-01-01T00:00:00Z" }],
    ["actor conflict", { actor: { kind: "USER", userId: "customer-a", serviceId: "worker" } }],
  ] as const)
    it(`rejects ${label}`, () =>
      expect(() =>
        orderTrackingHistory([{ ...initial(), ...change }], shipment(), policy(), later),
      ).toThrow());
  it("preserves late operational times while ordering by record sequence", () => {
    const third = {
      ...second(),
      sequence: 3,
      previousStatus: "syntheticB",
      resultingStatus: "syntheticC",
      eventAt: time,
    };
    expect(
      orderTrackingHistory(
        [third, second(), initial()],
        { ...shipment(), version: 3, status: "syntheticC" },
        policy(),
        later,
      ).map((e) => e.sequence),
    ).toEqual([1, 2, 3]);
  });
  it("rejects snapshot mismatch and bounded-history overflow", () => {
    expect(() =>
      orderTrackingHistory([initial()], { ...shipment(), version: 2 }, policy(), later),
    ).toThrow();
    expect(() =>
      orderTrackingHistory(
        [initial(), initial()],
        shipment(),
        { ...policy(), maxHistoryEvents: 1 },
        later,
      ),
    ).toThrow();
  });
});

describe("tracking application service", () => {
  it("returns authorized history with an explicit safe field allowlist", async () => {
    const f = fixture();
    f.deps.repository.resolve = async () => ({
      ...shipment(),
      privateAddress: "PRIVATE",
      privatePhone: "PRIVATE",
    });
    const result = await f.service.lookup({ trackingReference: reference });
    expect(result).toEqual({
      ok: true,
      tracking: {
        trackingReference: reference,
        status: "syntheticA",
        events: [{ status: "syntheticA", eventAt: time, recordedAt: time }],
      },
    });
    expect(JSON.stringify(result)).not.toContain("customer-a");
    expect(JSON.stringify(result)).not.toContain("PRIVATE");
  });
  it("requires explicit public authorization and hides internal latest status", async () => {
    const f = fixture();
    await f.service.transition({ ...request(), visibility: "internal" });
    f.deps.identity.getActor = async () => null;
    expect(await f.service.lookup({ trackingReference: reference })).toEqual({
      ok: false,
      code: "TRACKING_UNAVAILABLE",
    });
    f.deps.authorization.authorize = async () => ({ audience: "public", revision: "revision-a" });
    const result = await f.service.lookup({ trackingReference: reference });
    expect(result.ok && result.tracking.status).toBe("syntheticA");
    expect(JSON.stringify(result)).not.toContain("syntheticB");
    expect(await f.service.transition(request())).toEqual({
      ok: false,
      code: "TRACKING_UNAVAILABLE",
    });
  });
  it("returns no current status if there are no visible events", async () => {
    const f = fixture();
    f.state.history[0].visibility = "internal";
    const result = await f.service.lookup({ trackingReference: reference });
    expect(result.ok && result.tracking.status).toBeNull();
    expect(result.ok && result.tracking.events).toEqual([]);
  });
  it("denies cross-customer records even with an incorrect customer grant", async () => {
    const f = fixture();
    f.deps.identity.getActor = async () => ({ kind: "USER", authenticatedUserId: "other" });
    f.deps.authorization.authorize = async () => ({ audience: "customer", revision: "revision-a" });
    expect(await f.service.lookup({ trackingReference: reference })).toEqual({
      ok: false,
      code: "TRACKING_UNAVAILABLE",
    });
    expect(f.state.reads).toBe(0);
  });
  it("requires matching authorized provider context", async () => {
    const f = fixture();
    f.deps.identity.getActor = async () => ({ kind: "USER", authenticatedUserId: "provider-user" });
    f.deps.authorization.authorize = async () => ({
      audience: "provider",
      providerId: "other",
      revision: "revision-a",
    });
    expect((await f.service.lookup({ trackingReference: reference })).ok).toBe(false);
    f.deps.authorization.authorize = async () => ({
      audience: "provider",
      providerId: "provider-a",
      revision: "revision-a",
    });
    expect((await f.service.lookup({ trackingReference: reference })).ok).toBe(true);
  });
  it("denies invalid identities and ignores no client ownership claims", async () => {
    const f = fixture();
    expect(await f.service.transition({ ...request(), userId: "customer-a" })).toEqual({
      ok: false,
      code: "INVALID_INPUT",
    });
    f.deps.identity.getActor = async () => ({ kind: "USER", authenticatedUserId: "" });
    expect((await f.service.lookup({ trackingReference: reference })).ok).toBe(false);
    expect(f.state.commits).toBe(0);
  });
  it("allows a trusted allowlisted system actor only through authorization", async () => {
    const f = fixture();
    f.deps.identity.getActor = async () => ({
      kind: "SYSTEM",
      executingServiceId: "worker",
      allowedServiceIds: ["worker"],
    });
    f.deps.authorization.authorize = async () => ({
      audience: "provider",
      providerId: "provider-a",
      revision: "revision-a",
    });
    expect((await f.service.transition(request())).ok).toBe(true);
    expect(f.state.history[1].actor).toEqual({ kind: "SYSTEM", serviceId: "worker" });
  });
  it("rejects unavailable policy before invoking adapters", async () => {
    const f = fixture();
    f.deps.policy = null;
    f.deps.identity.getActor = async () => {
      throw new Error("should not run");
    };
    expect(await f.service.lookup({ trackingReference: reference })).toEqual({
      ok: false,
      code: "POLICY_UNAVAILABLE",
    });
  });
  it("commits a transition and safely replays the same key", async () => {
    const f = fixture();
    expect(await f.service.transition(request())).toMatchObject({ ok: true, replayed: false });
    expect(await f.service.transition(request())).toMatchObject({ ok: true, replayed: true });
    expect(f.state.commits).toBe(1);
    expect(f.state.history).toHaveLength(2);
  });
  it("conflicts on changed payload with the same receipt scope", async () => {
    const f = fixture();
    await f.service.transition(request());
    expect(await f.service.transition({ ...request(), visibility: "internal" })).toEqual({
      ok: false,
      code: "IDEMPOTENCY_CONFLICT",
    });
    expect(f.state.commits).toBe(1);
  });
  it("rechecks authorization on replay", async () => {
    const f = fixture();
    await f.service.transition(request());
    f.deps.authorization.authorize = async () => null;
    expect(await f.service.transition(request())).toEqual({
      ok: false,
      code: "TRACKING_UNAVAILABLE",
    });
  });
  it("rejects invalid transitions and timestamps without writes", async () => {
    for (const change of [
      { resultingStatus: "syntheticC" },
      { resultingStatus: "unknown" },
      { eventAt: "2027-01-01T00:00:00Z" },
    ]) {
      const f = fixture();
      expect(await f.service.transition({ ...request(), ...change })).toEqual({
        ok: false,
        code: "INVALID_TRANSITION",
      });
      expect(f.state.commits).toBe(0);
    }
  });
  it("rejects stale version and status", async () => {
    const f = fixture();
    for (const change of [{ expectedVersion: 2 }, { expectedStatus: "syntheticB" }])
      expect(await f.service.transition({ ...request(), ...change })).toEqual({
        ok: false,
        code: "CONFLICT",
      });
    expect(f.state.commits).toBe(0);
  });
  it("handles concurrent identical commands with one in-memory commit", async () => {
    const f = fixture();
    const results = await Promise.all([
      f.service.transition(request()),
      f.service.transition(request()),
    ]);
    expect(results.every((r) => r.ok)).toBe(true);
    expect(f.state.commits).toBe(1);
    expect(results.filter((r) => r.ok && r.replayed)).toHaveLength(1);
  });
  it("detects concurrent distinct keys against the same version", async () => {
    const f = fixture();
    const results = await Promise.all([
      f.service.transition(request()),
      f.service.transition({ ...request(), idempotencyKey: "synthetic-transition-key-0002" }),
    ]);
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(results).toContainEqual({ ok: false, code: "CONFLICT" });
    expect(f.state.commits).toBe(1);
  });
  it("recovers an unknown commit outcome by retrying the same key", async () => {
    const f = fixture();
    f.state.failAfterCommit = true;
    expect(await f.service.transition(request())).toEqual({
      ok: false,
      code: "TRACKING_UNAVAILABLE",
    });
    expect(await f.service.transition(request())).toMatchObject({ ok: true, replayed: true });
    expect(f.state.commits).toBe(1);
  });
  it("does not disclose missing versus denied records and can retry after recovery", async () => {
    const f = fixture();
    f.state.shipment = null;
    expect(await f.service.lookup({ trackingReference: reference })).toEqual({
      ok: false,
      code: "TRACKING_UNAVAILABLE",
    });
    expect(await f.service.transition(request())).toEqual({
      ok: false,
      code: "TRACKING_UNAVAILABLE",
    });
    f.state.shipment = shipment();
    expect((await f.service.transition(request())).ok).toBe(true);
  });
  it("sanitizes repository failures and rejects inconsistent history", async () => {
    const f = fixture();
    f.deps.repository.events = async () => {
      throw new Error("PRIVATE credentials");
    };
    expect(await f.service.lookup({ trackingReference: reference })).toEqual({
      ok: false,
      code: "TRACKING_UNAVAILABLE",
    });
    f.deps.repository.events = async () => [];
    expect((await f.service.transition(request())).ok).toBe(false);
    expect(f.state.commits).toBe(0);
  });
  it("rejects tampered receipt scope and acknowledgement", async () => {
    for (const field of ["scope", "result"] as const) {
      const f = fixture();
      await f.service.transition(request());
      const receipt = [...f.state.receipts.values()][0];
      if (field === "scope") receipt.scope.shipmentId = "other";
      else receipt.result.status = "other";
      expect(await f.service.transition(request())).toEqual({
        ok: false,
        code: "TRACKING_UNAVAILABLE",
      });
    }
  });
  it("passes isolated commit values and preserves input", async () => {
    const f = fixture();
    const input = request();
    const before = JSON.stringify(input);
    const original = f.deps.repository.commitTransition.bind(f.deps.repository);
    let captured: TrackingCommitCommand | undefined;
    f.deps.repository.commitTransition = async (command) => {
      captured = command;
      return original(command);
    };
    expect((await f.service.transition(input)).ok).toBe(true);
    expect(JSON.stringify(input)).toBe(before);
    expect(captured?.authorization.policyVersion).toBe("synthetic-v1");
    expect(JSON.stringify(captured)).not.toContain("privateDetails");
  });

  it("does not expose a mismatched resolver record", async () => {
    const f = fixture();
    f.deps.repository.resolve = async () => ({
      ...shipment(),
      trackingReference: "different-tracking-reference-0001",
    });
    expect(await f.service.lookup({ trackingReference: reference })).toEqual({
      ok: false,
      code: "TRACKING_UNAVAILABLE",
    });
    expect(f.state.reads).toBe(0);
  });
  it("requires specific visibility authorization before committing", async () => {
    const f = fixture();
    f.deps.authorization.authorize = async (input) =>
      input.transition?.visibility === "public"
        ? null
        : { audience: "customer", revision: "revision-a" };
    expect(await f.service.transition({ ...request(), visibility: "public" })).toEqual({
      ok: false,
      code: "TRACKING_UNAVAILABLE",
    });
    expect(f.state.commits).toBe(0);
  });
  it("honors an adapter authorization-revision rejection without writes", async () => {
    const f = fixture();
    f.deps.authorization.authorize = async () => ({ audience: "customer", revision: "changed" });
    expect(await f.service.transition(request())).toEqual({
      ok: false,
      code: "TRACKING_UNAVAILABLE",
    });
    expect(f.state.history).toHaveLength(1);
    expect(f.state.receipts.size).toBe(0);
  });
  it("replays an earlier acknowledgement after later status advancement", async () => {
    const f = fixture();
    await f.service.transition(request());
    expect(
      (
        await f.service.transition({
          ...request(),
          idempotencyKey: "synthetic-transition-key-0002",
          expectedVersion: 2,
          expectedStatus: "syntheticB",
          resultingStatus: "syntheticC",
        })
      ).ok,
    ).toBe(true);
    expect(await f.service.transition(request())).toMatchObject({
      ok: true,
      replayed: true,
      tracking: { sequence: 2, status: "syntheticB" },
    });
    expect(f.state.shipment?.status).toBe("syntheticC");
  });
  it("recovers a failed write before commit without a phantom receipt", async () => {
    const f = fixture();
    const original = f.deps.repository.commitTransition.bind(f.deps.repository);
    f.deps.repository.commitTransition = async () => {
      throw new Error("PRIVATE failure");
    };
    expect(await f.service.transition(request())).toEqual({
      ok: false,
      code: "TRACKING_UNAVAILABLE",
    });
    expect(f.state.commits).toBe(0);
    f.deps.repository.commitTransition = original;
    expect(await f.service.transition(request())).toMatchObject({ ok: true, replayed: false });
  });
  it("denies a concurrently deleted shipment without recreating it", async () => {
    const f = fixture();
    f.deps.repository.commitTransition = async () => {
      f.state.shipment = null;
      return { kind: "missing" };
    };
    expect(await f.service.transition(request())).toEqual({
      ok: false,
      code: "TRACKING_UNAVAILABLE",
    });
    expect(f.state.commits).toBe(0);
    expect(f.state.shipment).toBeNull();
  });
});
