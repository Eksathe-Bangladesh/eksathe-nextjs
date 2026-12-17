import { describe, expect, it } from "bun:test";

import {
  validateComplaintProjectionPolicy,
  validateGoodsComplaintPolicy,
} from "../domain/goods-complaint";
import { goodsComplaintTestPolicySettings } from "./goods-complaints-test-policy";

describe("goods complaint test policy fixtures", () => {
  it("passes the authoritative policy validators", () => {
    const policy = validateGoodsComplaintPolicy(
      goodsComplaintTestPolicySettings["goods.complaint.policy"],
    );
    expect(policy.initialLifecycleState).toBe("open");
    expect(policy.allowedCategories).toContain("damaged-goods");

    for (const audience of [
      "customer",
      "provider",
      "driver",
      "delivery-agent",
      "warehouse",
      "operations",
    ] as const) {
      const projection = validateComplaintProjectionPolicy(
        goodsComplaintTestPolicySettings["goods.complaint.projections"][audience],
      );
      expect(projection.audience).toBe(audience);
    }
  });

  it("is clearly marked synthetic and grants least-privilege actions", () => {
    expect(goodsComplaintTestPolicySettings["goods.complaint.policy"].version).toContain(
      "test-fixture",
    );
    const actions = goodsComplaintTestPolicySettings["goods.complaint.actions"];
    expect(actions.customerActions).toEqual(["create", "read"]);
    expect(actions.providerActions).not.toContain("approve-resolution");
    expect(actions.operationsActions).toContain("approve-resolution");
    expect(goodsComplaintTestPolicySettings["goods.complaint.evidence"].mode).toBe("DISABLED");
  });

  it("supports the full review-to-close journey in lifecycle operations", () => {
    const operations = goodsComplaintTestPolicySettings["goods.complaint.policy"].operations.map(
      (rule) => rule.operation,
    );
    expect(operations).toEqual([
      "review",
      "assign-investigator",
      "record-findings",
      "escalate",
      "propose-resolution",
      "approve-resolution",
      "reject-resolution",
      "close",
      "reopen",
    ]);
  });
});
