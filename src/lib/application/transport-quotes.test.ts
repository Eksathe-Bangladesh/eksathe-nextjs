import { describe, expect, it } from "bun:test";

import { addBdtMoney, type BdtMoney } from "../domain/logistics-pricing";
import type { TransportPricingPolicyInput } from "../domain/transport-pricing";
import {
  createTransportBookingPricingResolution,
  createTransportQuoteService,
} from "./transport-quotes";

const now = "2026-11-01T00:00:00.000Z";
const idemA = "synthetic-quote-idempotency-001";
const idemB = "synthetic-quote-idempotency-002";
const idemC = "synthetic-quote-idempotency-003";

const policy = (
  revision = "policy-revision-1",
  dimensionCombination: "SUM" | "MAX" = "SUM",
  mode: "ESTIMATE" | "FIXED" | "CONFIRMATION_REQUIRED" = "ESTIMATE",
): TransportPricingPolicyInput => ({
  scope: { kind: "DEFAULT" },
  version: "transport-policy-v1",
  revision,
  calculationRevision: "transport-calculation-v1",
  calculation: {
    revision: "transport-calculation-v1",
    formula: "BASE_PLUS_DIMENSIONS_AND_CHARGES",
    dimensionCombination,
    minimumFareBasis: "BASE_AND_DIMENSIONS",
    rounding: "HALF_UP",
  },
  effectiveFrom: "2026-10-01T00:00:00Z",
  effectiveUntil: "2026-12-01T00:00:00Z",
  rules: [
    {
      goodsCategory: "synthetic-goods",
      vehicleCategory: "synthetic-vehicle",
      mode,
      baseFare: { amount: "100", currency: "BDT" },
      minimumFare: { amount: "0", currency: "BDT" },
      distancePricing: { kind: "PER_UNIT", ratePerUnit: { amount: "2.50", currency: "BDT" } },
      weightPricing: { kind: "PER_UNIT", ratePerUnit: { amount: "1.25", currency: "BDT" } },
      deliveryFees: [],
      additionalCharges: [],
    },
  ],
});
const approval = (revision: string) => ({
  status: "APPROVED",
  policyVersion: "transport-policy-v1",
  revision,
  calculationRevision: "transport-calculation-v1",
  approvedBy: "synthetic-admin",
  approvedAt: "2026-10-01T00:00:00Z",
});

type FakeActor = { id: string; kind: "CUSTOMER" | "PROVIDER" | "OPERATIONS" | "SYSTEM" };
function harness(
  options: {
    currentRevision?: string;
    expiresAt?: string;
    deny?: boolean;
    dimensionCombination?: "SUM" | "MAX";
    mode?: "ESTIMATE" | "FIXED" | "CONFIRMATION_REQUIRED";
  } = {},
) {
  const records = new Map<string, any>();
  const receipts = new Map<string, { canonicalPayload: string; result: unknown }>();
  const actors: FakeActor[] = [
    { id: "customer-1", kind: "CUSTOMER" },
    { id: "provider-1", kind: "PROVIDER" },
    { id: "operations-1", kind: "OPERATIONS" },
    { id: "system-1", kind: "SYSTEM" },
    { id: "customer-other", kind: "CUSTOMER" },
    { id: "provider-other", kind: "PROVIDER" },
  ];
  let activeActor = actors[0]!;
  let currentRevision = options.currentRevision ?? "policy-revision-1";
  let currentTime = now;
  let nextQuoteId = 1;
  const service = createTransportQuoteService({
    identity: {
      async getActor() {
        return activeActor;
      },
    },
    authorization: {
      async authorize({ actor, action, bookingId, quote }) {
        if (options.deny) return null;
        if (actor.kind === "CUSTOMER" && actor.id !== (quote?.customerId ?? actor.id)) return null;
        if (
          actor.kind === "PROVIDER" &&
          action !== "SUBMIT_PROVIDER_QUOTE" &&
          action !== "READ_QUOTE"
        )
          return null;
        if (
          actor.kind === "OPERATIONS" &&
          ![
            "APPROVE_PROVIDER_QUOTE",
            "REJECT_PROVIDER_QUOTE",
            "EXPIRE_QUOTE",
            "READ_QUOTE",
          ].includes(action)
        )
          return null;
        if (actor.kind === "SYSTEM" && action !== "EXPIRE_QUOTE") return null;
        return {
          allowed: true,
          actorId: actor.id,
          action,
          resourceId: quote?.id ?? bookingId,
          ownerId: quote?.customerId ?? actor.id,
          audience: actor.kind,
          authorizationRevision: "synthetic-auth-revision",
        };
      },
    },
    identifiers: {
      async generate() {
        return `quote-${nextQuoteId++}`;
      },
    },
    clock: {
      now() {
        return currentTime;
      },
    },
    pricing: {
      async resolve() {
        return {
          policy: policy(currentRevision, options.dimensionCombination, options.mode),
          approval: approval(currentRevision),
          expiryPolicy: {
            resolve: ({ now: at }: { now: string }) =>
              options.expiresAt ?? new Date(Date.parse(at) + 86_400_000).toISOString(),
          },
        };
      },
      async providerConstraint({ quote }) {
        return {
          providerId: "provider-1",
          policyVersion: quote.policyVersion,
          policyRevision: quote.policyRevision,
          enabled: true,
          effectiveFrom: "2026-10-01T00:00:00Z",
          effectiveUntil: null,
          allowedAdjustments: ["BASE_FARE"],
          bounds: {
            baseFare: {
              minimum: { amount: "90", currency: "BDT" },
              maximum: { amount: "120", currency: "BDT" },
            },
            distanceRate: {
              minimum: { amount: "2.50", currency: "BDT" },
              maximum: { amount: "2.50", currency: "BDT" },
            },
            weightRate: {
              minimum: { amount: "1.25", currency: "BDT" },
              maximum: { amount: "1.25", currency: "BDT" },
            },
          },
        };
      },
    },
    repository: {
      async resolve(quoteId) {
        return records.has(quoteId) ? structuredClone(records.get(quoteId)) : null;
      },
      async findReceipt(scope) {
        return receipts.get(`${scope.actorId}:${scope.action}:${scope.key}`) ?? null;
      },
      async history(quoteId) {
        return structuredClone(records.get(quoteId)?.history ?? []);
      },
      async commit(input) {
        const scopeKey = `${input.scope.actorId}:${input.scope.action}:${input.scope.key}`;
        const existing = receipts.get(scopeKey);
        if (existing)
          return existing.canonicalPayload === input.canonicalPayload
            ? { kind: "existing" as const, result: structuredClone(existing.result) }
            : { kind: "conflict" as const };
        const current = records.get(input.next.id);
        if ((current?.version ?? 0) !== input.expectedVersion) return { kind: "conflict" as const };
        const next = structuredClone(input.next);
        records.set(next.id, next);
        receipts.set(scopeKey, {
          canonicalPayload: input.canonicalPayload,
          result: structuredClone(next),
        });
        return { kind: "created" as const, result: structuredClone(next) };
      },
    },
  });
  return {
    service,
    records,
    setActor(actor: FakeActor) {
      activeActor = actor;
    },
    setRevision(revision: string) {
      currentRevision = revision;
    },
    setTime(time: string) {
      currentTime = time;
    },
    actors,
  };
}

async function request(h: ReturnType<typeof harness>, key = idemA, bookingId = "booking-1") {
  h.setActor(h.actors[0]!);
  return h.service.request({
    bookingId,
    expectedVersion: 0,
    idempotencyKey: key,
    goodsCategory: "synthetic-goods",
    vehicleCategory: "synthetic-vehicle",
    distanceKm: "10",
    weightKg: "5",
  });
}

describe("transport quote management", () => {
  it("creates system estimates with exact itemized BDT totals and no duplicate fee counting", async () => {
    const h = harness();
    const result = await request(h);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    if (!result.quote.estimate) throw new Error("expected generated estimate");
    expect(result.quote.status).toBe("ESTIMATED");
    expect(result.quote.estimate.total).toEqual({ amount: "131.25", currency: "BDT" });
    const lineSum = result.quote.estimate.lines.reduce(
      (sum: BdtMoney, line: { amount: BdtMoney }) => addBdtMoney(sum, line.amount),
      { amount: "0.00", currency: "BDT" },
    );
    expect(lineSum).toEqual(result.quote.estimate.total);
    expect(result.quote.estimate.policyRevision).toBe("policy-revision-1");
    expect(Object.isFrozen(result.quote.estimate)).toBe(true);
  });

  it("itemizes a MAX distance-weight formula once without adding either dimension twice", async () => {
    const h = harness({ dimensionCombination: "MAX" });
    const result = await request(h);
    expect(result.ok).toBe(true);
    if (!result.ok || !result.quote.estimate) return;
    expect(result.quote.estimate.total).toEqual({ amount: "125.00", currency: "BDT" });
    expect(result.quote.estimate.lines.map((line: { kind: string }) => line.kind)).toContain(
      "DIMENSIONS",
    );
    expect(result.quote.estimate.lines.map((line: { kind: string }) => line.kind)).not.toContain(
      "WEIGHT",
    );
  });

  it("leaves confirmation-required quote requests pending without fabricating an estimate", async () => {
    const h = harness({ mode: "CONFIRMATION_REQUIRED" });
    const result = await request(h);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.quote.status).toBe("REQUESTED");
    expect(result.quote.estimate).toBeNull();
  });

  it("supports same-payload idempotent request retries and rejects conflicting retries", async () => {
    const h = harness();
    const first = await request(h);
    const retry = await request(h);
    expect(first.ok && retry.ok && first.quote.id === retry.quote.id).toBe(true);
    const conflict = await h.service.request({
      bookingId: "booking-other",
      expectedVersion: 0,
      idempotencyKey: idemA,
      goodsCategory: "synthetic-goods",
      vehicleCategory: "synthetic-vehicle",
      distanceKm: "10",
      weightKg: "5",
    });
    expect(conflict).toEqual({ ok: false, code: "IDEMPOTENCY_CONFLICT" });
    expect(h.records.size).toBe(1);
  });

  it("denies unauthorized requests and prevents quote enumeration on retrieval", async () => {
    const denied = harness({ deny: true });
    expect((await request(denied)).ok).toBe(false);
    const h = harness();
    const created = await request(h);
    if (!created.ok) throw new Error("synthetic quote setup failed");
    h.setActor(h.actors[4]!);
    expect(await h.service.get(created.quote.id)).toEqual({ ok: false, code: "QUOTE_UNAVAILABLE" });
    expect(await h.service.get("unknown-quote")).toEqual({ ok: false, code: "QUOTE_UNAVAILABLE" });
  });

  it("submits provider quotations, applies admin decisions, and accepts an immutable snapshot", async () => {
    const h = harness();
    const created = await request(h);
    if (!created.ok) throw new Error("synthetic quote setup failed");
    const provider = h.actors[1]!;
    h.setActor(provider);
    const submission = await h.service.submitProvider({
      quoteId: created.quote.id,
      command: {
        expectedVersion: 1,
        idempotencyKey: idemA,
        proposal: {
          proposals: [
            {
              goodsCategory: "synthetic-goods",
              vehicleCategory: "synthetic-vehicle",
              baseFare: { amount: "110", currency: "BDT" },
              distanceRate: { amount: "2.50", currency: "BDT" },
              weightRate: { amount: "1.25", currency: "BDT" },
            },
          ],
        },
      },
    });
    expect(submission.ok).toBe(true);
    h.setActor(h.actors[5]!);
    const otherProviderView = await h.service.get(created.quote.id);
    expect(otherProviderView.ok).toBe(true);
    if (otherProviderView.ok) expect("providerProposal" in otherProviderView.quote).toBe(false);
    h.setActor(h.actors[2]!);
    const reviewed = await h.service.review({
      quoteId: created.quote.id,
      decision: "APPROVE",
      command: {
        expectedVersion: 2,
        idempotencyKey: idemA,
        reason: null,
      },
    });
    expect(reviewed.ok).toBe(true);
    h.setActor(h.actors[0]!);
    const accepted = await h.service.accept({
      quoteId: created.quote.id,
      command: { expectedVersion: 3, idempotencyKey: idemA },
    });
    expect(accepted.ok).toBe(true);
    if (!accepted.ok) return;
    if (!("acceptedSnapshot" in accepted.quote) || !accepted.quote.acceptedSnapshot)
      throw new Error("expected accepted snapshot projection");
    expect(accepted.quote.status).toBe("ACCEPTED");
    expect(accepted.quote.acceptedSnapshot.total).toEqual({ amount: "141.25", currency: "BDT" });
    expect(Object.isFrozen(accepted.quote.acceptedSnapshot.lines)).toBe(true);
    const bookingPrice = createTransportBookingPricingResolution(h.records.get(created.quote.id));
    expect(bookingPrice.calculation.amount).toBe("141.25");
    expect(bookingPrice.transportFee).toEqual({ amount: "0.00", currency: "BDT" });
    expect(bookingPrice.charges).toHaveLength(0);
    const retry = await h.service.accept({
      quoteId: created.quote.id,
      command: { expectedVersion: 3, idempotencyKey: idemA },
    });
    expect(retry.ok).toBe(true);
    expect(
      await h.service.accept({
        quoteId: created.quote.id,
        command: { expectedVersion: 4, idempotencyKey: idemA },
      }),
    ).toEqual({ ok: false, code: "IDEMPOTENCY_CONFLICT" });
    expect(
      h.records.get(created.quote.id).history.map((event: { action: string }) => event.action),
    ).toEqual(["REQUEST_QUOTE", "SUBMIT_PROVIDER_QUOTE", "APPROVE_PROVIDER_QUOTE", "ACCEPT_QUOTE"]);
    h.records.get(created.quote.id).acceptedSnapshot.lines[0].amount = {
      amount: "999",
      currency: "BDT",
    };
    expect(await h.service.get(created.quote.id)).toEqual({ ok: false, code: "QUOTE_UNAVAILABLE" });
  });

  it("requires rejection reasons and denies acceptance of rejected quotations", async () => {
    const h = harness();
    const created = await request(h);
    if (!created.ok) throw new Error("synthetic quote setup failed");
    h.setActor(h.actors[1]!);
    await h.service.submitProvider({
      quoteId: created.quote.id,
      command: {
        expectedVersion: 1,
        idempotencyKey: idemA,
        proposal: {
          proposals: [
            {
              goodsCategory: "synthetic-goods",
              vehicleCategory: "synthetic-vehicle",
              baseFare: { amount: "110", currency: "BDT" },
              distanceRate: { amount: "2.50", currency: "BDT" },
              weightRate: { amount: "1.25", currency: "BDT" },
            },
          ],
        },
      },
    });
    expect(
      await h.service.review({
        quoteId: created.quote.id,
        decision: "APPROVE",
        command: {
          expectedVersion: 2,
          idempotencyKey: idemB,
          reason: null,
        },
      }),
    ).toEqual({ ok: false, code: "QUOTE_UNAVAILABLE" });
    h.setActor(h.actors[2]!);
    expect(
      (
        await h.service.review({
          quoteId: created.quote.id,
          decision: "REJECT",
          command: {
            expectedVersion: 2,
            idempotencyKey: idemA,
            reason: "  ",
          },
        })
      ).ok,
    ).toBe(false);
    const rejected = await h.service.review({
      quoteId: created.quote.id,
      decision: "REJECT",
      command: {
        expectedVersion: 2,
        idempotencyKey: idemB,
        reason: "synthetic policy rejection",
      },
    });
    expect(rejected.ok).toBe(true);
    h.setActor(h.actors[0]!);
    expect(
      (
        await h.service.accept({
          quoteId: created.quote.id,
          command: { expectedVersion: 3, idempotencyKey: idemA },
        })
      ).ok,
    ).toBe(false);
  });

  it("denies expired acceptance and allows an authorized expiry event", async () => {
    const h = harness({ expiresAt: "2026-11-01T01:00:00Z" });
    const created = await request(h);
    if (!created.ok) throw new Error("synthetic quote setup failed");
    h.setTime("2026-11-01T01:00:00.000Z");
    expect(
      await h.service.accept({
        quoteId: created.quote.id,
        command: { expectedVersion: 1, idempotencyKey: idemA },
      }),
    ).toEqual({ ok: false, code: "QUOTE_UNAVAILABLE" });
    h.setActor(h.actors[3]!);
    const expired = await h.service.expire({
      quoteId: created.quote.id,
      expectedVersion: 1,
      idempotencyKey: idemB,
    });
    expect(expired.ok).toBe(true);
    if (expired.ok) expect(expired.quote.status).toBe("EXPIRED");
  });

  it("rejects acceptance after pricing policy revision changes", async () => {
    const h = harness();
    const created = await request(h);
    if (!created.ok) throw new Error("synthetic quote setup failed");
    h.setRevision("policy-revision-2");
    h.setActor(h.actors[0]!);
    expect(
      await h.service.accept({
        quoteId: created.quote.id,
        command: { expectedVersion: 1, idempotencyKey: idemA },
      }),
    ).toEqual({ ok: false, code: "QUOTE_UNAVAILABLE" });
  });

  it("allows only one concurrent customer acceptance at an expected version", async () => {
    const h = harness();
    const created = await request(h);
    if (!created.ok) throw new Error("synthetic quote setup failed");
    const results = await Promise.all([
      h.service.accept({
        quoteId: created.quote.id,
        command: { expectedVersion: 1, idempotencyKey: idemA },
      }),
      h.service.accept({
        quoteId: created.quote.id,
        command: { expectedVersion: 1, idempotencyKey: idemB },
      }),
    ]);
    expect(results.filter((result) => result.ok)).toHaveLength(1);
    expect(results.filter((result) => !result.ok && result.code === "CONFLICT")).toHaveLength(1);
    expect(h.records.get(created.quote.id).history).toHaveLength(2);
  });

  it("rejects tampered or double-counted quote snapshots and hides private proposal data", async () => {
    const h = harness();
    const created = await request(h);
    if (!created.ok) throw new Error("synthetic quote setup failed");
    const stored = h.records.get(created.quote.id);
    stored.estimate.lines[0].amount = { amount: "999", currency: "BDT" };
    expect(await h.service.get(created.quote.id)).toEqual({ ok: false, code: "QUOTE_UNAVAILABLE" });
    const notSummed = await h.service.request({
      bookingId: "booking-2",
      expectedVersion: 0,
      idempotencyKey: idemB,
      goodsCategory: "synthetic-goods",
      vehicleCategory: "synthetic-vehicle",
      distanceKm: "10",
      weightKg: "5",
    });
    expect(notSummed.ok).toBe(true);
    const historyQuote = await request(h, idemC, "booking-history");
    if (!historyQuote.ok) throw new Error("synthetic history quote setup failed");
    h.records.get(historyQuote.quote.id).history[0].resultingStatus = "ACCEPTED";
    expect(await h.service.get(historyQuote.quote.id)).toEqual({
      ok: false,
      code: "QUOTE_UNAVAILABLE",
    });
  });
});
