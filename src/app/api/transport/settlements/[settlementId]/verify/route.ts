import { financeMutation } from "@/lib/application/transport-finance-http";

export async function POST(
  request: Request,
  context: { params: Promise<{ settlementId: string }> },
) {
  return financeMutation(request, "VERIFY_SETTLEMENT", await context.params);
}
