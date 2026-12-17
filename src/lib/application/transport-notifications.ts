import { createHash, randomUUID, timingSafeEqual } from "node:crypto";

import type { Prisma } from "@/generated/prisma/client";

export type TransportNotificationTx = Pick<
  Prisma.TransactionClient,
  "transportNotificationIntent" | "notification"
>;

export type TransportBookingPartiesTx = Pick<Prisma.TransactionClient, "transportBookingRecord">;

export type TransportNotificationAudience = "customer" | "provider" | "driver" | "complainant";

export type TransportNotificationTemplate = {
  key: string;
  audiences: TransportNotificationAudience[];
  href: string;
  titleEn: string;
  titleBn: string;
  messageEn: string;
  messageBn: string;
};

const template = (
  key: string,
  audiences: TransportNotificationAudience[],
  href: string,
  titleEn: string,
  titleBn: string,
  messageEn: string,
  messageBn: string,
): TransportNotificationTemplate => ({
  key,
  audiences,
  href,
  titleEn,
  titleBn,
  messageEn,
  messageBn,
});

export const transportNotificationTemplates = Object.freeze({
  "booking.submitted": template(
    "booking.submitted",
    ["provider"],
    "/dashboard/transport",
    "New transport booking",
    "নতুন পরিবহন বুকিং",
    "A transport booking has been submitted. Open the transport dashboard to review it.",
    "একটি পরিবহন বুকিং জমা হয়েছে। পর্যালোচনার জন্য পরিবহন ড্যাশবোর্ড খুলুন।",
  ),
  "quote.received": template(
    "quote.received",
    ["customer"],
    "/dashboard/transport",
    "Transport quote received",
    "পরিবহন দরপত্র পাওয়া গেছে",
    "A provider has responded to your transport quote request.",
    "একজন সরবরাহকারী আপনার পরিবহন দরপত্র অনুরোধের উত্তর দিয়েছেন।",
  ),
  "quote.accepted": template(
    "quote.accepted",
    ["customer", "provider"],
    "/dashboard/transport",
    "Transport quote accepted",
    "পরিবহন দরপত্র গৃহীত হয়েছে",
    "The transport quote has been accepted and recorded.",
    "পরিবহন দরপত্র গৃহীত হয়েছে এবং নথিভুক্ত করা হয়েছে।",
  ),
  "driver.assigned": template(
    "driver.assigned",
    ["customer", "driver"],
    "/dashboard/transport",
    "Driver assigned",
    "চালক নিয়োগ করা হয়েছে",
    "A driver has been assigned to your transport booking.",
    "আপনার পরিবহন বুকিংয়ের জন্য একজন চালক নিয়োগ করা হয়েছে।",
  ),
  "pickup.confirmed": template(
    "pickup.confirmed",
    ["customer"],
    "/dashboard/transport",
    "Pickup confirmed",
    "পিকআপ নিশ্চিত হয়েছে",
    "Pickup of your goods has been confirmed.",
    "আপনার পণ্যের পিকআপ নিশ্চিত হয়েছে।",
  ),
  "goods.in_transit": template(
    "goods.in_transit",
    ["customer"],
    "/dashboard/transport",
    "Goods in transit",
    "পণ্য পরিবহনে আছে",
    "Your goods are now in transit.",
    "আপনার পণ্য এখন পরিবহনে আছে।",
  ),
  "delivery.completed": template(
    "delivery.completed",
    ["customer"],
    "/dashboard/transport",
    "Delivery completed",
    "ডেলিভারি সম্পন্ন হয়েছে",
    "Your transport delivery has been completed and confirmed.",
    "আপনার পরিবহন ডেলিভারি সম্পন্ন ও নিশ্চিত হয়েছে।",
  ),
  "delivery.failed": template(
    "delivery.failed",
    ["customer", "provider"],
    "/dashboard/transport",
    "Delivery failed",
    "ডেলিভারি ব্যর্থ হয়েছে",
    "A transport delivery attempt did not complete. Open the dashboard for details.",
    "একটি পরিবহন ডেলিভারি প্রচেষ্টা সম্পন্ন হয়নি। বিস্তারিত জানতে ড্যাশবোর্ড খুলুন।",
  ),
  "complaint.submitted": template(
    "complaint.submitted",
    ["complainant"],
    "/dashboard/transport",
    "Complaint submitted",
    "অভিযোগ জমা হয়েছে",
    "Your transport complaint has been submitted and recorded.",
    "আপনার পরিবহন অভিযোগ জমা হয়েছে এবং নথিভুক্ত করা হয়েছে।",
  ),
  "complaint.resolved": template(
    "complaint.resolved",
    ["complainant"],
    "/dashboard/transport",
    "Complaint resolved",
    "অভিযোগের সিদ্ধান্ত হয়েছে",
    "A decision has been recorded for your transport complaint.",
    "আপনার পরিবহন অভিযোগের বিষয়ে সিদ্ধান্ত নথিভুক্ত হয়েছে।",
  ),
  "warehouse.receiving": template(
    "warehouse.receiving",
    ["customer", "provider"],
    "/dashboard/transport",
    "Warehouse receiving recorded",
    "গুদাম গ্রহণ নথিভুক্ত হয়েছে",
    "Warehouse receiving has been recorded for your transport booking.",
    "আপনার পরিবহন বুকিংয়ের জন্য গুদাম গ্রহণ নথিভুক্ত হয়েছে।",
  ),
  "payment.verified": template(
    "payment.verified",
    ["customer"],
    "/dashboard/transport/finance",
    "Payment verified",
    "পেমেন্ট যাচাই হয়েছে",
    "Your transport payment has been verified by the payment provider.",
    "আপনার পরিবহন পেমেন্ট পেমেন্ট সরবরাহকারী দ্বারা যাচাই হয়েছে।",
  ),
  "cod.collected": template(
    "cod.collected",
    ["customer", "provider"],
    "/dashboard/transport/finance",
    "Cash on delivery collected",
    "ক্যাশ অন ডেলিভারি সংগ্রহ হয়েছে",
    "Cash on delivery has been collected and recorded for this booking.",
    "এই বুকিংয়ের জন্য ক্যাশ অন ডেলিভারি সংগ্রহ ও নথিভুক্ত হয়েছে।",
  ),
  "settlement.completed": template(
    "settlement.completed",
    ["provider"],
    "/dashboard/transport/finance",
    "Settlement completed",
    "সেটেলমেন্ট সম্পন্ন হয়েছে",
    "A provider settlement has been verified and completed.",
    "একটি সরবরাহকারী সেটেলমেন্ট যাচাই ও সম্পন্ন হয়েছে।",
  ),
} as const);

export type TransportNotificationTemplateKey = keyof typeof transportNotificationTemplates;

const genericTemplate = (key: string): TransportNotificationTemplate => ({
  // Unknown policy templates notify only the booking customer (minimal
  // disclosure); never broadcast to unauthorized or unrelated recipients.
  key,
  audiences: ["customer"],
  href: "/dashboard/transport",
  titleEn: "Transport update",
  titleBn: "পরিবহন আপডেট",
  messageEn: "There is an update on your transport booking. Open the dashboard for details.",
  messageBn: "আপনার পরিবহন বুকিংয়ে একটি আপডেট আছে। বিস্তারিত জানতে ড্যাশবোর্ড খুলুন।",
});

export function transportNotificationTemplateFor(key: string): TransportNotificationTemplate {
  return (
    transportNotificationTemplates[key as TransportNotificationTemplateKey] ?? genericTemplate(key)
  );
}

export type TransportNotificationIntentInput = {
  resourceKind: string;
  resourceId: string;
  bookingId?: string | null;
  recipientUserId: string;
  template: string;
  sequence: number;
  policyVersion: string;
};

export async function bookingNotificationParties(tx: TransportBookingPartiesTx, bookingId: string) {
  const booking = await tx.transportBookingRecord.findUnique({
    where: { id: bookingId },
    select: {
      customerId: true,
      provider: { select: { userId: true } },
      trips: { select: { driverId: true } },
    },
  });
  if (!booking) return null;
  return {
    customerId: booking.customerId,
    providerUserId: booking.provider.userId,
    driverRecordId: booking.trips[0]?.driverId ?? null,
  };
}

export async function enqueueTransportNotificationIntents(
  tx: TransportNotificationTx,
  intents: TransportNotificationIntentInput[],
) {
  const created: string[] = [];
  for (const intent of intents) {
    const existing = await tx.transportNotificationIntent.findFirst({
      where: {
        recipientUserId: intent.recipientUserId,
        resourceKind: intent.resourceKind,
        resourceId: intent.resourceId,
        template: intent.template,
        sequence: intent.sequence,
      },
      select: { id: true },
    });
    if (existing) continue;
    const row = await tx.transportNotificationIntent.create({
      data: {
        id: randomUUID(),
        resourceKind: intent.resourceKind,
        resourceId: intent.resourceId,
        bookingId: intent.bookingId ?? null,
        recipientUserId: intent.recipientUserId,
        template: intent.template,
        sequence: intent.sequence,
        policyVersion: intent.policyVersion,
        status: "PENDING",
        attempts: 0,
      },
      select: { id: true },
    });
    created.push(row.id);
  }
  return created;
}

export async function dispatchTransportNotificationIntents(
  tx: TransportNotificationTx,
  intentIds: string[],
  maxAttempts = 3,
) {
  let sent = 0;
  let failed = 0;
  for (const id of intentIds) {
    const intent = await tx.transportNotificationIntent.findUnique({ where: { id } });
    if (!intent || (intent.status !== "PENDING" && intent.status !== "PROCESSING")) continue;
    const copy = transportNotificationTemplateFor(intent.template);
    try {
      const notification = await tx.notification.create({
        data: {
          userId: intent.recipientUserId,
          title: copy.titleEn,
          message: copy.messageEn,
          href: copy.href,
          translations: {
            create: [
              { locale: "en", title: copy.titleEn, message: copy.messageEn },
              { locale: "bn", title: copy.titleBn, message: copy.messageBn },
            ],
          },
        },
        select: { id: true },
      });
      await tx.transportNotificationIntent.update({
        where: { id },
        data: {
          status: "SENT",
          attempts: intent.attempts + 1,
          notificationId: notification.id,
          lastErrorCode: null,
        },
      });
      sent++;
    } catch {
      const attempts = intent.attempts + 1;
      const terminal = attempts >= maxAttempts;
      await tx.transportNotificationIntent.update({
        where: { id },
        data: {
          status: terminal ? "FAILED" : "PENDING",
          attempts,
          lastErrorCode: "DISPATCH_FAILED",
        },
      });
      if (terminal) failed++;
    }
  }
  return { sent, failed };
}

export async function enqueueAndDispatchTransportNotifications(
  tx: TransportNotificationTx,
  intents: TransportNotificationIntentInput[],
) {
  const ids = await enqueueTransportNotificationIntents(tx, intents);
  if (ids.length) await dispatchTransportNotificationIntents(tx, ids);
  return ids;
}

export async function dispatchPendingTransportNotifications(
  tx: TransportNotificationTx,
  limit = 100,
) {
  const staleBefore = new Date(Date.now() - 5 * 60 * 1000);
  const pending = await tx.transportNotificationIntent.findMany({
    where: {
      OR: [{ status: "PENDING" }, { status: "PROCESSING", updatedAt: { lt: staleBefore } }],
    },
    orderBy: { createdAt: "asc" },
    take: Math.min(Math.max(limit, 1), 500),
    select: { id: true, status: true },
  });
  // Claim rows atomically so concurrent workers cannot dispatch twice.
  const claimed: string[] = [];
  for (const row of pending) {
    const result = await tx.transportNotificationIntent.updateMany({
      where: { id: row.id, status: row.status },
      data: { status: "PROCESSING" },
    });
    if (result.count === 1) claimed.push(row.id);
  }
  return dispatchTransportNotificationIntents(tx, claimed);
}

/**
 * Retry-worker entry point. Invoke from cron/queue infrastructure through the
 * authenticated scheduler endpoint (POST /api/transport/notifications/dispatch);
 * no in-process scheduler runtime is bundled. Safe to run concurrently:
 * rows are claimed before dispatch.
 */
export async function processPendingTransportNotifications(
  db: TransportNotificationTx,
  limit = 100,
) {
  return dispatchPendingTransportNotifications(db, limit);
}

export const TRANSPORT_NOTIFICATION_WORKER_SECRET_ENV = "TRANSPORT_NOTIFICATION_WORKER_SECRET";

const MAX_NOTIFICATION_WORKER_BATCH = 500;
const DEFAULT_NOTIFICATION_WORKER_BATCH = 100;

function tokenDigest(value: string): Buffer {
  return createHash("sha256").update(value).digest();
}

/**
 * Constant-time bearer-token check for the scheduler endpoint. Returns false
 * when the configured secret is unset, so dispatch fails closed instead of
 * running unauthenticated. Digests keep timingSafeEqual length-safe.
 */
export function isAuthorizedNotificationWorkerRequest(
  authorizationHeader: string | null,
  expectedSecret: string | undefined,
): boolean {
  if (!expectedSecret || !authorizationHeader) return false;
  const schemeEnd = authorizationHeader.indexOf(" ");
  if (schemeEnd <= 0) return false;
  if (authorizationHeader.slice(0, schemeEnd).toLowerCase() !== "bearer") return false;
  const presented = authorizationHeader.slice(schemeEnd + 1).trim();
  if (!presented) return false;
  return timingSafeEqual(tokenDigest(presented), tokenDigest(expectedSecret));
}

/**
 * Parses the bounded batch size for one worker invocation. Returns null for
 * non-numeric input so the endpoint can reject it instead of guessing.
 */
export function parseNotificationWorkerLimit(raw: string | null): number | null {
  if (raw === null || raw.trim() === "") return DEFAULT_NOTIFICATION_WORKER_BATCH;
  const value = Number(raw);
  if (!Number.isInteger(value)) return null;
  return Math.min(Math.max(value, 1), MAX_NOTIFICATION_WORKER_BATCH);
}

export function audiencesForTemplate(key: string): TransportNotificationAudience[] {
  return transportNotificationTemplateFor(key).audiences;
}

export function recipientsForAudiences(
  parties: {
    customerId: string;
    providerUserId: string;
    driverUserId?: string | null;
    complainantId?: string;
  },
  audiences: TransportNotificationAudience[],
): string[] {
  const recipients = new Set<string>();
  for (const audience of audiences) {
    if (audience === "customer") recipients.add(parties.customerId);
    if (audience === "provider") recipients.add(parties.providerUserId);
    if (audience === "driver" && parties.driverUserId) recipients.add(parties.driverUserId);
    if (audience === "complainant" && parties.complainantId) recipients.add(parties.complainantId);
  }
  return [...recipients];
}
