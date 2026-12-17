import {
  TRANSPORT_NOTIFICATION_WORKER_SECRET_ENV,
  isAuthorizedNotificationWorkerRequest,
  parseNotificationWorkerLimit,
  processPendingTransportNotifications,
} from "@/lib/application/transport-notifications";
import { prisma } from "@/lib/prisma";

const jsonHeaders = { "Cache-Control": "private, no-store" } as const;

/**
 * Scheduler-ready worker invocation contract:
 *   POST /api/transport/notifications/dispatch?limit=<1..500>
 *   Authorization: Bearer <TRANSPORT_NOTIFICATION_WORKER_SECRET>
 *
 * Fails closed (503) when the worker secret is not configured and rejects
 * unauthenticated calls (401). There is no in-repo scheduler runtime; an
 * external cron/queue (for example the platform scheduler) must call this
 * endpoint on a schedule. Responses never include recipient data.
 */
export async function POST(request: Request) {
  const expectedSecret = process.env[TRANSPORT_NOTIFICATION_WORKER_SECRET_ENV];
  if (!expectedSecret) {
    return Response.json(
      { ok: false, code: "CONFIGURATION_UNAVAILABLE" },
      { status: 503, headers: jsonHeaders },
    );
  }
  if (
    !isAuthorizedNotificationWorkerRequest(request.headers.get("authorization"), expectedSecret)
  ) {
    return Response.json(
      { ok: false, code: "UNAUTHORIZED" },
      { status: 401, headers: jsonHeaders },
    );
  }
  const limit = parseNotificationWorkerLimit(new URL(request.url).searchParams.get("limit"));
  if (limit === null) {
    return Response.json(
      { ok: false, code: "INVALID_LIMIT" },
      { status: 400, headers: jsonHeaders },
    );
  }
  const result = await processPendingTransportNotifications(prisma, limit);
  return Response.json({ ok: true, ...result }, { status: 200, headers: jsonHeaders });
}
