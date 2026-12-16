import { financeMutation } from "@/lib/application/transport-finance-http";

export async function POST(request: Request, context: { params: Promise<{ paymentId: string }> }) {
  return financeMutation(request, "VERIFY_PAYMENT", await context.params);
}
