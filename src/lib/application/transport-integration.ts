import type { Prisma } from "@/generated/prisma/client";

export type CrossPanelReferenceKind =
  | "marketplace_request"
  | "order"
  | "agriculture_service_request"
  | "marketplace_listing";

export type CrossPanelReferenceResult =
  | {
      ok: true;
      kind: CrossPanelReferenceKind;
      id: string;
      ownerUserId: string;
      providerId: string | null;
      bookingId: string | null;
    }
  | { ok: false; code: "NOT_FOUND" | "NOT_ALLOWED" | "UNSUPPORTED" };

type CrossPanelTx = Pick<
  Prisma.TransactionClient,
  | "marketplaceRequest"
  | "order"
  | "serviceRequest"
  | "marketplaceListing"
  | "transportBookingRecord"
>;

/**
 * Read-only, ownership-checked resolution of references owned by other panels.
 * Member-4 never mutates these records; unsupported kinds fail closed.
 */
export async function resolveCrossPanelReference(
  tx: CrossPanelTx,
  actorUserId: string,
  kind: CrossPanelReferenceKind,
  id: string,
): Promise<CrossPanelReferenceResult> {
  if (!actorUserId || !id) return { ok: false, code: "NOT_ALLOWED" };
  if (kind === "marketplace_request") {
    const row = await tx.marketplaceRequest.findUnique({
      where: { id },
      select: { id: true, buyerId: true, providerId: true },
    });
    if (!row) return { ok: false, code: "NOT_FOUND" };
    if (row.buyerId !== actorUserId) return { ok: false, code: "NOT_ALLOWED" };
    const booking = await tx.transportBookingRecord.findFirst({
      where: { requestId: id },
      select: { id: true },
    });
    return {
      ok: true,
      kind,
      id: row.id,
      ownerUserId: row.buyerId,
      providerId: row.providerId,
      bookingId: booking?.id ?? null,
    };
  }
  if (kind === "order") {
    const row = await tx.order.findUnique({
      where: { id },
      select: { id: true, buyerId: true, providerId: true, requestId: true },
    });
    if (!row) return { ok: false, code: "NOT_FOUND" };
    if (row.buyerId !== actorUserId) return { ok: false, code: "NOT_ALLOWED" };
    const booking = await tx.transportBookingRecord.findFirst({
      where: { requestId: row.requestId },
      select: { id: true },
    });
    return {
      ok: true,
      kind,
      id: row.id,
      ownerUserId: row.buyerId,
      providerId: row.providerId,
      bookingId: booking?.id ?? null,
    };
  }
  if (kind === "agriculture_service_request") {
    const numericId = Number(id);
    if (!Number.isInteger(numericId)) return { ok: false, code: "NOT_FOUND" };
    const row = await tx.serviceRequest.findUnique({
      where: { id: numericId },
      select: { id: true, userId: true },
    });
    if (!row) return { ok: false, code: "NOT_FOUND" };
    if (!row.userId || row.userId !== actorUserId) return { ok: false, code: "NOT_ALLOWED" };
    const booking = await tx.transportBookingRecord.findFirst({
      where: { requestId: id },
      select: { id: true },
    });
    return {
      ok: true,
      kind,
      id: String(row.id),
      ownerUserId: row.userId,
      providerId: null,
      bookingId: booking?.id ?? null,
    };
  }
  if (kind === "marketplace_listing") {
    const row = await tx.marketplaceListing.findUnique({
      where: { id },
      select: { id: true, providerId: true, provider: { select: { userId: true } } },
    });
    if (!row) return { ok: false, code: "NOT_FOUND" };
    if (row.provider.userId !== actorUserId) return { ok: false, code: "NOT_ALLOWED" };
    return {
      ok: true,
      kind,
      id: row.id,
      ownerUserId: row.provider.userId,
      providerId: row.providerId,
      bookingId: null,
    };
  }
  return { ok: false, code: "UNSUPPORTED" };
}

/**
 * Booking requestId may reference a marketplace request or an agriculture
 * service request owned by the booking customer. Anything else fails closed.
 */
export async function validateBookingCrossPanelRequest(
  tx: CrossPanelTx,
  customerId: string,
  requestId: string | null,
): Promise<boolean> {
  if (!requestId) return true;
  const marketplace = await resolveCrossPanelReference(
    tx,
    customerId,
    "marketplace_request",
    requestId,
  );
  if (marketplace.ok) return true;
  if (marketplace.code === "NOT_ALLOWED") return false;
  const agriculture = await resolveCrossPanelReference(
    tx,
    customerId,
    "agriculture_service_request",
    requestId,
  );
  return agriculture.ok;
}

export type TransportDeliveryStatusResult =
  | { ok: true; bookingId: string; reference: string; status: string; tripStatus: string | null }
  | { ok: false; code: "NOT_FOUND" | "NOT_ALLOWED" | "UNSUPPORTED" };

/** Read-only delivery-status projection for order/marketplace consumers. */
export async function getTransportDeliveryStatus(
  tx: CrossPanelTx,
  actorUserId: string,
  kind: CrossPanelReferenceKind,
  id: string,
): Promise<TransportDeliveryStatusResult> {
  const resolved = await resolveCrossPanelReference(tx, actorUserId, kind, id);
  if (!resolved.ok) return { ok: false, code: resolved.code };
  if (!resolved.bookingId) return { ok: false, code: "NOT_FOUND" };
  const booking = await tx.transportBookingRecord.findUnique({
    where: { id: resolved.bookingId },
    select: { id: true, reference: true, status: true, trips: { select: { status: true } } },
  });
  if (!booking) return { ok: false, code: "NOT_FOUND" };
  return {
    ok: true,
    bookingId: booking.id,
    reference: booking.reference,
    status: booking.status,
    tripStatus: booking.trips[0]?.status ?? null,
  };
}
