import { describe, expect, it } from "bun:test";

import {
  assignmentRequestSchema,
  orderAssignmentHistory,
  validateAssignmentPolicy,
  type AssignmentGrant,
  type AssignmentPolicy,
  type AssignmentRecord,
  type AssignmentState,
} from "../domain/logistics-assignment";
import {
  createLogisticsAssignmentService,
  type AssignmentCommitCommand,
  type AssignmentDependencies,
  type AssignmentReceipt,
} from "./logistics-assignment";

const time = "2026-01-01T00:00:00.000Z";
const later = "2026-01-01T00:01:00.000Z";
function policy(): AssignmentPolicy {
  return {
    approval: "approved",
    version: "synthetic-v1",
    eligibleShipmentStatuses: ["synthetic-ready"],
    maxHistoryRecords: 100,
    notifications: {
      approval: "approved",
      version: "synthetic-notify-v1",
      intents: [
        { action: "assign", audience: "agent", templateKey: "synthetic-assigned" },
        { action: "reassign", audience: "previous-agent", templateKey: "synthetic-replaced" },
        { action: "reassign", audience: "agent", templateKey: "synthetic-assigned" },
      ],
    },
  };
}
function initial(): AssignmentState {
  return {
    shipment: {
      id: "shipment-a",
      trackingReference: "synthetic-tracking-reference-0001",
      customerId: "customer-a",
      providerId: "provider-a",
      status: "synthetic-ready",
      version: 1,
      createdAt: time,
    },
    assignmentVersion: 0,
    current: null,
  };
}
function request() {
  return {
    action: "assign",
    shipmentId: "shipment-a",
    agentId: "agent-a",
    expectedShipmentVersion: 1,
    expectedAssignmentVersion: 0,
    idempotencyKey: "synthetic-assignment-key-0001",
    reason: null,
  };
}
function reassign() {
  return {
    ...request(),
    action: "reassign",
    agentId: "agent-b",
    expectedAssignmentVersion: 1,
    idempotencyKey: "synthetic-assignment-key-0002",
    reason: "Synthetic reassignment reason",
  };
}
const grant = (action: AssignmentGrant["action"]): AssignmentGrant => ({
  action,
  audience: "operations",
  revision: "auth-v1",
  agentId: null,
  agentUserId: null,
  fields: ["assigned", "assignmentId", "agentId", "assignedAt", "reason", "actor", "history"],
});
function fixture() {
  const memory = {
    state: initial() as AssignmentState | null,
    history: [] as AssignmentRecord[],
    receipts: new Map<string, AssignmentReceipt>(),
    commands: [] as AssignmentCommitCommand[],
    ids: 0,
    eligibilityRevision: "eligible-v1",
    failAfterCommit: false,
  };
  const deps: AssignmentDependencies = {
    policy: policy(),
    clock: { now: () => later },
    identifiers: { generateAssignmentId: async () => `assignment-${++memory.ids}` },
    identity: { getActor: async () => ({ kind: "USER", authenticatedUserId: "operations-user" }) },
    authorization: { authorize: async (input) => grant(input.action) },
    eligibility: {
      check: async ({ request, policy }) => ({
        shipmentId: request.shipmentId,
        agentId: request.agentId,
        policyVersion: policy.version,
        revision: "eligible-v1",
        agentEligible: true,
        agentAvailable: true,
        serviceAreaCompatible: true,
        shipmentEligible: true,
      }),
    },
    repository: {
      resolve: async (shipmentId) =>
        shipmentId === "shipment-a" ? structuredClone(memory.state) : null,
      history: async () => structuredClone(memory.history),
      findReceipt: async (scope) =>
        structuredClone(memory.receipts.get(JSON.stringify(scope)) ?? null),
      commit: async (command) => {
        const receipt = memory.receipts.get(JSON.stringify(command.receipt.scope));
        if (receipt) return { kind: "existing", receipt: structuredClone(receipt) };
        if (!memory.state) return { kind: "missing" };
        if (
          command.authorization.grant.revision !== "auth-v1" ||
          command.eligibility.revision !== memory.eligibilityRevision
        )
          return { kind: "denied" };
        if (
          command.expected.assignmentVersion !== memory.state.assignmentVersion ||
          command.expected.shipment.version !== memory.state.shipment.version ||
          command.expected.shipment.status !== memory.state.shipment.status
        )
          return { kind: "conflict" };
        if (memory.history.some((r) => r.id === command.assignment.id))
          return { kind: "id-collision" };
        // Synchronous in-memory unit of work; not proof of database atomicity.
        memory.state.current = structuredClone(command.assignment);
        memory.state.assignmentVersion = command.assignment.version;
        memory.history.push(structuredClone(command.assignment));
        memory.receipts.set(
          JSON.stringify(command.receipt.scope),
          structuredClone(command.receipt),
        );
        memory.commands.push(structuredClone(command));
        if (memory.failAfterCommit) throw new Error("PRIVATE commit outcome");
        return { kind: "created", receipt: structuredClone(command.receipt) };
      },
    },
  };
  return { memory, deps, service: createLogisticsAssignmentService(deps) };
}

describe("assignment policy and domain", () => {
  it("validates initial and reassignment requests", () => {
    expect(assignmentRequestSchema.parse(request()).action).toBe("assign");
    expect(assignmentRequestSchema.parse({ ...reassign(), reason: " reason " }).reason).toBe(
      "reason",
    );
  });
  for (const [label, change] of [
    ["blank agent", { agentId: " " }],
    ["missing shipment", { shipmentId: undefined }],
    ["fractional version", { expectedAssignmentVersion: 1.5 }],
    ["negative version", { expectedAssignmentVersion: -1 }],
    ["bad key", { idempotencyKey: "bad" }],
    ["role injection", { role: "admin" }],
    ["time injection", { assignedAt: later }],
    ["oversized reason", { reason: "x".repeat(1001) }],
  ] as const)
    it(`rejects ${label}`, () =>
      expect(assignmentRequestSchema.safeParse({ ...request(), ...change }).success).toBe(false));
  it("requires a nonblank reason for reassignment", () => {
    for (const reason of [null, "", " ", undefined])
      expect(assignmentRequestSchema.safeParse({ ...reassign(), reason }).success).toBe(false);
  });
  it("rejects unavailable policies and ambiguous notification intents", () => {
    const p = policy();
    for (const input of [
      null,
      { ...p, approval: "pending" },
      { ...p, eligibleShipmentStatuses: [] },
      { ...p, notifications: undefined },
      {
        ...p,
        notifications: {
          ...p.notifications,
          intents: [p.notifications.intents[0], p.notifications.intents[0]],
        },
      },
      {
        ...p,
        notifications: {
          ...p.notifications,
          intents: [{ action: "assign", audience: "previous-agent", templateKey: "x" }],
        },
      },
    ])
      expect(() => validateAssignmentPolicy(input)).toThrow();
  });
  it("orders immutable records and rejects corrupt history", async () => {
    const f = fixture();
    await f.service.assign(request());
    await f.service.assign(reassign());
    const state = f.memory.state!;
    const records = f.memory.history;
    expect(
      orderAssignmentHistory([...records].reverse(), state, policy(), later).map((r) => r.version),
    ).toEqual([1, 2]);
    for (const rows of [
      [records[0]],
      [records[0], records[0]],
      [records[0], { ...records[1], previousAssignmentId: "other" }],
      [records[0], { ...records[1], reason: null }],
      [records[0], { ...records[1], agentId: "agent-a" }],
      [records[0], { ...records[1], shipmentId: "other" }],
      [records[0], { ...records[1], assignedAt: "2027-01-01T00:00:00Z" }],
    ])
      expect(() => orderAssignmentHistory(rows, state, policy(), later)).toThrow();
  });
});

describe("assignment application service", () => {
  it("atomically proposes assignment, audit, receipt and notification without status changes", async () => {
    const f = fixture();
    const before = JSON.stringify(f.memory.state?.shipment);
    expect(await f.service.assign(request())).toMatchObject({
      ok: true,
      replayed: false,
      assignment: { agentId: "agent-a", version: 1 },
    });
    expect(f.memory.commands).toHaveLength(1);
    const c = f.memory.commands[0];
    expect(c.audit.assignmentId).toBe(c.assignment.id);
    expect(c.audit.actor).toEqual({ kind: "USER", userId: "operations-user" });
    expect(c.notificationIntents[0].recipient).toEqual({ kind: "agent", id: "agent-a" });
    expect(JSON.stringify(f.memory.state?.shipment)).toBe(before);
  });
  it("reassigns preserving previous history and notifies previous and new agents", async () => {
    const f = fixture();
    await f.service.assign(request());
    const original = JSON.stringify(f.memory.history[0]);
    expect((await f.service.assign(reassign())).ok).toBe(true);
    expect(JSON.stringify(f.memory.history[0])).toBe(original);
    expect(f.memory.history[1].previousAssignmentId).toBe(f.memory.history[0].id);
    expect(f.memory.commands[1].audit.reason).toBe(reassign().reason);
    expect(f.memory.commands[1].notificationIntents.map((i) => i.recipient.id)).toEqual([
      "agent-a",
      "agent-b",
    ]);
  });
  for (const field of [
    "agentEligible",
    "agentAvailable",
    "serviceAreaCompatible",
    "shipmentEligible",
  ] as const)
    it(`rejects false ${field}`, async () => {
      const f = fixture();
      const original = f.deps.eligibility.check.bind(f.deps.eligibility);
      f.deps.eligibility.check = async (input) => ({ ...(await original(input))!, [field]: false });
      expect(await f.service.assign(request())).toEqual({
        ok: false,
        code: "ASSIGNMENT_NOT_ALLOWED",
      });
      expect(f.memory.commands).toHaveLength(0);
    });
  it("rejects mismatched eligibility identities and policy version", async () => {
    for (const change of [
      { agentId: "other" },
      { shipmentId: "other" },
      { policyVersion: "unknown" },
    ]) {
      const f = fixture();
      const original = f.deps.eligibility.check.bind(f.deps.eligibility);
      f.deps.eligibility.check = async (input) => ({ ...(await original(input))!, ...change });
      expect((await f.service.assign(request())).ok).toBe(false);
      expect(f.memory.commands).toHaveLength(0);
    }
  });
  it("rejects noneligible shipment state without inventing a lifecycle", async () => {
    const f = fixture();
    f.memory.state!.shipment.status = "synthetic-ineligible";
    expect(await f.service.assign(request())).toEqual({
      ok: false,
      code: "ASSIGNMENT_NOT_ALLOWED",
    });
  });
  it("fails closed before adapters when policy is missing", async () => {
    const f = fixture();
    f.deps.policy = null;
    f.deps.identity.getActor = async () => {
      throw new Error("should not run");
    };
    expect(await f.service.assign(request())).toEqual({ ok: false, code: "POLICY_UNAVAILABLE" });
  });
  it("denies unauthenticated and unauthorized actors", async () => {
    const f = fixture();
    f.deps.identity.getActor = async () => null;
    expect(await f.service.assign(request())).toEqual({
      ok: false,
      code: "ASSIGNMENT_UNAVAILABLE",
    });
    f.deps.identity.getActor = async () => ({ kind: "USER", authenticatedUserId: "ops" });
    f.deps.authorization.authorize = async () => null;
    expect(await f.service.assign(request())).toEqual({
      ok: false,
      code: "ASSIGNMENT_UNAVAILABLE",
    });
  });
  it("rejects wrong-action grants and invalid identity", async () => {
    const f = fixture();
    f.deps.authorization.authorize = async () => grant("read");
    expect((await f.service.assign(request())).ok).toBe(false);
    f.deps.identity.getActor = async () => ({ kind: "USER", authenticatedUserId: "" });
    expect((await f.service.get({ shipmentId: "shipment-a" })).ok).toBe(false);
  });
  it("accepts a server allowlisted system actor only with permission", async () => {
    const f = fixture();
    f.deps.identity.getActor = async () => ({
      kind: "SYSTEM",
      executingServiceId: "worker",
      allowedServiceIds: ["worker"],
    });
    expect((await f.service.assign(request())).ok).toBe(true);
    expect(f.memory.history[0].actor.kind).toBe("SYSTEM");
  });
  it("prevents duplicate active assignments and same-agent reassignment", async () => {
    const f = fixture();
    await f.service.assign(request());
    expect(
      await f.service.assign({
        ...request(),
        idempotencyKey: "synthetic-assignment-key-other",
        expectedAssignmentVersion: 1,
      }),
    ).toEqual({ ok: false, code: "CONFLICT" });
    expect(await f.service.assign({ ...reassign(), agentId: "agent-a" })).toEqual({
      ok: false,
      code: "CONFLICT",
    });
    expect(f.memory.history).toHaveLength(1);
  });
  it("rejects reassignment without a current assignment and stale versions", async () => {
    const f = fixture();
    for (const input of [
      reassign(),
      { ...request(), expectedShipmentVersion: 2 },
      { ...request(), expectedAssignmentVersion: 1 },
    ])
      expect(await f.service.assign(input)).toEqual({ ok: false, code: "CONFLICT" });
  });
  it("replays identical commands without duplicate audits or notifications", async () => {
    const f = fixture();
    await f.service.assign(request());
    expect(await f.service.assign(request())).toMatchObject({ ok: true, replayed: true });
    expect(f.memory.commands).toHaveLength(1);
    expect(f.memory.ids).toBe(1);
  });
  it("conflicts on changed payload under the same key", async () => {
    const f = fixture();
    await f.service.assign(request());
    expect(await f.service.assign({ ...request(), agentId: "agent-b" })).toEqual({
      ok: false,
      code: "IDEMPOTENCY_CONFLICT",
    });
  });
  it("rechecks authorization on replay but does not reassign a now-unavailable agent", async () => {
    const f = fixture();
    await f.service.assign(request());
    f.deps.eligibility.check = async () => null;
    expect(await f.service.assign(request())).toMatchObject({ ok: true, replayed: true });
    f.deps.authorization.authorize = async () => null;
    expect((await f.service.assign(request())).ok).toBe(false);
    expect(f.memory.commands).toHaveLength(1);
  });
  it("resolves simultaneous same-key requests once in memory", async () => {
    const f = fixture();
    const results = await Promise.all([f.service.assign(request()), f.service.assign(request())]);
    expect(results.every((r) => r.ok)).toBe(true);
    expect(results.filter((r) => r.ok && r.replayed)).toHaveLength(1);
    expect(f.memory.commands).toHaveLength(1);
  });
  it("rejects a competing assignment with a distinct key", async () => {
    const f = fixture();
    const results = await Promise.all([
      f.service.assign(request()),
      f.service.assign({
        ...request(),
        agentId: "agent-b",
        idempotencyKey: "synthetic-assignment-key-other",
      }),
    ]);
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(results).toContainEqual({ ok: false, code: "CONFLICT" });
  });
  it("handles eligibility changes at commit with no partial write", async () => {
    const f = fixture();
    f.memory.eligibilityRevision = "changed";
    expect(await f.service.assign(request())).toEqual({
      ok: false,
      code: "ASSIGNMENT_UNAVAILABLE",
    });
    expect(f.memory.receipts.size).toBe(0);
    expect(f.memory.history).toHaveLength(0);
  });
  it("recovers lost responses with the same receipt", async () => {
    const f = fixture();
    f.memory.failAfterCommit = true;
    expect(await f.service.assign(request())).toEqual({
      ok: false,
      code: "ASSIGNMENT_UNAVAILABLE",
    });
    expect(await f.service.assign(request())).toMatchObject({ ok: true, replayed: true });
    expect(f.memory.commands).toHaveLength(1);
  });
  it("sanitizes adapter failures and recovers missing state without creating shipments", async () => {
    const f = fixture();
    f.memory.state = null;
    expect(await f.service.get({ shipmentId: "shipment-a" })).toEqual({
      ok: false,
      code: "ASSIGNMENT_UNAVAILABLE",
    });
    expect(await f.service.assign(request())).toEqual({
      ok: false,
      code: "ASSIGNMENT_UNAVAILABLE",
    });
    f.memory.state = initial();
    f.deps.repository.commit = async () => {
      throw new Error("PRIVATE connection details");
    };
    expect(await f.service.assign(request())).toEqual({
      ok: false,
      code: "ASSIGNMENT_UNAVAILABLE",
    });
    expect(f.memory.history).toHaveLength(0);
  });
  it("rejects ID collisions, invalid clocks and corrupted history", async () => {
    const f = fixture();
    await f.service.assign(request());
    f.deps.identifiers.generateAssignmentId = async () => "assignment-1";
    expect((await f.service.assign(reassign())).ok).toBe(false);
    f.deps.clock.now = () => "bad";
    expect((await f.service.get({ shipmentId: "shipment-a" })).ok).toBe(false);
    f.deps.clock.now = () => later;
    f.memory.history = [];
    expect((await f.service.get({ shipmentId: "shipment-a" })).ok).toBe(false);
  });
  it("returns only explicitly granted customer fields", async () => {
    const f = fixture();
    await f.service.assign(request());
    f.deps.identity.getActor = async () => ({ kind: "USER", authenticatedUserId: "customer-a" });
    f.deps.authorization.authorize = async () => ({
      ...grant("read"),
      audience: "customer",
      fields: ["assigned"],
    });
    expect(await f.service.get({ shipmentId: "shipment-a" })).toEqual({
      ok: true,
      assignment: { assigned: true },
    });
    f.deps.authorization.authorize = async () => ({
      ...grant("read"),
      audience: "customer",
      fields: ["agentId"],
    });
    expect((await f.service.get({ shipmentId: "shipment-a" })).ok).toBe(false);
  });
  it("denies cross-customer access despite a bad gateway grant", async () => {
    const f = fixture();
    f.deps.identity.getActor = async () => ({ kind: "USER", authenticatedUserId: "other" });
    f.deps.authorization.authorize = async () => ({
      ...grant("read"),
      audience: "customer",
      fields: ["assigned"],
    });
    expect((await f.service.get({ shipmentId: "shipment-a" })).ok).toBe(false);
  });
  it("never exposes identities through public grants", async () => {
    const f = fixture();
    await f.service.assign(request());
    f.deps.identity.getActor = async () => null;
    f.deps.authorization.authorize = async () => ({
      ...grant("read"),
      audience: "public",
      fields: ["assigned"],
    });
    expect(await f.service.get({ shipmentId: "shipment-a" })).toEqual({
      ok: true,
      assignment: { assigned: true },
    });
    f.deps.authorization.authorize = async () => ({
      ...grant("read"),
      audience: "public",
      fields: ["agentId", "history"],
    });
    expect((await f.service.get({ shipmentId: "shipment-a" })).ok).toBe(false);
  });
  it("scopes agent access to current assignment and its own history", async () => {
    const f = fixture();
    await f.service.assign(request());
    await f.service.assign(reassign());
    f.deps.identity.getActor = async () => ({ kind: "USER", authenticatedUserId: "agent-user" });
    f.deps.authorization.authorize = async () => ({
      ...grant("read"),
      audience: "agent",
      agentId: "agent-a",
      agentUserId: "agent-user",
      fields: ["agentId", "history"],
    });
    expect((await f.service.get({ shipmentId: "shipment-a" })).ok).toBe(false);
    f.deps.authorization.authorize = async () => ({
      ...grant("read"),
      audience: "agent",
      agentId: "agent-b",
      agentUserId: "agent-user",
      fields: ["agentId", "history"],
    });
    expect(await f.service.get({ shipmentId: "shipment-a" })).toEqual({
      ok: true,
      assignment: { agentId: "agent-b", history: [{ agentId: "agent-b" }] },
    });
  });
  it("protects receipt scope and preserves caller input", async () => {
    const f = fixture();
    const input = request();
    const before = JSON.stringify(input);
    await f.service.assign(input);
    expect(JSON.stringify(input)).toBe(before);
    [...f.memory.receipts.values()][0].scope.shipmentId = "other";
    expect(await f.service.assign(input)).toEqual({ ok: false, code: "ASSIGNMENT_UNAVAILABLE" });
  });
});
