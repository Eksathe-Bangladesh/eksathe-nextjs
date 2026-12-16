/**
 * Synthetic complaint policy fixtures for the isolated test database only.
 *
 * These values exist so Member-4 complaint workflows can be exercised against
 * PostgreSQL (integration/E2E). They are NOT production policies: production
 * complaint entries, categories, and lifecycles require an owner decision
 * recorded in PlatformSetting rows provisioned by operations. Nothing in the
 * production server composition imports this module.
 */

const testCategories = ["lost-goods", "damaged-goods", "missing-goods", "failed-delivery"] as const;

const projectionFields = [
  "id",
  "reference",
  "category",
  "description",
  "createdAt",
  "status",
  "version",
  "linkedReferences",
  "history",
  "investigationFindings",
  "resolutionProposal",
  "evidenceReferences",
  "investigatorId",
  "reason",
  "decision",
] as const;

const historyOperations = [
  "registered",
  "review",
  "assign-investigator",
  "record-findings",
  "escalate",
  "propose-resolution",
  "approve-resolution",
  "reject-resolution",
  "close",
  "reopen",
] as const;

function projection(audience: string) {
  return {
    audience,
    version: "complaint-projection-test-fixture",
    fields: [...projectionFields],
    historyOperations: [...historyOperations],
    historyFields: ["id", "reference", "category", "status", "version"],
  };
}

/** Values for the eight `goods.complaint.*` PlatformSetting keys. */
export const goodsComplaintTestPolicySettings = {
  "goods.complaint.policy": {
    approval: "approved",
    version: "complaint-policy-test-fixture",
    allowedCategories: [...testCategories],
    lifecycle: {
      open: ["under_review", "escalated", "closed"],
      under_review: ["escalated", "resolution_proposed", "closed"],
      escalated: ["under_review", "closed"],
      resolution_proposed: ["closed", "under_review"],
      closed: ["open"],
    },
    initialLifecycleState: "open",
    maxHistoryEvents: 500,
    operations: [
      {
        operation: "review",
        allowedStates: ["open"],
        targetState: "under_review",
        notificationTemplates: [],
      },
      {
        operation: "assign-investigator",
        allowedStates: ["under_review"],
        targetState: null,
        notificationTemplates: [],
      },
      {
        operation: "record-findings",
        allowedStates: ["under_review"],
        targetState: null,
        notificationTemplates: [],
      },
      {
        operation: "escalate",
        allowedStates: ["open", "under_review"],
        targetState: "escalated",
        notificationTemplates: [],
      },
      {
        operation: "propose-resolution",
        allowedStates: ["under_review"],
        targetState: "resolution_proposed",
        notificationTemplates: [],
      },
      {
        operation: "approve-resolution",
        allowedStates: ["resolution_proposed"],
        targetState: "closed",
        notificationTemplates: [],
      },
      {
        operation: "reject-resolution",
        allowedStates: ["resolution_proposed"],
        targetState: "under_review",
        notificationTemplates: [],
      },
      {
        operation: "close",
        allowedStates: ["under_review", "escalated", "resolution_proposed"],
        targetState: "closed",
        notificationTemplates: [],
      },
      {
        operation: "reopen",
        allowedStates: ["closed"],
        targetState: "open",
        notificationTemplates: [],
      },
    ],
  },
  "goods.complaint.projections": {
    customer: projection("customer"),
    provider: projection("provider"),
    driver: projection("driver"),
    "delivery-agent": projection("delivery-agent"),
    warehouse: projection("warehouse"),
    operations: projection("operations"),
  },
  "goods.complaint.eligibility": {
    approval: "approved",
    version: "complaint-eligibility-test-fixture",
    revision: "complaint-eligibility-test-revision",
    allowedCategories: [...testCategories],
  },
  "goods.complaint.deadlines": {
    approval: "approved",
    version: "complaint-deadlines-test-fixture",
    revision: "complaint-deadlines-test-revision",
    allowedCategories: [...testCategories],
  },
  "goods.complaint.duplicates": {
    approval: "approved",
    version: "complaint-duplicates-test-fixture",
    revision: "complaint-duplicates-test-revision",
    mode: "ACTOR_CATEGORY_BOOKING",
  },
  "goods.complaint.actions": {
    approval: "approved",
    version: "complaint-actions-test-fixture",
    revision: "complaint-actions-test-revision",
    customerActions: ["create", "read"],
    providerActions: ["read", "record-findings", "propose-resolution"],
    operationsActions: [
      "read",
      "review",
      "assign-investigator",
      "record-findings",
      "escalate",
      "propose-resolution",
      "approve-resolution",
      "reject-resolution",
      "close",
      "reopen",
    ],
  },
  "goods.complaint.references": {
    approval: "approved",
    version: "complaint-references-test-fixture",
    revision: "complaint-references-test-revision",
    allowedKinds: ["booking", "trip"],
  },
  "goods.complaint.evidence": {
    approval: "approved",
    version: "complaint-evidence-test-fixture",
    revision: "complaint-evidence-test-revision",
    mode: "DISABLED",
    requiredOperations: [],
    allowedKinds: [],
  },
} as const;

export type GoodsComplaintTestPolicySettings = typeof goodsComplaintTestPolicySettings;
