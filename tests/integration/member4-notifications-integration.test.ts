import { afterAll, describe, expect, it, mock } from "bun:test";

const testDatabaseUrl = process.env.TEST_DATABASE_URL;
if (!testDatabaseUrl)
  throw new Error(
    "Set TEST_DATABASE_URL to a dedicated, migrated PostgreSQL test database before running integration tests.",
  );
if (!/(^|_)test($|_)/i.test(new URL(testDatabaseUrl).pathname.slice(1)))
  throw new Error("TEST_DATABASE_URL must target a database with 'test' in its name.");
process.env.DATABASE_URL = testDatabaseUrl;
void mock.module("server-only", () => ({}));
void mock.module("next/cache", () => ({ cacheLife: () => {}, cacheTag: () => {} }));
void mock.module("next-intl/server", () => ({ getLocale: async () => "en" }));

const [{ prisma }, notifications, integration] = await Promise.all([
  import("@/lib/prisma"),
  import("@/lib/application/transport-notifications"),
  import("@/lib/application/transport-integration"),
]);

const suffix = crypto.randomUUID().slice(0, 8);
const customerId = `m63${suffix}_customer`;
const otherId = `m63${suffix}_other`;

async function cleanup() {
  await prisma.transportNotificationIntent.deleteMany({
    where: { recipientUserId: { in: [customerId, otherId] } },
  });
  await prisma.notification.deleteMany({ where: { userId: { in: [customerId, otherId] } } });
  await prisma.user.deleteMany({ where: { id: { in: [customerId, otherId] } } });
}

describe("member4 notification + cross-panel PostgreSQL integration", () => {
  it("enqueues, deduplicates and dispatches a localized notification exactly once", async () => {
    await prisma.user.createMany({
      data: [
        {
          id: customerId,
          name: customerId,
          email: `${customerId}@integration.example`,
          emailVerified: true,
          phone: "+8801700000000",
          role: "customer",
          status: "active",
        },
        {
          id: otherId,
          name: otherId,
          email: `${otherId}@integration.example`,
          emailVerified: true,
          phone: "+8801700000000",
          role: "customer",
          status: "active",
        },
      ],
    });
    const input = {
      resourceKind: "booking",
      resourceId: `booking-${suffix}`,
      bookingId: `booking-${suffix}`,
      recipientUserId: customerId,
      template: "payment.verified",
      sequence: 1,
      policyVersion: "finance_r1",
    };
    const created = await prisma.$transaction((tx) =>
      notifications.enqueueAndDispatchTransportNotifications(tx, [input, input]),
    );
    expect(created).toHaveLength(1);
    const rows = await prisma.notification.findMany({
      where: { userId: customerId },
      include: { translations: true },
    });
    expect(rows).toHaveLength(1);
    expect(rows[0].translations.map((t) => t.locale).sort()).toEqual(["bn", "en"]);
    const intents = await prisma.transportNotificationIntent.findMany({
      where: { recipientUserId: customerId },
    });
    expect(intents).toHaveLength(1);
    expect(intents[0].status).toBe("SENT");
    expect(intents[0].notificationId).toBe(rows[0].id);
    // Recipient isolation: the other user has no notification or intent.
    expect(await prisma.notification.count({ where: { userId: otherId } })).toBe(0);
    // Replay dispatch does not duplicate.
    await prisma.$transaction((tx) => notifications.dispatchPendingTransportNotifications(tx));
    expect(await prisma.notification.count({ where: { userId: customerId } })).toBe(1);
  });

  it("rolls back intent and notification when the transaction fails", async () => {
    const failure = await (async () => {
      try {
        await prisma.$transaction(async (tx) => {
          await notifications.enqueueAndDispatchTransportNotifications(tx, [
            {
              resourceKind: "booking",
              resourceId: `booking-rollback-${suffix}`,
              bookingId: null,
              recipientUserId: customerId,
              template: "cod.collected",
              sequence: 1,
              policyVersion: "finance_r1",
            },
          ]);
          throw new Error("forced rollback");
        });
        return null;
      } catch (error) {
        return error;
      }
    })();
    expect(failure).toBeInstanceOf(Error);
    expect(
      await prisma.transportNotificationIntent.count({
        where: { recipientUserId: customerId, template: "cod.collected" },
      }),
    ).toBe(0);
    expect(await prisma.notification.count({ where: { userId: customerId } })).toBe(1);
  });

  it("resolves a seeded marketplace request for its buyer only and fails closed otherwise", async () => {
    const request = await prisma.marketplaceRequest.findFirst({
      select: { id: true, buyerId: true },
    });
    expect(request).not.toBeNull();
    if (!request) return;
    await prisma.$transaction(async (tx) => {
      expect(
        await integration.resolveCrossPanelReference(
          tx,
          request.buyerId,
          "marketplace_request",
          request.id,
        ),
      ).toMatchObject({ ok: true, ownerUserId: request.buyerId });
      expect(
        await integration.resolveCrossPanelReference(
          tx,
          otherId,
          "marketplace_request",
          request.id,
        ),
      ).toEqual({ ok: false, code: "NOT_ALLOWED" });
      expect(
        await integration.resolveCrossPanelReference(
          tx,
          request.buyerId,
          "marketplace_request",
          "missing-ref",
        ),
      ).toEqual({ ok: false, code: "NOT_FOUND" });
      expect(
        await integration.validateBookingCrossPanelRequest(tx, request.buyerId, "missing-ref"),
      ).toBe(false);
    });
  });

  afterAll(async () => {
    await cleanup();
    await prisma.$disconnect();
  });
});
