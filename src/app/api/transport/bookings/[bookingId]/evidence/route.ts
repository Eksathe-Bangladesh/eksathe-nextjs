import { z } from "zod";

import { submitTransportEvidence } from "@/lib/application/transport-evidence-server";
import { handleTransportMutation } from "@/lib/application/transport-http";

const schema = z.strictObject({
  tripId: z.string().min(1).max(128),
  kind: z.enum(["OTP", "SIGNATURE", "PHOTO", "CONFIRMATION"]),
  storageKey: z.string().min(1).max(240).nullable().optional(),
  contentType: z
    .enum(["image/jpeg", "image/png", "image/webp", "application/pdf"])
    .nullable()
    .optional(),
  sizeBytes: z.number().int().positive().max(10_000_000).nullable().optional(),
  ownershipReference: z.string().min(1).max(128),
  idempotencyKey: z
    .string()
    .min(16)
    .max(128)
    .regex(/^[A-Za-z0-9_-]+$/),
  eventAt: z.iso.datetime({ offset: true }),
});

export async function POST(request: Request, context: { params: Promise<{ bookingId: string }> }) {
  const { bookingId } = await context.params;
  return handleTransportMutation(request, async (input) => {
    const parsed = schema.safeParse(input);
    if (!parsed.success) return { ok: false as const, code: "INVALID_INPUT" as const };
    return submitTransportEvidence({ bookingId, ...parsed.data });
  });
}
