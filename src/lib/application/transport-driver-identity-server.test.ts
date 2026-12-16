import { beforeEach, describe, expect, it, vi, mock } from "bun:test";

void mock.module("server-only", () => ({}));

const mockPrisma = {
  platformSetting: { findUnique: vi.fn() },
  user: { findUnique: vi.fn() },
  providerProfile: { findUnique: vi.fn() },
  transportFleetRecord: { findUnique: vi.fn() },
  transportDriverAssociation: {
    findUnique: vi.fn(),
    findMany: vi.fn(),
  },
  transportServiceArea: { findMany: vi.fn(), findUnique: vi.fn(), findFirst: vi.fn() },
  transportVehicleServiceArea: { findMany: vi.fn(), findUnique: vi.fn(), findFirst: vi.fn() },
  $transaction: vi.fn(),
};
const mockAuth = { api: { getSession: vi.fn() } };

void vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));
void vi.mock("@/lib/auth", () => ({ auth: mockAuth }));
void vi.mock("next/headers", () => ({ headers: vi.fn(async () => new Headers()) }));

const { mutateTransportDriverAssociation, mutateTransportServiceArea } =
  await import("./transport-driver-identity-server");

beforeEach(() => {
  vi.clearAllMocks();
  mockAuth.api.getSession.mockResolvedValue(null);
  mockPrisma.platformSetting.findUnique.mockResolvedValue(null);
});

describe("trusted driver and service-area adapters", () => {
  it("fails closed for missing association policy", async () => {
    mockAuth.api.getSession.mockResolvedValue({ user: { id: "provider_user" } });
    const result = await mutateTransportDriverAssociation({
      action: "establish",
      driverRecordId: "drv_1",
      userId: "driver_user",
      expectedVersion: 0,
      idempotencyKey: "synthetic-association-key-001",
    });
    expect(result).toMatchObject({ ok: false, code: "ASSOCIATION_POLICY_UNAVAILABLE" });
  });

  it("rejects invalid service-area district references", async () => {
    mockPrisma.platformSetting.findUnique.mockResolvedValue({
      value: {
        approval: "approved",
        version: "service-area-test",
        allowedDistricts: ["Dhaka", "Chattogram"],
      },
    });
    const result = await mutateTransportServiceArea({
      district: "Invented District",
      upazila: null,
      active: true,
      expectedVersion: 0,
      idempotencyKey: "synthetic-service-area-key-001",
    });
    expect(result).toMatchObject({ ok: false, code: "SERVICE_AREA_POLICY_UNAVAILABLE" });
  });

  it("rejects a revoked or inactive target user", async () => {
    mockPrisma.platformSetting.findUnique.mockResolvedValue({
      value: {
        approval: "approved",
        version: "association-test",
        revision: "association-revision",
        allowedActions: ["establish", "activate", "revoke"],
      },
    });
    mockAuth.api.getSession.mockResolvedValue({ user: { id: "provider_user" } });
    mockPrisma.user.findUnique.mockResolvedValue({
      id: "provider_user",
      status: "active",
      role: "provider",
    });
    mockPrisma.providerProfile.findUnique.mockResolvedValue({
      id: "provider_1",
      status: "APPROVED",
    });
    mockPrisma.transportFleetRecord.findUnique.mockResolvedValue({
      id: "drv_1",
      kind: "DRIVER",
      providerId: "provider_1",
    });
    mockPrisma.user.findUnique
      .mockResolvedValueOnce({ id: "provider_user", status: "active", role: "provider" })
      .mockResolvedValueOnce({ id: "driver_user", status: "inactive" });
    const result = await mutateTransportDriverAssociation({
      action: "establish",
      driverRecordId: "drv_1",
      userId: "driver_user",
      expectedVersion: 0,
      idempotencyKey: "synthetic-association-key-002",
    });
    expect(result).toMatchObject({ ok: false, code: "INVALID_ASSOCIATION" });
  });
});
