import { handleTransportMutation } from "@/lib/application/transport-http";
import { acceptTransportQuote } from "@/lib/application/transport-quotes-server";

export async function POST(request: Request, context: { params: Promise<{ quoteId: string }> }) {
  const { quoteId } = await context.params;
  return handleTransportMutation(request, (input) => acceptTransportQuote(quoteId, input));
}
