import { z } from "zod";

import { confirmTransportPickup } from "@/lib/application/transport-evidence-server";
import { handleTransportMutation } from "@/lib/application/transport-http";
const schema = z.strictObject({
  tripId: z.string().min(1).max(128),
  evidenceId: z.string().min(1).max(128),
  expectedVersion: z.number().int().positive(),
  idempotencyKey: z.string().min(16).max(128),
  eventAt: z.iso.datetime({ offset: true }),
});
export async function POST(request: Request, context: { params: Promise<{ bookingId: string }> }) {
  const { bookingId } = await context.params;
  return handleTransportMutation(request, async (raw) => {
    const input = schema.safeParse(raw);
    if (!input.success) return { ok: false as const, code: "INVALID_INPUT" as const };
    return confirmTransportPickup({ bookingId, ...input.data });
  });
}
