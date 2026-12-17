import { z } from "zod";

import {
  complaintAudienceSchema,
  complaintEvidenceHandleSchema,
  complaintOperationInputSchema,
  complaintOperationSchema,
  complaintProjectionFieldSchema,
  complaintHistoryEventSchema,
  goodsComplaintInputSchema,
  goodsComplaintSchema,
  orderComplaintHistory,
  validateGoodsComplaintPolicy,
  validateComplaintProjectionPolicy,
  type ComplaintHistoryEvent,
  type ComplaintOperationInput,
  type ComplaintProjectionPolicy,
  type GoodsComplaint,
  type GoodsComplaintInput,
  type GoodsComplaintPolicy,
} from "../domain/goods-complaint";
import { shipmentIdempotencyKeySchema } from "../domain/logistics";
import {
  validateShipmentActor,
  type TrustedShipmentActorContext,
} from "../domain/logistics-contracts";
import {
  trackingActorSchema,
  trackingIdentifierSchema as id,
  trackingTimestampSchema as timestamp,
} from "../domain/logistics-tracking";

type Actor = z.output<typeof trackingActorSchema>;
const scopeSchema = z.strictObject({
  actor: trackingActorSchema,
  operation: id,
  key: shipmentIdempotencyKeySchema,
});
export type GoodsComplaintScope = z.output<typeof scopeSchema>;
const receiptSchema = z.strictObject({
  scope: scopeSchema,
  canonicalRequest: z.string().min(1),
  complaintId: id,
  resultVersion: z.number().int().positive(),
});
const verifiedEvidenceSchema = z.array(
  z.strictObject({
    kind: complaintEvidenceHandleSchema.shape.kind,
    id,
    revision: id,
    integrityDigest: z.string().regex(/^[a-f0-9]{64}$/),
    complaintId: id,
    operation: complaintOperationSchema,
    actor: trackingActorSchema,
    authorizationRevision: id,
  }),
);
export type GoodsComplaintReceipt = z.output<typeof receiptSchema>;
const grantSchema = z
  .strictObject({
    action: z.union([z.literal("create"), z.literal("read"), complaintOperationSchema]),
    audience: complaintAudienceSchema,
    revision: id,
    complaintIds: z.array(id),
    allowedFields: z.array(complaintProjectionFieldSchema).min(2),
    allowedHistoryOperations: z.array(z.union([z.literal("registered"), complaintOperationSchema])),
    allowedHistoryFields: z.array(complaintProjectionFieldSchema),
  })
  .refine(
    (grant) =>
      new Set(grant.complaintIds).size === grant.complaintIds.length &&
      new Set(grant.allowedFields).size === grant.allowedFields.length &&
      new Set(grant.allowedHistoryOperations).size === grant.allowedHistoryOperations.length &&
      new Set(grant.allowedHistoryFields).size === grant.allowedHistoryFields.length,
  );
export type GoodsComplaintGrant = z.output<typeof grantSchema>;
export type ComplaintProjection = Record<string, unknown>;
const verifiedReferencesSchema = z
  .array(
    z.strictObject({
      kind: z.enum(["booking", "shipment", "trip", "pickup", "receiving", "custody"]),
      id,
      revision: id,
    }),
  )
  .min(1)
  .max(12);
type VerifiedReference = z.output<typeof verifiedReferencesSchema>[number];

export type GoodsComplaintCommit = {
  complaint: GoodsComplaint;
  initialHistory: ComplaintHistoryEvent;
  authorization: { actor: Actor; grant: GoodsComplaintGrant };
  verifiedReferences: VerifiedReference[];
  duplicateKey: string | null;
  audit: {
    complaintId: string;
    actor: Actor;
    action: "create";
    authorizationRevision: string;
    recordedAt: string;
  };
  receipt: GoodsComplaintReceipt;
};
export type ComplaintEvidence = {
  // Private verified gateway result for commit only. Never copy this complete
  // attestation into projected history, audit text, or notification payloads.
  kind: ComplaintOperationInput["evidence"][number]["kind"];
  id: string;
  revision: string;
  integrityDigest: string;
  complaintId: string;
  operation: ComplaintOperationInput["operation"];
  actor: Actor;
  authorizationRevision: string;
};
export type GoodsComplaintOperationCommit = {
  expected: GoodsComplaint;
  authorization: { actor: Actor; grant: GoodsComplaintGrant };
  operation: ComplaintOperationInput["operation"];
  nextVersion: number;
  nextState: string;
  event: ComplaintHistoryEvent;
  evidence: ComplaintEvidence[];
  audit: {
    complaintId: string;
    actor: Actor;
    action: ComplaintOperationInput["operation"];
    authorizationRevision: string;
    recordedAt: string;
  };
  receipt: GoodsComplaintReceipt;
  notificationIntents: {
    complaintId: string;
    sequence: number;
    templateKey: string;
    policyVersion: string;
  }[];
};
export type GoodsComplaintCommitResult =
  | { kind: "created" | "existing"; receipt: GoodsComplaintReceipt }
  | { kind: "conflict" | "denied" | "duplicate" | "missing" | "id-collision" };
export interface GoodsComplaintRepository {
  findReceipt(scope: GoodsComplaintScope): Promise<GoodsComplaintReceipt | null>;
  findDuplicate(duplicateKey: string): Promise<GoodsComplaint | null>;
  // Atomic create: recheck authorization/reference/eligibility/deadline revisions;
  // enforce unique reference, IDs, scoped receipt and duplicate key; append
  // complaint + initial history + audit + receipt or write nothing. This command
  // must never mutate booking, shipment, trip, custody, evidence or balances.
  commit(command: GoodsComplaintCommit): Promise<GoodsComplaintCommitResult>;
  // Atomic compare-and-append: recheck authorization and evidence revisions,
  // compare expected complaint version, append event/audit/outbox/receipt or none.
  commitOperation(command: GoodsComplaintOperationCommit): Promise<GoodsComplaintCommitResult>;
  resolve(complaintId: string): Promise<GoodsComplaint | null>;
  history(complaintId: string, expectedVersion: number): Promise<readonly ComplaintHistoryEvent[]>;
}
export type GoodsComplaintDependencies = {
  policy: GoodsComplaintPolicy | null;
  projections: Partial<Record<z.output<typeof complaintAudienceSchema>, ComplaintProjectionPolicy>>;
  identity: { getActor(): Promise<TrustedShipmentActorContext | null> };
  authorization: {
    authorize(input: {
      actor: Actor | null;
      action: "create" | "read" | z.output<typeof complaintOperationSchema>;
      complaint: GoodsComplaint | null;
      policyVersion: string;
    }): Promise<GoodsComplaintGrant | null>;
  };
  references: {
    validate(input: {
      references: GoodsComplaintInput["references"];
      actor: Actor;
    }): Promise<unknown>;
  };
  eligibility: {
    evaluate(input: {
      actor: Actor;
      category: GoodsComplaintInput["category"];
      references: VerifiedReference[];
      policy: GoodsComplaintPolicy;
      now: string;
    }): Promise<{ eligible: boolean; policyVersion: string; revision: string }>;
  };
  deadlines: {
    evaluate(input: {
      category: GoodsComplaintInput["category"];
      references: VerifiedReference[];
      policy: GoodsComplaintPolicy;
      now: string;
    }): Promise<{ eligible: boolean; policyVersion: string; revision: string }>;
  };
  duplicates: {
    key(input: {
      actor: Actor;
      request: GoodsComplaintInput;
      references: VerifiedReference[];
      policy: GoodsComplaintPolicy;
    }): Promise<string | null>;
  };
  evidence: {
    verify(input: {
      complaint: GoodsComplaint;
      actor: Actor;
      authorizationRevision: string;
      handles: ComplaintOperationInput["evidence"];
      operation: ComplaintOperationInput["operation"];
    }): Promise<unknown>;
  };
  repository: GoodsComplaintRepository;
  identifiers: {
    generateComplaintId(): Promise<string>;
    generateComplaintReference(): Promise<string>;
  };
  clock: { now(): string };
};
type ErrorCode =
  | "INVALID_INPUT"
  | "POLICY_UNAVAILABLE"
  | "COMPLAINT_UNAVAILABLE"
  | "NOT_ALLOWED"
  | "NOT_ELIGIBLE"
  | "DEADLINE_EXPIRED"
  | "CONFLICT"
  | "DUPLICATE"
  | "IDEMPOTENCY_CONFLICT"
  | "EVIDENCE_INVALID";
type Failure = { ok: false; code: ErrorCode };
class ComplaintFailure extends Error {
  constructor(readonly code: ErrorCode) {
    super(code);
  }
}
function fail(code: ErrorCode): never {
  throw new ComplaintFailure(code);
}
function failure(error: unknown): Failure {
  return {
    ok: false,
    code: error instanceof ComplaintFailure ? error.code : "COMPLAINT_UNAVAILABLE",
  };
}

export function createGoodsComplaintService(deps: GoodsComplaintDependencies) {
  function policy() {
    try {
      return validateGoodsComplaintPolicy(deps.policy);
    } catch {
      return fail("POLICY_UNAVAILABLE");
    }
  }
  function projection(grant: GoodsComplaintGrant) {
    try {
      const candidate = deps.projections?.[grant.audience];
      const configured = validateComplaintProjectionPolicy(candidate);
      if (configured.audience !== grant.audience) fail("COMPLAINT_UNAVAILABLE");
      const fields = configured.fields.filter((field) => grant.allowedFields.includes(field));
      const historyOperations = configured.historyOperations.filter((operation) =>
        grant.allowedHistoryOperations.includes(operation),
      );
      const historyFields = configured.historyFields.filter(
        (field) => grant.allowedHistoryFields.includes(field) && fields.includes(field),
      );
      if (!fields.includes("id") || !fields.includes("version")) fail("COMPLAINT_UNAVAILABLE");
      return { fields, historyOperations, historyFields };
    } catch {
      return fail("COMPLAINT_UNAVAILABLE");
    }
  }
  function projectStub(idValue: string, version: number, grant: GoodsComplaintGrant) {
    projection(grant);
    return { id: idValue, version };
  }
  function projectComplaint(
    complaint: GoodsComplaint,
    history: readonly ComplaintHistoryEvent[],
    grant: GoodsComplaintGrant,
  ): ComplaintProjection {
    const permissions = projection(grant);
    const output: ComplaintProjection = {};
    if (permissions.fields.includes("id")) output.id = complaint.id;
    if (permissions.fields.includes("reference")) output.reference = complaint.reference;
    if (permissions.fields.includes("category")) output.category = complaint.category;
    if (permissions.fields.includes("description")) output.description = complaint.description;
    if (permissions.fields.includes("createdAt")) output.createdAt = complaint.createdAt;
    if (permissions.fields.includes("version")) output.version = complaint.version;
    if (permissions.fields.includes("linkedReferences"))
      output.linkedReferences = complaint.references.map(({ kind, id: referenceId }) => ({
        kind,
        id: referenceId,
      }));
    const latest = history[history.length - 1];
    if (permissions.fields.includes("status") && latest) output.status = latest.payload.state;
    if (permissions.fields.includes("history")) {
      output.history = history
        .filter((event) =>
          permissions.historyOperations.some((operation) => operation === event.kind),
        )
        .map((event) => {
          const projected: Record<string, unknown> = {
            sequence: event.sequence,
            operation: event.kind,
            recordedAt: event.recordedAt,
          };
          if (permissions.fields.includes("status")) projected.status = event.payload.state;
          const fieldMap = [
            ["investigationFindings", "findings"],
            ["resolutionProposal", "resolutionProposal"],
            ["evidenceReferences", "evidence"],
            ["investigatorId", "investigatorId"],
            ["reason", "reason"],
            ["decision", "decision"],
          ] as const;
          for (const [allowedField, sourceKey] of fieldMap) {
            if (
              permissions.fields.includes(allowedField) &&
              permissions.historyFields.includes(allowedField) &&
              Object.hasOwn(event.payload, sourceKey)
            )
              projected[allowedField] = event.payload[sourceKey];
          }
          if (
            event.kind === "registered" &&
            permissions.fields.includes("category") &&
            permissions.historyFields.includes("category") &&
            Object.hasOwn(event.payload, "category")
          )
            projected.category = event.payload.category;
          return projected;
        });
    }
    return output;
  }
  async function actor(): Promise<Actor> {
    const context = await deps.identity.getActor();
    if (!context) fail("COMPLAINT_UNAVAILABLE");
    try {
      return validateShipmentActor(
        context.kind === "USER"
          ? { kind: "USER", userId: context.authenticatedUserId }
          : { kind: "SYSTEM", serviceId: context.executingServiceId },
        context,
      );
    } catch {
      return fail("COMPLAINT_UNAVAILABLE");
    }
  }
  function receipt(
    input: unknown,
    scope: GoodsComplaintScope,
    canonical: string,
    replayed: boolean,
  ) {
    const parsed = receiptSchema.safeParse(input);
    if (!parsed.success || JSON.stringify(parsed.data.scope) !== JSON.stringify(scope))
      fail("COMPLAINT_UNAVAILABLE");
    if (parsed.data.canonicalRequest !== canonical) fail("IDEMPOTENCY_CONFLICT");
    return {
      ok: true as const,
      replayed,
      complaintId: parsed.data.complaintId,
      version: parsed.data.resultVersion,
    };
  }
  const service = {
    async create(
      input: unknown,
    ): Promise<{ ok: true; replayed: boolean; complaint: ComplaintProjection } | Failure> {
      try {
        const p = policy();
        const parsed = goodsComplaintInputSchema.safeParse(input);
        if (!parsed.success) fail("INVALID_INPUT");
        const request = parsed.data;
        if (!p.allowedCategories.includes(request.category)) fail("NOT_ALLOWED");
        const trustedActor = await actor();
        const scope = scopeSchema.parse({
          actor: trustedActor,
          operation: "goods-complaint.create.v1",
          key: request.idempotencyKey,
        });
        const canonical = JSON.stringify({
          contract: "goods-complaint-create-v1",
          policyVersion: p.version,
          category: request.category,
          description: request.description,
          references: request.references,
        });
        const grant = grantSchema.safeParse(
          await deps.authorization.authorize({
            actor: trustedActor,
            action: "create",
            complaint: null,
            policyVersion: p.version,
          }),
        );
        if (!grant.success || grant.data.action !== "create") fail("COMPLAINT_UNAVAILABLE");
        projection(grant.data);
        const prior = await deps.repository.findReceipt(scope);
        if (prior) {
          const replay = receipt(prior, scope, canonical, true);
          return {
            ok: true,
            replayed: true,
            complaint: projectStub(replay.complaintId, replay.version, grant.data),
          };
        }
        const now = timestamp.parse(deps.clock.now());
        const references = verifiedReferencesSchema.safeParse(
          await deps.references.validate({ references: request.references, actor: trustedActor }),
        );
        if (
          !references.success ||
          references.data.length !== request.references.length ||
          new Set(references.data.map((r) => `${r.kind}:${r.id}`)).size !==
            request.references.length
        )
          fail("COMPLAINT_UNAVAILABLE");
        const [eligible, deadline, duplicateKey] = await Promise.all([
          deps.eligibility.evaluate({
            actor: trustedActor,
            category: request.category,
            references: references.data,
            policy: p,
            now,
          }),
          deps.deadlines.evaluate({
            category: request.category,
            references: references.data,
            policy: p,
            now,
          }),
          deps.duplicates.key({
            actor: trustedActor,
            request,
            references: references.data,
            policy: p,
          }),
        ]);
        if (eligible.policyVersion !== p.version || !id.safeParse(eligible.revision).success)
          fail("COMPLAINT_UNAVAILABLE");
        if (deadline.policyVersion !== p.version || !id.safeParse(deadline.revision).success)
          fail("COMPLAINT_UNAVAILABLE");
        if (!eligible.eligible) fail("NOT_ELIGIBLE");
        if (!deadline.eligible) fail("DEADLINE_EXPIRED");
        if (duplicateKey !== null && !id.safeParse(duplicateKey).success)
          fail("COMPLAINT_UNAVAILABLE");
        if (duplicateKey !== null && (await deps.repository.findDuplicate(duplicateKey)))
          fail("DUPLICATE");
        const complaintId = await deps.identifiers.generateComplaintId();
        const complaint = goodsComplaintSchema.parse({
          id: complaintId,
          reference: await deps.identifiers.generateComplaintReference(),
          category: request.category,
          description: request.description,
          references: request.references,
          createdAt: now,
          complainant: trustedActor,
          version: 1,
          policyVersion: p.version,
        });
        const initialHistory = complaintHistoryEventSchema.parse({
          complaintId,
          sequence: 1,
          kind: "registered",
          occurredAt: now,
          recordedAt: now,
          actor: trustedActor,
          payload: { state: p.initialLifecycleState, category: request.category },
        });
        orderComplaintHistory([initialHistory], complaintId, p, now);
        const command: GoodsComplaintCommit = {
          complaint,
          initialHistory,
          authorization: { actor: trustedActor, grant: grant.data },
          verifiedReferences: references.data,
          duplicateKey,
          audit: {
            complaintId,
            actor: trustedActor,
            action: "create",
            authorizationRevision: grant.data.revision,
            recordedAt: now,
          },
          receipt: { scope, canonicalRequest: canonical, complaintId, resultVersion: 1 },
        };
        const committed = await deps.repository.commit(structuredClone(command));
        if (committed.kind === "conflict") fail("CONFLICT");
        if (committed.kind === "duplicate") fail("DUPLICATE");
        if (committed.kind !== "created" && committed.kind !== "existing")
          fail("COMPLAINT_UNAVAILABLE");
        const result = receipt(committed.receipt, scope, canonical, committed.kind === "existing");
        return {
          ok: true,
          replayed: result.replayed,
          complaint: projectStub(result.complaintId, result.version, grant.data),
        };
      } catch (error) {
        return failure(error);
      }
    },
    async operate(
      input: unknown,
    ): Promise<{ ok: true; replayed: boolean; complaint: ComplaintProjection } | Failure> {
      try {
        const p = policy();
        const parsed = complaintOperationInputSchema.safeParse(input);
        if (!parsed.success) fail("INVALID_INPUT");
        const request = parsed.data;
        const rule = p.operations.find((candidate) => candidate.operation === request.operation);
        if (!rule) fail("NOT_ALLOWED");
        if (
          ["escalate", "reject-resolution", "reopen"].includes(request.operation) &&
          !request.reason
        )
          fail("INVALID_INPUT");

        const trustedActor = await actor();
        const complaintResult = goodsComplaintSchema.safeParse(
          await deps.repository.resolve(request.complaintId),
        );
        if (
          !complaintResult.success ||
          complaintResult.data.id !== request.complaintId ||
          complaintResult.data.policyVersion !== p.version
        )
          fail("COMPLAINT_UNAVAILABLE");
        const complaint = complaintResult.data;
        const grant = grantSchema.safeParse(
          await deps.authorization.authorize({
            actor: trustedActor,
            action: request.operation,
            complaint,
            policyVersion: p.version,
          }),
        );
        if (
          !grant.success ||
          grant.data.action !== request.operation ||
          !grant.data.complaintIds.includes(complaint.id)
        )
          fail("COMPLAINT_UNAVAILABLE");
        projection(grant.data);

        const scope = scopeSchema.parse({
          actor: trustedActor,
          operation: `goods-complaint.${request.operation}.v1`,
          key: request.idempotencyKey,
        });
        const canonical = JSON.stringify({
          contract: "goods-complaint-operation-v1",
          policyVersion: p.version,
          complaintId: complaint.id,
          operation: request.operation,
          expectedVersion: request.expectedVersion,
          reason: request.reason,
          investigatorId: request.investigatorId,
          findings: request.findings,
          evidence: request.evidence,
          resolutionProposal: request.resolutionProposal,
        });
        const prior = await deps.repository.findReceipt(scope);
        if (prior) {
          const replay = receipt(prior, scope, canonical, true);
          if (replay.version !== request.expectedVersion + 1) fail("COMPLAINT_UNAVAILABLE");
          return {
            ok: true,
            replayed: true,
            complaint: projectStub(replay.complaintId, replay.version, grant.data),
          };
        }

        const now = timestamp.parse(deps.clock.now());
        const history = orderComplaintHistory(
          await deps.repository.history(complaint.id, complaint.version),
          complaint.id,
          p,
          now,
        );
        if (complaint.version !== request.expectedVersion || history.length !== complaint.version)
          fail("CONFLICT");
        const currentState = history[history.length - 1]!.payload.state;
        if (typeof currentState !== "string" || !rule.allowedStates.includes(currentState))
          fail("NOT_ALLOWED");

        if (request.operation === "assign-investigator") {
          const previousInvestigator = [...history]
            .reverse()
            .find((event) => event.payload.operation === "assign-investigator")
            ?.payload.investigatorId;
          if (
            typeof previousInvestigator === "string" &&
            previousInvestigator !== request.investigatorId &&
            !request.reason
          )
            fail("INVALID_INPUT");
        }

        const evidence = verifiedEvidenceSchema.safeParse(
          await deps.evidence.verify({
            complaint,
            actor: trustedActor,
            authorizationRevision: grant.data.revision,
            handles: request.evidence,
            operation: request.operation,
          }),
        );
        if (!evidence.success) fail("EVIDENCE_INVALID");
        const evidenceKeys = evidence.data.map((entry) => `${entry.kind}:${entry.id}`);
        if (
          new Set(evidenceKeys).size !== evidenceKeys.length ||
          evidence.data.length !== request.evidence.length ||
          evidence.data.some(
            (entry) =>
              entry.complaintId !== complaint.id ||
              entry.operation !== request.operation ||
              JSON.stringify(entry.actor) !== JSON.stringify(trustedActor) ||
              entry.authorizationRevision !== grant.data.revision,
          ) ||
          request.evidence.some((handle) => !evidenceKeys.includes(`${handle.kind}:${handle.id}`))
        )
          fail("EVIDENCE_INVALID");

        const nextState = rule.targetState ?? currentState;
        const nextVersion = complaint.version + 1;
        const payload: Record<string, unknown> = {
          state: nextState,
          operation: request.operation,
          reason: request.reason,
        };
        if (request.investigatorId) payload.investigatorId = request.investigatorId;
        if (request.findings) payload.findings = request.findings;
        if (request.resolutionProposal) payload.resolutionProposal = request.resolutionProposal;
        if (evidence.data.length > 0)
          payload.evidence = evidence.data.map(({ kind, id: evidenceId, revision }) => ({
            kind,
            id: evidenceId,
            revision,
          }));
        if (request.operation === "approve-resolution") payload.decision = "approved";
        if (request.operation === "reject-resolution") payload.decision = "rejected";

        const event = complaintHistoryEventSchema.parse({
          complaintId: complaint.id,
          sequence: nextVersion,
          kind: request.operation,
          occurredAt: now,
          recordedAt: now,
          actor: trustedActor,
          payload,
        });
        orderComplaintHistory([...history, event], complaint.id, p, now);
        const receiptValue: GoodsComplaintReceipt = {
          scope,
          canonicalRequest: canonical,
          complaintId: complaint.id,
          resultVersion: nextVersion,
        };
        const committed = await deps.repository.commitOperation({
          expected: complaint,
          authorization: { actor: trustedActor, grant: grant.data },
          operation: request.operation,
          nextVersion,
          nextState,
          event,
          evidence: evidence.data,
          audit: {
            complaintId: complaint.id,
            actor: trustedActor,
            action: request.operation,
            authorizationRevision: grant.data.revision,
            recordedAt: now,
          },
          receipt: receiptValue,
          notificationIntents: rule.notificationTemplates.map((templateKey) => ({
            complaintId: complaint.id,
            sequence: nextVersion,
            templateKey,
            policyVersion: p.version,
          })),
        });
        if (committed.kind === "conflict") fail("CONFLICT");
        if (committed.kind !== "created" && committed.kind !== "existing")
          fail("COMPLAINT_UNAVAILABLE");
        const replay = receipt(committed.receipt, scope, canonical, committed.kind === "existing");
        return {
          ok: true,
          replayed: replay.replayed,
          complaint: projectStub(replay.complaintId, replay.version, grant.data),
        };
      } catch (error) {
        return failure(error);
      }
    },
    async get(input: unknown): Promise<{ ok: true; complaint: ComplaintProjection } | Failure> {
      try {
        const p = policy();
        const parsed = z.strictObject({ complaintId: id }).safeParse(input);
        if (!parsed.success) fail("INVALID_INPUT");
        const complaint = goodsComplaintSchema.safeParse(
          await deps.repository.resolve(parsed.data.complaintId),
        );
        if (!complaint.success || complaint.data.id !== parsed.data.complaintId)
          fail("COMPLAINT_UNAVAILABLE");
        const currentActor = await actor();
        const grant = grantSchema.safeParse(
          await deps.authorization.authorize({
            actor: currentActor,
            action: "read",
            complaint: complaint.data,
            policyVersion: p.version,
          }),
        );
        if (
          !grant.success ||
          grant.data.action !== "read" ||
          !grant.data.complaintIds.includes(complaint.data.id)
        )
          fail("COMPLAINT_UNAVAILABLE");
        const history = orderComplaintHistory(
          await deps.repository.history(complaint.data.id, complaint.data.version),
          complaint.data.id,
          p,
          timestamp.parse(deps.clock.now()),
        );
        if (history.length !== complaint.data.version) fail("COMPLAINT_UNAVAILABLE");
        return {
          ok: true,
          complaint: projectComplaint(complaint.data, history, grant.data),
        };
      } catch (error) {
        return failure(error);
      }
    },
    async history(
      input: unknown,
    ): Promise<{ ok: true; history: Record<string, unknown>[] } | Failure> {
      const result = await service.get(input);
      if (!result.ok) return result;
      if (!Array.isArray(result.complaint.history))
        return failure(new ComplaintFailure("COMPLAINT_UNAVAILABLE"));
      return { ok: true, history: result.complaint.history as Record<string, unknown>[] };
    },
  };
  return service;
}
