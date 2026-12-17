import { handleTransportMutation } from "@/lib/application/transport-http";
import {
  listTransportQuotesForActor,
  requestTransportQuote,
} from "@/lib/application/transport-quotes-server";

export async function POST(request: Request) {
  return handleTransportMutation(request, requestTransportQuote);
}

export async function GET(_request: Request) {
  const respond = (value: unknown, status: number) =>
    Response.json(value, { status, headers: { "Cache-Control": "private, no-store" } });
  try {
    const { auth } = await import("@/lib/auth");
    const { headers } = await import("next/headers");
    const session = await auth.api.getSession({ headers: await headers() });
    if (!session?.user?.id) {
      return respond({ error: "UNAUTHENTICATED" }, 401);
    }
    const result = await listTransportQuotesForActor();
    if (!result.ok) {
      // A valid session that cannot resolve an active actor is an authorization
      // failure for the caller's own list, not a missing resource.
      return respond({ error: result.code }, result.code === "UNAUTHENTICATED" ? 401 : 403);
    }
    return respond(result, 200);
  } catch {
    return respond({ error: "TRANSPORT_UNAVAILABLE" }, 503);
  }
}
