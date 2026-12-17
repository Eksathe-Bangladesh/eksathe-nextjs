import { z } from "zod";

import { verifyTransportOtp } from "@/lib/application/transport-evidence-server";
import { handleTransportMutation } from "@/lib/application/transport-http";

const schema = z.strictObject({
  tripId: z.string().min(1).max(128),
  evidenceId: z.string().min(1).max(128),
  code: z.string().regex(/^[0-9]{6,10}$/),
  idempotencyKey: z
    .string()
    .min(16)
    .max(128)
    .regex(/^[A-Za-z0-9_-]+$/),
});

export async function POST(request: Request, context: { params: Promise<{ bookingId: string }> }) {
  const { bookingId } = await context.params;
  return handleTransportMutation(request, async (input) => {
    const parsed = schema.safeParse(input);
    if (!parsed.success) return { ok: false as const, code: "INVALID_INPUT" as const };
    return verifyTransportOtp({ bookingId, ...parsed.data });
  });
}
