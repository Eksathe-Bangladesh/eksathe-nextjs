import { financeMutation, financeResponse } from "@/lib/application/transport-finance-http";
import { getTransportFinanceWorkspace } from "@/lib/application/transport-finance-server";

export async function GET() {
  const result = await getTransportFinanceWorkspace();
  if (!result.ok) return financeResponse(result);
  if (!["finance", "operations", "provider"].includes(result.audience)) {
    return financeResponse({ ok: false, code: "NOT_ALLOWED" });
  }
  return financeResponse({ ok: true, reconciliationHistory: result.reconciliationHistory });
}

export async function POST(request: Request) {
  return financeMutation(request, "RECONCILE");
}
