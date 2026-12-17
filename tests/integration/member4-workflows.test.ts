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

const [{ prisma }, notifications] = await Promise.all([
  import("@/lib/prisma"),
  import("@/lib/application/transport-notifications"),
]);

const suffix = crypto.randomUUID().slice(0, 8);
const customerId = `m65${suffix}_customer`;

async function cleanup() {
  await prisma.transportNotificationIntent.deleteMany({
    where: { recipientUserId: customerId },
  });
  await prisma.notification.deleteMany({ where: { userId: customerId } });
  await prisma.user.deleteMany({ where: { id: customerId } });
}

function intentInput(sequence: number, template = "payment.verified") {
  return {
    resourceKind: "booking",
    resourceId: `booking-${suffix}-${sequence}`,
    bookingId: `booking-${suffix}-${sequence}`,
    recipientUserId: customerId,
    template,
    sequence,
    policyVersion: "finance_r1",
  };
}

describe("member4 notification worker PostgreSQL integration", () => {
  it("creates the recipient user fixture", async () => {
    await prisma.user.create({
      data: {
        id: customerId,
        name: customerId,
        email: `${customerId}@integration.example`,
        emailVerified: true,
        phone: "+8801700000000",
        role: "customer",
        status: "active",
      },
    });
    expect(await prisma.user.count({ where: { id: customerId } })).toBe(1);
  });

  it("dispatches each intent exactly once under concurrent workers", async () => {
    const inputs = [1, 2, 3, 4, 5].map((sequence) => intentInput(sequence));
    await prisma.$transaction((tx) =>
      notifications.enqueueTransportNotificationIntents(tx, inputs),
    );
    expect(
      await prisma.transportNotificationIntent.count({
        where: { recipientUserId: customerId, status: "PENDING" },
      }),
    ).toBe(5);

    await Promise.all([
      notifications.processPendingTransportNotifications(prisma, 10),
      notifications.processPendingTransportNotifications(prisma, 10),
      notifications.processPendingTransportNotifications(prisma, 10),
    ]);

    const sent = await prisma.transportNotificationIntent.findMany({
      where: { recipientUserId: customerId },
    });
    expect(sent).toHaveLength(5);
    expect(sent.every((row) => row.status === "SENT")).toBe(true);
    expect(sent.every((row) => row.attempts === 1)).toBe(true);
    expect(await prisma.notification.count({ where: { userId: customerId } })).toBe(5);
  });

  it("reclaims stale PROCESSING claims but leaves fresh claims untouched", async () => {
    await prisma.$transaction((tx) =>
      notifications.enqueueTransportNotificationIntents(tx, [
        intentInput(101, "cod.collected"),
        intentInput(102, "cod.collected"),
      ]),
    );
    const rows = await prisma.transportNotificationIntent.findMany({
      where: { recipientUserId: customerId, sequence: { in: [101, 102] } },
      orderBy: { sequence: "asc" },
    });
    expect(rows).toHaveLength(2);
    const [stale, fresh] = rows;
    // Prisma writes naive UTC timestamps; NOW() AT TIME ZONE 'UTC' matches.
    await prisma.$executeRaw`UPDATE "transport_notification_intents" SET "status" = 'PROCESSING', "updated_at" = NOW() AT TIME ZONE 'UTC' - INTERVAL '6 minutes' WHERE "id" = ${stale.id}`;
    await prisma.$executeRaw`UPDATE "transport_notification_intents" SET "status" = 'PROCESSING', "updated_at" = NOW() AT TIME ZONE 'UTC' WHERE "id" = ${fresh.id}`;

    await notifications.processPendingTransportNotifications(prisma, 10);

    const after = await prisma.transportNotificationIntent.findMany({
      where: { id: { in: [stale.id, fresh.id] } },
    });
    const staleAfter = after.find((row) => row.id === stale.id);
    const freshAfter = after.find((row) => row.id === fresh.id);
    expect(staleAfter?.status).toBe("SENT");
    expect(freshAfter?.status).toBe("PROCESSING");
    expect(
      await prisma.notification.count({
        where: { userId: customerId, title: "Cash on delivery collected" },
      }),
    ).toBe(1);
  });

  it("honors the bounded batch limit", async () => {
    await prisma.$transaction((tx) =>
      notifications.enqueueTransportNotificationIntents(tx, [
        intentInput(201, "settlement.completed"),
        intentInput(202, "settlement.completed"),
        intentInput(203, "settlement.completed"),
      ]),
    );
    const result = await notifications.processPendingTransportNotifications(prisma, 2);
    expect(result.sent).toBe(2);
    expect(
      await prisma.transportNotificationIntent.count({
        where: {
          recipientUserId: customerId,
          sequence: { in: [201, 202, 203] },
          status: "PENDING",
        },
      }),
    ).toBe(1);
    await notifications.processPendingTransportNotifications(prisma, 10);
    expect(
      await prisma.transportNotificationIntent.count({
        where: { recipientUserId: customerId, sequence: { in: [201, 202, 203] }, status: "SENT" },
      }),
    ).toBe(3);
  });

  afterAll(async () => {
    await cleanup();
    await prisma.$disconnect();
  });
});
