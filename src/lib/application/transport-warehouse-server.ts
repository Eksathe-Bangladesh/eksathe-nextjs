import "server-only";
import { randomUUID } from "node:crypto";

import { headers } from "next/headers";
import { z } from "zod";

import type { Prisma } from "@/generated/prisma/client";
import { auth } from "@/lib/auth";
import { trackingIdentifierSchema as id } from "@/lib/domain/logistics-tracking";
import { prisma } from "@/lib/prisma";

import {
  createLogisticsHandoverService,
  handoverPolicySchema,
  type HandoverDependencies,
  type HandoverEvent,
  type HandoverLinks,
  type HandoverReceipt,
  type HandoverState,
} from "./logistics-handover";
import { enqueueAndDispatchTransportNotifications } from "./transport-notifications";

// Approved operational bindings only: these do not establish inventory ownership.
export const warehouseConfigurationSchema = z.strictObject({
  approval: z.literal("approved"),
  revision: id,
  integrationVersion: id,
  assignments: z
    .array(
      z.strictObject({
        userId: id,
        providerId: id,
        warehouseId: id,
        storageLocationIds: z.array(id).min(1),
        custodianIds: z.array(id).min(1),
        decisionRevision: id,
      }),
    )
    .min(1),
  links: z.array(
    z.strictObject({
      bookingId: id,
      tripId: id,
      locationId: id,
      scheduledAt: z.iso.datetime({ offset: true }),
      initialCustodianId: id,
    }),
  ),
});

type Db = Pick<
  Prisma.TransactionClient,
  | "platformSetting"
  | "user"
  | "staffGrant"
  | "transportBookingRecord"
  | "transportDriverAssociation"
  | "transportEvidence"
  | "transportWarehouseHandover"
  | "transportWarehouseEvent"
  | "transportWarehouseReceipt"
  | "transportWarehouseReceiving"
  | "transportWarehouseOutbox"
  | "providerProfile"
  | "transportNotificationIntent"
  | "notification"
>;
const json = (value: unknown): Prisma.InputJsonValue => JSON.parse(JSON.stringify(value));
const unavailable = () => ({ ok: false as const, code: "HANDOVER_UNAVAILABLE" as const });

// All repository reads, authorization, replay and writes run inside the caller's
// serializable transaction. No network I/O or external shipment writes occur here.
export async function createTransportWarehouseComposition(db: Db, userId: string) {
  const [policyRow, configRow] = await Promise.all([
    db.platformSetting.findUnique({ where: { key: "transport.warehouse.handover.policy" } }),
    db.platformSetting.findUnique({ where: { key: "transport.warehouse.configuration" } }),
  ]);
  const policy = handoverPolicySchema.safeParse(policyRow?.value);
  const config = warehouseConfigurationSchema.safeParse(configRow?.value);
  if (
    !policy.success ||
    !config.success ||
    config.data.integrationVersion !== policy.data.integrationVersion
  )
    return null;
  const p = policy.data,
    c = config.data;

  async function access(providerId: string) {
    const user = await db.user.findUnique({
      where: { id: userId },
      select: { status: true, role: true },
    });
    if (user?.status !== "active") return [];
    const grant =
      user.role === "super_admin" ||
      (await db.staffGrant.findFirst({
        where: {
          userId,
          permission: "OPERATIONS",
          scopeKey: { in: ["transport", "logistics-delivery", "global"] },
        },
        select: { id: true },
      }));
    return grant
      ? c.assignments.filter((a) => a.userId === userId && a.providerId === providerId)
      : [];
  }

  async function links(input: {
    bookingId: string;
    tripId: string;
    shipmentId: string | null;
  }): Promise<HandoverLinks | null> {
    // There is no authoritative external shipment/assignment adapter in this slice.
    if (input.shipmentId !== null) return null;
    const configured = c.links.find(
      (l) => l.bookingId === input.bookingId && l.tripId === input.tripId,
    );
    if (!configured) return null;
    const booking = await db.transportBookingRecord.findUnique({
      where: { id: input.bookingId },
      include: {
        provider: { select: { status: true, user: { select: { status: true } } } },
        trips: { where: { id: input.tripId } },
      },
    });
    const trip = booking?.trips[0];
    if (
      !booking ||
      !trip ||
      booking.provider.status !== "APPROVED" ||
      booking.provider.user.status !== "active"
    )
      return null;
    const driver = await db.transportDriverAssociation.findFirst({
      where: {
        providerId: booking.providerId,
        driverRecordId: trip.driverId,
        status: "ACTIVE",
        user: { status: "active" },
      },
      select: { userId: true },
    });
    if (!driver) return null;
    return {
      bookingId: booking.id,
      trip: {
        id: trip.id,
        status: trip.status,
        version: trip.version,
        reservationId: trip.reservationId,
        vehicleId: trip.vehicleId,
        driverId: trip.driverId,
        createdAt: trip.createdAt.toISOString(),
      },
      shipment: null,
      assignment: null,
      customerId: booking.customerId,
      providerId: booking.providerId,
      agentId: trip.driverId,
      agentUserId: driver.userId,
      locationId: configured.locationId,
      scheduledAt: configured.scheduledAt,
      initialCustodianId: configured.initialCustodianId,
      revision: c.revision,
      policyVersion: c.integrationVersion,
    };
  }

  const deps: HandoverDependencies = {
    policy: p,
    identity: { getActor: async () => ({ kind: "USER", authenticatedUserId: userId }) },
    clock: { now: () => new Date().toISOString() },
    identifiers: { generate: async (kind) => `${kind}_${randomUUID()}` },
    integration: { resolve: links },
    // Never turn a stored object key or a client claim into a handover attestation.
    // Rules requiring proof handles stay unavailable until that contract is integrated.
    proofVerifier: { verify: async () => null },
    consumption: {
      authorize: async ({ evidence }) =>
        evidence.length
          ? null
          : { approved: true, evidenceIds: [], policyVersion: p.evidenceVersion },
    },
    authorization: {
      authorize: async ({ actor, state, command }) => {
        if (actor.kind !== "USER" || actor.userId !== userId) return null;
        const source =
          state?.pickup ??
          z.object({ bookingId: id, tripId: id, shipmentId: id.nullable() }).parse(command?.data);
        const linked = await links(source);
        if (!linked) return null;
        if (
          state &&
          (state.customerId !== linked.customerId || state.providerId !== linked.providerId)
        )
          return null;
        const grants = await access(linked.providerId);
        if (!grants.length) return null;
        const warehouseIds = [...new Set(grants.map((g) => g.warehouseId))];
        const custodianIds = [...new Set(grants.flatMap((g) => g.custodianIds))];
        if (!custodianIds.includes(linked.initialCustodianId)) return null;
        if (
          state &&
          (state.inspections.some((i) => i.warehouseId && !warehouseIds.includes(i.warehouseId)) ||
            state.receivings.some((r) => !warehouseIds.includes(r.warehouseId)))
        )
          return null;
        const action = command?.action ?? "read";
        if (action === "confirm") {
          const proof = await db.transportEvidence.findFirst({
            where: {
              bookingId: source.bookingId,
              tripId: source.tripId,
              providerId: linked.providerId,
              customerId: linked.customerId,
              driverRecordId: linked.trip.driverId,
              submitterId: linked.agentUserId,
              kind: "PICKUP",
              status: "CONSUMED",
              consumedPurpose: "pickup-confirmation",
            },
          });
          if (!proof?.consumedAt || !proof.verifiedAt) return null;
        }
        let decision = grants[0].decisionRevision;
        if (action === "receive") {
          const data = z.object({ warehouseId: id, storageLocationId: id }).parse(command?.data);
          const grant = grants.find(
            (g) =>
              g.warehouseId === data.warehouseId &&
              g.storageLocationIds.includes(data.storageLocationId),
          );
          if (!grant) return null;
          decision = grant.decisionRevision;
        }
        return {
          action,
          actor,
          pickupId: state?.pickup.id ?? null,
          customerId: linked.customerId,
          providerId: linked.providerId,
          revision: c.revision,
          audience: "operations",
          subjectId: userId,
          warehouseIds,
          custodianIds,
          includeNotes: true,
          decisionRevision: decision,
        };
      },
    },
    repository: {
      resolve: async (pickupId) => {
        const row = await db.transportWarehouseHandover.findUnique({ where: { id: pickupId } });
        return row ? (row.state as unknown as HandoverState) : null;
      },
      history: async (pickupId, version) => {
        const rows = await db.transportWarehouseEvent.findMany({
          where: { handoverId: pickupId, sequence: { lte: version } },
          orderBy: { sequence: "asc" },
        });
        return rows.map((row) => row.event as unknown as HandoverEvent);
      },
      findReceipt: async (scope) => {
        if (scope.actor.kind !== "USER") return null;
        const row = await db.transportWarehouseReceipt.findUnique({
          where: {
            actorId_operation_idempotencyKey: {
              actorId: scope.actor.userId,
              operation: scope.operation,
              idempotencyKey: scope.key,
            },
          },
        });
        return row ? (row.receipt as unknown as HandoverReceipt) : null;
      },
      commit: async (command) => {
        if (command.actor.kind !== "USER" || command.evidence.length || command.consumption.length)
          return { kind: "denied" };
        const { next, event, receipt, previous } = command;
        const data = {
          reference: next.pickup.reference,
          bookingId: next.pickup.bookingId,
          tripId: next.pickup.tripId,
          shipmentId: next.pickup.shipmentId,
          providerId: next.providerId,
          customerId: next.customerId,
          version: next.version,
          status: next.status,
          state: json(next),
          updatedAt: new Date(next.updatedAt),
        };
        if (previous) {
          const updated = await db.transportWarehouseHandover.updateMany({
            where: { id: next.pickup.id, version: previous.version },
            data,
          });
          if (updated.count !== 1) throw new Error("Handover conflict");
        } else
          await db.transportWarehouseHandover.create({ data: { id: next.pickup.id, ...data } });
        await db.transportWarehouseEvent.create({
          data: {
            id: event.id,
            handoverId: next.pickup.id,
            sequence: event.sequence,
            event: json(event),
          },
        });
        for (const r of next.receivings.filter(
          (r) => !previous?.receivings.some((old) => old.id === r.id),
        )) {
          await db.transportWarehouseReceiving.create({
            data: {
              id: r.id,
              handoverId: next.pickup.id,
              warehouseId: r.warehouseId,
              inspectionId: r.inspectionId,
              storageLocationId: r.storageLocationId,
              receivedQuantity: r.receivedQuantity,
              acceptedQuantity: r.acceptedQuantity,
              rejectedQuantity: r.rejectedQuantity,
              condition: r.condition,
              record: json(r),
            },
          });
        }
        for (const intent of command.notificationIntents)
          await db.transportWarehouseOutbox.create({
            data: {
              handoverId: next.pickup.id,
              sequence: intent.sequence,
              template: intent.template,
              policyVersion: intent.policyVersion,
            },
          });
        if (next.receivings.length) {
          const booking = await db.transportBookingRecord.findUnique({
            where: { id: next.pickup.bookingId },
            select: { customerId: true, providerId: true },
          });
          if (booking) {
            const provider = await db.providerProfile.findUnique({
              where: { id: booking.providerId },
              select: { userId: true },
            });
            const recipients = [booking.customerId, provider?.userId].filter(
              (value): value is string => Boolean(value),
            );
            await enqueueAndDispatchTransportNotifications(
              db,
              recipients.map((recipientUserId) => ({
                resourceKind: "warehouse_handover",
                resourceId: next.pickup.id,
                bookingId: next.pickup.bookingId,
                recipientUserId,
                template: "warehouse.receiving",
                sequence: command.notificationIntents.at(-1)?.sequence ?? 1,
                policyVersion: c.revision,
              })),
            );
          }
        }
        await db.transportWarehouseReceipt.create({
          data: {
            handoverId: next.pickup.id,
            actorId: userId,
            operation: receipt.scope.operation,
            idempotencyKey: receipt.scope.key,
            receipt: json(receipt),
          },
        });
        return { kind: "created", receipt };
      },
    },
  };
  return {
    service: createLogisticsHandoverService(deps),
    configuration: c,
    policy: p,
    access,
    links,
  };
}

async function withWarehouse<T>(
  run: (
    db: Prisma.TransactionClient,
    composition: NonNullable<Awaited<ReturnType<typeof createTransportWarehouseComposition>>>,
  ) => Promise<T>,
) {
  try {
    const session = await auth.api.getSession({ headers: await headers() });
    if (!session?.user?.id) return { ok: false as const, code: "UNAUTHENTICATED" as const };
    return await prisma.$transaction(
      async (tx) => {
        const composition = await createTransportWarehouseComposition(tx, session.user.id);
        if (!composition) return unavailable();
        return run(tx, composition);
      },
      { isolationLevel: "Serializable" },
    );
  } catch {
    return unavailable();
  }
}

export async function executeTransportWarehouse(raw: unknown) {
  // The application service converts exceptions to results. Throw failures so
  // a failure after any repository write rolls back the outer transaction.
  return withWarehouse(async (_db, { service }) => {
    const result = await service.execute(raw);
    if (!result.ok && result.code === "HANDOVER_UNAVAILABLE")
      throw new Error("Warehouse transaction failed");
    return result;
  });
}

export async function getTransportWarehouse(pickupId: string) {
  return withWarehouse(async (_db, { service }) => service.get(pickupId));
}

export async function listTransportWarehouse() {
  return withWarehouse(async (db, composition) => {
    const assignments = [];
    for (const providerId of new Set(
      composition.configuration.assignments.map((a) => a.providerId),
    ))
      assignments.push(...(await composition.access(providerId)));
    if (!assignments.length) return { ok: false as const, code: "NOT_ALLOWED" as const };
    const records = await db.transportWarehouseHandover.findMany({
      where: { providerId: { in: assignments.map((a) => a.providerId) } },
      orderBy: { updatedAt: "desc" },
      take: 50,
    });
    const handovers = [];
    for (const record of records) {
      const result = await composition.service.get(record.id);
      if (result.ok) handovers.push(result.pickup);
    }
    const bookings = [];
    for (const configured of composition.configuration.links) {
      const linked = await composition.links({ ...configured, shipmentId: null });
      if (linked && assignments.some((a) => a.providerId === linked.providerId))
        bookings.push({
          bookingId: linked.bookingId,
          tripId: linked.trip.id,
          locationId: linked.locationId,
          scheduledAt: linked.scheduledAt,
        });
    }
    return {
      ok: true as const,
      handovers,
      bookings,
      assignments: assignments.map(({ warehouseId, storageLocationIds, custodianIds }) => ({
        warehouseId,
        storageLocationIds,
        custodianIds,
      })),
      conditions: composition.policy.conditions,
      packagingConditions: composition.policy.packagingConditions,
      inspectionOutcomes: composition.policy.inspectionOutcomes,
      rules: composition.policy.rules
        .filter((r) => r.requiredProofs.length === 0)
        .map(({ action, from }) => ({ action, from })),
    };
  });
}
