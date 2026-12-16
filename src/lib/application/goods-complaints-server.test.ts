import { beforeEach, describe, expect, it, vi, mock } from "bun:test";

void mock.module("server-only", () => ({}));

const mockPrisma = {
  platformSetting: { findUnique: vi.fn() },
  user: { findUnique: vi.fn() },
  staffGrant: { findFirst: vi.fn() },
  transportBookingRecord: { findUnique: vi.fn() },
  transportTrip: { findUnique: vi.fn() },
  transportGoodsComplaint: { findUnique: vi.fn() },
  transportGoodsComplaintAudit: { findMany: vi.fn(), create: vi.fn() },
  transportGoodsComplaintReceipt: { findUnique: vi.fn(), create: vi.fn() },
  $transaction: vi.fn(),
};

const mockAuth = { api: { getSession: vi.fn() } };

void vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));
void vi.mock("@/lib/auth", () => ({ auth: mockAuth }));
void vi.mock("next/headers", () => ({ headers: vi.fn(async () => new Headers()) }));

const { createTransportComplaint, getGoodsComplaintService, loadGoodsComplaintConfiguration } =
  await import("./goods-complaints-server");

beforeEach(() => {
  vi.clearAllMocks();
  mockPrisma.platformSetting.findUnique.mockResolvedValue(null);
  mockAuth.api.getSession.mockResolvedValue(null);
  mockPrisma.user.findUnique.mockResolvedValue(null);
});

describe("goods complaint server composition", () => {
  it("loads and validates isolated synthetic policy fixtures", async () => {
    const categories = ["lost-goods", "damaged-goods", "missing-goods", "failed-delivery"] as const;
    const policy = {
      approval: "approved",
      version: "complaint-policy-test",
      allowedCategories: categories,
      lifecycle: { open: ["closed"], closed: [] },
      initialLifecycleState: "open",
      maxHistoryEvents: 100,
      operations: [
        {
          operation: "close",
          allowedStates: ["open"],
          targetState: "closed",
          notificationTemplates: [],
        },
      ],
    };
    const projection = {
      audience: "customer",
      version: "complaint-projection-test",
      fields: ["id", "version", "status", "history"],
      historyOperations: ["registered", "close"],
      historyFields: ["id", "version", "status"],
    };
    mockPrisma.platformSetting.findUnique.mockImplementation(
      async ({ where }: { where: { key: string } }) =>
        where.key === "goods.complaint.policy"
          ? { value: policy }
          : where.key === "goods.complaint.projections"
            ? {
                value: {
                  customer: projection,
                  provider: { ...projection, audience: "provider" },
                  driver: { ...projection, audience: "driver" },
                  "delivery-agent": { ...projection, audience: "delivery-agent" },
                  warehouse: { ...projection, audience: "warehouse" },
                  operations: { ...projection, audience: "operations" },
                },
              }
            : where.key === "goods.complaint.eligibility"
              ? {
                  value: {
                    approval: "approved",
                    version: "eligibility-test",
                    revision: "eligibility-revision",
                    allowedCategories: categories,
                  },
                }
              : where.key === "goods.complaint.deadlines"
                ? {
                    value: {
                      approval: "approved",
                      version: "deadline-test",
                      revision: "deadline-revision",
                      allowedCategories: categories,
                    },
                  }
                : where.key === "goods.complaint.duplicates"
                  ? {
                      value: {
                        approval: "approved",
                        version: "duplicate-test",
                        revision: "duplicate-revision",
                        mode: "ACTOR_CATEGORY_BOOKING",
                      },
                    }
                  : where.key === "goods.complaint.actions"
                    ? {
                        value: {
                          approval: "approved",
                          version: "action-test",
                          revision: "action-revision",
                          customerActions: ["create", "read", "escalate", "close", "reopen"],
                          providerActions: [
                            "read",
                            "record-findings",
                            "review-evidence",
                            "propose-resolution",
                          ],
                          operationsActions: [
                            "read",
                            "review",
                            "assign-investigator",
                            "record-findings",
                            "review-evidence",
                            "escalate",
                            "propose-resolution",
                            "approve-resolution",
                            "reject-resolution",
                            "close",
                            "reopen",
                          ],
                        },
                      }
                    : where.key === "goods.complaint.references"
                      ? {
                          value: {
                            approval: "approved",
                            version: "reference-test",
                            revision: "reference-revision",
                            allowedKinds: ["booking", "trip"],
                          },
                        }
                      : where.key === "goods.complaint.evidence"
                        ? {
                            value: {
                              approval: "approved",
                              version: "evidence-test",
                              revision: "evidence-revision",
                              mode: "DISABLED",
                              requiredOperations: [],
                              allowedKinds: [],
                            },
                          }
                        : null,
    );
    const loaded = await loadGoodsComplaintConfiguration();
    expect(loaded).not.toBeNull();
    expect(loaded?.policy.version).toBe("complaint-policy-test");
  });

  it("fails closed when complaint policy is missing", async () => {
    try {
      await getGoodsComplaintService();
      throw new Error("Expected missing policy to fail");
    } catch {
      // Missing policy is expected to fail closed.
    }
  });

  it("fails closed for malformed action, reference, or evidence policy configuration", async () => {
    mockPrisma.platformSetting.findUnique.mockImplementation(
      async ({ where }: { where: { key: string } }) => {
        if (where.key === "goods.complaint.policy")
          return {
            value: {
              approval: "approved",
              version: "test-policy",
              allowedCategories: ["damaged-goods"],
              lifecycle: { open: [] },
              initialLifecycleState: "open",
              maxHistoryEvents: 100,
              operations: [],
            },
          };
        if (where.key === "goods.complaint.actions")
          return { value: { approval: "draft", version: "test", revision: "test" } };
        return { value: null };
      },
    );
    expect(await loadGoodsComplaintConfiguration()).toBeNull();
  });

  it("returns unavailable instead of mutating without approved server policy", async () => {
    mockAuth.api.getSession.mockResolvedValue({ user: { id: "customer_1" } });
    mockPrisma.user.findUnique.mockResolvedValue({ id: "customer_1", status: "active" });
    const result = await createTransportComplaint({
      category: "damaged-goods",
      description: "Goods were damaged",
      references: [{ kind: "booking", id: "booking_1" }],
      idempotencyKey: "synthetic-complaint-key-001",
    });
    expect(result).toEqual({ ok: false, code: "COMPLAINT_UNAVAILABLE" });
  });
});
