import { headers } from "next/headers";

import {
  listTransportServiceAreas,
  mutateTransportServiceArea,
} from "@/lib/application/transport-driver-identity-server";
import { handleTransportMutation } from "@/lib/application/transport-http";
import { auth } from "@/lib/auth";

export async function GET() {
  const session = await auth.api.getSession({ headers: await headers() });
  if (!session?.user?.id)
    return Response.json(
      { ok: false, code: "UNAUTHENTICATED" },
      { status: 401, headers: { "Cache-Control": "private, no-store" } },
    );
  const result = await listTransportServiceAreas();
  return Response.json(result, {
    status: result.ok ? 200 : result.code === "UNAUTHENTICATED" ? 401 : 403,
    headers: { "Cache-Control": "private, no-store" },
  });
}

export async function POST(request: Request) {
  return handleTransportMutation(request, mutateTransportServiceArea);
}
