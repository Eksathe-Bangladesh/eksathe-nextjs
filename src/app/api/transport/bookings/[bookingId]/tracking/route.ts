import { headers } from "next/headers";

import { getBooking } from "@/lib/application/transport-booking-server";
import {
  listTransportEvidenceAndTracking,
  recordTransportTracking,
} from "@/lib/application/transport-evidence-server";
import { handleTransportMutation } from "@/lib/application/transport-http";
import { auth } from "@/lib/auth";

export async function GET(_request: Request, context: { params: Promise<{ bookingId: string }> }) {
  const respond = (value: unknown, status: number) =>
    Response.json(value, { status, headers: { "Cache-Control": "private, no-store" } });

  try {
    const session = await auth.api.getSession({ headers: await headers() });
    if (!session?.user?.id) return respond({ ok: false, error: "UNAUTHENTICATED" }, 401);
    const { bookingId } = await context.params;
    const result = await getBooking({ bookingId });
    if (!result.ok) {
      return respond({ ok: false, error: "NOT_FOUND" }, 404);
    }

    const history = result.booking.history.map((event) => ({
      action: event.action,
      resultingStatus: event.status,
      tripResultingStatus: event.tripStatus,
      recordedAt: event.recordedAt,
    }));
    let persisted = {
      evidence: [] as unknown[],
      events: [] as unknown[],
      trips: [] as Array<{ id: string; status: string; version: number }>,
    };
    try {
      const evidenceAndTracking = await listTransportEvidenceAndTracking(bookingId);
      persisted = evidenceAndTracking.ok
        ? {
            evidence: evidenceAndTracking.evidence,
            events: evidenceAndTracking.tracking,
            trips: evidenceAndTracking.trips,
          }
        : persisted;
    } catch {
      // Evidence persistence is optional for the existing booking/trip projection.
    }

    return respond(
      {
        ok: true,
        bookingId: result.booking.id,
        reference: result.booking.reference,
        bookingStatus: result.booking.status,
        trip: result.booking.trip
          ? {
              id: result.booking.trip.id,
              status:
                persisted.trips.find((t) => t.id === result.booking.trip?.id)?.status ??
                result.booking.trip.status,
              version:
                persisted.trips.find((t) => t.id === result.booking.trip?.id)?.version ??
                result.booking.trip.version,
              reservationId: result.booking.trip.reservationId,
              vehicleId: result.booking.trip.vehicleId,
              driverId: null,
              createdAt: result.booking.trip.createdAt,
            }
          : null,
        history,
        evidence: persisted.evidence,
        events: persisted.events,
      },
      200,
    );
  } catch {
    return respond({ ok: false, error: "TRANSPORT_UNAVAILABLE" }, 503);
  }
}

export async function POST(request: Request, context: { params: Promise<{ bookingId: string }> }) {
  const { bookingId } = await context.params;
  return handleTransportMutation(request, async (input) => {
    if (!input || typeof input !== "object")
      return { ok: false as const, code: "INVALID_INPUT" as const };
    return recordTransportTracking({
      ...(input as Record<string, unknown>),
      bookingId,
    });
  });
}
