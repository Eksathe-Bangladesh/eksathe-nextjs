import { headers } from "next/headers";

import {
  createBooking,
  listTransportBookingsForActor,
} from "@/lib/application/transport-booking-server";
import { handleTransportMutation, transportErrorStatus } from "@/lib/application/transport-http";
import { auth } from "@/lib/auth";

export async function GET() {
  const respond = (value: unknown, status: number) =>
    Response.json(value, { status, headers: { "Cache-Control": "private, no-store" } });
  try {
    const session = await auth.api.getSession({ headers: await headers() });
    if (!session?.user?.id) return respond({ ok: false, error: "UNAUTHENTICATED" }, 401);

    const result = await listTransportBookingsForActor();
    if (!result.ok) {
      return respond({ ok: false, error: result.code }, transportErrorStatus(result.code));
    }
    return respond(result, 200);
  } catch {
    return respond({ ok: false, error: "TRANSPORT_UNAVAILABLE" }, 503);
  }
}

export async function POST(request: Request) {
  return handleTransportMutation(request, createBooking);
}
