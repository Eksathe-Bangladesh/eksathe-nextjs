import { financeResponse } from "@/lib/application/transport-finance-http";
import { getTransportBookingFinance } from "@/lib/application/transport-finance-server";

export async function GET(_request: Request, context: { params: Promise<{ bookingId: string }> }) {
  return financeResponse(await getTransportBookingFinance((await context.params).bookingId));
}
