import { describe, expect, it } from "bun:test";

import type { GoodsComplaintPolicy } from "../domain/goods-complaint";
import {
  createGoodsComplaintService,
  type GoodsComplaintDependencies,
  type GoodsComplaintRepository,
} from "./goods-complaints";

const now = "2026-11-29T12:00:00.000Z";
const policy: GoodsComplaintPolicy = {
  approval: "approved",
  version: "complaint-policy-v1",
  allowedCategories: [
    "lost-goods",
    "damaged-goods",
    "missing-goods",
    "quantity-shortage",
    "quantity-excess",
    "incorrect-goods",
    "failed-delivery",
    "pickup-discrepancy",
    "warehouse-discrepancy",
    "transport-incident",
    "custody-incident",
  ],
  lifecycle: {
    open: ["escalated", "proposed"],
    escalated: ["proposed"],
    proposed: ["resolved", "closed", "escalated"],
    resolved: ["closed"],
    closed: ["open"],
  },
  initialLifecycleState: "open",
  maxHistoryEvents: 100,
  operations: [
    {
      operation: "review",
      allowedStates: ["open", "escalated"],
      targetState: null,
      notificationTemplates: [],
    },
    {
      operation: "assign-investigator",
      allowedStates: ["open", "escalated"],
      targetState: null,
      notificationTemplates: [],
    },
    {
      operation: "record-findings",
      allowedStates: ["open", "escalated"],
      targetState: null,
      notificationTemplates: [],
    },
    {
      operation: "review-evidence",
      allowedStates: ["open", "escalated"],
      targetState: null,
      notificationTemplates: [],
    },
    {
      operation: "escalate",
      allowedStates: ["open"],
      targetState: "escalated",
      notificationTemplates: ["complaint-escalated"],
    },
    {
      operation: "propose-resolution",
      allowedStates: ["open", "escalated"],
      targetState: "proposed",
      notificationTemplates: [],
    },
    {
      operation: "approve-resolution",
      allowedStates: ["proposed"],
      targetState: "resolved",
      notificationTemplates: [],
    },
    {
      operation: "reject-resolution",
      allowedStates: ["proposed"],
      targetState: "escalated",
      notificationTemplates: [],
    },
    {
      operation: "close",
      allowedStates: ["resolved"],
      targetState: "closed",
      notificationTemplates: [],
    },
    {
      operation: "reopen",
      allowedStates: ["closed"],
      targetState: "open",
      notificationTemplates: [],
    },
  ],
};

function harness() {
  const complaints = new Map<string, Record<string, unknown>>();
  const histories = new Map<string, Record<string, unknown>[]>();
  const receipts = new Map<string, Record<string, unknown>>();
  const duplicateKeys = new Map<string, string>();
  const operationalRecords = {
    shipmentStatus: "in-transit",
    custody: "driver",
    balance: "unchanged",
  };
  let nextId = 0;
  let authorizationAllowed = true;
  let recordAuthorized = true;
  let grantDescription = true;
  let referencesValid = true;
  let eligibilityAllowed = true;
  let deadlineAllowed = true;
  let activeAudience:
    | "customer"
    | "provider"
    | "driver"
    | "delivery-agent"
    | "warehouse"
    | "operations" = "operations";
  let evidenceMode:
    | "valid"
    | "invalid"
    | "unrelated"
    | "unauthorized"
    | "wrong-auth-revision"
    | "cross-complaint" = "valid";
  let wrongActionGrant = false;
  let failNextCommit = false;
  let failCreateAfterPartial = false;
  let failOperationAfterPartial = false;
  let loseNextOperationResponse = false;
  let lastEvidenceAuthorizationRevision: string | null = null;
  const receiptKey = (scope: {
    actor: { kind: string; userId?: string; serviceId?: string };
    operation: string;
    key: string;
  }) =>
    `${scope.actor.kind}:${scope.actor.userId ?? scope.actor.serviceId}:${scope.operation}:${scope.key}`;
  const operations = ["registered", ...policy.operations.map((rule) => rule.operation)];
  const fullFields = [
    "id",
    "reference",
    "category",
    "description",
    "createdAt",
    "status",
    "version",
    "linkedReferences",
    "history",
    "investigationFindings",
    "resolutionProposal",
    "evidenceReferences",
    "investigatorId",
    "reason",
    "decision",
  ] as const;
  const audienceFields = {
    customer: [
      "id",
      "reference",
      "category",
      "description",
      "createdAt",
      "status",
      "version",
      "history",
    ],
    provider: ["id", "reference", "category", "status", "version"],
    driver: ["id", "reference", "category", "status", "version"],
    "delivery-agent": ["id", "reference", "category", "status", "version"],
    warehouse: ["id", "reference", "category", "status", "version", "linkedReferences"],
    operations: [...fullFields],
  } as const;
  const projections = Object.fromEntries(
    Object.entries(audienceFields).map(([audience, fields]) => [
      audience,
      {
        audience,
        version: `projection-${audience}-v1`,
        fields,
        historyOperations: operations,
        historyFields: fullFields,
      },
    ]),
  ) as GoodsComplaintDependencies["projections"];

  const repository: GoodsComplaintRepository = {
    async findReceipt(scope) {
      const value = receipts.get(receiptKey(scope));
      return value ? (structuredClone(value) as never) : null;
    },
    async findDuplicate(key) {
      const complaintId = duplicateKeys.get(key);
      if (complaintId) {
        const complaint = complaints.get(complaintId);
        if (complaint) return structuredClone(complaint) as never;
      }
      return null;
    },
    async commit(command) {
      if (failNextCommit) {
        failNextCommit = false;
        throw new Error("storage unavailable");
      }
      const receiptId = receiptKey(command.receipt.scope);
      const existing = receipts.get(receiptId);
      if (existing) return { kind: "existing", receipt: structuredClone(existing) as never };
      if (command.duplicateKey && (await this.findDuplicate(command.duplicateKey)))
        return { kind: "duplicate" };
      const beforeComplaints = new Map(complaints);
      const beforeDuplicates = new Map(duplicateKeys);
      const beforeHistories = new Map(histories);
      const beforeReceipts = new Map(receipts);
      try {
        complaints.set(command.complaint.id, structuredClone(command.complaint));
        if (command.duplicateKey) duplicateKeys.set(command.duplicateKey, command.complaint.id);
        if (failCreateAfterPartial) {
          failCreateAfterPartial = false;
          throw new Error("simulated failure after complaint insert");
        }
        histories.set(command.complaint.id, [structuredClone(command.initialHistory)]);
        receipts.set(receiptId, structuredClone(command.receipt));
        return { kind: "created", receipt: structuredClone(command.receipt) as never };
      } catch (error) {
        complaints.clear();
        duplicateKeys.clear();
        histories.clear();
        receipts.clear();
        for (const [key, value] of beforeComplaints) complaints.set(key, value);
        for (const [key, value] of beforeDuplicates) duplicateKeys.set(key, value);
        for (const [key, value] of beforeHistories) histories.set(key, value);
        for (const [key, value] of beforeReceipts) receipts.set(key, value);
        throw error;
      }
    },
    async commitOperation(command) {
      const receiptId = receiptKey(command.receipt.scope);
      const existing = receipts.get(receiptId);
      if (existing) return { kind: "existing", receipt: structuredClone(existing) as never };
      const current = complaints.get(command.expected.id);
      if (!current || current.version !== command.expected.version) return { kind: "conflict" };
      const priorComplaint = structuredClone(current);
      const priorHistory = structuredClone(histories.get(command.expected.id)!);
      try {
        current.version = command.nextVersion;
        histories.get(command.expected.id)!.push(structuredClone(command.event));
        if (failOperationAfterPartial) {
          failOperationAfterPartial = false;
          throw new Error("simulated failure after event append");
        }
        receipts.set(receiptId, structuredClone(command.receipt));
      } catch (error) {
        complaints.set(command.expected.id, priorComplaint);
        histories.set(command.expected.id, priorHistory);
        receipts.delete(receiptId);
        throw error;
      }
      if (loseNextOperationResponse) {
        loseNextOperationResponse = false;
        throw new Error("response lost after commit");
      }
      return { kind: "created", receipt: structuredClone(command.receipt) as never };
    },
    async resolve(id) {
      const value = complaints.get(id);
      return value ? (structuredClone(value) as never) : null;
    },
    async history(id) {
      return structuredClone(histories.get(id) ?? []) as never;
    },
  };
  const dependencies: GoodsComplaintDependencies = {
    policy,
    projections,
    identity: {
      async getActor() {
        return { kind: "USER", authenticatedUserId: "customer-1" };
      },
    },
    authorization: {
      async authorize({ action, complaint }) {
        if (!authorizationAllowed || (complaint && !recordAuthorized)) return null;
        const projection = projections[activeAudience]!;
        return {
          action: wrongActionGrant ? (action === "create" ? "read" : "create") : action,
          audience: activeAudience,
          revision: "auth-rev-1",
          complaintIds: complaint ? [complaint.id] : [],
          allowedFields: grantDescription
            ? projection.fields
            : projection.fields.filter((field) => field !== "description"),
          allowedHistoryOperations: projection.historyOperations,
          allowedHistoryFields: projection.historyFields,
        } as never;
      },
    },
    references: {
      async validate({ references }) {
        if (!referencesValid) return [];
        return references.map((reference) => ({ ...reference, revision: "source-rev-1" }));
      },
    },
    eligibility: {
      async evaluate() {
        return {
          eligible: eligibilityAllowed,
          policyVersion: policy.version,
          revision: "eligibility-rev-1",
        };
      },
    },
    deadlines: {
      async evaluate() {
        return {
          eligible: deadlineAllowed,
          policyVersion: policy.version,
          revision: "deadline-rev-1",
        };
      },
    },
    duplicates: {
      async key({ request, references }) {
        return `duplicate-${request.category}-${references[0]!.id}`;
      },
    },
    evidence: {
      async verify({ complaint, actor, authorizationRevision, handles, operation }) {
        lastEvidenceAuthorizationRevision = authorizationRevision;
        if (evidenceMode === "invalid" || evidenceMode === "unauthorized") return null;
        const entries =
          evidenceMode === "unrelated" ? [{ kind: "delivery", id: "other-evidence" }] : handles;
        return entries.map((entry) => ({
          ...entry,
          revision: "evidence-rev-1",
          integrityDigest: "a".repeat(64),
          complaintId: evidenceMode === "cross-complaint" ? "another-complaint" : complaint.id,
          operation,
          actor,
          authorizationRevision:
            evidenceMode === "wrong-auth-revision" ? "different-auth-rev" : authorizationRevision,
        }));
      },
    },
    repository,
    identifiers: {
      async generateComplaintId() {
        nextId += 1;
        return `complaint-${nextId}`;
      },
      async generateComplaintReference() {
        return `reference-${nextId}`;
      },
    },
    clock: { now: () => now },
  };
  const service = createGoodsComplaintService(dependencies);
  const createInput = (idempotencyKey = "create-key-idem-0001", category = "damaged-goods") => ({
    category,
    description: "Package arrived damaged.",
    references: [{ kind: "shipment", id: "shipment-1" }],
    idempotencyKey,
  });
  const create = async (key = "create-key-idem-0001", category = "damaged-goods") => {
    const result = await service.create(createInput(key, category));
    if (!result.ok) throw new Error(result.code);
    return String(result.complaint.id);
  };
  const operateInput = (
    complaintId: string,
    operation: string,
    expectedVersion: number,
    overrides: Record<string, unknown> = {},
  ) => ({
    complaintId,
    operation,
    expectedVersion,
    idempotencyKey: `idem-${operation}-${expectedVersion}-key-0001`,
    reason: null,
    investigatorId: null,
    findings: null,
    evidence: [],
    resolutionProposal: null,
    ...overrides,
  });
  return {
    service,
    repository,
    complaints,
    duplicateKeys,
    histories,
    receipts,
    operationalRecords,
    createInput,
    create,
    operateInput,
    setAuthorization(value: boolean) {
      authorizationAllowed = value;
    },
    setWrongActionGrant(value: boolean) {
      wrongActionGrant = value;
    },
    setRecordAuthorized(value: boolean) {
      recordAuthorized = value;
    },
    setGrantDescription(value: boolean) {
      grantDescription = value;
    },
    setAudience(value: typeof activeAudience) {
      activeAudience = value;
    },
    setEligibility(value: boolean) {
      eligibilityAllowed = value;
    },
    setDeadline(value: boolean) {
      deadlineAllowed = value;
    },
    setPolicyAvailable(value: boolean) {
      dependencies.policy = value ? policy : null;
    },
    setProjectionAvailable(value: boolean) {
      const next = { ...dependencies.projections };
      if (value) next[activeAudience] = projections[activeAudience];
      else delete next[activeAudience];
      dependencies.projections = next;
    },
    setReferencesValid(value: boolean) {
      referencesValid = value;
    },
    setEvidenceMode(value: typeof evidenceMode) {
      evidenceMode = value;
    },
    failNextCommit() {
      failNextCommit = true;
    },
    failCreateAfterPartial() {
      failCreateAfterPartial = true;
    },
    failOperationAfterPartial() {
      failOperationAfterPartial = true;
    },
    corruptHistory(id: string) {
      (histories.get(id)![0]!.payload as Record<string, unknown>).state = "closed";
    },
    getLastEvidenceAuthorizationRevision() {
      return lastEvidenceAuthorizationRevision;
    },
    loseNextOperationResponse() {
      loseNextOperationResponse = true;
    },
  };
}

describe("goods complaints", () => {
  it("validates inputs and rejects sensitive/raw evidence fields", async () => {
    const h = harness();
    expect((await h.service.create({ ...h.createInput(), image: "raw" })).ok).toBe(false);
    expect((await h.service.create({ ...h.createInput(), references: [] })).ok).toBe(false);
    const complaintId = await h.create();
    expect(
      await h.service.operate(
        h.operateInput(complaintId, "review-evidence", 1, {
          evidence: [{ kind: "proof", id: "proof-1", plaintextSecret: "synthetic" }],
        }),
      ),
    ).toMatchObject({ ok: false, code: "INVALID_INPUT" });
  });

  it("supports every category and fails closed on missing policy, eligibility, or deadline", async () => {
    const categories = [
      "lost-goods",
      "damaged-goods",
      "missing-goods",
      "quantity-shortage",
      "quantity-excess",
      "incorrect-goods",
      "failed-delivery",
      "pickup-discrepancy",
      "warehouse-discrepancy",
      "transport-incident",
      "custody-incident",
    ];
    for (const [index, category] of categories.entries()) {
      const result = await harness().service.create({
        category,
        description: "Synthetic category coverage.",
        references: [{ kind: "shipment", id: `shipment-${index}` }],
        idempotencyKey: `category-idem-key-${String(index).padStart(4, "0")}`,
      });
      expect(result.ok).toBe(true);
    }
    const h = harness();
    h.setEligibility(false);
    expect(await h.service.create(h.createInput())).toMatchObject({
      ok: false,
      code: "NOT_ELIGIBLE",
    });
    h.setEligibility(true);
    h.setDeadline(false);
    expect(await h.service.create(h.createInput())).toMatchObject({
      ok: false,
      code: "DEADLINE_EXPIRED",
    });
    h.setDeadline(true);
    h.setPolicyAvailable(false);
    expect(await h.service.create(h.createInput())).toMatchObject({
      ok: false,
      code: "POLICY_UNAVAILABLE",
    });
  });

  it("requires authorization and a trusted linked-record resolution", async () => {
    const h = harness();
    h.setAuthorization(false);
    expect(await h.service.create(h.createInput())).toMatchObject({ ok: false });
    h.setAuthorization(true);
    h.setReferencesValid(false);
    expect(await h.service.create(h.createInput())).toMatchObject({
      ok: false,
      code: "COMPLAINT_UNAVAILABLE",
    });
  });

  it("validates successful booking, trip, pickup, receiving, and custody links", async () => {
    for (const kind of ["booking", "trip", "pickup", "receiving", "custody"] as const) {
      const h = harness();
      const result = await h.service.create({
        category: "pickup-discrepancy",
        description: "Synthetic linked-record coverage.",
        references: [{ kind, id: `${kind}-record-1` }],
        idempotencyKey: `valid-linkage-${kind}-key-0001`,
      });
      expect(result.ok).toBe(true);
      expect(h.complaints.size).toBe(1);
    }
  });

  it("rejects wrong-action grants for create, operation, and retrieval", async () => {
    const h = harness();
    h.setWrongActionGrant(true);
    expect(await h.service.create(h.createInput())).toMatchObject({
      ok: false,
      code: "COMPLAINT_UNAVAILABLE",
    });
    expect(h.complaints.size).toBe(0);
    h.setWrongActionGrant(false);
    const id = await h.create();
    h.setWrongActionGrant(true);
    expect(await h.service.operate(h.operateInput(id, "review", 1))).toMatchObject({
      ok: false,
      code: "COMPLAINT_UNAVAILABLE",
    });
    expect(await h.service.get({ complaintId: id })).toMatchObject({
      ok: false,
      code: "COMPLAINT_UNAVAILABLE",
    });
    expect(h.histories.get(id)).toHaveLength(1);
  });

  it("prevents duplicate complaints and supports idempotent replay/conflict detection", async () => {
    const h = harness();
    const complaintId = await h.create();
    h.setAudience("customer");
    expect(await h.service.create(h.createInput())).toMatchObject({
      ok: true,
      replayed: true,
      complaint: { id: complaintId, version: 1 },
    });
    expect(await h.service.create(h.createInput())).not.toHaveProperty("complaint.description");
    expect(await h.service.create(h.createInput("different-key-idem-0001"))).toMatchObject({
      ok: false,
      code: "DUPLICATE",
    });
    expect(
      await h.service.create(h.createInput("create-key-idem-0001", "lost-goods")),
    ).toMatchObject({
      ok: false,
      code: "IDEMPOTENCY_CONFLICT",
    });
  });

  it("keeps findings separate from resolution decisions and does not mutate operations or balances", async () => {
    const h = harness();
    const id = await h.create();
    expect(
      await h.service.operate(
        h.operateInput(id, "record-findings", 1, { findings: "Seal damaged before receipt." }),
      ),
    ).toMatchObject({ ok: true, complaint: { version: 2 } });
    const detail = await h.service.get({ complaintId: id });
    expect(detail.ok && (detail.complaint.history as Record<string, unknown>[])[1]).toMatchObject({
      investigationFindings: "Seal damaged before receipt.",
      status: "open",
    });
    expect(
      await h.service.operate(
        h.operateInput(id, "propose-resolution", 2, { resolutionProposal: "Close after review." }),
      ),
    ).toMatchObject({ ok: true, complaint: { version: 3 } });
    expect(await h.service.operate(h.operateInput(id, "approve-resolution", 3))).toMatchObject({
      ok: true,
      complaint: { version: 4 },
    });
    expect(h.operationalRecords).toEqual({
      shipmentStatus: "in-transit",
      custody: "driver",
      balance: "unchanged",
    });
    expect(h.histories.get(id)![1]!.payload).not.toHaveProperty("decision");
    expect(h.histories.get(id)![3]!.payload).toMatchObject({ decision: "approved" });
  });

  it("requires reasons for reassignment, escalation, rejection, and reopening", async () => {
    const h = harness();
    const id = await h.create();
    await h.service.operate(
      h.operateInput(id, "assign-investigator", 1, { investigatorId: "agent-1" }),
    );
    expect(
      await h.service.operate(
        h.operateInput(id, "assign-investigator", 2, { investigatorId: "agent-2" }),
      ),
    ).toMatchObject({ ok: false, code: "INVALID_INPUT" });
    expect(
      await h.service.operate(
        h.operateInput(id, "assign-investigator", 2, {
          investigatorId: "agent-2",
          reason: "Investigator unavailable.",
        }),
      ),
    ).toMatchObject({ ok: true, complaint: { version: 3 } });
    expect(await h.service.operate(h.operateInput(id, "escalate", 2))).toMatchObject({
      ok: false,
      code: "INVALID_INPUT",
    });
    await h.service.operate(
      h.operateInput(id, "propose-resolution", 3, { resolutionProposal: "Review completed." }),
    );
    expect(await h.service.operate(h.operateInput(id, "reject-resolution", 4))).toMatchObject({
      ok: false,
      code: "INVALID_INPUT",
    });
    await h.service.operate(h.operateInput(id, "approve-resolution", 4));
    await h.service.operate(h.operateInput(id, "close", 5));
    expect(await h.service.operate(h.operateInput(id, "reopen", 6))).toMatchObject({
      ok: false,
      code: "INVALID_INPUT",
    });
    expect(
      await h.service.operate(h.operateInput(id, "reopen", 6, { reason: "New evidence arrived." })),
    ).toMatchObject({ ok: true, complaint: { version: 7 } });
  });

  it("supports policy-authorized escalation with a reason", async () => {
    const h = harness();
    const id = await h.create();
    expect(
      await h.service.operate(
        h.operateInput(id, "escalate", 1, {
          reason: "Requires specialist review.",
        }),
      ),
    ).toMatchObject({ ok: true, complaint: { version: 2 } });
    expect(h.histories.get(id)![1]!.payload).toMatchObject({ state: "escalated" });
  });

  it("records a resolution rejection without calculating compensation", async () => {
    const h = harness();
    const id = await h.create();
    await h.service.operate(
      h.operateInput(id, "propose-resolution", 1, {
        resolutionProposal: "Close after review.",
      }),
    );
    expect(
      await h.service.operate(
        h.operateInput(id, "reject-resolution", 2, {
          reason: "The proposal lacks supporting evidence.",
        }),
      ),
    ).toMatchObject({ ok: true, complaint: { version: 3 } });
    const result = await h.service.history({ complaintId: id });
    expect(result.ok && result.history[2]).toMatchObject({
      decision: "rejected",
      status: "escalated",
    });
    expect(result.ok && result.history[2]).not.toHaveProperty("compensation");
  });

  it("validates evidence linkage and integrity through the injected verifier", async () => {
    const h = harness();
    const id = await h.create();
    h.setEvidenceMode("invalid");
    expect(
      await h.service.operate(
        h.operateInput(id, "review-evidence", 1, {
          evidence: [{ kind: "delivery", id: "proof-1" }],
        }),
      ),
    ).toMatchObject({ ok: false, code: "EVIDENCE_INVALID" });
    h.setEvidenceMode("unrelated");
    expect(
      await h.service.operate(
        h.operateInput(id, "review-evidence", 1, {
          evidence: [{ kind: "delivery", id: "proof-1" }],
        }),
      ),
    ).toMatchObject({ ok: false, code: "EVIDENCE_INVALID" });
    h.setEvidenceMode("unauthorized");
    expect(
      await h.service.operate(
        h.operateInput(id, "review-evidence", 1, {
          evidence: [{ kind: "delivery", id: "proof-1" }],
        }),
      ),
    ).toMatchObject({ ok: false, code: "EVIDENCE_INVALID" });
    h.setEvidenceMode("wrong-auth-revision");
    expect(
      await h.service.operate(
        h.operateInput(id, "review-evidence", 1, {
          evidence: [{ kind: "delivery", id: "proof-1" }],
        }),
      ),
    ).toMatchObject({ ok: false, code: "EVIDENCE_INVALID" });
    h.setEvidenceMode("cross-complaint");
    expect(
      await h.service.operate(
        h.operateInput(id, "review-evidence", 1, {
          evidence: [{ kind: "delivery", id: "proof-1" }],
        }),
      ),
    ).toMatchObject({ ok: false, code: "EVIDENCE_INVALID" });
    h.setEvidenceMode("valid");
    for (const [index, kind] of [
      "proof",
      "inspection",
      "delivery",
      "receiving",
      "handover",
    ].entries()) {
      expect(
        await h.service.operate(
          h.operateInput(id, "review-evidence", index + 1, {
            evidence: [{ kind, id: `${kind}-evidence-${index}` }],
          }),
        ),
      ).toMatchObject({ ok: true });
      expect(h.getLastEvidenceAuthorizationRevision()).toBe("auth-rev-1");
    }
  });

  it("rejects invalid transitions and stale optimistic versions", async () => {
    const h = harness();
    const id = await h.create();
    expect(await h.service.operate(h.operateInput(id, "close", 1))).toMatchObject({
      ok: false,
      code: "NOT_ALLOWED",
    });
    await h.service.operate(h.operateInput(id, "review", 1));
    expect(
      await h.service.operate(
        h.operateInput(id, "escalate", 1, { reason: "Needs specialist review." }),
      ),
    ).toMatchObject({ ok: false, code: "CONFLICT" });
  });

  it("allows only one concurrent operation at a complaint version", async () => {
    const h = harness();
    const id = await h.create();
    const first = h.operateInput(id, "review", 1, {
      idempotencyKey: "concurrent-operation-key-01",
    });
    const second = h.operateInput(id, "review", 1, {
      idempotencyKey: "concurrent-operation-key-02",
    });
    const results = await Promise.all([h.service.operate(first), h.service.operate(second)]);
    expect(results.filter((result) => result.ok)).toHaveLength(1);
    expect(results).toContainEqual({ ok: false, code: "CONFLICT" });
    expect(h.histories.get(id)).toHaveLength(2);
  });

  it("keeps history append-only and fails closed on persistence errors", async () => {
    const h = harness();
    const id = await h.create();
    const before = structuredClone(h.histories.get(id)!);
    h.failNextCommit();
    expect(
      await h.service.create(h.createInput("another-key-idem-0001", "lost-goods")),
    ).toMatchObject({
      ok: false,
    });
    await h.service.operate(h.operateInput(id, "review", 1));
    expect(h.histories.get(id)!.slice(0, 1)).toEqual(before);
    expect(await h.service.history({ complaintId: id })).toMatchObject({ ok: true });
  });

  it("rolls back partial create and operation writes atomically", async () => {
    const h = harness();
    h.failCreateAfterPartial();
    expect(await h.service.create(h.createInput())).toMatchObject({
      ok: false,
      code: "COMPLAINT_UNAVAILABLE",
    });
    expect(h.complaints.size).toBe(0);
    expect(h.duplicateKeys.size).toBe(0);
    expect(h.histories.size).toBe(0);
    expect(h.receipts.size).toBe(0);

    const id = await h.create();
    const operation = h.operateInput(id, "review", 1);
    h.failOperationAfterPartial();
    expect(await h.service.operate(operation)).toMatchObject({
      ok: false,
      code: "COMPLAINT_UNAVAILABLE",
    });
    expect(h.complaints.get(id)!.version).toBe(1);
    expect(h.histories.get(id)).toHaveLength(1);
    expect(h.receipts.size).toBe(1);
    expect(await h.service.operate(operation)).toMatchObject({
      ok: true,
      complaint: { version: 2 },
    });
  });

  it("rejects corrupted stored history before returning complaint data", async () => {
    const h = harness();
    const id = await h.create();
    h.corruptHistory(id);
    expect(await h.service.get({ complaintId: id })).toMatchObject({
      ok: false,
      code: "COMPLAINT_UNAVAILABLE",
    });
    expect(await h.service.history({ complaintId: id })).toMatchObject({
      ok: false,
      code: "COMPLAINT_UNAVAILABLE",
    });
  });

  it("recovers a committed operation after the response is lost", async () => {
    const h = harness();
    const id = await h.create();
    const request = h.operateInput(id, "review", 1);
    h.loseNextOperationResponse();
    expect(await h.service.operate(request)).toMatchObject({ ok: false });
    h.setAudience("customer");
    const replay = await h.service.operate(request);
    expect(replay).toMatchObject({
      ok: true,
      replayed: true,
      complaint: { version: 2 },
    });
    expect(replay.ok && replay.complaint).not.toHaveProperty("description");
    expect(replay.ok && replay.complaint).not.toHaveProperty("history");
    expect(h.histories.get(id)).toHaveLength(2);
  });

  it("does not reveal whether an unauthorized complaint exists", async () => {
    const h = harness();
    const id = await h.create();
    h.setAuthorization(false);
    expect(await h.service.get({ complaintId: id })).toMatchObject({
      ok: false,
      code: "COMPLAINT_UNAVAILABLE",
    });
    expect(await h.service.get({ complaintId: "missing-complaint" })).toMatchObject({
      ok: false,
      code: "COMPLAINT_UNAVAILABLE",
    });
  });

  it("intersects audience projection policies with trusted field and record grants", async () => {
    const missingProjection = harness();
    missingProjection.setProjectionAvailable(false);
    expect(await missingProjection.service.create(missingProjection.createInput())).toMatchObject({
      ok: false,
      code: "COMPLAINT_UNAVAILABLE",
    });
    expect(missingProjection.complaints.size).toBe(0);

    const h = harness();
    const id = await h.create();
    await h.service.operate(
      h.operateInput(id, "review-evidence", 1, {
        evidence: [{ kind: "proof", id: "restricted-proof-reference" }],
      }),
    );
    await h.service.operate(
      h.operateInput(id, "record-findings", 2, { findings: "Restricted investigation note." }),
    );

    h.setAudience("operations");
    const operationsView = await h.service.get({ complaintId: id });
    expect(operationsView.ok).toBe(true);
    const operationsHistory = operationsView.ok
      ? (operationsView.complaint.history as Record<string, unknown>[])
      : [];
    expect(operationsHistory[2]).toHaveProperty(
      "investigationFindings",
      "Restricted investigation note.",
    );
    expect(operationsHistory[1]).toHaveProperty("evidenceReferences");
    expect(operationsHistory[1]).not.toHaveProperty("actor");
    expect(operationsHistory[1]).not.toHaveProperty("authorizationRevision");
    expect(operationsHistory[1]).not.toHaveProperty("integrityDigest");
    expect(operationsView.ok && operationsView.complaint).not.toHaveProperty("complainant");

    for (const audience of [
      "customer",
      "provider",
      "driver",
      "delivery-agent",
      "warehouse",
    ] as const) {
      h.setAudience(audience);
      const view = await h.service.get({ complaintId: id });
      expect(view.ok).toBe(true);
      expect(view.ok && view.complaint).not.toHaveProperty("complainant");
      expect(view.ok && view.complaint).not.toHaveProperty("investigationFindings");
      const audienceHistory = view.ok ? view.complaint.history : undefined;
      if (Array.isArray(audienceHistory)) {
        expect(audienceHistory.some((event) => "investigationFindings" in event)).toBe(false);
        expect(audienceHistory.some((event) => "evidenceReferences" in event)).toBe(false);
        expect(
          audienceHistory.some((event) => "actor" in event || "authorizationRevision" in event),
        ).toBe(false);
      }
      if (audience !== "customer")
        expect(view.ok && view.complaint).not.toHaveProperty("description");
      if (audience !== "warehouse")
        expect(view.ok && view.complaint).not.toHaveProperty("linkedReferences");
    }

    h.setAudience("customer");
    h.setGrantDescription(false);
    const fieldDenied = await h.service.get({ complaintId: id });
    expect(fieldDenied.ok && fieldDenied.complaint).not.toHaveProperty("description");

    h.setGrantDescription(true);
    h.setProjectionAvailable(false);
    expect(await h.service.get({ complaintId: id })).toMatchObject({
      ok: false,
      code: "COMPLAINT_UNAVAILABLE",
    });

    h.setProjectionAvailable(true);
    h.setRecordAuthorized(false);
    expect(await h.service.get({ complaintId: id })).toMatchObject({
      ok: false,
      code: "COMPLAINT_UNAVAILABLE",
    });
  });
});
