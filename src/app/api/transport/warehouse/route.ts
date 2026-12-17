import { handleTransportMutation, transportErrorStatus } from "@/lib/application/transport-http";
import {
  executeTransportWarehouse,
  listTransportWarehouse,
} from "@/lib/application/transport-warehouse-server";

export async function GET() {
  const result = await listTransportWarehouse();
  return Response.json(result, {
    status: result.ok ? 200 : transportErrorStatus(result.code),
    headers: { "Cache-Control": "private, no-store" },
  });
}

export async function POST(request: Request) {
  return handleTransportMutation(request, executeTransportWarehouse);
}
