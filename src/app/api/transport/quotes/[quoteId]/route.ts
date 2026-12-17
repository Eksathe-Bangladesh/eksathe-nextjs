import { headers } from "next/headers";

import { handleTransportMutation, transportErrorStatus } from "@/lib/application/transport-http";
import { getTransportQuote, submitProviderQuote } from "@/lib/application/transport-quotes-server";
import { auth } from "@/lib/auth";

export async function GET(_request: Request, context: { params: Promise<{ quoteId: string }> }) {
  const respond = (value: unknown, status: number) =>
    Response.json(value, { status, headers: { "Cache-Control": "private, no-store" } });
  try {
    const session = await auth.api.getSession({ headers: await headers() });
    if (!session?.user?.id) {
      return respond({ error: "UNAUTHENTICATED" }, 401);
    }

    const { quoteId } = await context.params;
    const result = await getTransportQuote(quoteId);
    if (!result.ok) {
      return respond({ error: result.code }, transportErrorStatus(result.code));
    }
    return respond(result, 200);
  } catch {
    return respond({ error: "TRANSPORT_UNAVAILABLE" }, 503);
  }
}

export async function POST(request: Request, context: { params: Promise<{ quoteId: string }> }) {
  const { quoteId } = await context.params;
  return handleTransportMutation(request, (input) => submitProviderQuote(quoteId, input));
}
