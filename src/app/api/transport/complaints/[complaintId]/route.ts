import { headers } from "next/headers";

import { getGoodsComplaintService } from "@/lib/application/goods-complaints-server";
import { auth } from "@/lib/auth";

export async function GET(
  _request: Request,
  context: { params: Promise<{ complaintId: string }> },
) {
  const respond = (value: unknown, status: number) =>
    Response.json(value, { status, headers: { "Cache-Control": "private, no-store" } });
  try {
    const session = await auth.api.getSession({ headers: await headers() });
    if (!session?.user?.id) return respond({ ok: false, code: "UNAUTHENTICATED" }, 401);
    const { complaintId } = await context.params;
    let service;
    try {
      service = await getGoodsComplaintService();
    } catch {
      return respond({ ok: false, code: "COMPLAINT_POLICY_UNAVAILABLE" }, 503);
    }
    const result = await service.get({ complaintId });
    if (!result.ok) {
      return respond({ ok: false, code: result.code }, 404);
    }
    return respond(result, 200);
  } catch {
    return respond({ ok: false, code: "COMPLAINT_UNAVAILABLE" }, 503);
  }
}
