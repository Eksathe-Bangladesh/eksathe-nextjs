import { auth } from "@/lib/auth";

type MutationResult = { ok: boolean; code?: string; replayed?: boolean };

/**
 * Maps sanitized transport/quote error codes to HTTP statuses.
 * `QUOTE_UNAVAILABLE` deliberately maps to 404 so callers cannot distinguish a
 * missing record from an ownership/authorization failure. Unknown codes fail
 * closed to 503 without exposing internal detail.
 */
export function transportErrorStatus(code: string | undefined): number {
  switch (code) {
    case "INVALID_INPUT":
      return 400;
    case "UNAUTHENTICATED":
      return 401;
    case "NOT_ALLOWED":
      return 403;
    case "NOT_FOUND":
      return 404;
    case "NOT_ELIGIBLE":
    case "DEADLINE_EXPIRED":
    case "EVIDENCE_INVALID":
    case "OTP_INVALID":
    case "OTP_EXPIRED":
    case "OTP_RETRY_LIMIT":
      return 422;
    case "DUPLICATE":
      return 409;
    case "QUOTE_UNAVAILABLE":
      return 404;
    case "CONFLICT":
    case "IDEMPOTENCY_CONFLICT":
      return 409;
    default:
      return 503;
  }
}

export async function handleTransportMutation(
  request: Request,
  mutate: (input: unknown) => Promise<MutationResult>,
) {
  const respond = (value: unknown, status: number) =>
    Response.json(value, { status, headers: { "Cache-Control": "private, no-store" } });
  try {
    if (request.headers.get("origin") !== new URL(request.url).origin)
      return respond({ ok: false, code: "NOT_ALLOWED" }, 403);
    const session = await auth.api.getSession({ headers: request.headers });
    if (!session?.user?.id) return respond({ ok: false, code: "UNAUTHENTICATED" }, 401);
    if (
      request.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/json"
    )
      return respond({ ok: false, code: "INVALID_INPUT" }, 415);
    let input: unknown;
    try {
      input = await request.json();
    } catch {
      return respond({ ok: false, code: "INVALID_INPUT" }, 400);
    }
    const result = await mutate(input);
    const status = result.ok ? 200 : transportErrorStatus(result.code);
    return respond(result, status);
  } catch {
    return respond({ ok: false, code: "TRANSPORT_UNAVAILABLE" }, 503);
  }
}
