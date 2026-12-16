import { randomUUID } from "node:crypto";

import { z } from "zod";

import type { Prisma } from "@/generated/prisma/client";

import {
  addBdtMoney,
  compareBdtMoney,
  subtractBdtMoney,
  validateBdtMoney,
} from "../domain/logistics-pricing";
import {
  createTransportCodSettlementService,
  type TransportCodCollection,
  type TransportSettlement,
} from "./transport-cod-settlements";
import { transportCommission, type TransportFinanceConfig } from "./transport-finance-config";
import { type GatewayResult } from "./transport-finance-gateway";
import { createTransportPaymentService, type TransportPaymentRecord } from "./transport-payments";
import { validateTransportQuoteSnapshot, type TransportQuoteSnapshot } from "./transport-quotes";

export const financeJson = (value: unknown): Prisma.InputJsonValue =>
  JSON.parse(JSON.stringify(value));
export type FinanceTx = Prisma.TransactionClient;
export async function financeIdentity(tx: FinanceTx, userId: string) {
  const user = await tx.user.findUnique({
    where: { id: userId },
    select: { id: true, status: true, role: true },
  });
  if (!user || user.status !== "active") throw new Error("NOT_ALLOWED");
  const grants = await tx.staffGrant.findMany({
    where: {
      userId,
      scopeKey: { in: ["transport", "logistics-delivery", "transport-vehicle-services", "global"] },
    },
    select: { permission: true },
  });
  const provider = await tx.providerProfile.findUnique({
    where: { userId },
    select: { id: true, status: true },
  });
  const association = await tx.transportDriverAssociation.findUnique({ where: { userId } });
  return {
    userId,
    providerId: provider?.status === "APPROVED" ? provider.id : null,
    driver:
      association?.status === "ACTIVE"
        ? { recordId: association.driverRecordId, providerId: association.providerId }
        : null,
    finance: user.role === "super_admin" || grants.some((g) => g.permission === "FINANCE"),
    operations: user.role === "super_admin" || grants.some((g) => g.permission === "OPERATIONS"),
  };
}
export type FinanceIdentity = Awaited<ReturnType<typeof financeIdentity>>;
export async function financeLink(
  tx: FinanceTx,
  bookingId: string,
  config: TransportFinanceConfig,
) {
  const booking = await tx.transportBookingRecord.findUnique({
    where: { id: bookingId },
    include: {
      trips: true,
      provider: { select: { status: true, user: { select: { status: true } } } },
    },
  });
  if (
    !booking ||
    booking.provider.status !== "APPROVED" ||
    booking.provider.user.status !== "active"
  )
    throw new Error("NOT_ALLOWED");
  const price = z
    .object({ quote: z.object({ id: z.string(), version: z.string() }), total: z.unknown() })
    .parse(booking.price);
  const quote = await tx.transportQuoteRecord.findUnique({ where: { id: price.quote.id } });
  if (
    !quote ||
    quote.status !== "ACCEPTED" ||
    quote.bookingId !== booking.id ||
    quote.customerId !== booking.customerId ||
    (quote.providerId !== null && quote.providerId !== booking.providerId) ||
    String(quote.version) !== price.quote.version
  )
    throw new Error("FINANCE_UNAVAILABLE");
  const snapshot = validateTransportQuoteSnapshot(quote.acceptedSnapshot);
  if (
    snapshot.quoteId !== quote.id ||
    snapshot.policyRevision !== quote.policyRevision ||
    compareBdtMoney(snapshot.total, price.total) !== 0 ||
    !config.eligibleBookingStatuses.includes(booking.status)
  )
    throw new Error("FINANCE_UNAVAILABLE");
  return { booking, quote, snapshot };
}
export type FinanceLink = Awaited<ReturnType<typeof financeLink>>;
export function canReadFinance(actor: FinanceIdentity, link: FinanceLink) {
  return (
    actor.finance ||
    actor.operations ||
    actor.userId === link.booking.customerId ||
    actor.providerId === link.booking.providerId
  );
}
export function canReadCollection(actor: FinanceIdentity, link: FinanceLink) {
  return Boolean(
    actor.driver &&
    actor.driver.providerId === link.booking.providerId &&
    link.booking.trips.some((t) => t.driverId === actor.driver?.recordId),
  );
}
export async function financialAudit(
  tx: FinanceTx,
  kind: string,
  resourceId: string,
  sequence: number,
  actorId: string,
  event: unknown,
) {
  await tx.transportFinanceAudit.create({
    data: { kind, resourceId, sequence, actorId, event: financeJson(event) },
  });
}
export async function recordVerification(
  tx: FinanceTx,
  kind: string,
  resourceId: string,
  adapter: string,
  result: GatewayResult,
) {
  await tx.transportFinancialVerification.create({
    data: {
      id: randomUUID(),
      kind,
      resourceId,
      adapter,
      reference: result.reference,
      verificationReference: result.verificationReference,
      amount: result.amount.amount,
      currency: "BDT",
      status: result.status,
      verifiedAt: new Date(result.verifiedAt),
      evidence: financeJson(result),
    },
  });
}
export async function ledger(
  tx: FinanceTx,
  link: FinanceLink,
  kind: string,
  amount: string,
  reference: string,
  revision: string,
  policySnapshot?: unknown,
) {
  await tx.transportFinanceLedger.create({
    data: {
      bookingId: link.booking.id,
      providerId: link.booking.providerId,
      sourceKey: `${kind}:${reference}:${link.booking.id}`,
      kind,
      amount,
      currency: "BDT",
      reference,
      policyRevision: revision,
      ...(policySnapshot ? { policySnapshot: financeJson(policySnapshot) } : {}),
    },
  });
}
export async function recordEarnings(
  tx: FinanceTx,
  link: FinanceLink,
  config: TransportFinanceConfig,
  amount: ReturnType<typeof validateBdtMoney>,
  reference: string,
  now: string,
) {
  const commission = transportCommission(
    config,
    link.snapshot.total,
    link.snapshot.policyRevision,
    now,
  );
  const payable = subtractBdtMoney(amount, commission.amount);
  await ledger(tx, link, "COLLECTED", amount.amount, reference, config.revision);
  await ledger(
    tx,
    link,
    "COMMISSION",
    commission.amount.amount,
    reference,
    commission.revision,
    config.commission,
  );
  await ledger(
    tx,
    link,
    "PROVIDER_PAYABLE",
    payable.amount,
    reference,
    commission.revision,
    config.commission,
  );
  const charges = link.snapshot.lines
    .filter((l) => l.kind === "ADDITIONAL_CHARGE")
    .reduce(
      (sum, l) => addBdtMoney(sum, l.amount),
      validateBdtMoney({ amount: "0", currency: "BDT" }),
    );
  // Informational component already included in COLLECTED, never added twice.
  await ledger(
    tx,
    link,
    "INCLUDED_CHARGES",
    charges.amount,
    reference,
    link.snapshot.policyRevision,
  );
}

export function paymentComposition(
  tx: FinanceTx,
  actor: FinanceIdentity,
  link: FinanceLink,
  config: TransportFinanceConfig,
  now: string,
  verification: GatewayResult | null = null,
  identifiers?: { payment: string; reference: string },
) {
  const who =
    actor.userId === link.booking.customerId
      ? { id: actor.userId, kind: "CUSTOMER" as const }
      : actor.finance || actor.operations
        ? { id: actor.userId, kind: "OPERATIONS" as const }
        : { id: actor.providerId ?? actor.userId, kind: "PROVIDER" as const };
  return createTransportPaymentService({
    identity: { getActor: async () => who },
    clock: { now: () => now },
    identifiers: {
      generate: async (kind) =>
        kind === "payment" && identifiers
          ? identifiers.payment
          : kind === "payment-reference" && identifiers
            ? identifiers.reference
            : `${kind}_${randomUUID()}`,
    },
    paymentMethods: { resolve: async () => config.methods },
    expiryPolicy: {
      expiresAt: ({ createdAt }) =>
        new Date(Date.parse(createdAt) + config.paymentExpirySeconds * 1000).toISOString(),
    },
    linkage: {
      resolve: async () => ({
        bookingId: link.booking.id,
        quoteId: link.quote.id,
        bookingStatus: "CONFIRMED",
        quoteStatus: "ACCEPTED",
        customerId: link.booking.customerId,
        providerId: link.booking.providerId,
        amount: link.snapshot.total,
        currency: "BDT",
        pricingPolicyRevision: link.snapshot.policyRevision,
      }),
    },
    authorization: {
      authorize: async ({ action, payment, bookingId }) => {
        const read = action === "READ_PAYMENT";
        const allowed = read
          ? canReadFinance(actor, link)
          : who.kind === "CUSTOMER" ||
            (actor.finance &&
              ["VERIFY_PAYMENT", "CANCEL_PAYMENT", "EXPIRE_PAYMENT"].includes(action));
        if (
          !allowed ||
          bookingId !== link.booking.id ||
          (payment &&
            (payment.customerId !== link.booking.customerId ||
              payment.providerId !== link.booking.providerId))
        )
          return null;
        return {
          allowed: true,
          actorId: who.id,
          action,
          resourceId: payment?.id ?? bookingId,
          customerId: link.booking.customerId,
          providerId: link.booking.providerId,
          audience: who.kind,
          authorizationRevision: config.revision,
        };
      },
    },
    verifier: {
      verify: async () =>
        verification
          ? {
              verified: true,
              verificationReference: verification.verificationReference,
              paymentReference: verification.resourceReference,
              transactionId: verification.reference,
              amount: verification.amount,
              currency: "BDT",
              result: verification.status,
              verifiedAt: verification.verifiedAt,
              policyRevision: config.methods.revision,
            }
          : null,
    },
    projectionPolicy: {
      allowedFields: async () => [
        "id",
        "paymentReference",
        "bookingId",
        "acceptedQuoteId",
        "amount",
        "currency",
        "methodCode",
        "version",
        "status",
        "createdAt",
        "initiatedAt",
        "confirmedAt",
        "transactionId",
        "discrepancy",
      ],
    },
    repository: {
      resolve: async (id) =>
        (await tx.transportPaymentRecord.findUnique({ where: { id } }))?.record ?? null,
      findByAcceptedQuote: async (quoteId) =>
        (await tx.transportPaymentRecord.findUnique({ where: { quoteId } }))?.record ?? null,
      findByTransactionId: async (transactionId) =>
        (await tx.transportPaymentRecord.findUnique({ where: { transactionId } }))?.record ?? null,
      history: async (resourceId) =>
        (
          await tx.transportFinanceAudit.findMany({
            where: { kind: "PAYMENT", resourceId },
            orderBy: { sequence: "asc" },
          })
        ).map((row) => row.event),
      findReceipt: async (scope) => {
        const row = await tx.transportFinancialReceipt.findUnique({
          where: { scope: `payment:${scope.actorId}:${scope.action}:${scope.key}` },
        });
        return row ? { canonicalPayload: row.canonical, result: row.result } : null;
      },
      commit: async (command) => {
        const next = command.next;
        if (
          next.bookingId !== link.booking.id ||
          next.acceptedQuoteId !== link.quote.id ||
          compareBdtMoney(next.amount, link.snapshot.total) !== 0
        )
          throw new Error("FINANCE_UNAVAILABLE");
        const data = {
          bookingId: next.bookingId,
          quoteId: next.acceptedQuoteId,
          customerId: next.customerId,
          providerId: next.providerId,
          paymentReference: next.paymentReference,
          methodCode: next.methodCode,
          currency: "BDT",
          amount: next.amount.amount,
          status: next.status,
          version: next.version,
          transactionId: next.transactionId,
          verifiedAt: next.confirmedAt ? new Date(next.confirmedAt) : null,
          record: financeJson(next),
        };
        if (command.previous) {
          const changed = await tx.transportPaymentRecord.updateMany({
            where: { id: next.id, version: command.expectedVersion },
            data,
          });
          if (changed.count !== 1) throw new Error("CONFLICT");
        } else
          await tx.transportPaymentRecord.create({
            data: {
              id: next.id,
              ...data,
              acceptedSnapshot: financeJson(link.quote.acceptedSnapshot),
            },
          });
        await financialAudit(tx, "PAYMENT", next.id, next.version, actor.userId, command.event);
        await tx.transportFinancialReceipt.create({
          data: {
            scope: `payment:${command.scope.actorId}:${command.scope.action}:${command.scope.key}`,
            canonical: command.canonicalPayload,
            result: financeJson(next),
          },
        });
        return { kind: "created", result: next };
      },
    },
  });
}

export function codComposition(
  tx: FinanceTx,
  actor: FinanceIdentity,
  config: TransportFinanceConfig,
  now: string,
  context: {
    link?: FinanceLink;
    verification?: GatewayResult;
    deliveryId?: string;
    tripId?: string;
  },
) {
  const who = {
    id: actor.userId,
    kind: actor.finance ? ("FINANCE" as const) : ("DELIVERY_AGENT" as const),
  };
  return createTransportCodSettlementService({
    actor: async () => who,
    clock: { now: () => now },
    identifiers: { generate: async (kind) => `${kind}_${randomUUID()}` },
    authorize: async ({ action, resourceId }) => {
      if (
        (action === "RECORD_COD" && (!context.link || actor.finance)) ||
        (action !== "RECORD_COD" && action !== "READ_FINANCIAL" && !actor.finance)
      )
        return null;
      const settlement = await tx.transportProviderSettlement.findUnique({
        where: { id: resourceId },
      });
      const revision =
        action.includes("SETTLEMENT") || settlement
          ? config.settlement?.revision
          : context.link
            ? transportCommission(
                config,
                context.link.snapshot.total,
                context.link.snapshot.policyRevision,
                now,
              ).revision
            : null;
      if (!revision) return null;
      return {
        allowed: true,
        actorId: who.id,
        action,
        resourceId,
        policyRevision: revision,
        authorizationRevision: config.revision,
      };
    },
    linkage: {
      resolve: async () =>
        context.link && context.verification
          ? {
              bookingId: context.link.booking.id,
              providerId: context.link.booking.providerId,
              deliveryAgentId: actor.userId,
              deliveryConfirmationReference: context.deliveryId,
              confirmed: true,
              expectedAmount: context.link.snapshot.total,
              currency: "BDT",
              pricingPolicyRevision: context.link.snapshot.policyRevision,
            }
          : null,
      verifyCollectionForSettlement: async ({ transactionReference }) => {
        const row = await tx.transportCodCollectionRecord.findUnique({
          where: { id: transactionReference },
        });
        if (!row) return null;
        const record = row.record as unknown as TransportCodCollection;
        const proof = await tx.transportEvidence.findUnique({
          where: { id: record.deliveryConfirmationReference },
        });
        if (
          !proof ||
          proof.bookingId !== record.bookingId ||
          proof.tripId !== row.tripId ||
          proof.status !== "CONSUMED" ||
          proof.consumedPurpose !== "delivery-confirmation"
        )
          return null;
        const verified = await tx.transportFinancialVerification.findFirst({
          where: { kind: "COD", resourceId: record.id, status: "CONFIRMED" },
        });
        if (
          !verified ||
          compareBdtMoney(
            { amount: verified.amount.toString(), currency: "BDT" },
            record.collectedAmount,
          ) !== 0
        )
          return null;
        return {
          verified: true,
          transactionReference,
          collectionId: row.id,
          bookingId: row.bookingId,
          providerId: row.providerId,
          deliveryAgentId: row.collectorId,
          deliveryConfirmationReference: record.deliveryConfirmationReference,
          collectionReference: row.collectionReference,
        };
      },
    },
    commission: {
      resolve: async () => {
        if (!context.link) return null;
        const c = transportCommission(
          config,
          context.link.snapshot.total,
          context.link.snapshot.policyRevision,
          now,
        );
        return {
          amount: c.amount,
          policyRevision: c.revision,
          pricingPolicyRevision: context.link.snapshot.policyRevision,
          approved: true,
        };
      },
    },
    settlementPolicy: {
      resolve: async () =>
        config.settlement
          ? {
              approved: true,
              revision: config.settlement.revision,
              allowPartial: false,
              eligibleCollectionStatuses: config.settlement.eligibleCollectionStatuses,
            }
          : null,
    },
    projections: {
      fields: async () => [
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
    repository: {
      findCollectionByBooking: async (bookingId) =>
        (await tx.transportCodCollectionRecord.findUnique({ where: { bookingId } }))?.record ??
        null,
      loadCollection: async (id) =>
        (await tx.transportCodCollectionRecord.findUnique({ where: { id } }))?.record ?? null,
      collectionsForSettlement: async ({ providerId, transactionReferences }) =>
        (
          await tx.transportCodCollectionRecord.findMany({
            where: { providerId, id: { in: [...transactionReferences] } },
          })
        ).map((r) => r.record),
      loadSettlement: async (id) =>
        (await tx.transportProviderSettlement.findUnique({ where: { id } }))?.record ?? null,
      findReceipt: async (scope) => {
        const row = await tx.transportFinancialReceipt.findUnique({
          where: { scope: `cod:${scope}` },
        });
        return row ? { payload: row.canonical, record: row.result } : null;
      },
      commit: async (command) => {
        const record = command.collection ?? command.settlement;
        if (!record) throw new Error("FINANCE_UNAVAILABLE");
        if (command.collection) {
          const c = command.collection,
            link = context.link;
          if (!link || !context.tripId) throw new Error("FINANCE_UNAVAILABLE");
          const data = {
            bookingId: c.bookingId,
            quoteId: link.quote.id,
            tripId: context.tripId,
            customerId: link.booking.customerId,
            providerId: c.providerId,
            collectorId: c.deliveryAgentId,
            collectionReference: c.collectionReference,
            expectedAmount: c.expectedAmount.amount,
            collectedAmount: c.collectedAmount.amount,
            commissionAmount: c.commissionAmount.amount,
            providerPayable: c.providerPayable.amount,
            currency: "BDT",
            status: c.status,
            version: c.version,
            record: financeJson(c),
            collectedAt: new Date(c.collectedAt),
          };
          if (command.expectedVersion === 0)
            await tx.transportCodCollectionRecord.create({
              data: {
                id: c.id,
                ...data,
                acceptedSnapshot: financeJson(link.quote.acceptedSnapshot),
              },
            });
          else {
            const changed = await tx.transportCodCollectionRecord.updateMany({
              where: { id: c.id, version: command.expectedVersion },
              data,
            });
            if (changed.count !== 1) throw new Error("CONFLICT");
          }
        } else if (command.settlement) {
          const s = command.settlement,
            p = config.settlement;
          if (!p) throw new Error("FINANCE_UNAVAILABLE");
          const data = {
            providerId: s.providerId,
            reference: s.batchId,
            periodStart: new Date(p.periodStart),
            periodEnd: new Date(p.periodEnd),
            amount: s.amount.amount,
            amountSettled: s.amountSettled.amount,
            currency: "BDT",
            status: s.status,
            version: s.version,
            record: financeJson(s),
          };
          if (command.expectedVersion === 0) {
            await tx.transportProviderSettlement.create({ data: { id: s.id, ...data } });
            for (const collectionId of s.transactionReferences)
              await tx.transportSettlementAllocation.create({
                data: { settlementId: s.id, collectionId },
              });
          } else {
            const changed = await tx.transportProviderSettlement.updateMany({
              where: { id: s.id, version: command.expectedVersion },
              data,
            });
            if (changed.count !== 1) throw new Error("CONFLICT");
          }
        }
        await financialAudit(
          tx,
          command.collection ? "COD" : "SETTLEMENT",
          record.id,
          record.version,
          actor.userId,
          record.history.at(-1),
        );
        await tx.transportFinancialReceipt.create({
          data: {
            scope: `cod:${command.scope}`,
            canonical: command.payload,
            result: financeJson(record),
          },
        });
        return { kind: "created", record };
      },
    },
  });
}

export type {
  TransportPaymentRecord,
  TransportCodCollection,
  TransportSettlement,
  TransportQuoteSnapshot,
};
