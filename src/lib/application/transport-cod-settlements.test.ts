import { describe, expect, it } from "bun:test";

import { subtractBdtMoney } from "../domain/logistics-pricing";
import { createTransportCodSettlementService } from "./transport-cod-settlements";
import type { TransportCodCollection, TransportSettlement } from "./transport-cod-settlements";

const k1 = "synthetic-cod-idempotency-001";
const k2 = "synthetic-cod-idempotency-002";
const k3 = "synthetic-cod-idempotency-003";
const k4 = "synthetic-cod-idempotency-004";
const ts = "2026-01-01T00:00:00.000Z";
const m = (amount: string) => ({ amount, currency: "BDT" as const });

function harness(
  options: {
    collected?: string;
    denied?: string | null;
    invalidGrant?: boolean;
    actorFailure?: unknown;
    partial?: boolean;
    invalidCommission?: boolean;
    invalidSettlementPolicy?: boolean;
    substituteSettlementRows?: boolean;
    corruptReadHistory?:
      | "SEQUENCE"
      | "MISSING"
      | "DUPLICATE"
      | "ACTOR"
      | "ACTION"
      | "VERSION"
      | "REFERENCE";
    corruptSettlementHistory?:
      | "SEQUENCE"
      | "MISSING"
      | "DUPLICATE"
      | "ACTOR"
      | "ACTION"
      | "VERSION"
      | "REFERENCE";
    alterSettlementRows?: boolean;
    tamperSettlementLinkage?: boolean;
  } = {},
) {
  let who: {
    id: string;
    kind: "DELIVERY_AGENT" | "FINANCE" | "CUSTOMER" | "PROVIDER" | "OPERATIONS";
  } = {
    id: "agent-1",
    kind: "DELIVERY_AGENT",
  };
  let sequence = 0;
  const collections = new Map<string, TransportCodCollection>();
  const byBooking = new Map<string, string>();
  const settlements = new Map<string, TransportSettlement>();
  const receipts = new Map<string, { payload: string; record: unknown }>();
  const service = createTransportCodSettlementService({
    actor: async () => {
      if (options.actorFailure !== undefined) throw options.actorFailure;
      return who;
    },
    authorize: async ({ actor, action, resourceId }) =>
      options.denied === action
        ? { allowed: false }
        : options.invalidGrant
          ? {
              allowed: true,
              actorId: "different-actor",
              action,
              resourceId,
              policyRevision: "commission-rev-1",
              authorizationRevision: "auth-rev-1",
            }
          : {
              allowed: true,
              actorId: actor.id,
              action,
              resourceId,
              policyRevision:
                action.includes("SETTLEMENT") ||
                action === "PREPARE_SETTLEMENT" ||
                resourceId.startsWith("settlement-")
                  ? "settlement-rev-1"
                  : "commission-rev-1",
              authorizationRevision: "auth-rev-1",
            },
    linkage: {
      resolve: async ({ bookingId, deliveryConfirmationReference, actor }) => ({
        bookingId,
        providerId: "provider-1",
        deliveryAgentId: actor.id,
        deliveryConfirmationReference,
        confirmed: true,
        expectedAmount: m("100.00"),
        currency: "BDT",
        pricingPolicyRevision: "pricing-rev-1",
      }),
      verifyCollectionForSettlement: async ({ transactionReference }) => {
        const record = collections.get(transactionReference);
        return record
          ? {
              verified: true,
              transactionReference,
              collectionId: record.id,
              bookingId: record.bookingId,
              providerId: record.providerId,
              deliveryAgentId: record.deliveryAgentId,
              deliveryConfirmationReference: record.deliveryConfirmationReference,
              collectionReference: record.collectionReference,
            }
          : { verified: false };
      },
    },
    commission: {
      resolve: async ({ collectedAmount }) => ({
        amount: collectedAmount.amount === "0.00" ? m("0.00") : m("10.00"),
        policyRevision: "commission-rev-1",
        pricingPolicyRevision: "pricing-rev-1",
        approved: !options.invalidCommission,
      }),
    },
    settlementPolicy: {
      resolve: async () => ({
        approved: !options.invalidSettlementPolicy,
        revision: "settlement-rev-1",
        allowPartial: options.partial ?? true,
        eligibleCollectionStatuses: ["COLLECTED", "PARTIAL", "SHORT", "EXCESS"],
      }),
    },
    projections: {
      fields: async ({ audience }) =>
        audience === "CUSTOMER"
          ? ["id", "bookingId", "expectedAmount", "collectedAmount", "status"]
          : audience === "DELIVERY_AGENT"
            ? [
                "id",
                "bookingId",
                "collectionReference",
                "expectedAmount",
                "collectedAmount",
                "status",
              ]
            : [
                "id",
                "bookingId",
                "providerId",
                "deliveryAgentId",
                "collectionReference",
                "expectedAmount",
                "collectedAmount",
                "commissionAmount",
                "providerPayable",
                "status",
                "amount",
                "amountSettled",
                "transactionReferences",
                "discrepancy",
                "history",
                "version",
                "policyRevision",
                "batchId",
              ],
    },
    clock: { now: () => ts },
    identifiers: { generate: async (kind) => `${kind}-${++sequence}` },
    repository: {
      findCollectionByBooking: async (bookingId) => {
        const id = byBooking.get(bookingId);
        return id ? collections.get(id) : null;
      },
      loadCollection: async (id) => {
        const record = collections.get(id);
        if (!record) return null;
        if (!options.corruptReadHistory) return record;
        const corrupted = structuredClone(record);
        const history = (corrupted as unknown as { history: Record<string, unknown>[] }).history;
        switch (options.corruptReadHistory) {
          case "SEQUENCE":
            history[0] = { ...history[0]!, sequence: 99 };
            break;
          case "MISSING":
            history.pop();
            break;
          case "DUPLICATE":
            history.push(structuredClone(history[0]!));
            break;
          case "ACTOR":
            history[0] = { ...history[0]!, actorId: "forged-actor" };
            break;
          case "ACTION":
            history[0] = { ...history[0]!, action: "COD_RECONCILED" };
            break;
          case "VERSION":
            history[0] = { ...history[0]!, version: 99 };
            break;
          case "REFERENCE":
            history[0] = { ...history[0]!, reference: "wrong-reference" };
            break;
        }
        return corrupted;
      },
      collectionsForSettlement: async ({ providerId, transactionReferences }) =>
        (options.substituteSettlementRows
          ? [...collections.values()].slice(-1)
          : transactionReferences.map((ref) => collections.get(ref))
        )
          .filter((x): x is TransportCodCollection => Boolean(x && x.providerId === providerId))
          .map((record) =>
            options.alterSettlementRows
              ? ({ ...record, bookingId: "substituted-booking" } as TransportCodCollection)
              : record,
          ),
      loadSettlement: async (id) => {
        const record = settlements.get(id);
        if (!record) return null;
        if (!options.corruptSettlementHistory && !options.tamperSettlementLinkage) return record;
        const corrupted = structuredClone(record);
        const history = (corrupted as unknown as { history: Record<string, unknown>[] }).history;
        switch (options.corruptSettlementHistory) {
          case "SEQUENCE":
            history[0] = { ...history[0]!, sequence: 99 };
            break;
          case "MISSING":
            history.pop();
            break;
          case "DUPLICATE":
            history.push(structuredClone(history[0]!));
            break;
          case "ACTOR":
            history[0] = { ...history[0]!, actorId: "forged-actor" };
            break;
          case "ACTION":
            history[0] = { ...history[0]!, action: "SETTLEMENT_RECONCILED" };
            break;
          case "VERSION":
            history[0] = { ...history[0]!, version: 99 };
            break;
          case "REFERENCE":
            history[0] = { ...history[0]!, reference: "wrong-reference" };
            break;
          case undefined:
            break;
        }
        if (options.tamperSettlementLinkage) {
          const links = (corrupted as unknown as { collectionLinks: Record<string, unknown>[] })
            .collectionLinks;
          links[0] = { ...links[0]!, deliveryConfirmationReference: "substituted-delivery" };
        }
        return corrupted;
      },
      findReceipt: async (scope) => receipts.get(scope) ?? null,
      commit: async (input) => {
        const receipt = receipts.get(input.scope);
        if (receipt)
          return receipt.payload === input.payload
            ? { kind: "existing" as const, record: receipt.record }
            : { kind: "conflict" as const };
        if (input.collection) {
          const currentId = byBooking.get(input.collection.bookingId);
          const current = currentId ? collections.get(currentId) : null;
          if (
            input.expectedVersion === 0
              ? Boolean(current)
              : !current || current.version !== input.expectedVersion
          )
            return { kind: "conflict" as const };
          collections.set(input.collection.id, input.collection);
          byBooking.set(input.collection.bookingId, input.collection.id);
          receipts.set(input.scope, { payload: input.payload, record: input.collection });
          return { kind: "created" as const, record: input.collection };
        }
        const next = input.settlement!;
        const current = settlements.get(next.id);
        if (
          input.expectedVersion === 0
            ? Boolean(current)
            : !current || current.version !== input.expectedVersion
        )
          return { kind: "conflict" as const };
        if (
          input.expectedVersion === 0 &&
          [...settlements.values()].some((existing) =>
            existing.transactionReferences.some((ref) => next.transactionReferences.includes(ref)),
          )
        )
          return { kind: "conflict" as const };
        settlements.set(next.id, next);
        receipts.set(input.scope, { payload: input.payload, record: next });
        return { kind: "created" as const, record: next };
      },
    },
  });
  return {
    service,
    collections,
    settlements,
    setActor: (actor: typeof who) => {
      who = actor;
    },
    setUntrustedActor: (actor: unknown) => {
      who = actor as typeof who;
    },
    collected: options.collected ?? "100.00",
  };
}

async function collect(
  h: ReturnType<typeof harness>,
  bookingId = "booking-1",
  amount = h.collected,
  key = k1,
) {
  return h.service.recordCollection({
    bookingId,
    deliveryConfirmationReference: `delivery-${bookingId}`,
    collectionReference: `collection-${bookingId}`,
    collectedAmount: m(amount),
    expectedVersion: 0,
    idempotencyKey: key,
  });
}

describe("transport COD and settlement foundation", () => {
  it("records exact full BDT collection and immutable commission/payable snapshot", async () => {
    const h = harness();
    const r = await collect(h);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const stored = [...h.collections.values()][0]!;
    expect(stored).toMatchObject({
      expectedAmount: m("100.00"),
      collectedAmount: m("100.00"),
      commissionAmount: m("10.00"),
      providerPayable: m("90.00"),
      status: "COLLECTED",
      version: 1,
    });
    expect(Object.isFrozen(r.collection)).toBe(true);
  });

  it("records partial, short and excess collection discrepancies without replacing the original amounts", async () => {
    for (const [amount, status, kind] of [
      ["60.00", "PARTIAL", "SHORT"],
      ["0.00", "SHORT", "SHORT"],
      ["125.00", "EXCESS", "EXCESS"],
    ] as const) {
      const h = harness({ collected: amount });
      const r = await collect(h, `booking-${amount.replace(".", "-")}`, amount);
      expect(r.ok).toBe(true);
      if (!r.ok) continue;
      const stored = [...h.collections.values()][0]!;
      expect(stored.status).toBe(status);
      expect(stored.discrepancy?.kind).toBe(kind);
      expect(stored.expectedAmount).toEqual(m("100.00"));
      expect(stored.collectedAmount).toEqual(m(amount));
    }
  });

  it("prevents duplicate collection and recovers identical idempotent retries", async () => {
    const h = harness();
    const first = await collect(h);
    const retry = await collect(h);
    const duplicate = await collect(h, "booking-1", "100.00", k2);
    expect(first.ok).toBe(true);
    expect(retry).toEqual(first);
    expect(duplicate).toMatchObject({ ok: false, code: "DUPLICATE_COLLECTION" });
    expect(h.collections.size).toBe(1);
  });

  it("rejects a conflicting collection payload under an existing idempotency key", async () => {
    const h = harness();
    expect((await collect(h, "booking-1", "100.00", k1)).ok).toBe(true);
    expect(await collect(h, "booking-1", "90.00", k1)).toMatchObject({
      ok: false,
      code: "IDEMPOTENCY_CONFLICT",
    });
    expect(h.collections.size).toBe(1);
  });

  it("rejects untrusted actors, wrong-action grants, invalid links and non-BDT amounts", async () => {
    const h = harness();
    h.setActor({ id: "customer-1", kind: "CUSTOMER" });
    expect(await collect(h)).toMatchObject({ ok: false, code: "NOT_ALLOWED" });
    const denied = harness({ denied: "RECORD_COD" });
    expect(await collect(denied)).toMatchObject({ ok: false, code: "NOT_ALLOWED" });
    const invalidGrant = harness({ invalidGrant: true });
    expect(await collect(invalidGrant)).toMatchObject({ ok: false, code: "NOT_ALLOWED" });
    const badAmount = await h.service.recordCollection({
      bookingId: "b",
      deliveryConfirmationReference: "d",
      collectionReference: "c",
      collectedAmount: { amount: "1.005", currency: "BDT" },
      expectedVersion: 0,
      idempotencyKey: k1,
    });
    expect(badAmount).toMatchObject({ ok: false, code: "INVALID_INPUT" });
  });

  it("fails closed when commission or settlement approval policies are missing or invalid", async () => {
    const noCommission = harness({ invalidCommission: true });
    expect((await collect(noCommission)).ok).toBe(false);
    expect(noCommission.collections.size).toBe(0);
    const noSettlementPolicy = harness({ invalidSettlementPolicy: true });
    const collection = await collect(noSettlementPolicy);
    if (!collection.ok) throw new Error("collection setup failed");
    noSettlementPolicy.setActor({ id: "finance-1", kind: "FINANCE" });
    const batch = await noSettlementPolicy.service.prepareSettlement({
      providerId: "provider-1",
      transactionReferences: [collection.collection.id],
      idempotencyKey: k2,
      expectedVersion: 0,
    });
    expect(batch.ok).toBe(false);
    expect(noSettlementPolicy.settlements.size).toBe(0);
  });

  it("does not settle a collection across provider ownership", async () => {
    const h = harness();
    const collection = await collect(h);
    if (!collection.ok) throw new Error("collection setup failed");
    h.setActor({ id: "finance-1", kind: "FINANCE" });
    const result = await h.service.prepareSettlement({
      providerId: "provider-2",
      transactionReferences: [collection.collection.id],
      idempotencyKey: k2,
      expectedVersion: 0,
    });
    expect(result.ok).toBe(false);
    expect(h.settlements.size).toBe(0);
  });

  it("denies unauthorized financial settlement preparation", async () => {
    const h = harness({ denied: "PREPARE_SETTLEMENT" });
    const collection = await collect(h);
    if (!collection.ok) throw new Error("collection setup failed");
    h.setActor({ id: "finance-1", kind: "FINANCE" });
    const result = await h.service.prepareSettlement({
      providerId: "provider-1",
      transactionReferences: [collection.collection.id],
      idempotencyKey: k2,
      expectedVersion: 0,
    });
    expect(result.ok).toBe(false);
    expect(h.settlements.size).toBe(0);
  });

  it("rejects missing, duplicate, mis-sequenced, or unrelated collection history", async () => {
    for (const corruption of [
      "SEQUENCE",
      "MISSING",
      "DUPLICATE",
      "ACTOR",
      "ACTION",
      "VERSION",
      "REFERENCE",
    ] as const) {
      const h = harness({ corruptReadHistory: corruption });
      const collection = await collect(h);
      if (!collection.ok) throw new Error("collection setup failed");
      expect((await h.service.getCollection(collection.collection.id)).ok).toBe(false);
    }
  });

  it("rejects missing, duplicate, mis-sequenced, or unrelated settlement history", async () => {
    for (const corruption of [
      "SEQUENCE",
      "MISSING",
      "DUPLICATE",
      "ACTOR",
      "ACTION",
      "VERSION",
      "REFERENCE",
    ] as const) {
      const h = harness({ corruptSettlementHistory: corruption });
      const collection = await collect(h);
      if (!collection.ok) throw new Error("collection setup failed");
      h.setActor({ id: "finance-1", kind: "FINANCE" });
      const batch = await h.service.prepareSettlement({
        providerId: "provider-1",
        transactionReferences: [collection.collection.id],
        idempotencyKey: k2,
        expectedVersion: 0,
      });
      if (!batch.ok) throw new Error("settlement setup failed");
      expect((await h.service.getSettlement(batch.settlement.id)).ok).toBe(false);
    }
  });

  it("rejects settlement repository rows that do not match requested transaction references", async () => {
    const h = harness({ substituteSettlementRows: true });
    const first = await collect(h, "booking-1");
    const second = await collect(h, "booking-2", "100.00", k2);
    if (!first.ok || !second.ok) throw new Error("collection setup failed");
    h.setActor({ id: "finance-1", kind: "FINANCE" });
    const result = await h.service.prepareSettlement({
      providerId: "provider-1",
      transactionReferences: [first.collection.id],
      idempotencyKey: k3,
      expectedVersion: 0,
    });
    expect(result.ok).toBe(false);
  });

  it("rejects a same-provider row whose booking linkage differs from the trusted collection", async () => {
    const h = harness({ alterSettlementRows: true });
    const collection = await collect(h);
    if (!collection.ok) throw new Error("collection setup failed");
    h.setActor({ id: "finance-1", kind: "FINANCE" });
    const result = await h.service.prepareSettlement({
      providerId: "provider-1",
      transactionReferences: [collection.collection.id],
      idempotencyKey: k2,
      expectedVersion: 0,
    });
    expect(result.ok).toBe(false);
  });

  it("rejects a settlement snapshot whose delivery confirmation no longer matches its trusted collection", async () => {
    const h = harness({ tamperSettlementLinkage: true });
    const collection = await collect(h);
    if (!collection.ok) throw new Error("collection setup failed");
    h.setActor({ id: "finance-1", kind: "FINANCE" });
    const batch = await h.service.prepareSettlement({
      providerId: "provider-1",
      transactionReferences: [collection.collection.id],
      idempotencyKey: k2,
      expectedVersion: 0,
    });
    if (!batch.ok) throw new Error("settlement setup failed");
    expect((await h.service.getSettlement(batch.settlement.id)).ok).toBe(false);
  });

  it("requires discrepancies to be reconciled before settlement eligibility and preserves correction history", async () => {
    const h = harness({ collected: "80.00" });
    const collected = await collect(h);
    if (!collected.ok) throw new Error("setup failed");
    const blocked = await h.service.prepareSettlement({
      providerId: "provider-1",
      transactionReferences: [collected.collection.id],
      idempotencyKey: k2,
      expectedVersion: 0,
    });
    expect(blocked.ok).toBe(false);
    const fixed = await h.service.reconcileCollection({
      collectionId: collected.collection.id,
      expectedVersion: 1,
      correctionReference: "correction-1",
      correctionAmount: m("20.00"),
      reason: "Receipt reviewed",
      idempotencyKey: k3,
    });
    expect(fixed.ok).toBe(true);
    if (!fixed.ok) return;
    const stored = h.collections.get(collected.collection.id)!;
    expect(stored.collectedAmount).toEqual(m("80.00"));
    expect(stored.discrepancy?.corrections).toHaveLength(1);
    expect(stored.history).toHaveLength(2);
  });

  it("prepares provider settlement from eligible records and supports policy-permitted partial settlement", async () => {
    const h = harness();
    const c = await collect(h);
    if (!c.ok) throw new Error("setup failed");
    h.setActor({ id: "finance-1", kind: "FINANCE" });
    expect(
      await h.service.prepareSettlement({
        providerId: "provider-1",
        transactionReferences: [c.collection.id, c.collection.id],
        idempotencyKey: "synthetic-cod-idempotency-006",
        expectedVersion: 0,
      }),
    ).toMatchObject({ ok: false });
    const batch = await h.service.prepareSettlement({
      providerId: "provider-1",
      transactionReferences: [c.collection.id],
      idempotencyKey: k2,
      expectedVersion: 0,
    });
    expect(batch.ok).toBe(true);
    if (!batch.ok) return;
    expect(batch.settlement).toMatchObject({
      amount: m("90.00"),
      amountSettled: m("0.00"),
      status: "PREPARED",
      transactionReferences: [c.collection.id],
    });
    const partial = await h.service.recordSettlement({
      settlementId: batch.settlement.id,
      amount: m("25.00"),
      outcome: "SUCCESS",
      externalReference: "settlement-ref-1",
      reason: "Installment recorded",
      expectedVersion: 1,
      idempotencyKey: k3,
    });
    expect(partial.ok).toBe(true);
    if (partial.ok)
      expect(partial.settlement).toMatchObject({
        amount: m("90.00"),
        amountSettled: m("25.00"),
        status: "PARTIAL",
        version: 2,
      });
  });

  it("rejects partial settlement when policy forbids it and records failed instructions without payout", async () => {
    const h = harness({ partial: false });
    const c = await collect(h);
    if (!c.ok) throw new Error("setup failed");
    h.setActor({ id: "finance-1", kind: "FINANCE" });
    const batch = await h.service.prepareSettlement({
      providerId: "provider-1",
      transactionReferences: [c.collection.id],
      idempotencyKey: k2,
      expectedVersion: 0,
    });
    if (!batch.ok) throw new Error("batch setup failed");
    expect(
      (
        await h.service.recordSettlement({
          settlementId: batch.settlement.id,
          amount: m("25.00"),
          outcome: "SUCCESS",
          externalReference: "settlement-ref-2",
          reason: "Partial attempt",
          expectedVersion: 1,
          idempotencyKey: k3,
        })
      ).ok,
    ).toBe(false);
    const failed = await h.service.recordSettlement({
      settlementId: batch.settlement.id,
      amount: m("0.00"),
      outcome: "FAILED",
      externalReference: "settlement-ref-3",
      reason: "Instruction failed",
      expectedVersion: 1,
      idempotencyKey: k4,
    });
    expect(failed.ok).toBe(true);
    if (failed.ok)
      expect(failed.settlement).toMatchObject({ status: "FAILED", amountSettled: m("0.00") });
  });

  it("prevents duplicate settlement, recovers retries and rejects concurrent stale writes", async () => {
    const h = harness();
    const c = await collect(h);
    if (!c.ok) throw new Error("setup failed");
    h.setActor({ id: "finance-1", kind: "FINANCE" });
    const args = {
      providerId: "provider-1",
      transactionReferences: [c.collection.id],
      idempotencyKey: k2,
      expectedVersion: 0,
    };
    const batch = await h.service.prepareSettlement(args);
    const replay = await h.service.prepareSettlement(args);
    expect(replay).toEqual(batch);
    expect(
      await h.service.prepareSettlement({
        ...args,
        idempotencyKey: "synthetic-cod-idempotency-005",
      }),
    ).toMatchObject({ ok: false });
    if (!batch.ok) return;
    const command = {
      settlementId: batch.settlement.id,
      amount: m("90.00"),
      outcome: "SUCCESS" as const,
      externalReference: "settlement-ref-4",
      reason: "Completed",
      expectedVersion: 1,
      idempotencyKey: k3,
    };
    const results = await Promise.all([
      h.service.recordSettlement(command),
      h.service.recordSettlement({ ...command, idempotencyKey: k4 }),
    ]);
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(h.settlements.get(batch.settlement.id)?.version).toBe(2);
  });

  it("records settlement reconciliation without changing settled totals and keeps private fields out of customer projections", async () => {
    const h = harness();
    const c = await collect(h);
    if (!c.ok) throw new Error("setup failed");
    h.setActor({ id: "finance-1", kind: "FINANCE" });
    const batch = await h.service.prepareSettlement({
      providerId: "provider-1",
      transactionReferences: [c.collection.id],
      idempotencyKey: k2,
      expectedVersion: 0,
    });
    if (!batch.ok) throw new Error("batch setup failed");
    const discrepancy = await h.service.recordSettlementDiscrepancy({
      settlementId: batch.settlement.id,
      expectedAmount: m("90.00"),
      observedAmount: m("85.00"),
      externalReference: "recon-ref-1",
      reason: "Reconciliation mismatch",
      expectedVersion: 1,
      idempotencyKey: k3,
    });
    expect(discrepancy.ok).toBe(true);
    if (!discrepancy.ok) return;
    const resolved = await h.service.reconcileSettlement({
      settlementId: batch.settlement.id,
      expectedVersion: 2,
      correctionReference: "recon-correction-1",
      correctionAmount: m("5.00"),
      reason: "Ledger reviewed",
      idempotencyKey: k4,
    });
    expect(resolved.ok).toBe(true);
    if (!resolved.ok) return;
    expect(resolved.settlement.amount).toEqual(m("90.00"));
    expect(resolved.settlement.amountSettled).toEqual(m("0.00"));
    expect(resolved.settlement.status).toBe("PREPARED");
    expect(resolved.settlement.discrepancy?.corrections).toHaveLength(1);
    h.setActor({ id: "provider-1", kind: "PROVIDER" });
    const providerView = await h.service.getSettlement(batch.settlement.id);
    expect(providerView.ok).toBe(true);
    if (providerView.ok) {
      expect(Object.keys(providerView.settlement)).not.toContain("history");
      expect(Object.keys(providerView.settlement)).not.toContain("deliveryAgentId");
    }
    h.setActor({ id: "customer-1", kind: "CUSTOMER" });
    const view = await h.service.getCollection(c.collection.id);
    expect(view.ok).toBe(true);
    if (view.ok) expect(Object.keys(view.collection)).not.toContain("providerPayable");
  });

  it("recovers an identical settlement instruction after a lost response", async () => {
    const h = harness();
    const c = await collect(h);
    if (!c.ok) throw new Error("setup failed");
    h.setActor({ id: "finance-1", kind: "FINANCE" });
    const batch = await h.service.prepareSettlement({
      providerId: "provider-1",
      transactionReferences: [c.collection.id],
      idempotencyKey: k2,
      expectedVersion: 0,
    });
    if (!batch.ok) throw new Error("batch setup failed");
    const command = {
      settlementId: batch.settlement.id,
      amount: m("90.00"),
      outcome: "SUCCESS" as const,
      externalReference: "settlement-ref-retry",
      reason: "Recorded",
      expectedVersion: 1,
      idempotencyKey: k3,
    };
    const first = await h.service.recordSettlement(command);
    expect(await h.service.recordSettlement(command)).toEqual(first);
    expect(h.settlements.get(batch.settlement.id)?.history).toHaveLength(2);
  });
  it("enforces distinct safe projections for every supported financial audience", async () => {
    const h = harness();
    const collected = await collect(h);
    if (!collected.ok) throw new Error("synthetic collection setup failed");

    const cases = [
      {
        actor: { id: "customer-1", kind: "CUSTOMER" as const },
        forbidden: [
          "providerId",
          "deliveryAgentId",
          "commissionAmount",
          "providerPayable",
          "history",
          "policyRevision",
        ],
      },
      {
        actor: { id: "provider-1", kind: "PROVIDER" as const },
        forbidden: ["deliveryAgentId", "history", "policyRevision"],
      },
      {
        actor: { id: "agent-1", kind: "DELIVERY_AGENT" as const },
        forbidden: [
          "providerId",
          "commissionAmount",
          "providerPayable",
          "history",
          "policyRevision",
        ],
      },
      {
        actor: { id: "finance-1", kind: "FINANCE" as const },
        forbidden: [],
      },
      {
        actor: { id: "operations-1", kind: "OPERATIONS" as const },
        forbidden: ["deliveryAgentId", "commissionAmount", "providerPayable", "policyRevision"],
      },
    ];

    for (const { actor, forbidden } of cases) {
      h.setActor(actor);
      const result = await h.service.getCollection(collected.collection.id);
      expect(result.ok).toBe(true);
      if (!result.ok) continue;
      const fields = Object.keys(result.collection);
      expect(fields).toContain("id");
      for (const field of forbidden) expect(fields).not.toContain(field);
    }

    h.setUntrustedActor({ id: "warehouse-1", kind: "WAREHOUSE" });
    expect(await h.service.getCollection(collected.collection.id)).toMatchObject({
      ok: false,
      code: "FINANCIAL_OPERATION_UNAVAILABLE",
    });
  });
});

describe("COD dependency error disclosure", () => {
  it("normalizes unexpected errors and logs only safe operation diagnostics", async () => {
    const privateDetails =
      "PRIVATE_BDT_MARKER 9876.54 rawPayload={token:private-token,receipt:private-receipt}";
    const privateStack = `Error: ${privateDetails}\n    at privateDependency (private.ts:1:1)`;
    const dependencyError = new Error(privateDetails);
    dependencyError.stack = privateStack;
    const h = harness({ actorFailure: dependencyError });
    const originalConsoleError = console.error;
    const logEntries: string[] = [];
    console.error = (...values: unknown[]) => logEntries.push(values.join(" "));

    try {
      const results = await Promise.all([
        h.service.recordCollection({
          bookingId: "booking-1",
          deliveryConfirmationReference: "delivery-booking-1",
          collectionReference: "collection-booking-1",
          collectedAmount: m("100.00"),
          expectedVersion: 0,
          idempotencyKey: k1,
        }),
        h.service.prepareSettlement({
          providerId: "provider-1",
          transactionReferences: ["collection-1"],
          expectedVersion: 0,
          idempotencyKey: k2,
        }),
        h.service.recordSettlement({
          settlementId: "settlement-1",
          amount: m("10.00"),
          outcome: "SUCCESS",
          externalReference: "settlement-reference",
          reason: "Settlement recorded",
          expectedVersion: 1,
          idempotencyKey: k3,
        }),
        h.service.reconcileCollection({
          collectionId: "collection-1",
          expectedVersion: 1,
          correctionReference: "correction-reference",
          correctionAmount: m("10.00"),
          reason: "Correction recorded",
          idempotencyKey: k4,
        }),
        h.service.recordSettlementDiscrepancy({
          settlementId: "settlement-1",
          expectedAmount: m("10.00"),
          observedAmount: m("9.00"),
          externalReference: "reconciliation-reference",
          reason: "Discrepancy recorded",
          expectedVersion: 1,
          idempotencyKey: "synthetic-cod-idempotency-005",
        }),
        h.service.reconcileSettlement({
          settlementId: "settlement-1",
          expectedVersion: 1,
          correctionReference: "settlement-correction",
          correctionAmount: m("1.00"),
          reason: "Settlement corrected",
          idempotencyKey: "synthetic-cod-idempotency-006",
        }),
        h.service.getCollection("collection-1"),
        h.service.getSettlement("settlement-1"),
      ]);

      expect(results).toHaveLength(8);
      for (const result of results)
        expect(result).toEqual({
          ok: false,
          code: "FINANCIAL_OPERATION_UNAVAILABLE",
        });

      const publicResults = JSON.stringify(results);
      const logs = logEntries.join("\n");
      for (const sensitiveValue of [
        privateDetails,
        privateStack,
        "PRIVATE_BDT_MARKER",
        "private-token",
      ])
        expect(publicResults).not.toContain(sensitiveValue);
      for (const sensitiveValue of [
        privateDetails,
        privateStack,
        "PRIVATE_BDT_MARKER",
        "private-token",
      ])
        expect(logs).not.toContain(sensitiveValue);
      for (const operation of [
        "record_collection",
        "prepare_settlement",
        "record_settlement",
        "reconcile_collection",
        "record_settlement_discrepancy",
        "reconcile_settlement",
        "get_collection",
        "get_settlement",
      ])
        expect(logs).toContain(`transport_cod_settlements.${operation}_failed`);
    } finally {
      console.error = originalConsoleError;
    }
  });

  it("does not trust dependency messages that imitate a public error code", async () => {
    const h = harness({ actorFailure: new Error("NOT_ALLOWED") });

    expect(await h.service.getCollection("collection-1")).toEqual({
      ok: false,
      code: "FINANCIAL_OPERATION_UNAVAILABLE",
    });
  });
});

describe("financial retry closure", () => {
  it("replays a partial payout without duplicating money or history and rejects conflicting retries", async () => {
    const options = { partial: true, denied: null as string | null };
    const h = harness(options);
    const c = await collect(h);
    if (!c.ok) throw new Error("collection setup failed");
    const originalCollection = structuredClone(h.collections.get(c.collection.id)!);
    h.setActor({ id: "finance-1", kind: "FINANCE" });
    const batch = await h.service.prepareSettlement({
      providerId: "provider-1",
      transactionReferences: [c.collection.id],
      expectedVersion: 0,
      idempotencyKey: k2,
    });
    if (!batch.ok) throw new Error("settlement setup failed");
    const original = h.settlements.get(batch.settlement.id)!;
    const originalSnapshot = structuredClone(original);
    const command = {
      settlementId: original.id,
      amount: m("25.25"),
      outcome: "SUCCESS" as const,
      externalReference: "partial-retry-reference",
      reason: "Approved installment",
      expectedVersion: 1,
      idempotencyKey: k3,
    };
    const first = await h.service.recordSettlement(command);
    expect(first.ok).toBe(true);
    if (!first.ok) throw new Error(first.code);
    const afterFirst = structuredClone(h.settlements.get(original.id)!);

    // Recover a committed instruction with its original key and version after a lost response.
    expect(await h.service.recordSettlement(command)).toEqual(first);
    for (const change of [
      { amount: m("25.26") },
      { externalReference: "different-payout-reference" },
      { reason: "Changed instruction" },
    ]) {
      expect(await h.service.recordSettlement({ ...command, ...change })).toMatchObject({
        ok: false,
        code: "IDEMPOTENCY_CONFLICT",
      });
    }
    expect(await h.service.recordSettlement({ ...command, idempotencyKey: k4 })).toMatchObject({
      ok: false,
      code: "CONCURRENCY_CONFLICT",
    });
    expect(
      await h.service.prepareSettlement({
        providerId: "provider-1",
        transactionReferences: [c.collection.id],
        expectedVersion: 0,
        idempotencyKey: k4,
      }),
    ).toMatchObject({ ok: false, code: "CONCURRENCY_CONFLICT" });

    const stored = h.settlements.get(original.id)!;
    expect(stored).toEqual(afterFirst);
    expect(h.settlements.size).toBe(1);
    expect(stored).toMatchObject({
      amount: m("90.00"),
      amountSettled: m("25.25"),
      status: "PARTIAL",
      version: 2,
      bookingIds: ["booking-1"],
      transactionReferences: [c.collection.id],
      collectionLinks: [
        {
          transactionReference: c.collection.id,
          bookingId: "booking-1",
          providerId: "provider-1",
          deliveryAgentId: "agent-1",
          deliveryConfirmationReference: "delivery-booking-1",
          collectionReference: "collection-booking-1",
        },
      ],
    });
    expect(subtractBdtMoney(stored.amount, stored.amountSettled)).toEqual(m("64.75"));
    expect(stored.history).toEqual([
      ...originalSnapshot.history,
      {
        sequence: 2,
        action: "SETTLEMENT_RECORDED",
        actorId: "finance-1",
        at: ts,
        reason: command.reason,
        reference: command.externalReference,
        version: 2,
        financialStatus: "PARTIAL",
        amountDelta: command.amount,
      },
    ]);
    expect(original).toEqual(originalSnapshot);
    expect(h.collections.get(c.collection.id)).toEqual(originalCollection);
    expect(Object.isFrozen(original.amount)).toBe(true);
    expect(Object.isFrozen(original.history)).toBe(true);

    options.denied = "RECORD_SETTLEMENT";
    expect(await h.service.recordSettlement(command)).toMatchObject({
      ok: false,
      code: "NOT_ALLOWED",
    });
    h.setActor({ id: "customer-1", kind: "CUSTOMER" });
    expect(
      await h.service.recordSettlement({ ...command, expectedVersion: 2, idempotencyKey: k4 }),
    ).toMatchObject({ ok: false, code: "NOT_ALLOWED" });
    expect(h.settlements.get(original.id)).toEqual(afterFirst);
  });

  it("replays a COD correction once, rejects conflicting retries and preserves its source snapshot", async () => {
    const options = { collected: "80.00", denied: null as string | null };
    const h = harness(options);
    const c = await collect(h);
    if (!c.ok) throw new Error("collection setup failed");
    const original = h.collections.get(c.collection.id)!;
    const originalSnapshot = structuredClone(original);
    h.setActor({ id: "finance-1", kind: "FINANCE" });
    const command = {
      collectionId: c.collection.id,
      correctionReference: "cod-retry-correction",
      correctionAmount: m("20.00"),
      reason: "Receipt reviewed",
      expectedVersion: 1,
      idempotencyKey: k2,
    };
    const first = await h.service.reconcileCollection(command);
    expect(first.ok).toBe(true);
    if (!first.ok) throw new Error(first.code);
    const afterFirst = structuredClone(h.collections.get(original.id)!);

    expect(await h.service.reconcileCollection(command)).toEqual(first);
    for (const change of [
      { correctionAmount: m("19.99") },
      { correctionReference: "different-correction" },
      { reason: "Changed correction" },
    ]) {
      expect(await h.service.reconcileCollection({ ...command, ...change })).toMatchObject({
        ok: false,
        code: "IDEMPOTENCY_CONFLICT",
      });
    }
    expect(await h.service.reconcileCollection({ ...command, idempotencyKey: k3 })).toMatchObject({
      ok: false,
      code: "CONCURRENCY_CONFLICT",
    });

    const stored = h.collections.get(original.id)!;
    expect(stored).toEqual(afterFirst);
    expect(h.collections.size).toBe(1);
    if (!originalSnapshot.discrepancy) throw new Error("discrepancy setup failed");
    expect(stored).toEqual({
      ...originalSnapshot,
      version: 2,
      discrepancy: {
        ...originalSnapshot.discrepancy,
        correctionReference: command.correctionReference,
        correctionAmount: command.correctionAmount,
        corrections: [
          {
            reference: command.correctionReference,
            amount: command.correctionAmount,
            reason: command.reason,
            actorId: "finance-1",
            at: ts,
          },
        ],
      },
      history: [
        ...originalSnapshot.history,
        {
          sequence: 2,
          action: "COD_RECONCILED",
          actorId: "finance-1",
          at: ts,
          reason: command.reason,
          reference: command.correctionReference,
          version: 2,
          financialStatus: "PARTIAL",
          amountDelta: null,
        },
      ],
    });
    expect(stored).toMatchObject({
      id: c.collection.id,
      bookingId: "booking-1",
      deliveryConfirmationReference: "delivery-booking-1",
      collectionReference: "collection-booking-1",
      expectedAmount: m("100.00"),
      collectedAmount: m("80.00"),
      commissionAmount: m("10.00"),
      providerPayable: m("70.00"),
    });
    expect(original).toEqual(originalSnapshot);
    expect(Object.isFrozen(original.collectedAmount)).toBe(true);
    expect(Object.isFrozen(original.history)).toBe(true);

    options.denied = "RECONCILE_COD";
    expect(await h.service.reconcileCollection(command)).toMatchObject({
      ok: false,
      code: "NOT_ALLOWED",
    });
    h.setActor({ id: "customer-1", kind: "CUSTOMER" });
    expect(
      await h.service.reconcileCollection({ ...command, expectedVersion: 2, idempotencyKey: k3 }),
    ).toMatchObject({ ok: false, code: "NOT_ALLOWED" });
    expect(h.collections.get(original.id)).toEqual(afterFirst);
  });
});
