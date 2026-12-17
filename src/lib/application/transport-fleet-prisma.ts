import { Prisma } from "@/generated/prisma/client";

import { prisma } from "../prisma";
import type {
  FleetAudit,
  FleetCommit,
  FleetCommitResult,
  FleetReceipt,
  FleetRecord,
  FleetScope,
} from "./transport-fleet";

function kindToPrisma(kind: FleetRecord["kind"]) {
  return kind === "vehicle" ? "VEHICLE" : "DRIVER";
}

function kindFromPrisma(kind: "VEHICLE" | "DRIVER"): FleetRecord["kind"] {
  return kind === "VEHICLE" ? "vehicle" : "driver";
}

export function mapPrismaFleetRecord(input: {
  id: string;
  kind: "VEHICLE" | "DRIVER";
  providerId: string;
  version: number;
  data: Prisma.JsonValue;
  createdAt: Date;
  updatedAt: Date;
}): FleetRecord {
  return {
    id: input.id,
    kind: kindFromPrisma(input.kind),
    providerId: input.providerId,
    version: input.version,
    data: input.data as FleetRecord["data"],
    createdAt: input.createdAt.toISOString(),
    updatedAt: input.updatedAt.toISOString(),
  };
}

function mapFleetSnapshot(input: Prisma.JsonValue): FleetRecord {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new Error("Invalid fleet snapshot");
  }
  const value = input as Record<string, unknown>;
  return {
    id: String(value.id),
    kind: value.kind === "VEHICLE" || value.kind === "vehicle" ? "vehicle" : "driver",
    providerId: String(value.providerId),
    version: Number(value.version),
    data: value.data as FleetRecord["data"],
    createdAt: String(value.createdAt),
    updatedAt: String(value.updatedAt),
  };
}

export const transportFleetPrismaRepository = {
  async resolve(kind: FleetRecord["kind"], id: string): Promise<FleetRecord | null> {
    const record = await prisma.transportFleetRecord.findUnique({
      where: { id },
    });
    if (!record || record.kind !== kindToPrisma(kind)) return null;
    return mapPrismaFleetRecord(record);
  },

  async history(
    kind: FleetRecord["kind"],
    id: string,
    expectedVersion: number,
  ): Promise<readonly FleetAudit[]> {
    const rows = await prisma.transportFleetAudit.findMany({
      where: { recordId: id, kind: kindToPrisma(kind) },
      orderBy: { version: "asc" },
      take: expectedVersion,
    });
    return rows.map((row) => ({
      record: mapFleetSnapshot(row.recordSnapshot),
      actor:
        row.actorKind === "USER"
          ? { kind: "USER", userId: row.actorId }
          : { kind: "SYSTEM", serviceId: row.actorId },
      action: row.action as "register" | "update",
      previousVersion: row.previousVersion,
      authorizationRevision: row.authorizationRevision,
      policyVersion: row.policyVersion,
      recordedAt: row.recordedAt.toISOString(),
    }));
  },

  async findReceipt(scope: FleetScope): Promise<FleetReceipt | null> {
    const row = await prisma.transportFleetReceipt.findUnique({
      where: {
        actorKind_actorId_providerId_operation_idempotencyKey: {
          actorKind: scope.actor.kind,
          actorId: scope.actor.kind === "USER" ? scope.actor.userId : scope.actor.serviceId,
          providerId: scope.providerId,
          operation: scope.operation,
          idempotencyKey: scope.key,
        },
      },
    });
    if (!row) return null;
    return {
      scope,
      canonicalRequest:
        typeof row.canonicalRequest === "string"
          ? row.canonicalRequest
          : JSON.stringify(row.canonicalRequest),
      result: row.result as FleetReceipt["result"],
    };
  },

  async commit(command: FleetCommit): Promise<FleetCommitResult> {
    const scope = command.receipt.scope;
    const actorId = scope.actor.kind === "USER" ? scope.actor.userId : scope.actor.serviceId;

    try {
      return await prisma.$transaction(async (tx) => {
        const existingReceipt = await tx.transportFleetReceipt.findUnique({
          where: {
            actorKind_actorId_providerId_operation_idempotencyKey: {
              actorKind: scope.actor.kind,
              actorId,
              providerId: scope.providerId,
              operation: scope.operation,
              idempotencyKey: scope.key,
            },
          },
        });
        if (existingReceipt) {
          return {
            kind: "existing",
            receipt: {
              scope,
              canonicalRequest:
                typeof existingReceipt.canonicalRequest === "string"
                  ? existingReceipt.canonicalRequest
                  : JSON.stringify(existingReceipt.canonicalRequest),
              result: existingReceipt.result as FleetReceipt["result"],
            },
          };
        }

        const current = await tx.transportFleetRecord.findUnique({
          where: { id: command.record.id },
        });
        if (
          command.previous
            ? !current ||
              current.version !== command.previous.version ||
              current.providerId !== command.record.providerId
            : Boolean(current)
        ) {
          return { kind: "conflict" };
        }

        if (command.registrationUniqueness) {
          const registrationNumber = command.registrationUniqueness.registrationNumber;
          const duplicate = await tx.transportFleetRecord.findFirst({
            where:
              command.registrationUniqueness.scope === "global"
                ? { registrationNumber }
                : { providerId: command.record.providerId, registrationNumber },
          });
          if (duplicate && duplicate.id !== command.record.id) {
            return { kind: "duplicate-registration" };
          }
        }

        await tx.transportFleetRecord.upsert({
          where: { id: command.record.id },
          create: {
            id: command.record.id,
            kind: kindToPrisma(command.record.kind),
            providerId: command.record.providerId,
            registrationNumber:
              command.record.kind === "vehicle"
                ? (command.record.data as { registrationNumber: string }).registrationNumber
                : null,
            version: command.record.version,
            data: command.record.data as Prisma.InputJsonValue,
            createdAt: new Date(command.record.createdAt),
            updatedAt: new Date(command.record.updatedAt),
          },
          update: {
            providerId: command.record.providerId,
            registrationNumber:
              command.record.kind === "vehicle"
                ? (command.record.data as { registrationNumber: string }).registrationNumber
                : null,
            version: command.record.version,
            data: command.record.data as Prisma.InputJsonValue,
            updatedAt: new Date(command.record.updatedAt),
          },
        });

        await tx.transportFleetAudit.create({
          data: {
            recordId: command.record.id,
            kind: kindToPrisma(command.record.kind),
            providerId: command.record.providerId,
            action: command.audit.action,
            previousVersion: command.audit.previousVersion,
            version: command.record.version,
            actorKind: command.audit.actor.kind,
            actorId:
              command.audit.actor.kind === "USER"
                ? command.audit.actor.userId
                : command.audit.actor.serviceId,
            authorizationRevision: command.audit.authorizationRevision,
            policyVersion: command.audit.policyVersion,
            recordSnapshot: command.record as unknown as Prisma.InputJsonValue,
            recordedAt: new Date(command.audit.recordedAt),
          },
        });

        await tx.transportFleetReceipt.create({
          data: {
            actorKind: scope.actor.kind,
            actorId,
            providerId: scope.providerId,
            operation: scope.operation,
            idempotencyKey: scope.key,
            canonicalRequest: JSON.parse(command.receipt.canonicalRequest),
            result: command.receipt.result as unknown as Prisma.InputJsonValue,
          },
        });

        return {
          kind: "created",
          receipt: command.receipt,
        };
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
        return { kind: "duplicate-registration" };
      }
      return { kind: "missing" };
    }
  },
};
