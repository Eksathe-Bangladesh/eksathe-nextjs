import { financeMutation, financeResponse } from "@/lib/application/transport-finance-http";
import { getTransportFinanceWorkspace } from "@/lib/application/transport-finance-server";

export async function GET() {
  const result = await getTransportFinanceWorkspace();
  return financeResponse(result.ok ? { ok: true, payments: result.payments } : result);
}

export async function POST(request: Request) {
  return financeMutation(request, "INITIATE_PAYMENT");
}
