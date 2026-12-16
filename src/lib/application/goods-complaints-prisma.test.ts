import { beforeEach, describe, expect, it, vi } from "bun:test";

const mockPrisma = {
  transportGoodsComplaint: {
    findUnique: vi.fn(),
    create: vi.fn(),
  },
  transportGoodsComplaintAudit: {
    findMany: vi.fn(),
    create: vi.fn(),
  },
  transportGoodsComplaintReceipt: {
    findUnique: vi.fn(),
    create: vi.fn(),
  },
  transportNotificationIntent: {
    findFirst: vi.fn(),
    findUnique: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
  },
  notification: {
    create: vi.fn(),
  },
  $transaction: vi.fn(),
};

void vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

const { goodsComplaintsPrismaRepository } = await import("./goods-complaints-prisma");

beforeEach(() => {
  vi.clearAllMocks();
  mockPrisma.$transaction.mockImplementation(async (fn: (tx: typeof mockPrisma) => unknown) =>
    fn(mockPrisma),
  );
  mockPrisma.transportGoodsComplaint.findUnique.mockResolvedValue(null);
  mockPrisma.transportGoodsComplaint.create.mockResolvedValue({});
  mockPrisma.transportGoodsComplaintReceipt.findUnique.mockResolvedValue(null);
  mockPrisma.transportGoodsComplaintAudit.create.mockResolvedValue({});
  mockPrisma.transportGoodsComplaintReceipt.create.mockResolvedValue({});
  mockPrisma.transportNotificationIntent.findFirst.mockResolvedValue(null);
  mockPrisma.transportNotificationIntent.findUnique.mockResolvedValue({
    id: "intent_1",
    status: "PENDING",
    attempts: 0,
    recipientUserId: "customer_1",
    template: "complaint.submitted",
  });
  mockPrisma.transportNotificationIntent.create.mockResolvedValue({ id: "intent_1" });
  mockPrisma.transportNotificationIntent.update.mockResolvedValue({});
  mockPrisma.notification.create.mockResolvedValue({ id: "notification_1" });
  mockPrisma.transportGoodsComplaintAudit.findMany.mockResolvedValue([]);
});

describe("transport goods complaint Prisma adapter", () => {
  it("commits a complaint, audit and scoped receipt atomically", async () => {
    const complaint = {
      id: "complaint_1",
      reference: "EKS-CMP-0001",
      complainant: { kind: "USER", userId: "customer_1" },
      category: "damaged-goods",
      description: "Goods arrived damaged",
      references: [{ kind: "booking", id: "booking_1" }],
      createdAt: "2026-12-10T00:00:00.000Z",
      version: 1,
      policyVersion: "complaint-policy-v1",
    };
    const scope = {
      actor: { kind: "USER", userId: "customer_1" },
      operation: "goods-complaint.create.v1",
      key: "synthetic-complaint-key-001",
    };
    const receipt = {
      scope,
      canonicalRequest: '{"contract":"goods-complaint-create-v1"}',
      complaintId: complaint.id,
      resultVersion: 1,
    };
    const command = {
      complaint,
      initialHistory: {
        complaintId: complaint.id,
        sequence: 1,
        kind: "registered",
        occurredAt: complaint.createdAt,
        recordedAt: complaint.createdAt,
        actor: complaint.complainant,
        payload: { state: "open", category: complaint.category },
      },
      authorization: {
        actor: complaint.complainant,
        grant: { action: "create", audience: "customer" },
      },
      verifiedReferences: [{ kind: "booking", id: "booking_1", revision: "rev_1" }],
      duplicateKey: "complaint-duplicate-key",
      audit: {
        complaintId: complaint.id,
        actor: complaint.complainant,
        action: "create",
        authorizationRevision: "auth-v1",
        recordedAt: complaint.createdAt,
      },
      receipt,
    };

    mockPrisma.transportGoodsComplaint.create = vi.fn().mockResolvedValue({});

    const result = await goodsComplaintsPrismaRepository.commit(command as never);
    expect(result.kind).toBe("created");
    expect(mockPrisma.transportGoodsComplaint.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          id: "complaint_1",
          duplicateKey: "complaint-duplicate-key",
        }),
      }),
    );
    expect(mockPrisma.transportGoodsComplaintAudit.create).toHaveBeenCalledTimes(1);
    expect(mockPrisma.transportGoodsComplaintReceipt.create).toHaveBeenCalledTimes(1);
  });

  it("returns duplicate for an existing duplicate business key", async () => {
    mockPrisma.transportGoodsComplaint.findUnique.mockResolvedValue({ id: "complaint-existing" });
    const scope = {
      actor: { kind: "USER", userId: "customer_1" },
      operation: "goods-complaint.create.v1",
      key: "synthetic-complaint-key-002",
    };
    const result = await goodsComplaintsPrismaRepository.commit({
      duplicateKey: "complaint-duplicate-key",
      receipt: { scope, canonicalRequest: "{}", complaintId: "complaint_1", resultVersion: 1 },
      complaint: {
        id: "complaint_1",
        reference: "EKS-CMP-0002",
        category: "failed-delivery",
        description: "Delivery failed",
        references: [{ kind: "booking", id: "booking_1" }],
        createdAt: "2026-12-10T00:00:00.000Z",
        complainant: { kind: "USER", userId: "customer_1" },
        version: 1,
        policyVersion: "complaint-policy-v1",
      },
    } as never);
    expect(result).toEqual({ kind: "duplicate" });
  });

  it("replays an existing receipt before mutations", async () => {
    mockPrisma.transportGoodsComplaintReceipt.findUnique.mockResolvedValue({
      canonicalRequest: "{}",
      complaintId: "complaint_1",
      resultVersion: 1,
    });
    const scope = {
      actor: { kind: "USER", userId: "customer_1" },
      operation: "goods-complaint.create.v1",
      key: "synthetic-complaint-key-003",
    };
    const result = await goodsComplaintsPrismaRepository.commit({
      duplicateKey: null,
      receipt: { scope, canonicalRequest: "{}", complaintId: "complaint_1", resultVersion: 1 },
    } as never);
    expect(result.kind).toBe("existing");
  });
});
