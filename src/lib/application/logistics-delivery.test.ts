import { describe, expect, it } from "bun:test";

import {
  deliveryRequestSchema,
  orderDeliveryHistory,
  validateDeliveryPolicy,
  type DeliveryPolicy,
  type DeliveryRecord,
  type VerifiedDeliveryProof,
} from "../domain/logistics-delivery";
import { type LogisticsTrackingEvent } from "../domain/logistics-tracking";
import {
  createLogisticsDeliveryService,
  type DeliveryCommit,
  type DeliveryDependencies,
  type DeliveryReceipt,
  type DeliveryState,
} from "./logistics-delivery";

const created = "2026-01-01T00:00:00.000Z",
  now = "2026-01-01T00:01:00.000Z";
function policy(): DeliveryPolicy {
  const common = {
    allowedStatuses: ["synthetic-ready"],
    targetStatus: null,
    visibility: "customer" as const,
    requiresAssignment: true,
    allowedProofs: [],
    requiredProofs: [],
    notificationTemplates: ["synthetic-notification"],
  };
  return {
    approval: "approved",
    version: "synthetic-v1",
    maxHistoryRecords: 100,
    notificationsApproved: true,
    tracking: {
      version: "synthetic-tracking-v1",
      maxHistoryEvents: 100,
      integrity: {
        lifecycle: {
          approval: "approved",
          transitions: { "synthetic-ready": ["synthetic-done"], "synthetic-done": [] },
        },
        initialStatus: "synthetic-ready",
        allowedVisibilities: ["internal", "customer", "provider", "public"],
        allowUnchangedStatusEvents: false,
      },
    },
    rules: [
      {
        ...common,
        action: "attempt",
        outcome: "success",
        category: "success",
        targetStatus: "synthetic-done",
        allowedProofs: ["OTP", "SIGNATURE", "PHOTO", "CONFIRMATION"],
        requiredProofs: ["OTP"],
      },
      ...(["recipient-unavailable", "incorrect-address", "refused", "other"] as const).map(
        (category) => ({ ...common, action: "attempt" as const, outcome: category, category }),
      ),
      {
        ...common,
        action: "cancel-request",
        outcome: "cancel",
        category: "request",
        requiresAssignment: false,
      },
      {
        ...common,
        action: "return-request",
        outcome: "return",
        category: "request",
        requiresAssignment: false,
      },
      {
        ...common,
        action: "exception",
        outcome: "exception",
        category: "other",
        visibility: "internal",
      },
    ],
  };
}
function request() {
  return {
    shipmentId: "shipment-a",
    action: "attempt",
    outcome: "success",
    attemptId: "attempt-a",
    reason: null,
    eventAt: now,
    idempotencyKey: "synthetic-delivery-key-0001",
    expectedShipmentVersion: 1,
    expectedAssignmentVersion: 1,
    expectedOperationsVersion: 0,
    proofs: [{ id: "proof-a", kind: "OTP" }],
  };
}
function fixture() {
  const state: DeliveryState = {
    operationsVersion: 0,
    assignment: {
      shipment: {
        id: "shipment-a",
        trackingReference: "synthetic-tracking-reference-0001",
        customerId: "customer-a",
        providerId: "provider-a",
        version: 1,
        status: "synthetic-ready",
        createdAt: created,
      },
      assignmentVersion: 1,
      current: {
        id: "assignment-a",
        shipmentId: "shipment-a",
        agentId: "agent-a",
        version: 1,
        previousAssignmentId: null,
        action: "assign",
        reason: null,
        assignedAt: created,
        actor: { kind: "USER", userId: "ops-a" },
        policyVersion: "synthetic-assignment-v1",
      },
    },
  };
  const memory = {
    state: state as DeliveryState | null,
    rows: [] as DeliveryRecord[],
    receipts: new Map<string, DeliveryReceipt>(),
    commands: [] as DeliveryCommit[],
    used: new Set<string>(),
    ids: 0,
    lostResponse: false,
    tracking: [
      {
        shipmentId: "shipment-a",
        sequence: 1,
        previousStatus: null,
        resultingStatus: "synthetic-ready",
        visibility: "public",
        actor: { kind: "USER", userId: "customer-a" },
        eventAt: created,
        recordedAt: created,
      },
    ] as LogisticsTrackingEvent[],
  };
  const deps: DeliveryDependencies = {
    policy: policy(),
    clock: { now: () => now },
    identifiers: { generateRecordId: async () => `record-${++memory.ids}` },
    identity: { getActor: async () => ({ kind: "USER", authenticatedUserId: "agent-user" }) },
    authorization: {
      authorize: async (input) => ({
        action: input.request?.action ?? "read",
        audience: "agent",
        agentId: "agent-a",
        agentUserId: "agent-user",
        revision: "auth-v1",
        includeHistory: true,
        includeNotes: false,
      }),
    },
    proofVerifier: {
      verify: async (input) => ({
        ...input.handle,
        shipmentId: input.shipmentId,
        attemptId: input.attemptId,
        agentId: input.agentId,
        verified: true,
        authorized: true,
        used: false,
        capturedAt: created,
        verifiedAt: now,
        expiresAt: "2026-01-02T00:00:00.000Z",
        integrityDigest: "a".repeat(64),
        revision: "proof-v1",
      }),
    },
    repository: {
      resolve: async (id) => (id === "shipment-a" ? structuredClone(memory.state) : null),
      history: async () => structuredClone(memory.rows),
      tracking: async () => structuredClone(memory.tracking),
      findReceipt: async (scope) =>
        structuredClone(memory.receipts.get(JSON.stringify(scope)) ?? null),
      commit: async (c) => {
        const existing = memory.receipts.get(JSON.stringify(c.receipt.scope));
        if (existing) return { kind: "existing", receipt: structuredClone(existing) };
        if (!memory.state) return { kind: "missing" };
        if (
          memory.state.operationsVersion !== c.expected.operationsVersion ||
          memory.state.assignment.assignmentVersion !== c.expected.assignment.assignmentVersion ||
          memory.state.assignment.shipment.version !== c.expected.assignment.shipment.version ||
          memory.state.assignment.current?.id !== c.expected.assignment.current?.id
        )
          return { kind: "conflict" };
        if (c.authorization.grant.revision !== "auth-v1") return { kind: "denied" };
        if (c.proofs.some((p) => memory.used.has(p.id) || p.expiresAt <= now))
          return { kind: "proof-conflict" };
        if (c.record.attemptId && memory.rows.some((r) => r.attemptId === c.record.attemptId))
          return { kind: "attempt-conflict" };
        if (memory.rows.some((r) => r.id === c.record.id)) return { kind: "id-collision" };
        // All rejection paths precede this in-memory commit. No DB guarantees.
        memory.rows.push(structuredClone(c.record));
        memory.state.operationsVersion++;
        if (c.trackingEvent) {
          memory.tracking.push(structuredClone(c.trackingEvent));
          memory.state.assignment.shipment.status = c.trackingEvent.resultingStatus;
          memory.state.assignment.shipment.version = c.trackingEvent.sequence;
        }
        c.proofs.forEach((p) => memory.used.add(p.id));
        memory.receipts.set(JSON.stringify(c.receipt.scope), structuredClone(c.receipt));
        memory.commands.push(structuredClone(c));
        if (memory.lostResponse) throw new Error("PRIVATE lost response");
        return { kind: "created", receipt: structuredClone(c.receipt) };
      },
    },
  };
  return { memory, deps, service: createLogisticsDeliveryService(deps) };
}
function customer(f: ReturnType<typeof fixture>) {
  f.deps.identity.getActor = async () => ({ kind: "USER", authenticatedUserId: "customer-a" });
  f.deps.authorization.authorize = async (input) => ({
    action: input.request?.action ?? "read",
    audience: "customer",
    agentId: null,
    agentUserId: null,
    revision: "auth-v1",
    includeHistory: true,
    includeNotes: false,
  });
}

describe("delivery operations foundation", () => {
  it("records successful delivery with proof, transition, audit and one notification intent", async () => {
    const f = fixture();
    expect(await f.service.record(request())).toMatchObject({ ok: true, replayed: false });
    expect(f.memory.state?.assignment.shipment.status).toBe("synthetic-done");
    expect(f.memory.commands[0].proofs).toHaveLength(1);
    expect(f.memory.commands[0].notificationIntents).toHaveLength(1);
    expect(JSON.stringify(f.memory.commands[0].audit)).not.toContain("proof-a");
    expect(JSON.stringify(f.memory.rows)).not.toContain("integrityDigest");
  });
  for (const outcome of ["recipient-unavailable", "incorrect-address", "refused", "other"])
    it(`records ${outcome} with a reason without inventing a transition`, async () => {
      const f = fixture();
      expect(
        (await f.service.record({ ...request(), outcome, reason: "Synthetic failure", proofs: [] }))
          .ok,
      ).toBe(true);
      expect(f.memory.state?.assignment.shipment.status).toBe("synthetic-ready");
      expect(f.memory.commands[0].trackingEvent).toBeNull();
    });
  for (const kind of ["OTP", "SIGNATURE", "PHOTO", "CONFIRMATION"] as const)
    it(`verifies ${kind} through the injected verifier`, async () => {
      const f = fixture();
      f.deps.policy!.rules[0].requiredProofs = [kind];
      expect((await f.service.record({ ...request(), proofs: [{ id: "proof-a", kind }] })).ok).toBe(
        true,
      );
    });
  it("rejects unauthorized agents and missing active assignment", async () => {
    const f = fixture();
    f.deps.authorization.authorize = async () => null;
    expect(await f.service.record(request())).toEqual({ ok: false, code: "DELIVERY_UNAVAILABLE" });
    const other = fixture();
    other.memory.state!.assignment.current = null;
    other.memory.state!.assignment.assignmentVersion = 0;
    expect((await other.service.record({ ...request(), expectedAssignmentVersion: 0 })).ok).toBe(
      false,
    );
  });
  it("rejects a formerly assigned agent", async () => {
    const f = fixture();
    f.memory.state!.assignment.current!.agentId = "replacement";
    expect(await f.service.record(request())).toEqual({ ok: false, code: "DELIVERY_UNAVAILABLE" });
  });
  it("rejects assignment, shipment and operational version conflicts", async () => {
    for (const change of [
      { expectedAssignmentVersion: 2 },
      { expectedShipmentVersion: 2 },
      { expectedOperationsVersion: 2 },
    ]) {
      const f = fixture();
      expect(await f.service.record({ ...request(), ...change })).toEqual({
        ok: false,
        code: "CONFLICT",
      });
      expect(f.memory.rows).toHaveLength(0);
    }
  });
  it("rejects invalid lifecycle edges before persistence", async () => {
    const f = fixture();
    f.deps.policy!.tracking.integrity.lifecycle.transitions["synthetic-ready"] = [];
    expect(await f.service.record(request())).toEqual({ ok: false, code: "NOT_ALLOWED" });
    expect(f.memory.commands).toHaveLength(0);
  });
  it("requires mandated proof and rejects unapproved proof types", async () => {
    const f = fixture();
    expect(await f.service.record({ ...request(), proofs: [] })).toEqual({
      ok: false,
      code: "PROOF_INVALID",
    });
    expect(
      await f.service.record({ ...request(), outcome: "refused", reason: "Synthetic reason" }),
    ).toEqual({ ok: false, code: "PROOF_INVALID" });
  });
  for (const [label, change] of [
    ["unverified", { verified: false }],
    ["unauthorized", { authorized: false }],
    ["reused", { used: true }],
    ["expired", { expiresAt: now }],
    ["foreign shipment", { shipmentId: "other" }],
    ["foreign attempt", { attemptId: "other" }],
    ["foreign agent", { agentId: "other" }],
    ["foreign handle", { id: "other" }],
    ["wrong proof kind", { kind: "PHOTO" }],
    ["invalid integrity", { integrityDigest: "bad" }],
    ["future verification", { verifiedAt: "2027-01-01T00:00:00Z" }],
    ["capture before shipment", { capturedAt: "2025-01-01T00:00:00Z" }],
  ] as const)
    it(`rejects ${label} proof`, async () => {
      const f = fixture();
      const original = f.deps.proofVerifier.verify.bind(f.deps.proofVerifier);
      f.deps.proofVerifier.verify = async (input) =>
        ({ ...(await original(input))!, ...change }) as VerifiedDeliveryProof;
      expect(await f.service.record(request())).toEqual({ ok: false, code: "PROOF_INVALID" });
      expect(f.memory.commands).toHaveLength(0);
    });
  it("rejects plaintext OTP, signatures, caller roles and COD fields", async () => {
    for (const extra of [
      { otp: "123456" },
      { signature: "PRIVATE" },
      { role: "admin" },
      { collectedAmount: "50.00", currency: "BDT" },
    ]) {
      const f = fixture();
      expect(await f.service.record({ ...request(), ...extra })).toEqual({
        ok: false,
        code: "INVALID_INPUT",
      });
    }
    expect(
      deliveryRequestSchema.safeParse({ ...request(), action: "cod-collection" }).success,
    ).toBe(false);
    expect(
      deliveryRequestSchema.safeParse({
        ...request(),
        proofs: [{ id: "proof-a", kind: "OTP", value: "123456" }],
      }).success,
    ).toBe(false);
  });
  it("rejects duplicate handles and malformed timestamps", () => {
    for (const change of [
      { proofs: [request().proofs[0], request().proofs[0]] },
      { eventAt: "invalid" },
      { attemptId: null },
    ])
      expect(deliveryRequestSchema.safeParse({ ...request(), ...change }).success).toBe(false);
  });
  for (const action of ["cancel-request", "return-request"] as const)
    it(`submits ${action} without approving, refunding or transitioning`, async () => {
      const f = fixture();
      customer(f);
      const input = {
        ...request(),
        action,
        outcome: action === "cancel-request" ? "cancel" : "return",
        reason: "Customer request",
        attemptId: null,
        proofs: [],
      };
      expect((await f.service.record(input)).ok).toBe(true);
      expect(f.memory.rows[0].decision).toEqual({
        state: "REQUESTED",
        decidedAt: null,
        decidedBy: null,
        reason: null,
      });
      expect(f.memory.commands[0].trackingEvent).toBeNull();
      expect(f.memory.state?.assignment.shipment.status).toBe("synthetic-ready");
      expect(deliveryRequestSchema.safeParse({ ...input, reason: " " }).success).toBe(false);
      expect(deliveryRequestSchema.safeParse({ ...input, decision: "APPROVED" }).success).toBe(
        false,
      );
    });
  it("records internal exceptions with no public notes", async () => {
    const f = fixture();
    expect(
      (
        await f.service.record({
          ...request(),
          action: "exception",
          outcome: "exception",
          attemptId: null,
          proofs: [],
          reason: "PRIVATE operational note",
        })
      ).ok,
    ).toBe(true);
    customer(f);
    expect(await f.service.get({ shipmentId: "shipment-a" })).toEqual({ ok: true, history: [] });
  });
  it("fails closed on missing policies and auto-approval mappings", async () => {
    const f = fixture();
    f.deps.policy = null;
    expect(await f.service.record(request())).toEqual({ ok: false, code: "POLICY_UNAVAILABLE" });
    const p = policy();
    p.rules.find((r) => r.action === "cancel-request")!.targetStatus = "synthetic-done";
    expect(() => validateDeliveryPolicy(p)).toThrow();
  });
  it("replays the same operation without consuming proof or sending duplicate intents", async () => {
    const f = fixture();
    await f.service.record(request());
    f.deps.proofVerifier.verify = async () => {
      throw new Error("must not reverify");
    };
    expect(await f.service.record(request())).toMatchObject({ ok: true, replayed: true });
    expect(f.memory.commands).toHaveLength(1);
  });
  it("detects conflicting retry payloads", async () => {
    const f = fixture();
    await f.service.record(request());
    expect(await f.service.record({ ...request(), reason: "changed" })).toEqual({
      ok: false,
      code: "IDEMPOTENCY_CONFLICT",
    });
  });
  it("prevents duplicate attempt IDs even under new keys", async () => {
    const f = fixture();
    const failed = { ...request(), outcome: "refused", reason: "Reason", proofs: [] };
    await f.service.record(failed);
    expect(
      await f.service.record({
        ...failed,
        expectedOperationsVersion: 1,
        idempotencyKey: "synthetic-delivery-key-other",
      }),
    ).toEqual({ ok: false, code: "CONFLICT" });
  });
  it("rejects a proof consumed by a competing transaction", async () => {
    const f = fixture();
    f.memory.used.add("proof-a");
    expect(await f.service.record(request())).toEqual({ ok: false, code: "PROOF_INVALID" });
    expect(f.memory.commands).toHaveLength(0);
  });
  it("handles identical races once and distinct-key races with a conflict", async () => {
    const f = fixture();
    const same = await Promise.all([f.service.record(request()), f.service.record(request())]);
    expect(same.every((r) => r.ok)).toBe(true);
    expect(f.memory.commands).toHaveLength(1);
    const g = fixture();
    const different = await Promise.all([
      g.service.record(request()),
      g.service.record({
        ...request(),
        attemptId: "attempt-b",
        idempotencyKey: "synthetic-delivery-key-other",
      }),
    ]);
    expect(different.filter((r) => r.ok)).toHaveLength(1);
    expect(different).toContainEqual({ ok: false, code: "CONFLICT" });
  });
  it("rechecks active assignment at commit", async () => {
    const f = fixture();
    const original = f.deps.repository.commit.bind(f.deps.repository);
    f.deps.repository.commit = async (c) => {
      f.memory.state!.assignment.assignmentVersion++;
      return original(c);
    };
    expect(await f.service.record(request())).toEqual({ ok: false, code: "CONFLICT" });
    expect(f.memory.rows).toHaveLength(0);
    expect(f.memory.used.size).toBe(0);
  });
  it("recovers a lost commit response without duplicate audit/history", async () => {
    const f = fixture();
    f.memory.lostResponse = true;
    expect(await f.service.record(request())).toEqual({ ok: false, code: "DELIVERY_UNAVAILABLE" });
    expect(await f.service.record(request())).toMatchObject({ ok: true, replayed: true });
    expect(f.memory.commands).toHaveLength(1);
  });
  it("does not partially persist failed operations and sanitizes dependency errors", async () => {
    const f = fixture();
    f.deps.repository.commit = async () => {
      throw new Error("PRIVATE database details");
    };
    expect(await f.service.record(request())).toEqual({ ok: false, code: "DELIVERY_UNAVAILABLE" });
    expect(f.memory.rows).toHaveLength(0);
    expect(f.memory.receipts.size).toBe(0);
    expect(f.memory.used.size).toBe(0);
  });
  it("preserves immutable records and rejects conflicting operational history", async () => {
    const f = fixture();
    const failed = { ...request(), outcome: "other", reason: "Reason", proofs: [] };
    await f.service.record(failed);
    const before = JSON.stringify(f.memory.rows[0]);
    await f.service.record({
      ...failed,
      expectedOperationsVersion: 1,
      attemptId: "attempt-b",
      idempotencyKey: "synthetic-delivery-key-other",
    });
    expect(JSON.stringify(f.memory.rows[0])).toBe(before);
    expect(() =>
      orderDeliveryHistory(
        [f.memory.rows[0], f.memory.rows[0]],
        "shipment-a",
        2,
        created,
        now,
        100,
      ),
    ).toThrow();
  });
  it("filters public proof data and internal notes from all safe responses", async () => {
    const f = fixture();
    f.deps.policy!.rules[0].visibility = "public";
    const result = await f.service.record(request());
    f.deps.identity.getActor = async () => null;
    f.deps.authorization.authorize = async () => ({
      action: "read",
      audience: "public",
      agentId: null,
      agentUserId: null,
      revision: "auth-v1",
      includeHistory: true,
      includeNotes: false,
    });
    const history = await f.service.get({ shipmentId: "shipment-a" });
    expect(history.ok).toBe(true);
    for (const marker of ["proof-a", "agent-a", "agent-user", "integrityDigest", "OTP", "reason"])
      expect(JSON.stringify({ result, history })).not.toContain(marker);
  });
  it("denies cross-customer reads and notes expansion", async () => {
    const f = fixture();
    customer(f);
    f.deps.identity.getActor = async () => ({ kind: "USER", authenticatedUserId: "other" });
    expect(await f.service.get({ shipmentId: "shipment-a" })).toEqual({
      ok: false,
      code: "DELIVERY_UNAVAILABLE",
    });
    customer(f);
    const original = f.deps.authorization.authorize.bind(f.deps.authorization);
    f.deps.authorization.authorize = async (input) => ({
      ...(await original(input))!,
      includeNotes: true,
    });
    expect((await f.service.get({ shipmentId: "shipment-a" })).ok).toBe(false);
  });
  it("reauthorizes retries and returns the same missing/denied error", async () => {
    const f = fixture();
    await f.service.record(request());
    f.deps.authorization.authorize = async () => null;
    expect(await f.service.record(request())).toEqual({ ok: false, code: "DELIVERY_UNAVAILABLE" });
    f.memory.state = null;
    expect(await f.service.get({ shipmentId: "shipment-a" })).toEqual({
      ok: false,
      code: "DELIVERY_UNAVAILABLE",
    });
  });
});
