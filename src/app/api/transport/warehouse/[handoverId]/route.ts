import { z } from "zod";

import { handleTransportMutation, transportErrorStatus } from "@/lib/application/transport-http";
import {
  getTransportWarehouse,
  executeTransportWarehouse,
} from "@/lib/application/transport-warehouse-server";

type Context = { params: Promise<{ handoverId: string }> };
export async function GET(_request: Request, context: Context) {
  const { handoverId } = await context.params;
  const result = await getTransportWarehouse(handoverId);
  return Response.json(result, {
    status: result.ok ? 200 : transportErrorStatus(result.code),
    headers: { "Cache-Control": "private, no-store" },
  });
}
export async function POST(request: Request, context: Context) {
  const { handoverId } = await context.params;
  return handleTransportMutation(request, async (raw) => {
    const input = z.record(z.string(), z.unknown()).safeParse(raw);
    if (!input.success || "pickupId" in input.data)
      return { ok: false as const, code: "INVALID_INPUT" as const };
    return executeTransportWarehouse({ ...input.data, pickupId: handoverId });
  });
}
