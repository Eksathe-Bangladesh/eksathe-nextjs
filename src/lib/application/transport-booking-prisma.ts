import { Prisma } from "@/generated/prisma/client";

import type { TransportReservation } from "../domain/transport-reservation";
import { prisma } from "../prisma";
import type {
  TransportAudit,
  TransportCommit,
  TransportCommitResult,
  TransportDependencies,
  TransportReceipt,
  TransportState,
} from "./transport-booking";
import { validateBookingCrossPanelRequest } from "./transport-integration";
import {
  audiencesForTemplate,
  enqueueAndDispatchTransportNotifications,
  recipientsForAudiences,
} from "./transport-notifications";

function mapBooking(row: {
  id: string;
  reference: string;
  customerId: string;
  providerId: string;
  listingId: string;
  requestId: string | null;
  version: number;
  status: string;
  createdAt: Date;
  updatedAt: Date;
  journey: Prisma.JsonValue;
  price: Prisma.JsonValue | null;
  reservation: Prisma.JsonValue | null;
  trip: Prisma.JsonValue | null;
}): TransportState {
  return {
    id: row.id,
    reference: row.reference,
    customerId: row.customerId,
    providerId: row.providerId,
    listingId: row.listingId,
    requestId: row.requestId,
    version: row.version,
    status: row.status,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    journey: row.journey as TransportState["journey"],
    price: row.price as TransportState["price"],
    reservation: row.reservation as TransportState["reservation"],
    trip: row.trip as TransportState["trip"],
  };
}

type Commit = TransportCommit & { pricingRevision: string | null };
export function createTransportBookingPrismaRepository(
  revalidate: (tx: Prisma.TransactionClient, command: Commit) => Promise<boolean>,
): TransportDependencies["repository"] {
  return {
    async resolve(id: string) {
      const row = await prisma.transportBookingRecord.findUnique({ where: { id } });
      return row ? mapBooking(row) : null;
    },

    async history(id: string, version: number) {
      const rows = await prisma.transportBookingAudit.findMany({
        where: { bookingId: id },
        orderBy: { sequence: "asc" },
        take: version,
      });
      return rows.map((row) => ({
        sequence: row.sequence,
        action: row.action,
        previousStatus: row.previousStatus,
        resultingStatus: row.resultingStatus,
        tripPreviousStatus: row.tripPreviousStatus,
        tripResultingStatus: row.tripResultingStatus,
        recordedAt: row.recordedAt.toISOString(),
        policyVersion: row.policyVersion,
        reservationId: row.reservationId,
        vehicleId: row.vehicleId,
        driverId: row.driverId,
        actor:
          row.actorKind === "USER"
            ? { kind: "USER", userId: row.actorId }
            : { kind: "SYSTEM", serviceId: row.actorId },
        authorizationRevision: row.authorizationRevision,
        reason: row.reason,
      })) as TransportAudit[];
    },

    async reservations(vehicleId: string, driverId: string) {
      const now = new Date();
      const rows = await prisma.transportReservation.findMany({
        where: {
          releasedAt: null,
          expiresAt: { gt: now },
          OR: [{ vehicleId }, { driverId }],
        },
      });
      return rows.map((row) => ({
        id: row.id,
        bookingId: row.bookingId,
        vehicleId: row.vehicleId,
        driverId: row.driverId,
        window: {
          start: row.startsAt.toISOString(),
          end: row.endsAt.toISOString(),
        },
        expiresAt: row.expiresAt.toISOString(),
        releasedAt: row.releasedAt?.toISOString() ?? null,
      })) as TransportReservation[];
    },

    async findReceipt(scope) {
      const actorId = scope.actor.kind === "USER" ? scope.actor.userId : scope.actor.serviceId;
      const row = await prisma.transportBookingReceipt.findUnique({
        where: {
          actorKind_actorId_operation_idempotencyKey: {
            actorKind: scope.actor.kind,
            actorId,
            operation: scope.operation,
            idempotencyKey: scope.key,
          },
        },
      });
      if (!row) return null;
      return {
        scope,
        canonical:
          typeof row.canonicalRequest === "string"
            ? row.canonicalRequest
            : JSON.stringify(row.canonicalRequest),
        result: row.result as TransportReceipt["result"],
      };
    },

    async commit(command: TransportCommit & { pricingRevision: string | null }) {
      const actorId =
        command.authorization.actor.kind === "USER"
          ? command.authorization.actor.userId
          : command.authorization.actor.serviceId;
      const receiptActorId =
        command.receipt.scope.actor.kind === "USER"
          ? command.receipt.scope.actor.userId
          : command.receipt.scope.actor.serviceId;

      if (
        command.audit.sequence !== command.next.version ||
        command.audit.resultingStatus !== command.next.status ||
        command.audit.tripResultingStatus !== (command.next.trip?.status ?? null) ||
        command.audit.tripPreviousStatus !== (command.previous?.trip?.status ?? null) ||
        command.audit.actor.kind !== "USER" ||
        command.receipt.scope.actor.kind !== "USER" ||
        receiptActorId !== actorId ||
        command.audit.actor.userId !==
          (command.authorization.actor.kind === "USER" ? command.authorization.actor.userId : "") ||
        command.audit.authorizationRevision !== command.authorization.grant.revision ||
        command.receipt.result.id !== command.next.id ||
        command.receipt.result.version !== command.next.version ||
        command.authorization.grant.operation !== command.audit.action ||
        command.authorization.grant.customerId !== command.next.customerId ||
        command.authorization.grant.providerId !== command.next.providerId ||
        command.authorization.grant.listingId !== command.next.listingId ||
        command.authorization.grant.requestId !== command.next.requestId
      ) {
        return { kind: "denied" } as const;
      }

      if (command.previous === null) {
        if (
          command.next.version !== 1 ||
          command.audit.action !== "booking.create" ||
          command.audit.previousStatus !== null ||
          command.next.price ||
          command.next.reservation ||
          command.next.trip ||
          command.fleet ||
          command.evidence ||
          command.pricingRevision ||
          command.notificationIntents.length
        ) {
          return { kind: "denied" } as const;
        }
      } else if (
        command.previous.id !== command.next.id ||
        command.previous.customerId !== command.next.customerId ||
        command.previous.providerId !== command.next.providerId ||
        command.previous.listingId !== command.next.listingId ||
        command.previous.requestId !== command.next.requestId ||
        command.next.version !== command.previous.version + 1 ||
        command.audit.action === "booking.create" ||
        command.audit.previousStatus !== command.previous.status
      ) {
        return { kind: "denied" } as const;
      }

      const scope = command.receipt.scope;

      try {
        return await prisma.$transaction(
          async (tx) => {
            if (!(await revalidate(tx, command)))
              return { kind: "denied" } as TransportCommitResult;
            const existing = await tx.transportBookingReceipt.findUnique({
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
                  canonical:
                    typeof existing.canonicalRequest === "string"
                      ? existing.canonicalRequest
                      : JSON.stringify(existing.canonicalRequest),
                  result: existing.result as TransportReceipt["result"],
                },
              };
            }

            const jsonOrNull = (value: unknown) =>
              value === null || value === undefined
                ? Prisma.DbNull
                : (value as Prisma.InputJsonValue);

            const current = await tx.transportBookingRecord.findUnique({
              where: { id: command.next.id },
            });

            // Evidence adapters advance the persisted trip independently. A stale
            // booking snapshot must never overwrite a consumed milestone.
            if (command.previous?.trip) {
              const persistedTrip = await tx.transportTrip.findUnique({
                where: { bookingId: command.next.id },
              });
              if (
                !persistedTrip ||
                persistedTrip.id !== command.previous.trip.id ||
                persistedTrip.version !== command.previous.trip.version ||
                persistedTrip.status !== command.previous.trip.status
              )
                return { kind: "conflict" } as TransportCommitResult;
            }

            if (command.previous === null) {
              if (current) {
                return { kind: "conflict" } as TransportCommitResult;
              }
              if (
                !(await validateBookingCrossPanelRequest(
                  tx,
                  command.next.customerId,
                  command.next.requestId,
                ))
              ) {
                return { kind: "denied" } as TransportCommitResult;
              }
              await tx.transportBookingRecord.create({
                data: {
                  id: command.next.id,
                  reference: command.next.reference,
                  customerId: command.next.customerId,
                  providerId: command.next.providerId,
                  listingId: command.next.listingId,
                  requestId: command.next.requestId,
                  version: command.next.version,
                  status: command.next.status,
                  journey: command.next.journey as unknown as Prisma.InputJsonValue,
                  price: Prisma.DbNull,
                  reservation: Prisma.DbNull,
                  trip: Prisma.DbNull,
                  createdAt: new Date(command.next.createdAt),
                  updatedAt: new Date(command.next.updatedAt),
                },
              });
            } else {
              if (
                !current ||
                current.version !== command.previous.version ||
                current.customerId !== command.next.customerId ||
                current.providerId !== command.next.providerId
              ) {
                return { kind: "conflict" } as TransportCommitResult;
              }

              const updated = await tx.transportBookingRecord.updateMany({
                where: {
                  id: command.next.id,
                  version: command.previous.version,
                  customerId: command.next.customerId,
                  providerId: command.next.providerId,
                },
                data: {
                  version: command.next.version,
                  status: command.next.status,
                  journey: command.next.journey as unknown as Prisma.InputJsonValue,
                  price: jsonOrNull(command.next.price),
                  reservation: jsonOrNull(command.next.reservation),
                  trip: jsonOrNull(command.next.trip),
                  updatedAt: new Date(command.next.updatedAt),
                },
              });
              if (updated.count !== 1) {
                return { kind: "conflict" } as TransportCommitResult;
              }
            }

            if (command.next.reservation) {
              const reservation = command.next.reservation;
              const reservationData = {
                vehicleId: reservation.vehicleId,
                driverId: reservation.driverId,
                startsAt: new Date(reservation.window.start),
                endsAt: new Date(reservation.window.end),
                expiresAt: new Date(reservation.expiresAt),
                releasedAt: reservation.releasedAt ? new Date(reservation.releasedAt) : null,
              };
              const existingReservation = await tx.transportReservation.findUnique({
                where: { bookingId: command.next.id },
              });
              if (!existingReservation) {
                await tx.transportReservation.create({
                  data: {
                    id: reservation.id,
                    bookingId: command.next.id,
                    ...reservationData,
                  },
                });
              } else if (existingReservation.id !== reservation.id) {
                return { kind: "conflict" } as TransportCommitResult;
              } else {
                await tx.transportReservation.update({
                  where: { id: reservation.id },
                  data: reservationData,
                });
              }
            }

            if (command.next.trip) {
              const trip = command.next.trip;
              const existingTrip = await tx.transportTrip.findUnique({
                where: { bookingId: command.next.id },
              });
              if (!existingTrip) {
                await tx.transportTrip.create({
                  data: {
                    id: trip.id,
                    bookingId: command.next.id,
                    reservationId: trip.reservationId,
                    vehicleId: trip.vehicleId,
                    driverId: trip.driverId,
                    status: trip.status,
                    version: trip.version,
                    createdAt: new Date(trip.createdAt),
                  },
                });
              } else if (existingTrip.id !== trip.id) {
                return { kind: "conflict" } as TransportCommitResult;
              } else {
                await tx.transportTrip.update({
                  where: { id: trip.id },
                  data: {
                    reservationId: trip.reservationId,
                    vehicleId: trip.vehicleId,
                    driverId: trip.driverId,
                    status: trip.status,
                    version: trip.version,
                  },
                });
              }
            }

            await tx.transportBookingAudit.create({
              data: {
                bookingId: command.next.id,
                sequence: command.audit.sequence,
                action: command.audit.action,
                previousStatus: command.audit.previousStatus,
                resultingStatus: command.audit.resultingStatus,
                tripPreviousStatus: command.audit.tripPreviousStatus,
                tripResultingStatus: command.audit.tripResultingStatus,
                actorKind: command.audit.actor.kind,
                actorId:
                  command.audit.actor.kind === "USER"
                    ? command.audit.actor.userId
                    : command.audit.actor.serviceId,
                authorizationRevision: command.audit.authorizationRevision,
                policyVersion: command.audit.policyVersion,
                reservationId: command.audit.reservationId,
                vehicleId: command.audit.vehicleId,
                driverId: command.audit.driverId,
                reason: command.audit.reason,
                recordedAt: new Date(command.audit.recordedAt),
              },
            });

            await tx.transportBookingReceipt.create({
              data: {
                actorKind: scope.actor.kind,
                actorId,
                operation: scope.operation,
                idempotencyKey: scope.key,
                canonicalRequest: command.receipt.canonical,
                result: command.receipt.result as unknown as Prisma.InputJsonValue,
              },
            });

            const tripStatusChanged =
              command.next.trip &&
              command.previous?.trip &&
              command.previous.trip.status !== command.next.trip.status;
            const canonicalTripTemplate = tripStatusChanged
              ? command.next.trip!.status === "in-transit"
                ? "goods.in_transit"
                : command.next.trip!.status.includes("fail") ||
                    command.next.trip!.status === "exception"
                  ? "delivery.failed"
                  : null
              : null;
            if (command.notificationIntents.length || canonicalTripTemplate) {
              const provider = await tx.providerProfile.findUnique({
                where: { id: command.next.providerId },
                select: { userId: true },
              });
              const driverRecordId =
                command.next.trip?.driverId ?? command.next.reservation?.driverId ?? null;
              const driver = driverRecordId
                ? await tx.transportDriverAssociation.findFirst({
                    where: {
                      providerId: command.next.providerId,
                      driverRecordId,
                      status: "ACTIVE",
                    },
                    select: { userId: true },
                  })
                : null;
              const parties = {
                customerId: command.next.customerId,
                providerUserId: provider?.userId ?? "",
                driverUserId: driver?.userId ?? null,
              };
              const intents = command.notificationIntents.flatMap((intent) =>
                recipientsForAudiences(parties, audiencesForTemplate(intent.template))
                  .filter((recipientUserId) => recipientUserId.length > 0)
                  .map((recipientUserId) => ({
                    resourceKind: "booking",
                    resourceId: intent.bookingId,
                    bookingId: intent.bookingId,
                    recipientUserId,
                    template: intent.template,
                    sequence: intent.sequence,
                    policyVersion: intent.policyVersion,
                  })),
              );
              if (canonicalTripTemplate) {
                for (const recipientUserId of recipientsForAudiences(
                  parties,
                  audiencesForTemplate(canonicalTripTemplate),
                ).filter((value) => value.length > 0)) {
                  intents.push({
                    resourceKind: "booking",
                    resourceId: command.next.id,
                    bookingId: command.next.id,
                    recipientUserId,
                    template: canonicalTripTemplate,
                    sequence: command.next.trip!.version,
                    policyVersion: command.audit.policyVersion,
                  });
                }
              }
              await enqueueAndDispatchTransportNotifications(tx, intents);
            }

            return { kind: "created", receipt: command.receipt } as TransportCommitResult;
          },
          { isolationLevel: "Serializable" },
        );
      } catch (error) {
        if (error instanceof Prisma.PrismaClientKnownRequestError) {
          if (error.code === "P2002" || error.code === "P2034") return { kind: "conflict" };
        }
        return { kind: "denied" };
      }
    },
  };
}
