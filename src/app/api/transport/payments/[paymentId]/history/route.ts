import { financeResponse } from "@/lib/application/transport-finance-http";
import { getTransportPayment } from "@/lib/application/transport-finance-server";

export async function GET(_request: Request, context: { params: Promise<{ paymentId: string }> }) {
  const result = await getTransportPayment((await context.params).paymentId);
  return financeResponse(result.ok ? { ok: true, history: result.paymentHistory } : result);
}
