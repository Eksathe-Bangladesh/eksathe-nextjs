import { Prisma } from "@/generated/prisma/client";

import { prisma } from "../prisma";
import { enqueueAndDispatchTransportNotifications } from "./transport-notifications";
import type {
  QuoteCommit,
  TransportQuoteDependencies,
  TransportQuoteRecord,
} from "./transport-quotes";

export type QuotePersistenceDb = Pick<
  Prisma.TransactionClient,
  | "transportBookingRecord"
  | "transportQuoteRecord"
  | "transportQuoteAudit"
  | "transportQuoteReceipt"
  | "providerProfile"
  | "transportNotificationIntent"
  | "notification"
>;

export function mapPrismaQuoteAudit(row: {
  sequence: number;
  action: string;
  previousStatus: string | null;
  resultingStatus: string;
  actorId: string;
  audience: string;
  policyRevision: string;
  recordedAt: Date;
  reason: string | null;
}) {
  return {
    sequence: row.sequence,
    action: row.action,
    previousStatus: row.previousStatus,
    resultingStatus: row.resultingStatus,
    actorId: row.actorId,
    audience: row.audience,
    policyRevision: row.policyRevision,
    recordedAt: row.recordedAt.toISOString(),
    reason: row.reason,
  };
}

export function mapPrismaQuoteRecord(
  row: {
    id: string;
    bookingId: string;
    customerId: string;
    providerId: string | null;
    goodsCategory: string;
    vehicleCategory: string;
    distanceKm: string;
    weightKg: string;
    policyVersion: string;
    policyRevision: string;
    calculationRevision: string;
    version: number;
    status: string;
    requestedAt: Date;
    expiresAt: Date;
    estimate: Prisma.JsonValue | null;
    providerProposal: Prisma.JsonValue | null;
    approvedProposal: Prisma.JsonValue | null;
    acceptedSnapshot: Prisma.JsonValue | null;
  },
  audits: readonly {
    sequence: number;
    action: string;
    previousStatus: string | null;
    resultingStatus: string;
    actorId: string;
    audience: string;
    policyRevision: string;
    recordedAt: Date;
    reason: string | null;
  }[],
): TransportQuoteRecord {
  return {
    id: row.id,
    bookingId: row.bookingId,
    customerId: row.customerId,
    providerId: row.providerId,
    goodsCategory: row.goodsCategory,
    vehicleCategory: row.vehicleCategory,
    distanceKm: row.distanceKm,
    weightKg: row.weightKg,
    policyVersion: row.policyVersion,
    policyRevision: row.policyRevision,
    calculationRevision: row.calculationRevision,
    version: row.version,
    status: row.status as TransportQuoteRecord["status"],
    requestedAt: row.requestedAt.toISOString(),
    expiresAt: row.expiresAt.toISOString(),
    estimate: row.estimate as TransportQuoteRecord["estimate"],
    providerProposal: row.providerProposal ?? null,
    approvedProposal: row.approvedProposal ?? null,
    acceptedSnapshot: row.acceptedSnapshot as TransportQuoteRecord["acceptedSnapshot"],
    history: audits.map(mapPrismaQuoteAudit) as TransportQuoteRecord["history"],
  };
}

export function createTransportQuotePrismaRepository(
  revalidate: (tx: Prisma.TransactionClient, command: QuoteCommit) => Promise<boolean>,
): TransportQuoteDependencies["repository"] {
  return {
    async resolve(quoteId: string) {
      const [row, audits] = await Promise.all([
        prisma.transportQuoteRecord.findUnique({ where: { id: quoteId } }),
        prisma.transportQuoteAudit.findMany({
          where: { quoteId },
          orderBy: { sequence: "asc" },
        }),
      ]);
      if (!row) return null;
      return mapPrismaQuoteRecord(row, audits);
    },

    async history(quoteId: string) {
      const rows = await prisma.transportQuoteAudit.findMany({
        where: { quoteId },
        orderBy: { sequence: "asc" },
      });
      return rows.map(mapPrismaQuoteAudit);
    },

    async findReceipt(scope) {
      const row = await prisma.transportQuoteReceipt.findUnique({
        where: {
          actorId_action_idempotencyKey: {
            actorId: scope.actorId,
            action: scope.action,
            idempotencyKey: scope.key,
          },
        },
      });
      if (!row) return null;
      return {
        canonicalPayload: row.canonicalPayload,
        result: row.result,
      };
    },

    async commit(command: QuoteCommit) {
      if (
        command.event.sequence !== command.next.version ||
        command.event.resultingStatus !== command.next.status ||
        command.event.actorId !== command.scope.actorId ||
        command.event.action !== command.scope.action ||
        command.next.history.length !== command.next.version ||
        (command.expectedVersion === 0
          ? command.previous !== null || command.next.version !== 1
          : !command.previous ||
            command.previous.id !== command.next.id ||
            command.previous.version !== command.expectedVersion ||
            command.next.version !== command.expectedVersion + 1 ||
            command.previous.bookingId !== command.next.bookingId ||
            command.previous.customerId !== command.next.customerId)
      ) {
        return { kind: "unavailable" } as const;
      }

      try {
        return await prisma.$transaction(
          async (tx) => {
            if (!(await revalidate(tx, command))) {
              return { kind: "unavailable" } as const;
            }

            const existingReceipt = await tx.transportQuoteReceipt.findUnique({
              where: {
                actorId_action_idempotencyKey: {
                  actorId: command.scope.actorId,
                  action: command.scope.action,
                  idempotencyKey: command.scope.key,
                },
              },
            });
            if (existingReceipt) {
              if (existingReceipt.canonicalPayload !== command.canonicalPayload) {
                return { kind: "conflict" } as const;
              }
              return { kind: "existing", result: existingReceipt.result } as const;
            }

            const booking = await tx.transportBookingRecord.findUnique({
              where: { id: command.next.bookingId },
              select: { id: true, customerId: true, providerId: true },
            });
            if (!booking || booking.customerId !== command.next.customerId) {
              return { kind: "unavailable" } as const;
            }
            if (
              command.next.providerId !== null &&
              command.next.providerId !== booking.providerId
            ) {
              return { kind: "unavailable" } as const;
            }

            if (command.next.status === "ACCEPTED") {
              const otherAccepted = await tx.transportQuoteRecord.findFirst({
                where: {
                  bookingId: command.next.bookingId,
                  status: "ACCEPTED",
                  id: { not: command.next.id },
                },
                select: { id: true },
              });
              if (otherAccepted) {
                return { kind: "conflict" } as const;
              }
            }

            const jsonOrNull = (value: unknown) =>
              value === null || value === undefined
                ? Prisma.DbNull
                : (value as unknown as Prisma.InputJsonValue);

            if (command.expectedVersion === 0) {
              const current = await tx.transportQuoteRecord.findUnique({
                where: { id: command.next.id },
                select: { id: true },
              });
              if (current) {
                return { kind: "conflict" } as const;
              }

              await tx.transportQuoteRecord.create({
                data: {
                  id: command.next.id,
                  bookingId: command.next.bookingId,
                  customerId: command.next.customerId,
                  providerId: command.next.providerId,
                  goodsCategory: command.next.goodsCategory,
                  vehicleCategory: command.next.vehicleCategory,
                  distanceKm: command.next.distanceKm,
                  weightKg: command.next.weightKg,
                  policyVersion: command.next.policyVersion,
                  policyRevision: command.next.policyRevision,
                  calculationRevision: command.next.calculationRevision,
                  version: command.next.version,
                  status: command.next.status,
                  requestedAt: new Date(command.next.requestedAt),
                  expiresAt: new Date(command.next.expiresAt),
                  estimate: jsonOrNull(command.next.estimate),
                  providerProposal: jsonOrNull(command.next.providerProposal),
                  approvedProposal: jsonOrNull(command.next.approvedProposal),
                  acceptedSnapshot: jsonOrNull(command.next.acceptedSnapshot),
                },
              });
            } else {
              const updated = await tx.transportQuoteRecord.updateMany({
                where: {
                  id: command.next.id,
                  version: command.expectedVersion,
                  bookingId: command.next.bookingId,
                  customerId: command.next.customerId,
                },
                data: {
                  providerId: command.next.providerId,
                  version: command.next.version,
                  status: command.next.status,
                  estimate: jsonOrNull(command.next.estimate),
                  providerProposal: jsonOrNull(command.next.providerProposal),
                  approvedProposal: jsonOrNull(command.next.approvedProposal),
                  acceptedSnapshot: jsonOrNull(command.next.acceptedSnapshot),
                },
              });
              if (updated.count !== 1) {
                return { kind: "conflict" } as const;
              }
            }

            await tx.transportQuoteAudit.create({
              data: {
                quoteId: command.next.id,
                sequence: command.event.sequence,
                action: command.event.action,
                previousStatus: command.event.previousStatus,
                resultingStatus: command.event.resultingStatus,
                actorId: command.event.actorId,
                audience: command.event.audience,
                policyRevision: command.event.policyRevision,
                authorizationRevision: command.grant.authorizationRevision,
                reason: command.event.reason,
                recordedAt: new Date(command.event.recordedAt),
              },
            });

            await tx.transportQuoteReceipt.create({
              data: {
                actorId: command.scope.actorId,
                action: command.scope.action,
                idempotencyKey: command.scope.key,
                canonicalPayload: command.canonicalPayload,
                result: command.next as unknown as Prisma.InputJsonValue,
              },
            });

            if (command.next.status === "ESTIMATED" || command.next.status === "ACCEPTED") {
              const template =
                command.next.status === "ESTIMATED" ? "quote.received" : "quote.accepted";
              const recipients = [command.next.customerId];
              if (command.next.status === "ACCEPTED" && command.next.providerId) {
                const provider = await tx.providerProfile.findUnique({
                  where: { id: command.next.providerId },
                  select: { userId: true },
                });
                if (provider?.userId) recipients.push(provider.userId);
              }
              await enqueueAndDispatchTransportNotifications(
                tx,
                recipients.map((recipientUserId) => ({
                  resourceKind: "quote",
                  resourceId: command.next.id,
                  bookingId: command.next.bookingId,
                  recipientUserId,
                  template,
                  sequence: command.event.sequence,
                  policyVersion: command.event.policyRevision,
                })),
              );
            }

            return { kind: "created", result: command.next } as const;
          },
          { isolationLevel: "Serializable" },
        );
      } catch (error) {
        if (error instanceof Prisma.PrismaClientKnownRequestError) {
          if (error.code === "P2002" || error.code === "P2034") {
            return { kind: "conflict" } as const;
          }
        }
        return { kind: "unavailable" } as const;
      }
    },
  };
}
