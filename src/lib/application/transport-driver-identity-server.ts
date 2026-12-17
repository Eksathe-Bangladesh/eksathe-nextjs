import "server-only";
import { headers } from "next/headers";
import { z } from "zod";

import { auth } from "@/lib/auth";
import { bangladeshDistrictNames } from "@/lib/bangladesh-districts";
import { prisma } from "@/lib/prisma";

export const associationActionSchema = z.enum(["establish", "activate", "revoke"]);
export const associationPolicySchema = z.strictObject({
  approval: z.literal("approved"),
  version: z.string().min(1).max(128),
  revision: z.string().min(1).max(128),
  allowedActions: z.array(associationActionSchema).min(1),
});

export const serviceAreaPolicySchema = z.strictObject({
  approval: z.literal("approved"),
  version: z.string().min(1).max(128),
  allowedDistricts: z.array(z.enum(bangladeshDistrictNames)).min(1),
});

const associationInputSchema = z.strictObject({
  action: associationActionSchema,
  driverRecordId: z.string().min(1).max(128),
  userId: z.string().min(1).max(128),
  expectedVersion: z.number().int().min(0).max(2147483646),
  idempotencyKey: z
    .string()
    .min(16)
    .max(128)
    .regex(/^[A-Za-z0-9_-]+$/),
  reason: z.string().trim().min(1).max(1000).nullable().optional(),
});

const serviceAreaInputSchema = z.strictObject({
  district: z.string().trim().min(1).max(100),
  upazila: z.string().trim().min(1).max(100).nullable().optional(),
  vehicleId: z.string().min(1).max(128).nullable().optional(),
  active: z.boolean(),
  expectedVersion: z.number().int().min(0).max(2147483646),
  idempotencyKey: z
    .string()
    .min(16)
    .max(128)
    .regex(/^[A-Za-z0-9_-]+$/),
});

async function getActor() {
  const session = await auth.api.getSession({ headers: await headers() });
  if (!session?.user?.id) return null;
  const user = await prisma.user.findUnique({
    where: { id: session.user.id },
    select: { id: true, status: true, role: true },
  });
  if (!user || user.status !== "active") return null;
  return user;
}

async function approvedProvider(actorUserId: string) {
  return prisma.providerProfile.findUnique({
    where: { userId: actorUserId },
    select: { id: true, status: true, district: true },
  });
}

async function getPolicy<T>(key: string, schema: z.ZodType<T>): Promise<T | null> {
  const row = await prisma.platformSetting.findUnique({ where: { key } });
  if (!row) return null;
  const parsed = schema.safeParse(row.value);
  if (!parsed.success) return null;
  return parsed.data;
}

export async function listTransportDriverAssociations() {
  const actor = await getActor();
  if (!actor) return { ok: false as const, code: "UNAUTHENTICATED" as const };
  const provider = await approvedProvider(actor.id);
  if (!provider || provider.status !== "APPROVED")
    return { ok: false as const, code: "NOT_ALLOWED" as const };
  const rows = await prisma.transportDriverAssociation.findMany({
    where: { providerId: provider.id },
    orderBy: { updatedAt: "desc" },
    take: 100,
  });
  return {
    ok: true as const,
    associations: rows.map((row) => ({
      id: row.id,
      providerId: row.providerId,
      userId: row.userId,
      driverRecordId: row.driverRecordId,
      status: row.status,
      version: row.version,
      activeAt: row.activeAt?.toISOString() ?? null,
      revokedAt: row.revokedAt?.toISOString() ?? null,
      updatedAt: row.updatedAt.toISOString(),
    })),
  };
}

export async function mutateTransportDriverAssociation(raw: unknown) {
  const parsed = associationInputSchema.safeParse(raw);
  if (!parsed.success) return { ok: false as const, code: "INVALID_INPUT" as const };
  const input = parsed.data;
  const policy = await getPolicy("transport.driver.association.policy", associationPolicySchema);
  if (!policy || !policy.allowedActions.includes(input.action))
    return { ok: false as const, code: "ASSOCIATION_POLICY_UNAVAILABLE" as const };

  const actor = await getActor();
  if (!actor) return { ok: false as const, code: "UNAUTHENTICATED" as const };
  const provider = await approvedProvider(actor.id);
  if (!provider || provider.status !== "APPROVED")
    return { ok: false as const, code: "NOT_ALLOWED" as const };

  const driver = await prisma.transportFleetRecord.findUnique({
    where: { id: input.driverRecordId },
  });
  if (!driver || driver.kind !== "DRIVER" || driver.providerId !== provider.id)
    return { ok: false as const, code: "NOT_ALLOWED" as const };

  const targetUser = await prisma.user.findUnique({
    where: { id: input.userId },
    select: { id: true, status: true },
  });
  if (!targetUser || targetUser.status !== "active")
    return { ok: false as const, code: "INVALID_ASSOCIATION" as const };

  try {
    return await prisma.$transaction(
      async (tx) => {
        const existing = await tx.transportDriverAssociation.findUnique({
          where: {
            providerId_driverRecordId: { providerId: provider.id, driverRecordId: driver.id },
          },
        });

        if (input.action === "establish") {
          if (existing) return { ok: false as const, code: "DUPLICATE_ASSOCIATION" as const };
          if (await tx.transportDriverAssociation.findUnique({ where: { userId: input.userId } }))
            return { ok: false as const, code: "DUPLICATE_ASSOCIATION" as const };
        } else {
          if (!existing || existing.version !== input.expectedVersion)
            return { ok: false as const, code: "CONFLICT" as const };
        }

        const now = new Date();
        const scope = {
          actorKind: "USER",
          actorId: actor.id,
          providerId: provider.id,
          operation: `transport.driver.association.${input.action}`,
          idempotencyKey: input.idempotencyKey,
        };
        const existingReceipt = await tx.transportDriverAssociationReceipt.findUnique({
          where: {
            actorKind_actorId_providerId_operation_idempotencyKey: scope,
          },
        });
        if (existingReceipt)
          return { ok: true as const, replayed: true, result: existingReceipt.result };

        if (input.action === "establish") {
          const association = await tx.transportDriverAssociation.create({
            data: {
              id: `driver_association_${crypto.randomUUID()}`,
              providerId: provider.id,
              userId: input.userId,
              driverRecordId: input.driverRecordId,
              status: "PENDING",
              version: 1,
              createdAt: now,
              updatedAt: now,
            },
          });
          await tx.transportDriverAssociationAudit.create({
            data: {
              associationId: association.id,
              sequence: 1,
              action: "establish",
              previousStatus: null,
              resultingStatus: "PENDING",
              previousVersion: 0,
              version: 1,
              actorKind: "USER",
              actorId: actor.id,
              authorizationRevision: "driver-association-v1",
              policyVersion: policy.version,
              reason: input.reason ?? null,
              recordedAt: now,
            },
          });
          await tx.transportDriverAssociationReceipt.create({
            data: {
              ...scope,
              canonicalRequest: JSON.stringify({
                action: input.action,
                policyVersion: policy.version,
                policyRevision: policy.revision,
                driverRecordId: input.driverRecordId,
                userId: input.userId,
              }),
              associationId: association.id,
              result: {
                id: association.id,
                status: association.status,
                version: association.version,
              },
            },
          });
          return {
            ok: true as const,
            replayed: false,
            result: {
              id: association.id,
              status: association.status,
              version: association.version,
            },
          };
        }

        const resultingStatus = input.action === "activate" ? "ACTIVE" : "REVOKED";
        if (!existing) return { ok: false as const, code: "CONFLICT" as const };
        if (existing.status === resultingStatus)
          return { ok: false as const, code: "CONFLICT" as const };
        if (input.action === "activate" && existing.status === "REVOKED")
          return { ok: false as const, code: "NOT_ALLOWED" as const };

        const updated = await tx.transportDriverAssociation.update({
          where: { id: existing.id },
          data: {
            status: resultingStatus,
            version: existing.version + 1,
            activeAt: input.action === "activate" ? now : existing.activeAt,
            revokedAt: input.action === "revoke" ? now : existing.revokedAt,
            updatedAt: now,
          },
        });
        await tx.transportDriverAssociationAudit.create({
          data: {
            associationId: updated.id,
            sequence: updated.version,
            action: input.action,
            previousStatus: existing.status,
            resultingStatus: resultingStatus,
            previousVersion: existing.version,
            version: updated.version,
            actorKind: "USER",
            actorId: actor.id,
            authorizationRevision: "driver-association-v1",
            policyVersion: policy.version,
            reason: input.reason ?? null,
            recordedAt: now,
          },
        });
        await tx.transportDriverAssociationReceipt.create({
          data: {
            ...scope,
            canonicalRequest: JSON.stringify({
              action: input.action,
              policyVersion: policy.version,
              policyRevision: policy.revision,
              associationId: existing.id,
              expectedVersion: input.expectedVersion,
            }),
            associationId: existing.id,
            result: { id: updated.id, status: updated.status, version: updated.version },
          },
        });
        return {
          ok: true as const,
          replayed: false,
          result: { id: updated.id, status: updated.status, version: updated.version },
        };
      },
      { isolationLevel: "Serializable" },
    );
  } catch {
    return { ok: false as const, code: "ASSOCIATION_UNAVAILABLE" as const };
  }
}

export async function listTransportServiceAreas() {
  const actor = await getActor();
  if (!actor) return { ok: false as const, code: "UNAUTHENTICATED" as const };
  const provider = await approvedProvider(actor.id);
  if (!provider || provider.status !== "APPROVED")
    return { ok: false as const, code: "NOT_ALLOWED" as const };
  const [providerAreas, vehicleAreas] = await Promise.all([
    prisma.transportServiceArea.findMany({
      where: { providerId: provider.id },
      orderBy: [{ district: "asc" }, { upazila: "asc" }],
    }),
    prisma.transportVehicleServiceArea.findMany({
      where: { providerId: provider.id },
      orderBy: [{ district: "asc" }, { vehicleId: "asc" }],
    }),
  ]);
  return {
    ok: true as const,
    providerAreas: providerAreas.map((row) => ({
      id: row.id,
      district: row.district,
      upazila: row.upazila,
      active: row.active,
      version: row.version,
    })),
    vehicleAreas: vehicleAreas.map((row) => ({
      id: row.id,
      vehicleId: row.vehicleId,
      district: row.district,
      upazila: row.upazila,
      active: row.active,
      version: row.version,
    })),
  };
}

export async function mutateTransportServiceArea(raw: unknown) {
  const parsed = serviceAreaInputSchema.safeParse(raw);
  if (!parsed.success) return { ok: false as const, code: "INVALID_INPUT" as const };
  const input = parsed.data;
  const policy = await getPolicy("transport.service-area.policy", serviceAreaPolicySchema);
  if (
    !policy ||
    !policy.allowedDistricts.includes(input.district as (typeof bangladeshDistrictNames)[number])
  )
    return { ok: false as const, code: "SERVICE_AREA_POLICY_UNAVAILABLE" as const };

  const actor = await getActor();
  if (!actor) return { ok: false as const, code: "UNAUTHENTICATED" as const };
  const provider = await approvedProvider(actor.id);
  if (!provider || provider.status !== "APPROVED")
    return { ok: false as const, code: "NOT_ALLOWED" as const };

  try {
    if (input.vehicleId) {
      const vehicle = await prisma.transportFleetRecord.findUnique({
        where: { id: input.vehicleId },
      });
      if (!vehicle || vehicle.kind !== "VEHICLE" || vehicle.providerId !== provider.id)
        return { ok: false as const, code: "NOT_ALLOWED" as const };
      const existing = await prisma.transportVehicleServiceArea.findFirst({
        where: {
          providerId: provider.id,
          vehicleId: input.vehicleId,
          district: input.district,
          upazila: input.upazila ?? null,
        },
      });
      if (existing && existing.version !== input.expectedVersion)
        return { ok: false as const, code: "CONFLICT" as const };
      const now = new Date();
      const row = existing
        ? await prisma.transportVehicleServiceArea.update({
            where: { id: existing.id },
            data: { active: input.active, version: existing.version + 1, updatedAt: now },
          })
        : await prisma.transportVehicleServiceArea.create({
            data: {
              id: `vehicle_area_${crypto.randomUUID()}`,
              providerId: provider.id,
              vehicleId: input.vehicleId,
              district: input.district,
              upazila: input.upazila ?? null,
              active: input.active,
              version: 1,
              createdAt: now,
              updatedAt: now,
            },
          });
      return {
        ok: true as const,
        replayed: false,
        area: {
          id: row.id,
          vehicleId: row.vehicleId,
          district: row.district,
          upazila: row.upazila,
          active: row.active,
          version: row.version,
        },
      };
    }

    const existing = await prisma.transportServiceArea.findFirst({
      where: {
        providerId: provider.id,
        district: input.district,
        upazila: input.upazila ?? null,
      },
    });
    if (existing && existing.version !== input.expectedVersion)
      return { ok: false as const, code: "CONFLICT" as const };
    const now = new Date();
    const row = existing
      ? await prisma.transportServiceArea.update({
          where: { id: existing.id },
          data: { active: input.active, version: existing.version + 1, updatedAt: now },
        })
      : await prisma.transportServiceArea.create({
          data: {
            id: `provider_area_${crypto.randomUUID()}`,
            providerId: provider.id,
            district: input.district,
            upazila: input.upazila ?? null,
            active: input.active,
            version: 1,
            createdAt: now,
            updatedAt: now,
          },
        });
    return {
      ok: true as const,
      replayed: false,
      area: {
        id: row.id,
        district: row.district,
        upazila: row.upazila,
        active: row.active,
        version: row.version,
      },
    };
  } catch {
    return { ok: false as const, code: "SERVICE_AREA_UNAVAILABLE" as const };
  }
}
