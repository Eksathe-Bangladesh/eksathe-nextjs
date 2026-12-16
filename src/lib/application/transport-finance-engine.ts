import { createHash, randomUUID } from "node:crypto";

import { z } from "zod";

import type { Prisma, PrismaClient } from "@/generated/prisma/client";

import {
  addBdtMoney,
  compareBdtMoney,
  subtractBdtMoney,
  validateBdtMoney,
} from "../domain/logistics-pricing";
import { trackingIdentifierSchema } from "../domain/logistics-tracking";
import {
  financeCommandSchema,
  transportFinanceConfigSchema,
  transportCommission,
  zeroBdt,
  type TransportFinanceCommand,
} from "./transport-finance-config";
import {
  gatewayResultSchema,
  withGatewayTimeout,
  type TransportGatewayRegistry,
} from "./transport-finance-gateway";
import {
  canReadFinance,
  canReadCollection,
  codComposition,
  financeIdentity,
  financeJson,
  financeLink,
  financialAudit,
  ledger,
  paymentComposition,
  recordEarnings,
  recordVerification,
  type FinanceTx,
  type FinanceLink,
  type TransportPaymentRecord,
  type TransportCodCollection,
  type TransportSettlement,
} from "./transport-finance-persistence";
import { enqueueAndDispatchTransportNotifications } from "./transport-notifications";

type Database = Pick<PrismaClient, "$transaction">;
const hash = (value: string) => createHash("sha256").update(value).digest("hex");
function deny(code = "FINANCE_UNAVAILABLE"): never {
  throw new Error(code);
}
function assertOk<T extends { ok: boolean; code?: string }>(result: T): T {
  if (!result.ok) deny(result.code);
  return result;
}
const reasonCodes = new Set([
  "NOT_ALLOWED",
  "NOT_FOUND",
  "CONFLICT",
  "INVALID_INPUT",
  "IDEMPOTENCY_CONFLICT",
  "GATEWAY_UNAVAILABLE",
  "FINANCE_UNAVAILABLE",
  "DUPLICATE_COLLECTION",
  "SETTLEMENT_INELIGIBLE",
]);
function safeFailure(error: unknown) {
  return {
    ok: false as const,
    code:
      error instanceof Error && reasonCodes.has(error.message)
        ? error.message
        : "FINANCE_UNAVAILABLE",
  };
}
const canonical = (command: TransportFinanceCommand) =>
  JSON.stringify(
    command.action === "VERIFY_PAYMENT" && command.callback
      ? {
          ...command,
          callback: { digest: hash(command.callback.payload + command.callback.signature) },
        }
      : command,
  );

export function createTransportFinanceEngine(
  database: Database,
  gateways: TransportGatewayRegistry,
  clock = () => new Date().toISOString(),
) {
  const transaction = <T>(run: (tx: FinanceTx) => Promise<T>) =>
    database.$transaction(run, { isolationLevel: "Serializable" });
  async function configuration(tx: FinanceTx) {
    const row = await tx.platformSetting.findUnique({ where: { key: "transport.finance.policy" } });
    const config = transportFinanceConfigSchema.parse(row?.value),
      now = clock();
    if (now < config.effectiveFrom || (config.effectiveUntil && now >= config.effectiveUntil))
      deny();
    return config;
  }
  async function prepare(tx: FinanceTx, userId: string, command: TransportFinanceCommand) {
    const actor = await financeIdentity(tx, userId),
      config = await configuration(tx);
    const payment =
      "paymentId" in command
        ? await tx.transportPaymentRecord.findUnique({ where: { id: command.paymentId } })
        : null;
    const settlement =
      "settlementId" in command
        ? await tx.transportProviderSettlement.findUnique({ where: { id: command.settlementId } })
        : null;
    const discrepancy =
      "discrepancyId" in command
        ? await tx.transportFinanceDiscrepancy.findUnique({ where: { id: command.discrepancyId } })
        : null;
    if (
      ("paymentId" in command && !payment) ||
      ("settlementId" in command && !settlement) ||
      ("discrepancyId" in command && !discrepancy)
    )
      deny("NOT_FOUND");
    const bookingId =
      "bookingId" in command ? command.bookingId : (payment?.bookingId ?? discrepancy?.bookingId);
    const link = bookingId ? await financeLink(tx, bookingId, config) : null;
    if (link && !canReadFinance(actor, link) && command.action !== "COLLECT_COD")
      deny("NOT_ALLOWED");
    if (
      payment &&
      link &&
      (JSON.stringify(payment.acceptedSnapshot) !== JSON.stringify(link.quote.acceptedSnapshot) ||
        (payment.record as unknown as TransportPaymentRecord).policyRevision !==
          config.methods.revision)
    )
      deny();
    if (command.action === "INITIATE_PAYMENT" && actor.userId !== link?.booking.customerId)
      deny("NOT_ALLOWED");
    if (
      ["VERIFY_PAYMENT", "CANCEL_PAYMENT"].includes(command.action) &&
      !actor.finance &&
      actor.userId !== link?.booking.customerId
    )
      deny("NOT_ALLOWED");
    if (
      ["PREPARE_SETTLEMENT", "VERIFY_SETTLEMENT", "VERIFY_REFUND", "RESOLVE_DISCREPANCY"].includes(
        command.action,
      ) &&
      !actor.finance
    )
      deny("NOT_ALLOWED");
    if (
      ["RECONCILE", "REPORT_DISCREPANCY"].includes(command.action) &&
      !actor.finance &&
      !actor.operations
    )
      deny("NOT_ALLOWED");
    let deliveryId: string | undefined, tripId: string | undefined;
    if (command.action === "COLLECT_COD") {
      if (!link || !config.cod) deny();
      const trip = link.booking.trips[0];
      if (!trip) deny();
      tripId = trip.id;
      const driver = await tx.transportDriverAssociation.findFirst({
        where: {
          userId,
          providerId: link.booking.providerId,
          driverRecordId: trip.driverId,
          status: "ACTIVE",
        },
      });
      if (!driver || actor.finance) deny("NOT_ALLOWED");
      const proof = await tx.transportEvidence.findFirst({
        where: {
          bookingId: link.booking.id,
          tripId: trip.id,
          customerId: link.booking.customerId,
          submitterId: link.booking.customerId,
          status: "CONSUMED",
          consumedPurpose: "delivery-confirmation",
        },
      });
      if (
        !proof?.consumedAt ||
        !proof.verifiedAt ||
        (proof.expiresAt && proof.expiresAt <= new Date(clock()))
      )
        deny();
      deliveryId = proof.id;
    }
    const scope = `finance:${userId}:${command.action}:${command.idempotencyKey}`;
    const prior = await tx.transportFinancialReceipt.findUnique({ where: { scope } });
    if (prior && prior.canonical !== canonical(command)) deny("IDEMPOTENCY_CONFLICT");
    const method = command.action === "INITIATE_PAYMENT" ? command.methodCode : payment?.methodCode;
    const gatewayConfig = config.gateways.find((g) => g.methodCode === method);
    const adapter =
      command.action === "COLLECT_COD"
        ? config.cod?.adapter
        : command.action === "VERIFY_SETTLEMENT"
          ? config.settlement?.adapter
          : command.action === "VERIFY_REFUND"
            ? config.refund?.adapter
            : gatewayConfig?.adapter;
    const fingerprint = JSON.stringify({
      config,
      quote: link?.quote.acceptedSnapshot,
      booking: link?.booking.id,
      customer: link?.booking.customerId,
      provider: link?.booking.providerId,
      trip: link?.booking.trips[0],
      paymentVersion: payment?.version,
      settlementVersion: settlement?.version,
      discrepancyVersion: discrepancy?.version,
    });
    return {
      actor,
      config,
      payment,
      settlement,
      discrepancy,
      link,
      deliveryId,
      tripId,
      scope,
      prior,
      gatewayConfig,
      adapter,
      fingerprint,
    };
  }
  type Prepared = Awaited<ReturnType<typeof prepare>>;

  async function reconciliation(tx: FinanceTx, link: FinanceLink) {
    const [payment, cod, entries, allocations, refunds] = await Promise.all([
      tx.transportPaymentRecord.findUnique({ where: { bookingId: link.booking.id } }),
      tx.transportCodCollectionRecord.findUnique({ where: { bookingId: link.booking.id } }),
      tx.transportFinanceLedger.findMany({
        where: { bookingId: link.booking.id },
        orderBy: { createdAt: "asc" },
      }),
      tx.transportSettlementAllocation.findMany({
        where: { collection: { bookingId: link.booking.id } },
        include: { settlement: true },
      }),
      tx.transportRefundRecord.findMany({ where: { payment: { bookingId: link.booking.id } } }),
    ]);
    const money = (amount: { toString(): string }) =>
      validateBdtMoney({ amount: amount.toString(), currency: "BDT" });
    const paymentAmount = payment?.status === "CONFIRMED" ? money(payment.amount) : zeroBdt();
    const codAmount = cod ? money(cod.collectedAmount) : zeroBdt();
    const collected = addBdtMoney(paymentAmount, codAmount);
    const refunded = refunds
      .filter((r) => r.status === "CONFIRMED")
      .reduce((sum, r) => addBdtMoney(sum, money(r.amount)), zeroBdt());
    const sum = (kind: string) =>
      entries
        .filter((e) => e.kind === kind)
        .reduce((total, e) => addBdtMoney(total, money(e.amount)), zeroBdt());
    const commission = sum("COMMISSION"),
      payable = sum("PROVIDER_PAYABLE"),
      payout = sum("SETTLED");
    const problems: string[] = [];
    const resourceIds = [
      payment?.id,
      cod?.id,
      ...allocations.map((a) => a.settlement.id),
      ...refunds.map((r) => r.id),
    ].filter((v): v is string => Boolean(v));
    const verifiedRows = await tx.transportFinancialVerification.findMany({
      where: { resourceId: { in: resourceIds } },
    });
    const verifiedAmount = (
      kind: string,
      resourceId: string,
      amount: ReturnType<typeof validateBdtMoney>,
    ) =>
      verifiedRows.some(
        (v) =>
          v.kind === kind &&
          v.resourceId === resourceId &&
          v.status === "CONFIRMED" &&
          compareBdtMoney(money(v.amount), amount) === 0,
      );
    if (payment?.status === "CONFIRMED" && !verifiedAmount("PAYMENT", payment.id, paymentAmount))
      problems.push("PAYMENT_VERIFICATION_MISSING");
    if (cod && !verifiedAmount("COD", cod.id, codAmount)) problems.push("COD_VERIFICATION_MISSING");
    for (const allocation of allocations)
      if (
        allocation.settlement.status === "SETTLED" &&
        !verifiedAmount(
          "SETTLEMENT",
          allocation.settlement.id,
          money(allocation.settlement.amountSettled),
        )
      )
        problems.push("SETTLEMENT_VERIFICATION_MISSING");
    for (const refund of refunds)
      if (!verifiedAmount("REFUND", refund.id, money(refund.amount)))
        problems.push("REFUND_VERIFICATION_MISSING");
    const commissionEntry = entries.find((e) => e.kind === "COMMISSION");
    if (commissionEntry) {
      try {
        const config = await configuration(tx);
        const historical = z
          .strictObject({ policy: z.unknown(), approval: z.unknown() })
          .parse(commissionEntry.policySnapshot);
        const approved = transportCommission(
          { ...config, commission: historical },
          link.snapshot.total,
          link.snapshot.policyRevision,
          commissionEntry.createdAt.toISOString(),
        );
        if (
          approved.revision !== commissionEntry.policyRevision ||
          compareBdtMoney(approved.amount, commission) !== 0
        )
          problems.push("COMMISSION_MISMATCH");
      } catch {
        problems.push("COMMISSION_POLICY_UNAVAILABLE");
      }
    }
    if (payment?.status === "CONFIRMED" && cod) problems.push("DUPLICATE_FUNDING");
    if (compareBdtMoney(collected, zeroBdt()) === 0) problems.push("UNMATCHED");
    else if (compareBdtMoney(collected, link.snapshot.total) !== 0)
      problems.push("AMOUNT_MISMATCH");
    if (compareBdtMoney(collected, sum("COLLECTED")) !== 0) problems.push("LEDGER_MISMATCH");
    if (compareBdtMoney(collected, addBdtMoney(commission, payable)) !== 0)
      problems.push("PAYABLE_MISMATCH");
    if (compareBdtMoney(payout, payable) > 0 || allocations.length > 1)
      problems.push("SETTLEMENT_MISMATCH");
    if (
      compareBdtMoney(
        refunded,
        addBdtMoney(sum("COMMISSION_REVERSAL"), sum("PAYABLE_REVERSAL")),
      ) !== 0
    )
      problems.push("REFUND_REVERSAL_MISMATCH");
    if (compareBdtMoney(refunded, sum("REFUND")) !== 0 || compareBdtMoney(refunded, collected) > 0)
      problems.push("REFUND_MISMATCH");
    const refs = entries.map((e) => e.sourceKey);
    if (new Set(refs).size !== refs.length) problems.push("DUPLICATE_REFERENCE");
    const status = problems.length ? "UNMATCHED" : "MATCHED";
    return {
      status,
      problems,
      quoteId: link.quote.id,
      acceptedAmount: link.snapshot.total,
      paymentAmount,
      codAmount,
      collected,
      commission,
      payable,
      includedCharges: sum("INCLUDED_CHARGES"),
      refunded,
      settled: payout,
      paymentStatus: payment?.status ?? "NOT_INITIATED",
      codStatus: cod?.status ?? "NOT_COLLECTED",
      settlements: allocations.map((a) => ({
        id: a.settlement.id,
        status: a.settlement.status,
        reference: a.settlement.reference,
      })),
    };
  }

  async function apply(
    tx: FinanceTx,
    prepared: Prepared,
    command: TransportFinanceCommand,
    external: unknown,
    adapter: string | undefined,
    callbackEventId: string | null,
  ) {
    const { actor, config, link, payment, settlement } = prepared,
      now = clock();
    let result: unknown;
    if (command.action === "INITIATE_PAYMENT") {
      if (!link || !prepared.gatewayConfig) deny();
      const existingCod = await tx.transportCodCollectionRecord.findUnique({
        where: { bookingId: link.booking.id },
      });
      if (existingCod) deny("CONFLICT");
      transportCommission(config, link.snapshot.total, link.snapshot.policyRevision, now);
      const token = hash(`${actor.userId}:${link.booking.id}:${command.idempotencyKey}`).slice(
          0,
          40,
        ),
        paymentId = `payment_${token}`,
        reference = `paymentref_${token}`;
      const service = paymentComposition(tx, actor, link, config, now, null, {
        payment: paymentId,
        reference,
      });
      assertOk(
        await service.createObligation({
          bookingId: link.booking.id,
          acceptedQuoteId: link.quote.id,
          methodCode: command.methodCode,
          expectedVersion: 0,
          idempotencyKey: command.idempotencyKey,
        }),
      );
      const initiated = assertOk(
        await service.initiate({
          paymentId,
          command: { expectedVersion: 1, idempotencyKey: command.idempotencyKey },
        }),
      );
      const intent = z
        .strictObject({
          transactionReference: z.string().min(1).max(100),
          paymentReference: z.literal(reference),
          checkoutUrl: z.url().nullable(),
        })
        .parse(external);
      if (
        intent.checkoutUrl &&
        (new URL(intent.checkoutUrl).protocol !== "https:" ||
          !prepared.gatewayConfig.checkoutOrigins.includes(new URL(intent.checkoutUrl).origin))
      )
        deny();
      await tx.transportPaymentTransaction.create({
        data: {
          id: randomUUID(),
          paymentId,
          adapter: adapter!,
          reference: intent.transactionReference,
          checkoutUrl: intent.checkoutUrl,
        },
      });
      result = { ...initiated, checkoutUrl: intent.checkoutUrl };
    } else if (command.action === "VERIFY_PAYMENT" || command.action === "CANCEL_PAYMENT") {
      if (!link || !payment || !adapter) deny();
      const verified = gatewayResultSchema.parse(external);
      const record = payment.record as unknown as TransportPaymentRecord;
      if (
        verified.resourceReference !== payment.paymentReference ||
        verified.verifiedAt > now ||
        verified.verifiedAt < (record.initiatedAt ?? record.createdAt)
      )
        deny();
      const transactionRow = await tx.transportPaymentTransaction.findUnique({
        where: { paymentId: payment.id },
      });
      if (
        !transactionRow ||
        verified.reference !== transactionRow.reference ||
        transactionRow.adapter !== adapter
      )
        deny();
      if (verified.status === "PENDING")
        return {
          ok: true,
          payment: { id: payment.id, status: "PENDING", version: payment.version },
        };
      const service = paymentComposition(tx, actor, link, config, now, {
        ...verified,
        reference: `${adapter}:${verified.reference}`,
      });
      if (compareBdtMoney(verified.amount, link.snapshot.total) !== 0) {
        await recordVerification(tx, "PAYMENT_MISMATCH", payment.id, adapter, verified);
        const report = await tx.transportFinanceReconciliation.create({
          data: {
            id: randomUUID(),
            bookingId: link.booking.id,
            actorId: actor.userId,
            status: "UNMATCHED",
            snapshot: financeJson({
              expected: link.snapshot.total,
              observed: verified.amount,
              verificationReference: verified.verificationReference,
              problems: ["AMOUNT_MISMATCH"],
            }),
          },
        });
        await tx.transportFinanceDiscrepancy.create({
          data: {
            id: randomUUID(),
            bookingId: link.booking.id,
            reconciliationId: report.id,
            status: "OPEN",
            version: 1,
            reason: "Trusted payment amount differs from the accepted quote",
          },
        });
        return {
          ok: true,
          payment: { id: payment.id, status: payment.status, version: payment.version },
          verificationStatus: "AMOUNT_MISMATCH",
        };
      }
      if (command.action === "CANCEL_PAYMENT" && verified.status !== "CANCELLED") deny();
      if (verified.status === "CANCELLED")
        result = assertOk(
          await service.closePending({
            paymentId: payment.id,
            action: "CANCEL_PAYMENT",
            command: {
              expectedVersion: command.expectedVersion,
              idempotencyKey: command.idempotencyKey,
            },
            reason: "Cancellation independently verified by payment provider",
          }),
        );
      else
        result = assertOk(
          await service.verify({
            paymentId: payment.id,
            command: {
              expectedVersion: command.expectedVersion,
              idempotencyKey: command.idempotencyKey,
            },
          }),
        );
      await recordVerification(tx, "PAYMENT", payment.id, adapter, verified);
      if (verified.status === "CONFIRMED") {
        await recordEarnings(tx, link, config, verified.amount, payment.id, now);
        await enqueueAndDispatchTransportNotifications(tx, [
          {
            resourceKind: "payment",
            resourceId: payment.id,
            bookingId: link.booking.id,
            recipientUserId: link.booking.customerId,
            template: "payment.verified",
            sequence: 1,
            policyVersion: config.revision,
          },
        ]);
      }
    } else if (command.action === "COLLECT_COD") {
      if (!link || !config.cod || !adapter) deny();
      if (await tx.transportPaymentRecord.findUnique({ where: { bookingId: link.booking.id } }))
        deny("CONFLICT");
      const verified = gatewayResultSchema.parse(external);
      if (
        verified.status !== "CONFIRMED" ||
        verified.resourceReference !== link.booking.id ||
        verified.reference !== command.collectionReference ||
        verified.verifiedAt > now ||
        (!config.cod.allowDiscrepancies &&
          compareBdtMoney(verified.amount, link.snapshot.total) !== 0)
      )
        deny();
      const service = codComposition(tx, actor, config, now, {
        link,
        verification: verified,
        tripId: prepared.tripId,
        deliveryId: prepared.deliveryId,
      });
      const collected = assertOk(
        await service.recordCollection({
          bookingId: link.booking.id,
          deliveryConfirmationReference: prepared.deliveryId,
          collectionReference: `${adapter}_${verified.reference}`,
          collectedAmount: verified.amount,
          expectedVersion: 0,
          idempotencyKey: command.idempotencyKey,
        }),
      );
      if (!collected.ok) deny();
      await recordVerification(tx, "COD", collected.collection.id, adapter, verified);
      await recordEarnings(tx, link, config, verified.amount, collected.collection.id, now);
      {
        const provider = await tx.providerProfile.findUnique({
          where: { id: link.booking.providerId },
          select: { userId: true },
        });
        const recipients = [
          link.booking.customerId,
          ...(provider?.userId ? [provider.userId] : []),
        ];
        await enqueueAndDispatchTransportNotifications(
          tx,
          recipients.map((recipientUserId) => ({
            resourceKind: "cod_collection",
            resourceId: collected.collection.id,
            bookingId: link.booking.id,
            recipientUserId,
            template: "cod.collected",
            sequence: 1,
            policyVersion: config.revision,
          })),
        );
      }
      result = collected;
    } else if (command.action === "PREPARE_SETTLEMENT") {
      const p = config.settlement;
      if (!p || new Set(command.collectionIds).size !== command.collectionIds.length)
        deny("INVALID_INPUT");
      const collections = await tx.transportCodCollectionRecord.findMany({
        where: { id: { in: command.collectionIds }, providerId: command.providerId },
      });
      if (
        collections.length !== command.collectionIds.length ||
        collections.some(
          (c) => c.collectedAt < new Date(p.periodStart) || c.collectedAt >= new Date(p.periodEnd),
        )
      )
        deny("SETTLEMENT_INELIGIBLE");
      if (
        await tx.transportSettlementAllocation.findFirst({
          where: { collectionId: { in: command.collectionIds } },
        })
      )
        deny("CONFLICT");
      for (const c of collections) {
        await financeLink(tx, c.bookingId, config);
        if (
          await tx.transportFinanceDiscrepancy.findFirst({
            where: { bookingId: c.bookingId, status: "OPEN" },
          })
        )
          deny("SETTLEMENT_INELIGIBLE");
      }
      result = assertOk(
        await codComposition(tx, actor, config, now, {}).prepareSettlement({
          providerId: command.providerId,
          transactionReferences: command.collectionIds,
          expectedVersion: 0,
          idempotencyKey: command.idempotencyKey,
        }),
      );
    } else if (command.action === "VERIFY_SETTLEMENT") {
      if (!settlement || !config.settlement || !adapter) deny();
      const verified = gatewayResultSchema.parse(external),
        record = settlement.record as unknown as TransportSettlement;
      if (
        verified.resourceReference !== settlement.id ||
        verified.reference !== command.reference ||
        verified.verifiedAt > now ||
        !["CONFIRMED", "FAILED"].includes(verified.status)
      )
        deny();
      result = assertOk(
        await codComposition(tx, actor, config, now, {}).recordSettlement({
          settlementId: settlement.id,
          amount: verified.amount,
          outcome: verified.status === "CONFIRMED" ? "SUCCESS" : "FAILED",
          externalReference: `${adapter}_${verified.reference}`,
          reason: "Payout independently verified by settlement provider",
          expectedVersion: command.expectedVersion,
          idempotencyKey: command.idempotencyKey,
        }),
      );
      await recordVerification(tx, "SETTLEMENT", settlement.id, adapter, verified);
      if (verified.status === "CONFIRMED")
        for (const collectionId of record.transactionReferences) {
          const c = await tx.transportCodCollectionRecord.findUnique({
            where: { id: collectionId },
          });
          if (!c) deny();
          const linked = await financeLink(tx, c.bookingId, config);
          await ledger(
            tx,
            linked,
            "SETTLED",
            c.providerPayable.toString(),
            settlement.id,
            config.settlement.revision,
          );
        }
      if (verified.status === "CONFIRMED") {
        const provider = await tx.providerProfile.findUnique({
          where: { id: settlement.providerId },
          select: { userId: true },
        });
        if (provider?.userId)
          await enqueueAndDispatchTransportNotifications(tx, [
            {
              resourceKind: "settlement",
              resourceId: settlement.id,
              bookingId: null,
              recipientUserId: provider.userId,
              template: "settlement.completed",
              sequence: settlement.version + 1,
              policyVersion: config.settlement.revision,
            },
          ]);
      }
    } else if (command.action === "VERIFY_REFUND") {
      if (
        !link ||
        !payment ||
        !config.refund ||
        !adapter ||
        payment.status !== "CONFIRMED" ||
        !config.refund.eligibleBookingStatuses.includes(link.booking.status)
      )
        deny();
      if (
        await tx.transportFinanceLedger.findFirst({
          where: { bookingId: link.booking.id, kind: "SETTLED" },
        })
      )
        deny("CONFLICT");
      const verified = gatewayResultSchema.parse(external);
      if (
        verified.resourceReference !== payment.paymentReference ||
        verified.reference !== command.reference ||
        verified.status !== "CONFIRMED" ||
        compareBdtMoney(verified.amount, link.snapshot.total) !== 0 ||
        verified.verifiedAt > now
      )
        deny();
      const refund = await tx.transportRefundRecord.create({
        data: {
          id: randomUUID(),
          paymentId: payment.id,
          reference: `${adapter}:${verified.reference}`,
          amount: verified.amount.amount,
          status: "CONFIRMED",
          policyRevision: config.refund.revision,
          verifiedAt: new Date(verified.verifiedAt),
          reason: command.reason,
        },
      });
      await recordVerification(tx, "REFUND", refund.id, adapter, verified);
      await ledger(tx, link, "REFUND", verified.amount.amount, refund.id, config.refund.revision);
      const earned = await tx.transportFinanceLedger.findMany({
        where: { bookingId: link.booking.id },
      });
      for (const [kind, reversal] of [
        ["COMMISSION", "COMMISSION_REVERSAL"],
        ["PROVIDER_PAYABLE", "PAYABLE_REVERSAL"],
      ]) {
        const original = earned.find((e) => e.kind === kind);
        if (!original) deny();
        await ledger(
          tx,
          link,
          reversal,
          original.amount.toString(),
          refund.id,
          config.refund.revision,
        );
      }
      await financialAudit(tx, "REFUND", refund.id, 1, actor.userId, {
        reference: refund.reference,
        reason: command.reason,
        amount: verified.amount,
        policyRevision: config.refund.revision,
      });
      result = {
        ok: true,
        refund: { id: refund.id, status: refund.status, amount: verified.amount },
      };
    } else {
      if (!link) deny();
      const snapshot = await reconciliation(tx, link);
      const report = await tx.transportFinanceReconciliation.create({
        data: {
          id: randomUUID(),
          bookingId: link.booking.id,
          actorId: actor.userId,
          status: snapshot.status,
          snapshot: financeJson(snapshot),
        },
      });
      if (command.action === "RESOLVE_DISCREPANCY") {
        if (snapshot.status !== "MATCHED" || !prepared.discrepancy) deny("CONFLICT");
        const changed = await tx.transportFinanceDiscrepancy.updateMany({
          where: { id: prepared.discrepancy.id, status: "OPEN", version: command.expectedVersion },
          data: {
            status: "RESOLVED",
            version: command.expectedVersion + 1,
            resolvedAt: new Date(now),
          },
        });
        if (changed.count !== 1) deny("CONFLICT");
        await financialAudit(
          tx,
          "DISCREPANCY",
          prepared.discrepancy.id,
          command.expectedVersion + 1,
          actor.userId,
          { action: "RESOLVED", reason: command.reason, reconciliationId: report.id, at: now },
        );
      } else if (command.action === "REPORT_DISCREPANCY" || snapshot.status !== "MATCHED") {
        const discrepancy = await tx.transportFinanceDiscrepancy.create({
          data: {
            id: randomUUID(),
            bookingId: link.booking.id,
            reconciliationId: report.id,
            status: "OPEN",
            version: 1,
            reason:
              command.action === "REPORT_DISCREPANCY"
                ? command.reason
                : snapshot.problems.join(", "),
          },
        });
        await financialAudit(tx, "DISCREPANCY", discrepancy.id, 1, actor.userId, {
          action: "OPENED",
          reason: discrepancy.reason,
          reconciliationId: report.id,
          at: now,
        });
      }
      result = { ok: true, reconciliation: { id: report.id, ...snapshot } };
    }
    if (callbackEventId)
      await tx.transportFinancialReceipt.create({
        data: {
          scope: `callback:${adapter}:${callbackEventId}`,
          canonical: payment!.id,
          result: financeJson(result),
        },
      });
    return result;
  }

  return {
    async execute(userId: string, raw: unknown) {
      const parsed = financeCommandSchema.safeParse(raw);
      if (!parsed.success) return { ok: false as const, code: "INVALID_INPUT" };
      const command = parsed.data;
      try {
        const initial = await transaction((tx) => prepare(tx, userId, command));
        const gateway = initial.adapter ? gateways[initial.adapter] : undefined;
        let callbackEventId: string | null = null;
        if (command.action === "VERIFY_PAYMENT" && command.callback) {
          if (!gateway?.authenticateCallback || !initial.payment) deny("GATEWAY_UNAVAILABLE");
          const event = gateway.authenticateCallback({ ...command.callback, now: clock() });
          const txn = await transaction((tx) =>
            tx.transportPaymentTransaction.findUnique({
              where: { paymentId: initial.payment!.id },
            }),
          );
          if (
            event.paymentReference !== initial.payment.paymentReference ||
            event.transactionReference !== txn?.reference
          )
            deny("NOT_ALLOWED");
          callbackEventId = event.eventId;
        }
        if (initial.prior) return initial.prior.result as { ok: true };
        if (
          (command.action === "VERIFY_PAYMENT" || command.action === "CANCEL_PAYMENT") &&
          (initial.payment?.status !== "PENDING" ||
            initial.payment.version !== command.expectedVersion)
        ) {
          if (!callbackEventId) deny("CONFLICT");
        }
        if (command.action === "INITIATE_PAYMENT")
          await transaction(async (tx) => {
            if (
              (await tx.transportPaymentRecord.findUnique({
                where: { bookingId: command.bookingId },
              })) ||
              (await tx.transportCodCollectionRecord.findUnique({
                where: { bookingId: command.bookingId },
              }))
            )
              deny("CONFLICT");
          });
        if (callbackEventId) {
          const prior = await transaction((tx) =>
            tx.transportFinancialReceipt.findUnique({
              where: { scope: `callback:${initial.adapter}:${callbackEventId}` },
            }),
          );
          if (prior) {
            if (prior.canonical !== initial.payment?.id) deny("IDEMPOTENCY_CONFLICT");
            return prior.result as { ok: true };
          }
        }
        let external: unknown = null;
        if (command.action === "INITIATE_PAYMENT") {
          if (!gateway || !initial.link) deny("GATEWAY_UNAVAILABLE");
          if (
            !initial.config.methods.methods.some((m) => m.code === command.methodCode && m.enabled)
          )
            deny("NOT_ALLOWED");
          const token = hash(`${userId}:${command.bookingId}:${command.idempotencyKey}`).slice(
            0,
            40,
          );
          external = await withGatewayTimeout((signal) =>
            gateway.initiate({
              paymentReference: `paymentref_${token}`,
              amount: initial.link!.snapshot.total,
              methodCode: command.methodCode,
              idempotencyKey: `paymentref_${token}`,
              signal,
            }),
          );
        } else if (
          command.action === "VERIFY_PAYMENT" ||
          command.action === "CANCEL_PAYMENT" ||
          command.action === "VERIFY_REFUND"
        ) {
          if (!gateway || !initial.payment) deny("GATEWAY_UNAVAILABLE");
          const txn = await transaction((tx) =>
            tx.transportPaymentTransaction.findUnique({
              where: { paymentId: initial.payment!.id },
            }),
          );
          if (!txn) deny();
          const base = {
            paymentReference: initial.payment.paymentReference,
            transactionReference: txn.reference,
          };
          external = await withGatewayTimeout((signal) =>
            command.action === "CANCEL_PAYMENT"
              ? gateway.cancel
                ? gateway.cancel({ ...base, signal })
                : Promise.reject(new Error("GATEWAY_UNAVAILABLE"))
              : command.action === "VERIFY_REFUND"
                ? gateway.verifyRefund
                  ? gateway.verifyRefund({ ...base, reference: command.reference, signal })
                  : Promise.reject(new Error("GATEWAY_UNAVAILABLE"))
                : gateway.verify({ ...base, signal }),
          );
        } else if (command.action === "COLLECT_COD") {
          if (!gateway?.verifyCollection || !initial.tripId) deny("GATEWAY_UNAVAILABLE");
          external = await withGatewayTimeout((signal) =>
            gateway.verifyCollection!({
              bookingId: command.bookingId,
              tripId: initial.tripId!,
              collectorId: userId,
              reference: command.collectionReference,
              signal,
            }),
          );
        } else if (command.action === "VERIFY_SETTLEMENT") {
          if (!gateway?.verifySettlement || !initial.settlement) deny("GATEWAY_UNAVAILABLE");
          external = await withGatewayTimeout((signal) =>
            gateway.verifySettlement!({
              settlementId: command.settlementId,
              providerId: initial.settlement!.providerId,
              reference: command.reference,
              signal,
            }),
          );
        }
        return await transaction(async (tx) => {
          const current = await prepare(tx, userId, command);
          if (current.prior) return current.prior.result as { ok: true };
          if (current.fingerprint !== initial.fingerprint) deny("CONFLICT");
          if (callbackEventId) {
            const prior = await tx.transportFinancialReceipt.findUnique({
              where: { scope: `callback:${current.adapter}:${callbackEventId}` },
            });
            if (prior) {
              if (prior.canonical !== current.payment?.id) deny("IDEMPOTENCY_CONFLICT");
              return prior.result as { ok: true };
            }
          }
          const result = await apply(
            tx,
            current,
            command,
            external,
            initial.adapter,
            callbackEventId,
          );
          await tx.transportFinancialReceipt.create({
            data: {
              scope: current.scope,
              canonical: canonical(command),
              result: financeJson(result),
            },
          });
          return result as { ok: true };
        });
      } catch (error) {
        return safeFailure(error);
      }
    },
    async booking(userId: string, bookingId: string) {
      if (!trackingIdentifierSchema.safeParse(bookingId).success)
        return { ok: false as const, code: "INVALID_INPUT" };
      try {
        return await transaction(async (tx) => {
          const actor = await financeIdentity(tx, userId),
            config = await configuration(tx),
            link = await financeLink(tx, bookingId, config);
          if (!canReadFinance(actor, link) && !canReadCollection(actor, link)) deny("NOT_ALLOWED");
          const payment = await tx.transportPaymentRecord.findUnique({ where: { bookingId } }),
            cod = await tx.transportCodCollectionRecord.findUnique({ where: { bookingId } });
          const paymentResult =
            payment && canReadFinance(actor, link)
              ? assertOk(await paymentComposition(tx, actor, link, config, clock()).get(payment.id))
              : null;
          const history =
            payment && canReadFinance(actor, link)
              ? (
                  await tx.transportFinanceAudit.findMany({
                    where: { kind: "PAYMENT", resourceId: payment.id },
                    orderBy: { sequence: "asc" },
                  })
                ).map((r) => r.event)
              : [];
          const discrepancies =
            actor.finance || actor.operations
              ? await tx.transportFinanceDiscrepancy.findMany({
                  where: { bookingId },
                  orderBy: { id: "asc" },
                })
              : [];
          const financialAuditRows =
            actor.finance || actor.operations
              ? await tx.transportFinanceAudit.findMany({
                  where: {
                    resourceId: {
                      in: [payment?.id, cod?.id, ...discrepancies.map((d) => d.id)].filter(
                        (v): v is string => Boolean(v),
                      ),
                    },
                  },
                  orderBy: { createdAt: "desc" },
                  take: 200,
                })
              : [];
          return {
            ok: true as const,
            bookingId,
            quoteId: link.quote.id,
            permissions: {
              pay: actor.userId === link.booking.customerId,
              verify: actor.finance || actor.userId === link.booking.customerId,
              collect: canReadCollection(actor, link) && !actor.finance,
              refund:
                actor.finance &&
                Boolean(config.refund && gateways[config.refund.adapter]?.verifyRefund),
            },
            acceptedSnapshot: link.snapshot,
            currency: "BDT",
            payment: paymentResult?.ok ? paymentResult.payment : null,
            paymentHistory: history,
            financialAudit: financialAuditRows.map((row) => ({
              id: row.id,
              kind: row.kind,
              sequence: row.sequence,
              actorId: row.actorId,
              event: row.event,
            })),
            methods: config.methods.methods
              .filter((m) => m.enabled)
              .map((m) => ({
                code: m.code,
                available: Boolean(
                  gateways[config.gateways.find((g) => g.methodCode === m.code)?.adapter ?? ""],
                ),
              })),
            codAvailable: Boolean(config.cod && gateways[config.cod.adapter]?.verifyCollection),
            cod: cod
              ? {
                  id: cod.id,
                  status: cod.status,
                  collectionReference: cod.collectionReference,
                  expectedAmount: { amount: cod.expectedAmount.toString(), currency: "BDT" },
                  collectedAmount: { amount: cod.collectedAmount.toString(), currency: "BDT" },
                  collectedAt: cod.collectedAt.toISOString(),
                  history: (cod.record as unknown as TransportCodCollection).history.map(
                    ({ action, at, financialStatus }) => ({ action, at, status: financialStatus }),
                  ),
                }
              : null,
            reconciliation:
              actor.finance || actor.operations || actor.providerId === link.booking.providerId
                ? await reconciliation(tx, link)
                : null,
            discrepancies,
          };
        });
      } catch (error) {
        return safeFailure(error);
      }
    },
    async workspace(userId: string) {
      try {
        return await transaction(async (tx) => {
          const actor = await financeIdentity(tx, userId),
            config = await configuration(tx);
          const privileged = actor.finance || actor.operations;
          const where: Prisma.TransportBookingRecordWhereInput = privileged
            ? {}
            : {
                OR: [
                  { customerId: userId },
                  ...(actor.providerId ? [{ providerId: actor.providerId }] : []),
                  ...(actor.driver
                    ? [
                        {
                          providerId: actor.driver.providerId,
                          trips: { some: { driverId: actor.driver.recordId } },
                        },
                      ]
                    : []),
                ],
              };
          const bookings = await tx.transportBookingRecord.findMany({
            where,
            select: { id: true, reference: true, providerId: true, customerId: true },
            orderBy: { updatedAt: "desc" },
            take: 100,
          });
          const ids = bookings.map((b) => b.id);
          const payments = await tx.transportPaymentRecord.findMany({
            where: {
              bookingId: {
                in: bookings
                  .filter(
                    (b) =>
                      privileged || b.customerId === userId || b.providerId === actor.providerId,
                  )
                  .map((b) => b.id),
              },
            },
            orderBy: { updatedAt: "desc" },
            take: 100,
          });
          const collections = await tx.transportCodCollectionRecord.findMany({
            where: { bookingId: { in: ids } },
            orderBy: { collectedAt: "desc" },
            take: 100,
          });
          const settlements =
            privileged || actor.providerId
              ? await tx.transportProviderSettlement.findMany({
                  where: privileged ? {} : { providerId: actor.providerId! },
                  orderBy: { periodStart: "desc" },
                  take: 100,
                })
              : [];
          const rows =
            privileged || actor.providerId
              ? await tx.transportFinanceLedger.findMany({
                  where: privileged ? {} : { providerId: actor.providerId! },
                })
              : [];
          const sum = (kind: string) =>
            rows
              .filter((r) => r.kind === kind)
              .reduce(
                (s, r) => addBdtMoney(s, { amount: r.amount.toString(), currency: "BDT" }),
                zeroBdt(),
              );
          const collected = sum("COLLECTED"),
            commission = sum("COMMISSION"),
            payable = sum("PROVIDER_PAYABLE"),
            settled = sum("SETTLED"),
            refunds = sum("REFUND");
          // Explicitly approved full refunds reverse payable entries append-only.
          const pending = subtractBdtMoney(
            subtractBdtMoney(payable, sum("PAYABLE_REVERSAL")),
            settled,
          );
          const financialIds = bookings
            .filter((b) => privileged || b.providerId === actor.providerId)
            .map((b) => b.id);
          const discrepancies =
            privileged || actor.providerId
              ? await tx.transportFinanceDiscrepancy.findMany({
                  where: { bookingId: { in: financialIds } },
                  take: 100,
                })
              : [];
          const reconciliationHistory =
            privileged || actor.providerId
              ? await tx.transportFinanceReconciliation.findMany({
                  where: { bookingId: { in: financialIds } },
                  orderBy: { createdAt: "desc" },
                  take: 100,
                })
              : [];
          const completed = await tx.transportEvidence.findMany({
            where: {
              bookingId: { in: [...new Set(rows.map((r) => r.bookingId))] },
              status: "CONSUMED",
              consumedPurpose: "delivery-confirmation",
            },
            select: { bookingId: true },
          });
          const completedIds = new Set(completed.map((e) => e.bookingId));
          const completedRevenue = rows
            .filter((r) => r.kind === "COLLECTED" && completedIds.has(r.bookingId))
            .reduce(
              (sum, r) => addBdtMoney(sum, { amount: r.amount.toString(), currency: "BDT" }),
              zeroBdt(),
            );
          return {
            ok: true as const,
            audience: actor.finance
              ? "finance"
              : actor.operations
                ? "operations"
                : actor.providerId
                  ? "provider"
                  : actor.driver
                    ? "driver"
                    : "customer",
            bookings,
            payments: payments.map((p) => ({
              id: p.id,
              bookingId: p.bookingId,
              status: p.status,
              version: p.version,
              methodCode: p.methodCode,
              amount: p.amount.toString(),
              transactionReference: p.transactionId,
            })),
            collections: collections.map((c) => ({
              id: c.id,
              bookingId: c.bookingId,
              providerId: c.providerId,
              status: c.status,
              reference: c.collectionReference,
              collectedAmount: c.collectedAmount.toString(),
              ...(privileged || actor.providerId === c.providerId
                ? {
                    commission: c.commissionAmount.toString(),
                    payable: c.providerPayable.toString(),
                  }
                : {}),
            })),
            settlements: settlements.map((s) => ({
              id: s.id,
              providerId: s.providerId,
              reference: s.reference,
              status: s.status,
              version: s.version,
              amount: s.amount.toString(),
              amountSettled: s.amountSettled.toString(),
              periodStart: s.periodStart.toISOString(),
              periodEnd: s.periodEnd.toISOString(),
              history: (s.record as unknown as TransportSettlement).history.map(
                ({ action, at, financialStatus }) => ({ action, at, status: financialStatus }),
              ),
            })),
            earnings:
              privileged || actor.providerId
                ? {
                    collected,
                    commission,
                    payable,
                    settled,
                    pending,
                    refunds,
                    completedRevenue,
                    commissionReversed: sum("COMMISSION_REVERSAL"),
                    payableReversed: sum("PAYABLE_REVERSAL"),
                    includedCharges: sum("INCLUDED_CHARGES"),
                  }
                : null,
            discrepancies,
            reconciliationHistory: reconciliationHistory.map((r) => ({
              id: r.id,
              bookingId: r.bookingId,
              status: r.status,
              createdAt: r.createdAt.toISOString(),
              snapshot: r.snapshot,
            })),
            settlementAvailable: Boolean(config.settlement),
            payoutVerificationAvailable: Boolean(
              config.settlement && gateways[config.settlement.adapter]?.verifySettlement,
            ),
          };
        });
      } catch (error) {
        return safeFailure(error);
      }
    },
    async payment(userId: string, paymentId: string) {
      if (!trackingIdentifierSchema.safeParse(paymentId).success)
        return { ok: false as const, code: "INVALID_INPUT" };
      try {
        const bookingId = await transaction(async (tx) => {
          const actor = await financeIdentity(tx, userId);
          const row = await tx.transportPaymentRecord.findUnique({ where: { id: paymentId } });
          if (
            !row ||
            (!actor.finance &&
              !actor.operations &&
              actor.userId !== row.customerId &&
              actor.providerId !== row.providerId)
          )
            deny("NOT_ALLOWED");
          return row.bookingId;
        });
        return this.booking(userId, bookingId);
      } catch (error) {
        return safeFailure(error);
      }
    },
  };
}
