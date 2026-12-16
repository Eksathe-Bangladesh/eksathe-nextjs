# Transport complaint policy configuration

The complaint application service reads these `PlatformSetting` keys. Missing,
malformed, or unapproved values fail closed.

## `goods.complaint.policy`

Validated by `goodsComplaintPolicySchema`:

- `approval`: exactly `"approved"`
- `version`: non-empty identifier
- `allowedCategories`: unique complaint categories
- `lifecycle`: state-to-target-state map
- `initialLifecycleState`: key in `lifecycle`
- `maxHistoryEvents`: positive integer up to 10000
- `operations`: action rules with `operation`, `allowedStates`,
  `targetState`, and `notificationTemplates`

## `goods.complaint.projections`

An object containing validated projection policies for:

- `customer`
- `provider`
- `driver`
- `delivery-agent`
- `warehouse`
- `operations`

Each value uses `complaintProjectionPolicySchema`.

## `goods.complaint.eligibility`

- `approval`: `"approved"`
- `version`: identifier
- `revision`: identifier
- `allowedCategories`: unique category allowlist

## `goods.complaint.deadlines`

- `approval`: `"approved"`
- `version`: identifier
- `revision`: identifier
- `allowedCategories`: unique category allowlist

The deadline adapter has no invented calendar or duration policy. The configured
category allowlist is authoritative; actual record deadlines require an owner
decision and a dedicated authoritative adapter.

## `goods.complaint.duplicates`

- `approval`: `"approved"`
- `version`: identifier
- `revision`: identifier
- `mode`: `"DISABLED"` or `"ACTOR_CATEGORY_BOOKING"`

`ACTOR_CATEGORY_BOOKING` produces the technical duplicate key from the resolved
actor, category, and trusted booking reference. It does not define which
business scenario should be duplicate.

## `goods.complaint.actions`

- `approval`: `"approved"`
- `version`: identifier
- `revision`: identifier
- `customerActions`: unique array of action IDs
- `providerActions`: unique array of action IDs
- `operationsActions`: unique array of action IDs

Permitted action IDs are the authoritative complaint schemas:
`create`, `read`, `review`, `assign-investigator`, `record-findings`,
`review-evidence`, `escalate`, `propose-resolution`, `approve-resolution`,
`reject-resolution`, `close`, and `reopen`. The owner, provider, and operations
audience must be allowed explicitly for each action.

## `goods.complaint.references`

- `approval`: `"approved"`
- `version`: identifier
- `revision`: identifier
- `allowedKinds`: unique subset of `booking`, `trip`, `pickup`, `receiving`,
  `custody`

The server only supports `booking` and `trip` adapters today. Other configured
kind values fail closed until a trusted ownership adapter is implemented.

## `goods.complaint.evidence`

- `approval`: `"approved"`
- `version`: identifier
- `revision`: identifier
- `mode`: `"DISABLED"` or `"TRUSTED_GATEWAY"`
- `requiredOperations`: unique operation IDs that require an evidence-bearing
  operation payload
- `allowedKinds`: unique subset of `proof`, `inspection`, `delivery`,
  `receiving`, `handover`

`DISABLED` rejects evidence-bearing operations. `TRUSTED_GATEWAY` requires an
owner-provided trusted gateway adapter; this repository does not invent or
simulate one. Until a gateway is configured and implemented, evidence operations
must remain unavailable.
