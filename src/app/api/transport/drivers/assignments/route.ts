import { headers } from "next/headers";

import { auth } from "@/lib/auth";
import { prisma } from "@/lib/prisma";

export async function GET() {
  const respond = (value: unknown, status: number) =>
    Response.json(value, { status, headers: { "Cache-Control": "private, no-store" } });
  const session = await auth.api.getSession({ headers: await headers() });
  if (!session?.user?.id) return respond({ ok: false, code: "UNAUTHENTICATED" }, 401);

  const association = await prisma.transportDriverAssociation.findUnique({
    where: { userId: session.user.id },
  });
  if (!association || association.status !== "ACTIVE")
    return respond({ ok: false, code: "NOT_ALLOWED" }, 403);

  const trips = await prisma.transportTrip.findMany({
    where: { driverId: association.driverRecordId },
    include: {
      booking: { select: { id: true, reference: true, journey: true, providerId: true } },
    },
    orderBy: { updatedAt: "desc" },
    take: 100,
  });
  return respond(
    {
      ok: true,
      assignments: trips.map((trip) => ({
        tripId: trip.id,
        bookingId: trip.bookingId,
        bookingReference: trip.booking.reference,
        status: trip.status,
        version: trip.version,
        journey: trip.booking.journey,
        updatedAt: trip.updatedAt.toISOString(),
      })),
    },
    200,
  );
}
