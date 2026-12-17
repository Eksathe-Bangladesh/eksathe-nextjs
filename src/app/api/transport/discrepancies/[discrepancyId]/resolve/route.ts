import { financeMutation } from "@/lib/application/transport-finance-http";

export async function POST(
  request: Request,
  context: { params: Promise<{ discrepancyId: string }> },
) {
  return financeMutation(request, "RESOLVE_DISCREPANCY", await context.params);
}
