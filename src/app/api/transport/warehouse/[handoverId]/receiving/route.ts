import { z } from "zod";

import { handleTransportMutation } from "@/lib/application/transport-http";
import { executeTransportWarehouse } from "@/lib/application/transport-warehouse-server";
import { receivingInputSchema } from "@/lib/domain/warehouse-receiving";

const schema = z.strictObject({
  expectedVersion: z.number().int().positive(),
  idempotencyKey: z.string().min(16).max(128),
  data: receivingInputSchema,
});
export async function POST(request: Request, context: { params: Promise<{ handoverId: string }> }) {
  const { handoverId } = await context.params;
  return handleTransportMutation(request, async (raw) => {
    const input = schema.safeParse(raw);
    if (!input.success) return { ok: false as const, code: "INVALID_INPUT" as const };
    return executeTransportWarehouse({
      ...input.data,
      pickupId: handoverId,
      action: "receive",
      proofs: [],
    });
  });
}
