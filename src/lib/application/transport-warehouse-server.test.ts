import { beforeEach, describe, expect, it, mock } from "bun:test";

import type { HandoverState } from "./logistics-handover";

void mock.module("server-only", () => ({}));
const getSession = mock(
  async () => ({ user: { id: "staff_1" } }) as { user: { id: string } } | null,
);
type Row = Record<string, unknown>;
type Query = { where?: Row; data?: Row };
let tables: Record<string, Row[]>;
let policy: Row,
  configuration: Row,
  active: boolean,
  authorized: boolean,
  driverActive: boolean,
  proof: boolean;
let fault: string | null;
let queue = Promise.resolve();
function match(row: Row, where: Row): boolean {
  return Object.entries(where).every(([key, value]) => {
    if (key.includes("_") && value && typeof value === "object" && !(key in row))
      return match(row, value as Row);
    if (value && typeof value === "object") {
      const op = value as Row;
      if ("in" in op) return (op.in as unknown[]).includes(row[key]);
      if ("lte" in op) return Number(row[key]) <= Number(op.lte);
    }
    return row[key] === value;
  });
}
function model(name: string) {
  return {
    findUnique: mock(async ({ where = {} }: Query) =>
      structuredClone(tables[name].find((row) => match(row, where)) ?? null),
    ),
    findMany: mock(async ({ where = {} }: Query) =>
      structuredClone(tables[name].filter((row) => match(row, where))),
    ),
    create: mock(async ({ data = {} }: Query) => {
      if (fault === name) throw new Error("Injected write failure");
      if (name === "handovers" && tables[name].some((row) => row.tripId === data.tripId))
        throw new Error("Duplicate trip");
      if (
        name === "receivings" &&
        tables[name].some((row) => row.inspectionId === data.inspectionId)
      )
        throw new Error("Duplicate inspection");
      tables[name].push(structuredClone(data));
      return data;
    }),
    updateMany: mock(async ({ where = {}, data = {} }: Query) => {
      const row = tables[name].find((row) => match(row, where));
      if (!row || fault === "cas") return { count: 0 };
      Object.assign(row, structuredClone(data));
      return { count: 1 };
    }),
    findFirst: mock(async ({ where = {} }: Query) =>
      structuredClone(tables[name].find((row) => match(row, where)) ?? null),
    ),
    update: mock(async ({ where = {}, data = {} }: Query) => {
      const row = tables[name].find((row) => match(row, where));
      if (!row) throw new Error("Missing row");
      Object.assign(row, structuredClone(data));
      return structuredClone(row);
    }),
  };
}
const db = {
  platformSetting: {
    findUnique: mock(async ({ where }: { where: { key: string } }) => ({
      value: where.key.endsWith(".policy") ? policy : configuration,
    })),
  },
  user: {
    findUnique: mock(async () => ({ status: active ? "active" : "disabled", role: "user" })),
  },
  staffGrant: { findFirst: mock(async () => (authorized ? { id: "grant_1" } : null)) },
  transportBookingRecord: {
    findUnique: mock(async ({ where }: { where: { id: string } }) =>
      where.id !== "booking_1"
        ? null
        : {
            id: "booking_1",
            customerId: "customer_1",
            providerId: "provider_1",
            provider: { status: "APPROVED", user: { status: "active" } },
            trips: [
              {
                id: "trip_1",
                version: 2,
                status: "pickup-completed",
                driverId: "driver_1",
                vehicleId: "vehicle_1",
                reservationId: "reservation_1",
                createdAt: new Date("2026-01-01T08:00:00.000Z"),
              },
            ],
          },
    ),
  },
  transportDriverAssociation: {
    findFirst: mock(async () => (driverActive ? { userId: "driver_user" } : null)),
  },
  transportEvidence: {
    findFirst: mock(async () =>
      proof
        ? {
            consumedAt: new Date("2026-01-01T10:00:00.000Z"),
            verifiedAt: new Date("2026-01-01T09:00:00.000Z"),
          }
        : null,
    ),
  },
  transportWarehouseHandover: model("handovers"),
  transportWarehouseEvent: model("events"),
  transportWarehouseReceipt: model("receipts"),
  transportWarehouseReceiving: model("receivings"),
  transportWarehouseOutbox: model("outbox"),
  providerProfile: {
    findUnique: mock(async () => ({ userId: "provider_user" })),
  },
  transportNotificationIntent: model("intents"),
  notification: model("notifications"),
  $transaction: mock((run: (tx: unknown) => Promise<unknown>, options: unknown) => {
    expect(options).toEqual({ isolationLevel: "Serializable" });
    const result = queue.then(async () => {
      const before = structuredClone(tables);
      try {
        return await run(db);
      } catch (e) {
        tables = before;
        throw e;
      }
    });
    queue = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }),
};
void mock.module("@/lib/prisma", () => ({ prisma: db }));
void mock.module("@/lib/auth", () => ({ auth: { api: { getSession } } }));
void mock.module("next/headers", () => ({ headers: async () => new Headers() }));
const { executeTransportWarehouse, getTransportWarehouse, listTransportWarehouse } =
  await import("./transport-warehouse-server");
const { POST: postCollection, GET: getCollection } =
  await import("@/app/api/transport/warehouse/route");
const { POST: postReceiving } =
  await import("@/app/api/transport/warehouse/[handoverId]/receiving/route");
const { POST: postHandover } = await import("@/app/api/transport/warehouse/[handoverId]/route");

beforeEach(() => {
  tables = {
    handovers: [],
    events: [],
    receipts: [],
    receivings: [],
    outbox: [],
    intents: [],
    notifications: [],
  };
  active = true;
  authorized = true;
  driverActive = true;
  proof = true;
  fault = null;
  queue = Promise.resolve();
  getSession.mockResolvedValue({ user: { id: "staff_1" } });
  policy = {
    approval: "approved",
    version: "test-policy-v1",
    integrationVersion: "test-link-v1",
    evidenceVersion: "test-proof-v1",
    initialStatus: "test-open",
    statuses: ["test-open"],
    conditions: ["intact", "damaged"],
    packagingConditions: ["intact"],
    inspectionOutcomes: ["observed"],
    maxWeightKg: "1000",
    maxVolumeM3: "100",
    maxHistory: 100,
    notificationsApproved: true,
    creationTemplates: ["test-template"],
    rules: ["inspect", "confirm", "receive", "transfer", "acknowledge"].map((action) => ({
      action,
      from: "test-open",
      to: "test-open",
      requiredProofs: [],
      allowedProofs: [],
      notificationTemplates: ["test-template"],
    })),
  };
  configuration = {
    approval: "approved",
    revision: "test-access-v1",
    integrationVersion: "test-link-v1",
    assignments: [
      {
        userId: "staff_1",
        providerId: "provider_1",
        warehouseId: "warehouse_1",
        storageLocationIds: ["shelf_1"],
        custodianIds: ["driver_1", "warehouse_1"],
        decisionRevision: "test-decision-v1",
      },
    ],
    links: [
      {
        bookingId: "booking_1",
        tripId: "trip_1",
        locationId: "pickup_1",
        scheduledAt: "2026-01-01T09:00:00.000Z",
        initialCustodianId: "driver_1",
      },
    ],
  };
});
const create = () => ({
  pickupId: null,
  action: "create",
  expectedVersion: 0,
  idempotencyKey: "warehouse-create-key-001",
  proofs: [],
  data: {
    bookingId: "booking_1",
    tripId: "trip_1",
    shipmentId: null,
    locationId: "pickup_1",
    scheduledAt: "2026-01-01T09:00:00.000Z",
    actualAt: "2026-01-01T09:00:00.000Z",
    goodsDescription: "Test goods",
    unit: "kg",
    expectedQuantity: "10",
    collectedQuantity: "10",
    weightKg: null,
    volumeM3: null,
    condition: "intact",
    notes: null,
  },
});
const state = () => tables.handovers[0].state as HandoverState;
const command = (action: string, data: unknown) => ({
  pickupId: state().pickup.id,
  action,
  expectedVersion: state().version,
  idempotencyKey: `warehouse-${action}-key-001`,
  proofs: [],
  data,
});
async function inspectAndConfirm() {
  expect(await executeTransportWarehouse(create())).toMatchObject({ ok: true });
  expect(
    await executeTransportWarehouse(
      command("inspect", {
        warehouseId: "warehouse_1",
        expectedQuantity: "10",
        receivedQuantity: "9",
        visibleDamage: true,
        packagingCondition: "intact",
        condition: "damaged",
        outcome: "observed",
        notes: "Test damage",
        inspectedAt: "2026-01-01T11:00:00.000Z",
      }),
    ),
  ).toMatchObject({ ok: true });
  expect(
    await executeTransportWarehouse(
      command("confirm", { confirmedAt: "2026-01-01T10:00:00.000Z" }),
    ),
  ).toMatchObject({ ok: true });
}
const receiving = () => ({
  warehouseId: "warehouse_1",
  storageLocationId: "shelf_1",
  inspectionId: state().inspections[0].id,
  arrivedAt: "2026-01-01T10:30:00.000Z",
  receivedQuantity: "9",
  acceptedQuantity: "8",
  rejectedQuantity: "1",
  condition: "damaged",
  notes: null,
});
const request = (path: string, body: unknown, origin = "https://test.example") =>
  new Request("https://test.example" + path, {
    method: "POST",
    headers: { origin, "content-type": "application/json" },
    body: JSON.stringify(body),
  });

describe("warehouse persistence and authorization", () => {
  it("persists creation, inspection, receiving, custody and immutable history", async () => {
    await inspectAndConfirm();
    expect(state().inspections[0]).toMatchObject({ shortage: "1.000", missingGoods: true });
    expect(await executeTransportWarehouse(command("receive", receiving()))).toMatchObject({
      ok: true,
    });
    expect(tables.receivings[0]).toMatchObject({
      receivedQuantity: "9.000",
      acceptedQuantity: "8.000",
      rejectedQuantity: "1.000",
      condition: "damaged",
    });
    expect(
      await executeTransportWarehouse(
        command("transfer", {
          previousCustodianId: "driver_1",
          newCustodianId: "warehouse_1",
          quantity: "10",
          condition: "damaged",
          transferredAt: "2026-01-01T12:00:00.000Z",
          reason: "Test custody handover",
          receivingId: null,
        }),
      ),
    ).toMatchObject({ ok: true });
    expect(
      await executeTransportWarehouse(
        command("acknowledge", {
          transferId: state().pendingTransferId,
          acknowledgedAt: "2026-01-01T12:01:00.000Z",
        }),
      ),
    ).toMatchObject({ ok: true });
    expect(state().custodianId).toBe("warehouse_1");
    expect(state().pendingTransferId).toBeNull();
    expect(tables.events).toHaveLength(6);
    expect(tables.receipts).toHaveLength(6);
    expect(tables.outbox).toHaveLength(6);
    expect(await getTransportWarehouse(state().pickup.id)).toMatchObject({
      ok: true,
      pickup: { version: 6 },
    });
    expect(await listTransportWarehouse()).toMatchObject({ ok: true, handovers: [{ version: 6 }] });
  });
  it("returns an authorized identical replay but rejects changed payload", async () => {
    expect(await executeTransportWarehouse(create())).toMatchObject({ ok: true, replayed: false });
    expect(await executeTransportWarehouse(create())).toMatchObject({ ok: true, replayed: true });
    const changed = create();
    changed.data.expectedQuantity = "11";
    expect(await executeTransportWarehouse(changed)).toMatchObject({
      ok: false,
      code: "IDEMPOTENCY_CONFLICT",
    });
    expect(tables.handovers).toHaveLength(1);
  });
  for (const boundary of [
    "user",
    "grant",
    "assignment",
    "driver",
    "policy",
    "external-shipment",
  ] as const) {
    it("fails closed at " + boundary + " boundary", async () => {
      const input = create();
      if (boundary === "user") active = false;
      if (boundary === "grant") authorized = false;
      if (boundary === "assignment") configuration.assignments = [];
      if (boundary === "driver") driverActive = false;
      if (boundary === "policy") policy.approval = "draft";
      const raw =
        boundary === "external-shipment"
          ? { ...input, data: { ...input.data, shipmentId: "external_1" } }
          : input;
      expect(await executeTransportWarehouse(raw)).toMatchObject({ ok: false });
      expect(tables.handovers).toHaveLength(0);
    });
  }
  it("revoked access cannot read or replay stored receipts", async () => {
    await executeTransportWarehouse(create());
    authorized = false;
    expect(await executeTransportWarehouse(create())).toMatchObject({ ok: false });
    expect(await getTransportWarehouse(state().pickup.id)).toMatchObject({ ok: false });
  });
  it("requires consumed pickup proof to confirm and denies unsupported proof handles", async () => {
    await executeTransportWarehouse(create());
    proof = false;
    expect(
      await executeTransportWarehouse(
        command("confirm", { confirmedAt: "2026-01-01T10:00:00.000Z" }),
      ),
    ).toMatchObject({ ok: false });
    const input = command("confirm", { confirmedAt: "2026-01-01T10:00:00.000Z" });
    expect(
      await executeTransportWarehouse({ ...input, proofs: [{ id: "fake-proof", mode: "PHOTO" }] }),
    ).toMatchObject({ ok: false });
  });
  it("rejects unauthorized shelf and inconsistent quantity totals", async () => {
    await inspectAndConfirm();
    for (const data of [
      { ...receiving(), storageLocationId: "other_shelf" },
      { ...receiving(), acceptedQuantity: "9" },
    ])
      expect(await executeTransportWarehouse(command("receive", data))).toMatchObject({
        ok: false,
      });
    expect(tables.receivings).toHaveLength(0);
    expect(state().version).toBe(3);
  });
  for (const target of ["handovers", "events", "receivings", "outbox", "receipts", "cas"]) {
    it("rolls back all writes on " + target + " failure", async () => {
      if (target === "handovers") {
        fault = target;
        expect(await executeTransportWarehouse(create())).toMatchObject({ ok: false });
        expect(tables.events).toHaveLength(0);
      } else {
        await inspectAndConfirm();
        const before = structuredClone(tables);
        fault = target;
        expect(await executeTransportWarehouse(command("receive", receiving()))).toMatchObject({
          ok: false,
        });
        expect(tables).toEqual(before);
      }
    });
  }
  it("commits only one concurrent receiving and prevents duplicate receiving", async () => {
    await inspectAndConfirm();
    const input = command("receive", receiving());
    const results = await Promise.all([
      executeTransportWarehouse(input),
      executeTransportWarehouse({ ...input, idempotencyKey: "competing-receiving-key-001" }),
    ]);
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(tables.receivings).toHaveLength(1);
    expect(
      await executeTransportWarehouse({
        ...command("receive", receiving()),
        idempotencyKey: "duplicate-receiving-key-001",
      }),
    ).toMatchObject({ ok: false });
  });
});

describe("warehouse HTTP routes", () => {
  it("rejects unauthenticated and cross-origin writes", async () => {
    getSession.mockResolvedValue(null);
    expect((await postCollection(request("/api/transport/warehouse", create()))).status).toBe(401);
    getSession.mockResolvedValue({ user: { id: "staff_1" } });
    expect(
      (await postCollection(request("/api/transport/warehouse", create(), "https://other.example")))
        .status,
    ).toBe(403);
    expect(tables.handovers).toHaveLength(0);
  });
  it("exposes authorized list and receiving without caching", async () => {
    await inspectAndConfirm();
    const context = { params: Promise.resolve({ handoverId: state().pickup.id }) };
    const response = await postReceiving(
      request("/api/transport/warehouse/id/receiving", {
        expectedVersion: 3,
        idempotencyKey: "http-receiving-key-001",
        data: receiving(),
      }),
      context,
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    const list = await getCollection();
    expect(list.status).toBe(200);
    expect((await list.json()).handovers).toHaveLength(1);
    expect(
      (
        await postHandover(
          request("/api/transport/warehouse/id", { ...command("confirm", {}), pickupId: "forged" }),
          context,
        )
      ).status,
    ).toBe(400);
  });
});
