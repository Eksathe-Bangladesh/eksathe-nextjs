import { financeMutation, financeResponse } from "@/lib/application/transport-finance-http";
import { getTransportBookingFinance } from "@/lib/application/transport-finance-server";

export async function POST(request: Request, context: { params: Promise<{ bookingId: string }> }) {
  return financeMutation(request, "COLLECT_COD", await context.params);
}

export async function GET(_request: Request, context: { params: Promise<{ bookingId: string }> }) {
  const result = await getTransportBookingFinance((await context.params).bookingId);
  return financeResponse(result.ok ? { ok: true, cod: result.cod } : result);
}
