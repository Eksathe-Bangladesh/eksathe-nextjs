import { executeTripCommand } from "@/lib/application/transport-booking-server";
import { handleTransportMutation } from "@/lib/application/transport-http";

export async function POST(request: Request, context: { params: Promise<{ bookingId: string }> }) {
  const { bookingId } = await context.params;
  return handleTransportMutation(request, (input) => executeTripCommand(bookingId, input));
}
