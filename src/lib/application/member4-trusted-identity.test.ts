import { describe, expect, it } from "bun:test";

type User = { id: string };
type ProviderProfile = { id: string; userId: string };
type Assignment = {
  id: string;
  shipmentId: string;
  actorUserId: string;
  actorId: string;
  kind: "DRIVER" | "DELIVERY_AGENT";
  active: boolean;
  revision: string;
};
type WarehouseMembership = {
  userId: string;
  warehouseId: string;
  shipmentIds: readonly string[];
  active: boolean;
  revision: string;
};

function createIdentityContractFixture(input: {
  users: readonly User[];
  providers: readonly ProviderProfile[];
  assignments: readonly Assignment[];
  warehouseMemberships: readonly WarehouseMembership[];
}) {
  const users = new Set(input.users.map((user) => user.id));

  return {
    resolveCustomer(authenticatedUserId: string | null, requestedCustomerId?: string | null) {
      if (!authenticatedUserId || !users.has(authenticatedUserId)) return null;
      if (requestedCustomerId && requestedCustomerId !== authenticatedUserId) return null;
      return { userId: authenticatedUserId, customerId: authenticatedUserId };
    },
    resolveProvider(authenticatedUserId: string | null, requestedProviderId?: string | null) {
      if (!authenticatedUserId || !users.has(authenticatedUserId)) return null;
      const owned = input.providers.filter((profile) => profile.userId === authenticatedUserId);
      if (owned.length !== 1) return null;
      if (requestedProviderId && requestedProviderId !== owned[0]!.id) return null;
      return { userId: authenticatedUserId, providerId: owned[0]!.id };
    },
    resolveAssignment(inputQuery: {
      authenticatedUserId: string | null;
      kind: Assignment["kind"];
      assignmentId: string;
      shipmentId: string;
      expectedRevision: string;
    }) {
      if (!inputQuery.authenticatedUserId || !users.has(inputQuery.authenticatedUserId))
        return null;
      const assignment = input.assignments.find(
        (candidate) => candidate.id === inputQuery.assignmentId,
      );
      if (
        !assignment ||
        !assignment.active ||
        assignment.actorUserId !== inputQuery.authenticatedUserId ||
        assignment.kind !== inputQuery.kind ||
        assignment.shipmentId !== inputQuery.shipmentId ||
        assignment.revision !== inputQuery.expectedRevision
      )
        return null;
      return { actorId: assignment.actorId, shipmentId: assignment.shipmentId };
    },
    resolveWarehouse(inputQuery: {
      authenticatedUserId: string | null;
      warehouseId: string;
      shipmentId: string;
      expectedRevision: string;
    }) {
      if (!inputQuery.authenticatedUserId || !users.has(inputQuery.authenticatedUserId))
        return null;
      const membership = input.warehouseMemberships.find(
        (candidate) =>
          candidate.userId === inputQuery.authenticatedUserId &&
          candidate.warehouseId === inputQuery.warehouseId &&
          candidate.active &&
          candidate.revision === inputQuery.expectedRevision &&
          candidate.shipmentIds.includes(inputQuery.shipmentId),
      );
      return membership ? { userId: membership.userId, warehouseId: membership.warehouseId } : null;
    },
  };
}

const fixture = () =>
  createIdentityContractFixture({
    users: [
      { id: "customer-user-1" },
      { id: "customer-user-2" },
      { id: "provider-user-1" },
      { id: "provider-user-2" },
      { id: "driver-user-1" },
      { id: "agent-user-1" },
      { id: "warehouse-user-1" },
    ],
    providers: [
      { id: "provider-profile-1", userId: "provider-user-1" },
      { id: "provider-profile-2", userId: "provider-user-2" },
    ],
    assignments: [
      {
        id: "assignment-driver-1",
        shipmentId: "shipment-1",
        actorUserId: "driver-user-1",
        actorId: "driver-1",
        kind: "DRIVER",
        active: true,
        revision: "assignment-rev-1",
      },
      {
        id: "assignment-agent-1",
        shipmentId: "shipment-1",
        actorUserId: "agent-user-1",
        actorId: "agent-1",
        kind: "DELIVERY_AGENT",
        active: true,
        revision: "assignment-rev-2",
      },
      {
        id: "assignment-agent-inactive",
        shipmentId: "shipment-2",
        actorUserId: "agent-user-1",
        actorId: "agent-1",
        kind: "DELIVERY_AGENT",
        active: false,
        revision: "assignment-rev-3",
      },
    ],
    warehouseMemberships: [
      {
        userId: "warehouse-user-1",
        warehouseId: "warehouse-1",
        shipmentIds: ["shipment-1"],
        active: true,
        revision: "warehouse-rev-1",
      },
    ],
  });

describe("synthetic trusted identity adapter contract", () => {
  it("derives customer ownership from authenticated User.id and rejects cross-customer claims", () => {
    const adapter = fixture();
    expect(adapter.resolveCustomer("customer-user-1")).toEqual({
      userId: "customer-user-1",
      customerId: "customer-user-1",
    });
    expect(adapter.resolveCustomer("customer-user-1", "customer-user-2")).toBeNull();
    expect(adapter.resolveCustomer(null)).toBeNull();
    expect(adapter.resolveCustomer("unknown-user")).toBeNull();
  });

  it("maps provider ownership only through User.id to ProviderProfile.userId", () => {
    const adapter = fixture();
    expect(adapter.resolveProvider("provider-user-1")).toEqual({
      userId: "provider-user-1",
      providerId: "provider-profile-1",
    });
    expect(adapter.resolveProvider("provider-user-1", "provider-profile-2")).toBeNull();
    expect(adapter.resolveProvider("unknown-user", "provider-profile-1")).toBeNull();
  });

  it("fails closed when a trusted provider profile mapping is missing or ambiguous", () => {
    const missing = createIdentityContractFixture({
      users: [{ id: "provider-user-1" }],
      providers: [],
      assignments: [],
      warehouseMemberships: [],
    });
    const ambiguous = createIdentityContractFixture({
      users: [{ id: "provider-user-1" }],
      providers: [
        { id: "provider-profile-1", userId: "provider-user-1" },
        { id: "provider-profile-2", userId: "provider-user-1" },
      ],
      assignments: [],
      warehouseMemberships: [],
    });
    expect(missing.resolveProvider("provider-user-1")).toBeNull();
    expect(ambiguous.resolveProvider("provider-user-1")).toBeNull();
  });

  it("does not let a driver identity substitute for a delivery-agent assignment", () => {
    const adapter = fixture();
    expect(
      adapter.resolveAssignment({
        authenticatedUserId: "driver-user-1",
        kind: "DELIVERY_AGENT",
        assignmentId: "assignment-driver-1",
        shipmentId: "shipment-1",
        expectedRevision: "assignment-rev-1",
      }),
    ).toBeNull();
    expect(
      adapter.resolveAssignment({
        authenticatedUserId: "agent-user-1",
        kind: "DRIVER",
        assignmentId: "assignment-agent-1",
        shipmentId: "shipment-1",
        expectedRevision: "assignment-rev-2",
      }),
    ).toBeNull();
  });

  it("requires the exact active assignment, shipment, actor user, and revision", () => {
    const adapter = fixture();
    const valid = {
      authenticatedUserId: "agent-user-1",
      kind: "DELIVERY_AGENT" as const,
      assignmentId: "assignment-agent-1",
      shipmentId: "shipment-1",
      expectedRevision: "assignment-rev-2",
    };
    expect(adapter.resolveAssignment(valid)).toEqual({
      actorId: "agent-1",
      shipmentId: "shipment-1",
    });
    expect(adapter.resolveAssignment({ ...valid, expectedRevision: "stale-revision" })).toBeNull();
    expect(adapter.resolveAssignment({ ...valid, shipmentId: "shipment-2" })).toBeNull();
    expect(
      adapter.resolveAssignment({ ...valid, assignmentId: "assignment-agent-inactive" }),
    ).toBeNull();
    expect(
      adapter.resolveAssignment({ ...valid, authenticatedUserId: "driver-user-1" }),
    ).toBeNull();
  });

  it("requires trusted warehouse membership and exact shipment scope", () => {
    const adapter = fixture();
    const query = {
      authenticatedUserId: "warehouse-user-1",
      warehouseId: "warehouse-1",
      shipmentId: "shipment-1",
      expectedRevision: "warehouse-rev-1",
    };
    expect(adapter.resolveWarehouse(query)).toEqual({
      userId: "warehouse-user-1",
      warehouseId: "warehouse-1",
    });
    expect(adapter.resolveWarehouse({ ...query, shipmentId: "shipment-2" })).toBeNull();
    expect(adapter.resolveWarehouse({ ...query, warehouseId: "warehouse-2" })).toBeNull();
    expect(adapter.resolveWarehouse({ ...query, expectedRevision: "stale-revision" })).toBeNull();
    expect(adapter.resolveWarehouse({ ...query, authenticatedUserId: null })).toBeNull();
  });
});
