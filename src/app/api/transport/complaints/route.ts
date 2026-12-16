import { headers } from "next/headers";
import { z } from "zod";

import { createTransportComplaint } from "@/lib/application/goods-complaints-server";
import { listTransportComplaints } from "@/lib/application/goods-complaints-server";
import { handleTransportMutation } from "@/lib/application/transport-http";
import { auth } from "@/lib/auth";

const complaintCategorySchema = z.enum([
  "lost-goods",
  "damaged-goods",
  "missing-goods",
  "quantity-shortage",
  "quantity-excess",
  "incorrect-goods",
  "failed-delivery",
  "pickup-discrepancy",
  "warehouse-discrepancy",
  "transport-incident",
  "custody-incident",
]);

const complaintCreateSchema = z.strictObject({
  category: complaintCategorySchema,
  description: z.string().trim().min(1).max(4000),
  bookingId: z
    .string()
    .min(1)
    .max(128)
    .regex(/^[A-Za-z0-9][A-Za-z0-9_.:-]*$/),
  idempotencyKey: z
    .string()
    .min(16)
    .max(128)
    .regex(/^[A-Za-z0-9_-]+$/),
});

export async function GET() {
  const session = await auth.api.getSession({ headers: await headers() });
  if (!session?.user?.id) {
    return Response.json(
      { ok: false, code: "UNAUTHENTICATED" },
      { status: 401, headers: { "Cache-Control": "private, no-store" } },
    );
  }
  const result = await listTransportComplaints();
  if (!result.ok) {
    return Response.json(
      { ok: false, code: result.code },
      {
        status: result.code === "UNAUTHENTICATED" ? 401 : 503,
        headers: { "Cache-Control": "private, no-store" },
      },
    );
  }
  return Response.json(result, { headers: { "Cache-Control": "private, no-store" } });
}

export async function POST(request: Request) {
  return handleTransportMutation(request, async (input) => {
    const parsed = complaintCreateSchema.safeParse(input);
    if (!parsed.success) return { ok: false, code: "INVALID_INPUT" };
    return createTransportComplaint({
      category: parsed.data.category,
      description: parsed.data.description,
      references: [{ kind: "booking", id: parsed.data.bookingId }],
      idempotencyKey: parsed.data.idempotencyKey,
    });
  });
}
