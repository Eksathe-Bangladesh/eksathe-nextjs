import { describe, expect, it } from "bun:test";

import {
  audiencesForTemplate,
  dispatchPendingTransportNotifications,
  dispatchTransportNotificationIntents,
  enqueueAndDispatchTransportNotifications,
  enqueueTransportNotificationIntents,
  isAuthorizedNotificationWorkerRequest,
  parseNotificationWorkerLimit,
  recipientsForAudiences,
  transportNotificationTemplateFor,
  transportNotificationTemplates,
} from "./transport-notifications";

type Row = Record<string, unknown>;

function fakeDb() {
  const intents: Row[] = [];
  const notifications: Row[] = [];
  let seq = 0;
  const matches = (row: Row, where: Row): boolean =>
    Object.entries(where).every(([k, v]) => {
      if (k === "OR") return (v as Row[]).some((clause) => matches(row, clause));
      if (v && typeof v === "object" && "lt" in (v as Row))
        return (row[k] as Date) < ((v as { lt: Date }).lt as Date);
      return row[k] === v;
    });
  const tx = {
    transportNotificationIntent: {
      findFirst: async ({ where }: { where: Row }) =>
        structuredClone(intents.find((r) => matches(r, where)) ?? null),
      findUnique: async ({ where }: { where: Row }) =>
        structuredClone(intents.find((r) => matches(r, where)) ?? null),
      findMany: async ({ where }: { where: Row }) =>
        structuredClone(intents.filter((r) => matches(r, where))),
      create: async ({ data }: { data: Row }) => {
        const row = {
          id: `intent_${++seq}`,
          createdAt: new Date(),
          updatedAt: new Date(),
          ...structuredClone(data),
        };
        intents.push(row);
        return structuredClone(row);
      },
      updateMany: async ({ where, data }: { where: Row; data: Row }) => {
        const rows = intents.filter((r) => matches(r, where));
        for (const row of rows) Object.assign(row, structuredClone(data));
        return { count: rows.length };
      },
      update: async ({ where, data }: { where: Row; data: Row }) => {
        const row = intents.find((r) => matches(r, where));
        if (!row) throw new Error("missing");
        Object.assign(row, structuredClone(data));
        return structuredClone(row);
      },
    },
    notification: {
      create: async ({ data }: { data: Row }) => {
        const row = { id: `notification_${++seq}`, ...structuredClone(data) };
        notifications.push(row);
        return { id: row.id };
      },
    },
  };
  return { tx: tx as never, intents, notifications };
}

const intent = (overrides: Row = {}) => ({
  resourceKind: "booking",
  resourceId: "booking_1",
  bookingId: "booking_1",
  recipientUserId: "customer_1",
  template: "quote.accepted",
  sequence: 1,
  policyVersion: "policy_1",
  ...overrides,
});

describe("transport notification templates", () => {
  it("provides localized copy for every prompt event without amounts, OTPs or secrets", () => {
    const keys = [
      "booking.submitted",
      "quote.received",
      "quote.accepted",
      "driver.assigned",
      "pickup.confirmed",
      "goods.in_transit",
      "delivery.completed",
      "delivery.failed",
      "complaint.submitted",
      "complaint.resolved",
      "warehouse.receiving",
      "payment.verified",
      "cod.collected",
      "settlement.completed",
    ] as const;
    for (const key of keys) {
      const copy = transportNotificationTemplates[key];
      expect(copy).toBeDefined();
      for (const text of [copy.titleEn, copy.titleBn, copy.messageEn, copy.messageBn]) {
        expect(text.length).toBeGreaterThan(0);
        expect(text).not.toContain("BDT");
        expect(text).not.toMatch(/\d/);
        expect(text.toLowerCase()).not.toContain("otp");
      }
    }
  });

  it("resolves audiences and isolates recipients", () => {
    expect(audiencesForTemplate("payment.verified")).toEqual(["customer"]);
    expect(audiencesForTemplate("settlement.completed")).toEqual(["provider"]);
    expect(audiencesForTemplate("cod.collected")).toEqual(["customer", "provider"]);
    const parties = {
      customerId: "customer_1",
      providerUserId: "provider_user",
      driverUserId: "driver_user",
      complainantId: "customer_1",
    };
    expect(recipientsForAudiences(parties, ["customer"])).toEqual(["customer_1"]);
    expect(recipientsForAudiences(parties, ["provider"])).toEqual(["provider_user"]);
    expect(
      recipientsForAudiences(
        parties,
        transportNotificationTemplateFor("unknown.template").audiences,
      ),
    ).toEqual(["customer_1"]);
  });
});

describe("transport notification intents", () => {
  it("enqueues idempotently and dispatches localized notifications", async () => {
    const { tx, intents, notifications } = fakeDb();
    const created = await enqueueAndDispatchTransportNotifications(tx, [intent(), intent()]);
    expect(created).toHaveLength(1);
    expect(intents).toHaveLength(1);
    expect(intents[0].status).toBe("SENT");
    expect(notifications).toHaveLength(1);
    const createdRow = notifications[0] as Row;
    expect(createdRow.userId).toBe("customer_1");
    const translations = createdRow.translations as { create: Row[] };
    expect(translations.create.map((t) => t.locale)).toEqual(["en", "bn"]);
  });

  it("keeps pending intents retryable after dispatch failure and fails terminally at max attempts", async () => {
    const { tx, intents } = fakeDb();
    const [id] = await enqueueTransportNotificationIntents(tx, [intent()]);
    (tx as never as { notification: { create: unknown } }).notification.create = async () => {
      throw new Error("provider down");
    };
    expect(await dispatchTransportNotificationIntents(tx, [id], 3)).toEqual({ sent: 0, failed: 0 });
    expect(intents[0].status).toBe("PENDING");
    expect(intents[0].attempts).toBe(1);
    await dispatchTransportNotificationIntents(tx, [id], 3);
    expect(await dispatchTransportNotificationIntents(tx, [id], 3)).toEqual({ sent: 0, failed: 1 });
    expect(intents[0].status).toBe("FAILED");
    expect(intents[0].lastErrorCode).toBe("DISPATCH_FAILED");
    expect(await dispatchPendingTransportNotifications(tx)).toEqual({ sent: 0, failed: 0 });
  });

  it("replays dispatch without creating duplicate notifications", async () => {
    const { tx, notifications } = fakeDb();
    const [id] = await enqueueTransportNotificationIntents(tx, [intent()]);
    await dispatchTransportNotificationIntents(tx, [id]);
    await dispatchTransportNotificationIntents(tx, [id]);
    await dispatchPendingTransportNotifications(tx);
    expect(notifications).toHaveLength(1);
  });

  it("does not dispatch a freshly claimed intent owned by another worker", async () => {
    const { tx, intents, notifications } = fakeDb();
    await enqueueTransportNotificationIntents(tx, [intent()]);
    intents[0].status = "PROCESSING";
    intents[0].updatedAt = new Date();
    expect(await dispatchPendingTransportNotifications(tx)).toEqual({ sent: 0, failed: 0 });
    expect(notifications).toHaveLength(0);
    expect(intents[0].status).toBe("PROCESSING");
  });

  it("reclaims stale PROCESSING intents after the claim window", async () => {
    const { tx, intents, notifications } = fakeDb();
    await enqueueTransportNotificationIntents(tx, [intent()]);
    intents[0].status = "PROCESSING";
    intents[0].updatedAt = new Date(Date.now() - 6 * 60 * 1000);
    expect(await dispatchPendingTransportNotifications(tx)).toEqual({ sent: 1, failed: 0 });
    expect(intents[0].status).toBe("SENT");
    expect(notifications).toHaveLength(1);
  });
});

describe("transport notification worker endpoint guards", () => {
  const secret = "worker-secret-for-tests";

  it("accepts only the configured bearer token", () => {
    expect(isAuthorizedNotificationWorkerRequest(`Bearer ${secret}`, secret)).toBe(true);
    expect(isAuthorizedNotificationWorkerRequest(`bearer ${secret}`, secret)).toBe(true);
    expect(isAuthorizedNotificationWorkerRequest("Bearer wrong", secret)).toBe(false);
    expect(isAuthorizedNotificationWorkerRequest(`Bearer ${secret}x`, secret)).toBe(false);
    expect(isAuthorizedNotificationWorkerRequest("Bearer short", secret)).toBe(false);
    expect(isAuthorizedNotificationWorkerRequest(secret, secret)).toBe(false);
    expect(isAuthorizedNotificationWorkerRequest(null, secret)).toBe(false);
    expect(isAuthorizedNotificationWorkerRequest("", secret)).toBe(false);
  });

  it("fails closed when the worker secret is not configured", () => {
    expect(isAuthorizedNotificationWorkerRequest(`Bearer ${secret}`, undefined)).toBe(false);
    expect(isAuthorizedNotificationWorkerRequest(`Bearer ${secret}`, "")).toBe(false);
    expect(isAuthorizedNotificationWorkerRequest("Bearer ", secret)).toBe(false);
  });

  it("bounds the worker batch size", () => {
    expect(parseNotificationWorkerLimit(null)).toBe(100);
    expect(parseNotificationWorkerLimit("")).toBe(100);
    expect(parseNotificationWorkerLimit("5")).toBe(5);
    expect(parseNotificationWorkerLimit("0")).toBe(1);
    expect(parseNotificationWorkerLimit("-3")).toBe(1);
    expect(parseNotificationWorkerLimit("9999")).toBe(500);
    expect(parseNotificationWorkerLimit("abc")).toBeNull();
    expect(parseNotificationWorkerLimit("2.5")).toBeNull();
  });
});
