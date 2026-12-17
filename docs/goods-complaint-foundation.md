# Goods complaint foundation

This isolated foundation models complaint registration and retrieval without a
database, route, server action, UI, or operational policy defaults. It covers
lost, damaged, or missing goods; quantity shortage or excess; incorrect goods;
failed delivery; pickup and warehouse discrepancies; and transport or custody
incidents. Categories are accepted only when the injected server policy allows
them.

`createGoodsComplaintService` receives trusted identity, exact-action
authorization, linked-record validation, eligibility and deadline decisions,
duplicate-key policy, evidence verification, IDs, clock, and repository. Linked
booking, shipment, trip, pickup, receiving, custody, proof, inspection, delivery,
and handover references must be resolved by trusted adapters and their revisions
rechecked by the repository during commit. Caller-supplied actor or reference
IDs are not proof of authority or existence. Evidence commands accept opaque
kind/ID handles only; raw media, OTPs, signatures, and documents have no input
fields. Verification binds evidence to the complaint, operation, actor, and
authorization revision and returns integrity metadata; it reuses upstream
verification rather than implementing proof verification again. The returned
attestation must bind the exact complaint, operation, trusted actor, and current
authorization revision; a mismatch or unrelated handle is rejected. Attestation
digests and authorization metadata remain private commit inputs.

The canonical create command scopes idempotency to the trusted actor and
operation. The repository must return the original receipt for an identical
retry and reject a changed payload for the same key. It must atomically recheck
authorization, eligibility/deadline/reference revisions, and the duplicate
business key while appending the complaint, initial history event, audit, and
receipt. Unique IDs, reference, receipt scope, and any policy-derived duplicate
key need database constraints. The service does not choose duplicate semantics;
the injected duplicate policy supplies a key or explicitly disables that check.

The injected lifecycle map and operation rules govern review, investigator
assignment/reassignment, findings, evidence review, escalation, resolution
proposals and decisions, closure, and reopening. Required reasons are enforced
for reassignment, escalation, rejected proposals, and reopening. Findings and
decisions are separate immutable events. Resolution proposals are descriptive;
the contracts contain no liability, compensation, refund, penalty, or financial
calculation. No complaint operation changes a booking, shipment, trip, custody
record, evidence record, or financial balance.

History is validated as a complete ordered stream. Events are append-only and
their lifecycle states must follow the injected transition map. Writes use
expected-version compare-and-append, scoped idempotency receipts, atomic audit
and notification-intent persistence, and same-key lost-response recovery. No
notification is sent here. This module does not define lifecycle states,
eligibility rules, deadlines, duplicate identity, recipient choices, retention,
or compensation.

Reads and mutations require exact authorized grants and return a generic
unavailable response when a complaint cannot be accessed. This prevents the
service result from distinguishing an unauthorized existing complaint from a
missing one. Every successful response is projected through a configured,
audience-specific allowlist intersected with the trusted grant's record and
field permissions. Missing projection policy, record access, or required
identifier/version fields fails closed. History events are rebuilt from
allowlisted fields; actor identity and audit authorization metadata are never
included. The field vocabulary has no general-purpose personal, contact, raw
evidence, or unrestricted audit fields. Create and operation receipts expose
only the explicitly authorized identifier and version projection.

The repository remains responsible for durable authorization and evidence
revision checks, transactional uniqueness, concurrency, and persistence
guarantees. Synthetic adapters do not prove database durability or production
concurrency. This foundation introduces no database schema or migration.
