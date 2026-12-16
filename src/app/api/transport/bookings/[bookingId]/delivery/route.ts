import { headers } from "next/headers";
import { z } from "zod";

import { getBooking } from "@/lib/application/transport-booking-server";
import {
  confirmTransportDelivery,
  listTransportEvidenceAndTracking,
} from "@/lib/application/transport-evidence-server";
import { handleTransportMutation } from "@/lib/application/transport-http";
import { auth } from "@/lib/auth";

const respond = (value: unknown, status: number) =>
  Response.json(value, { status, headers: { "Cache-Control": "private, no-store" } });

export async function GET(_request: Request, context: { params: Promise<{ bookingId: string }> }) {
  try {
    const session = await auth.api.getSession({ headers: await headers() });
    if (!session?.user?.id) return respond({ ok: false, error: "UNAUTHENTICATED" }, 401);
    const { bookingId } = await context.params;
    const result = await getBooking({ bookingId });
    if (!result.ok) return respond({ ok: false, error: "NOT_FOUND" }, 404);
    const evidenceAndTracking = await listTransportEvidenceAndTracking(bookingId);
    const evidence = evidenceAndTracking.ok ? evidenceAndTracking.evidence : [];
    const receiverConfirmed = evidence.some(
      (row) =>
        ["OTP", "SIGNATURE", "PHOTO", "CONFIRMATION"].includes(row.kind) &&
        row.status === "CONSUMED",
    );
    const pickupConfirmed = evidence.some(
      (row) =>
        row.kind === "PICKUP" &&
        row.status === "CONSUMED" &&
        row.consumedPurpose === "pickup-confirmation",
    );
    return respond(
      {
        ok: true,
        bookingId: result.booking.id,
        reference: result.booking.reference,
        bookingStatus: result.booking.status,
        trip: result.booking.trip
          ? {
              id: result.booking.trip.id,
              status: evidenceAndTracking.ok
                ? (evidenceAndTracking.trips.find((t) => t.id === result.booking.trip?.id)
                    ?.status ?? result.booking.trip.status)
                : result.booking.trip.status,
              version: evidenceAndTracking.ok
                ? (evidenceAndTracking.trips.find((t) => t.id === result.booking.trip?.id)
                    ?.version ?? result.booking.trip.version)
                : result.booking.trip.version,
              pickupConfirmed,
              receiverConfirmed,
              proofStatus: evidence.length ? "AVAILABLE" : "UNAVAILABLE",
              warehouseHandover: "UNAVAILABLE",
            }
          : null,
        history: result.booking.history.map((event) => ({
          action: event.action,
          tripResultingStatus: event.tripStatus,
          recordedAt: event.recordedAt,
        })),
      },
      200,
    );
  } catch {
    return respond({ ok: false, error: "TRANSPORT_UNAVAILABLE" }, 503);
  }
}

const confirmSchema = z.strictObject({
  tripId: z.string().min(1).max(128),
  evidenceId: z.string().min(1).max(128),
  expectedVersion: z.number().int().positive().max(2147483646),
  idempotencyKey: z
    .string()
    .min(16)
    .max(128)
    .regex(/^[A-Za-z0-9_-]+$/),
  eventAt: z.iso.datetime({ offset: true }),
});

export async function POST(request: Request, context: { params: Promise<{ bookingId: string }> }) {
  const { bookingId } = await context.params;
  return handleTransportMutation(request, async (input) => {
    const parsed = confirmSchema.safeParse(input);
    if (!parsed.success) return { ok: false as const, code: "INVALID_INPUT" as const };
    return confirmTransportDelivery({ bookingId, ...parsed.data });
  });
}
