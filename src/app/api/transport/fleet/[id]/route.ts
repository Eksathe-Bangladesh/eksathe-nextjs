import { headers } from "next/headers";

import { auth } from "@/lib/auth";
import { prisma } from "@/lib/prisma";

export async function GET(_request: Request, context: { params: Promise<{ id: string }> }) {
  const session = await auth.api.getSession({ headers: await headers() });
  if (!session?.user?.id) {
    return Response.json({ error: "UNAUTHENTICATED" }, { status: 401 });
  }

  const { id } = await context.params;
  const record = await prisma.transportFleetRecord.findUnique({
    where: { id },
  });
  if (!record) {
    return Response.json({ error: "NOT_FOUND" }, { status: 404 });
  }

  const provider = await prisma.providerProfile.findUnique({
    where: { id: record.providerId },
    select: { userId: true },
  });
  if (provider?.userId !== session.user.id) {
    return Response.json({ error: "NOT_FOUND" }, { status: 404 });
  }

  return Response.json(
    {
      id: record.id,
      kind: record.kind,
      version: record.version,
      data: record.data,
      createdAt: record.createdAt,
      updatedAt: record.updatedAt,
    },
    {
      headers: {
        "Cache-Control": "private, no-store",
      },
    },
  );
}
