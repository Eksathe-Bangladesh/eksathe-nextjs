import { financeResponse } from "@/lib/application/transport-finance-http";
import { getTransportFinanceWorkspace } from "@/lib/application/transport-finance-server";

export async function GET() {
  return financeResponse(await getTransportFinanceWorkspace());
}
