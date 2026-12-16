import { headers } from "next/headers";

import { registerDriver, updateDriver } from "@/lib/application/transport-fleet-server";
import { handleTransportMutation } from "@/lib/application/transport-http";
import { auth } from "@/lib/auth";
import { prisma } from "@/lib/prisma";

export async function GET() {
  const session = await auth.api.getSession({ headers: await headers() });
  if (!session?.user?.id) {
    return Response.json({ ok: false, error: "UNAUTHENTICATED" }, { status: 401 });
  }
  const provider = await prisma.providerProfile.findUnique({
    where: { userId: session.user.id },
    select: { id: true, status: true },
  });
  if (!provider || provider.status !== "APPROVED") {
    return Response.json({ ok: false, error: "NOT_FOUND" }, { status: 404 });
  }
  const records = await prisma.transportFleetRecord.findMany({
    where: { providerId: provider.id, kind: "DRIVER" },
    orderBy: { updatedAt: "desc" },
    take: 50,
  });
  return Response.json(
    {
      ok: true,
      drivers: records.map(({ id, version, data, updatedAt }) => ({
        id,
        version,
        data,
        updatedAt,
      })),
    },
    { headers: { "Cache-Control": "private, no-store" } },
  );
}
export async function POST(request: Request) {
  return handleTransportMutation(request, (input) =>
    registerDriver(input as Parameters<typeof registerDriver>[0]),
  );
}
export async function PATCH(request: Request) {
  return handleTransportMutation(request, (input) =>
    updateDriver(input as Parameters<typeof updateDriver>[0]),
  );
}
