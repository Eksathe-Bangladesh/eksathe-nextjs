import { handleTransportMutation } from "@/lib/application/transport-http";
import { calculateBookingEstimate } from "@/lib/application/transport-pricing-server";

export async function POST(request: Request) {
  return handleTransportMutation(request, calculateBookingEstimate);
}
