import { headers } from "next/headers";

import { executeBookingCommand, getBooking } from "@/lib/application/transport-booking-server";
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
      // A missing record, a wrong owner, and a stale authorization all fail the
      // same way so callers cannot enumerate bookings.
      return respond({ ok: false, error: "NOT_FOUND" }, 404);
    }
    return respond(result, 200);
  } catch {
    return respond({ ok: false, error: "TRANSPORT_UNAVAILABLE" }, 503);
  }
}

export async function POST(request: Request, context: { params: Promise<{ bookingId: string }> }) {
  const { bookingId } = await context.params;
  return handleTransportMutation(request, (input) => executeBookingCommand(bookingId, input));
}
