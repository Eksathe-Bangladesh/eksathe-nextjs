"use server";

import { revalidateLocalizedPath } from "@/i18n/revalidate";
import { requireUser } from "@/lib/dal";
import { logError } from "@/lib/logging";
import { prisma } from "@/lib/prisma";

function value(formData: FormData, key: string) {
  const entry = formData.get(key);
  return typeof entry === "string" ? entry.trim() : "";
}

/**
 * Marks one of the signed-in user's notifications as read. Scoped by
 * userId in the update itself, so another user's notification id can never
 * be marked read through this action (recipient isolation).
 */
export async function markTransportNotificationReadAction(formData: FormData): Promise<void> {
  const user = await requireUser("/dashboard/transport");
  const id = value(formData, "notificationId");
  if (!id || id.length > 64) return;
  try {
    const result = await prisma.notification.updateMany({
      where: { id, userId: user.id, readAt: null },
      data: { readAt: new Date() },
    });
    if (result.count === 1) {
      revalidateLocalizedPath("/dashboard/transport");
    }
  } catch (error) {
    logError("transport.notification_mark_read_failed", error);
  }
}
