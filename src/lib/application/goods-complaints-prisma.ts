import { Prisma } from "@/generated/prisma/client";

import type { ComplaintHistoryEvent, GoodsComplaint } from "../domain/goods-complaint";
import { prisma } from "../prisma";
import type {
  GoodsComplaintCommit,
  GoodsComplaintOperationCommit,
  GoodsComplaintCommitResult,
  GoodsComplaintScope,
  GoodsComplaintReceipt,
  GoodsComplaintRepository,
} from "./goods-complaints";
import {
  audiencesForTemplate,
  enqueueAndDispatchTransportNotifications,
  recipientsForAudiences,
} from "./transport-notifications";

function mapComplaint(row: {
  id: string;
  reference: string;
  complainantId: string;
  category: string;
  description: string;
  references: Prisma.JsonValue;
  version: number;
  policyVersion: string;
  createdAt: Date;
}): GoodsComplaint {
  return {
    id: row.id,
    reference: row.reference,
    category: row.category as GoodsComplaint["category"],
    description: row.description,
    references: row.references as GoodsComplaint["references"],
    createdAt: row.createdAt.toISOString(),
    complainant: { kind: "USER", userId: row.complainantId },
    version: row.version,
    policyVersion: row.policyVersion,
  };
}

function scopeActorId(scope: GoodsComplaintScope) {
  return scope.actor.kind === "USER" ? scope.actor.userId : scope.actor.serviceId;
}

export const goodsComplaintsPrismaRepository: GoodsComplaintRepository = {
  async findReceipt(scope) {
    const row = await prisma.transportGoodsComplaintReceipt.findUnique({
      where: {
        actorKind_actorId_operation_idempotencyKey: {
          actorKind: scope.actor.kind,
          actorId: scopeActorId(scope),
          operation: scope.operation,
          idempotencyKey: scope.key,
        },
      },
    });
    if (!row) return null;
    return {
      scope,
      canonicalRequest: row.canonicalRequest,
      complaintId: row.complaintId,
      resultVersion: row.resultVersion,
    } satisfies GoodsComplaintReceipt;
  },

  async findDuplicate(duplicateKey) {
    const row = await prisma.transportGoodsComplaint.findUnique({
      where: { duplicateKey },
    });
    return row ? mapComplaint(row) : null;
  },

  async commit(command: GoodsComplaintCommit): Promise<GoodsComplaintCommitResult> {
    const scope = command.receipt.scope;
    const actorId = scopeActorId(scope);
    try {
      return await prisma.$transaction(
        async (tx) => {
          const existing = await tx.transportGoodsComplaintReceipt.findUnique({
            where: {
              actorKind_actorId_operation_idempotencyKey: {
                actorKind: scope.actor.kind,
                actorId,
                operation: scope.operation,
                idempotencyKey: scope.key,
              },
            },
          });
          if (existing) {
            return {
              kind: "existing",
              receipt: {
                scope,
                canonicalRequest: existing.canonicalRequest,
                complaintId: existing.complaintId,
                resultVersion: existing.resultVersion,
              },
            };
          }

          if (command.duplicateKey) {
            const duplicate = await tx.transportGoodsComplaint.findUnique({
              where: { duplicateKey: command.duplicateKey },
            });
            if (duplicate) return { kind: "duplicate" };
          }

          const reference = await tx.transportGoodsComplaint.findUnique({
            where: { reference: command.complaint.reference },
          });
          if (reference) return { kind: "conflict" };

          await tx.transportGoodsComplaint.create({
            data: {
              id: command.complaint.id,
              reference: command.complaint.reference,
              complainantId:
                command.complaint.complainant.kind === "USER"
                  ? command.complaint.complainant.userId
                  : command.complaint.complainant.serviceId,
              category: command.complaint.category,
              description: command.complaint.description,
              references: command.complaint.references as Prisma.InputJsonValue,
              version: command.complaint.version,
              status: String(command.initialHistory.payload.state),
              policyVersion: command.complaint.policyVersion,
              duplicateKey: command.duplicateKey,
            },
          });

          await tx.transportGoodsComplaintAudit.create({
            data: {
              complaintId: command.complaint.id,
              sequence: command.initialHistory.sequence,
              kind: command.initialHistory.kind,
              actorKind: command.initialHistory.actor.kind,
              actorId:
                command.initialHistory.actor.kind === "USER"
                  ? command.initialHistory.actor.userId
                  : command.initialHistory.actor.serviceId,
              authorizationRevision: command.audit.authorizationRevision,
              policyVersion: command.initialHistory.payload
                ? command.complaint.policyVersion
                : command.complaint.policyVersion,
              payload: command.initialHistory.payload as Prisma.InputJsonValue,
              occurredAt: new Date(command.initialHistory.occurredAt),
              recordedAt: new Date(command.initialHistory.recordedAt),
            },
          });

          await tx.transportGoodsComplaintReceipt.create({
            data: {
              actorKind: scope.actor.kind,
              actorId,
              operation: scope.operation,
              idempotencyKey: scope.key,
              canonicalRequest: command.receipt.canonicalRequest,
              complaintId: command.receipt.complaintId,
              resultVersion: command.receipt.resultVersion,
            },
          });

          if (command.complaint.complainant.kind === "USER") {
            await enqueueAndDispatchTransportNotifications(tx, [
              {
                resourceKind: "complaint",
                resourceId: command.complaint.id,
                bookingId: null,
                recipientUserId: command.complaint.complainant.userId,
                template: "complaint.submitted",
                sequence: command.initialHistory.sequence,
                policyVersion: command.complaint.policyVersion,
              },
            ]);
          }

          return { kind: "created", receipt: command.receipt };
        },
        { isolationLevel: "Serializable" },
      );
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError) {
        if (error.code === "P2002") return { kind: "duplicate" };
        if (error.code === "P2034") return { kind: "conflict" };
      }
      return { kind: "denied" };
    }
  },

  async commitOperation(
    command: GoodsComplaintOperationCommit,
  ): Promise<GoodsComplaintCommitResult> {
    const scope = command.receipt.scope;
    const actorId = scopeActorId(scope);
    try {
      return await prisma.$transaction(
        async (tx) => {
          const existing = await tx.transportGoodsComplaintReceipt.findUnique({
            where: {
              actorKind_actorId_operation_idempotencyKey: {
                actorKind: scope.actor.kind,
                actorId,
                operation: scope.operation,
                idempotencyKey: scope.key,
              },
            },
          });
          if (existing) {
            return {
              kind: "existing",
              receipt: {
                scope,
                canonicalRequest: existing.canonicalRequest,
                complaintId: existing.complaintId,
                resultVersion: existing.resultVersion,
              },
            };
          }

          const current = await tx.transportGoodsComplaint.findUnique({
            where: { id: command.expected.id },
          });
          if (!current || current.version !== command.expected.version) {
            return { kind: "conflict" };
          }

          const updated = await tx.transportGoodsComplaint.updateMany({
            where: { id: command.expected.id, version: command.expected.version },
            data: {
              version: command.nextVersion,
              status: command.nextState,
            },
          });
          if (updated.count !== 1) return { kind: "conflict" };

          await tx.transportGoodsComplaintAudit.create({
            data: {
              complaintId: command.event.complaintId,
              sequence: command.event.sequence,
              kind: command.event.kind,
              actorKind: command.event.actor.kind,
              actorId:
                command.event.actor.kind === "USER"
                  ? command.event.actor.userId
                  : command.event.actor.serviceId,
              authorizationRevision: command.audit.authorizationRevision,
              policyVersion: command.expected.policyVersion,
              payload: command.event.payload as Prisma.InputJsonValue,
              occurredAt: new Date(command.event.occurredAt),
              recordedAt: new Date(command.event.recordedAt),
            },
          });

          await tx.transportGoodsComplaintReceipt.create({
            data: {
              actorKind: scope.actor.kind,
              actorId,
              operation: scope.operation,
              idempotencyKey: scope.key,
              canonicalRequest: command.receipt.canonicalRequest,
              complaintId: command.receipt.complaintId,
              resultVersion: command.receipt.resultVersion,
            },
          });

          if (command.notificationIntents.length && current.complainantId) {
            const parties = {
              customerId: current.complainantId,
              providerUserId: "",
              complainantId: current.complainantId,
            };
            const intents = command.notificationIntents.flatMap((intent) =>
              recipientsForAudiences(parties, audiencesForTemplate(intent.templateKey))
                .filter((recipientUserId) => recipientUserId.length > 0)
                .map((recipientUserId) => ({
                  resourceKind: "complaint",
                  resourceId: intent.complaintId,
                  bookingId: null,
                  recipientUserId,
                  template: intent.templateKey,
                  sequence: intent.sequence,
                  policyVersion: intent.policyVersion,
                })),
            );
            await enqueueAndDispatchTransportNotifications(tx, intents);
          }

          return { kind: "created", receipt: command.receipt };
        },
        { isolationLevel: "Serializable" },
      );
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError) {
        if (error.code === "P2002") return { kind: "duplicate" };
        if (error.code === "P2034") return { kind: "conflict" };
      }
      return { kind: "denied" };
    }
  },

  async resolve(complaintId) {
    const row = await prisma.transportGoodsComplaint.findUnique({
      where: { id: complaintId },
    });
    return row ? mapComplaint(row) : null;
  },

  async history(complaintId, expectedVersion) {
    const rows = await prisma.transportGoodsComplaintAudit.findMany({
      where: { complaintId },
      orderBy: { sequence: "asc" },
      take: expectedVersion,
    });
    return rows.map((row) => ({
      complaintId: row.complaintId,
      sequence: row.sequence,
      kind: row.kind,
      occurredAt: row.occurredAt.toISOString(),
      recordedAt: row.recordedAt.toISOString(),
      actor:
        row.actorKind === "USER"
          ? { kind: "USER", userId: row.actorId }
          : { kind: "SYSTEM", serviceId: row.actorId },
      payload: row.payload as Record<string, unknown>,
    })) satisfies readonly ComplaintHistoryEvent[];
  },
};
