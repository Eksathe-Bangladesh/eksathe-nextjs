import { financeResponse } from "@/lib/application/transport-finance-http";
import { getTransportPayment } from "@/lib/application/transport-finance-server";

export async function GET(_request: Request, context: { params: Promise<{ paymentId: string }> }) {
  return financeResponse(await getTransportPayment((await context.params).paymentId));
}
