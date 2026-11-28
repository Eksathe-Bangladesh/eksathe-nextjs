# Delivery operations and proof foundation

`createLogisticsDeliveryService` supplies `record(command)` for attempts,
cancellation requests, return requests and exceptions, plus `get({shipmentId})`
for authorized history. New domain/application files reuse the existing actor,
assignment-state, timestamp, lifecycle and tracking-history contracts. Existing
files are unchanged. No route, storage adapter, authentication implementation,
real notification transport or payment integration is supplied.

## Policy and authorization

SRS v3.0 remains a draft. Inject approved operation rules mapping outcome codes
to categories, allowed shipment states, optional target status, disclosure,
assignment requirements, proof requirements and notification templates. No
production status, attempt limit, fee, coverage or role is invented. Missing,
ambiguous or invalid configuration fails closed. Attempts are active-agent
operations: the shared-auth identity must match a server-authorized agent/user
mapping and the current assignment. Operations staff cannot silently impersonate
an agent. Any future override requires a separately approved contract.

The authorization gateway must independently validate each exact operation,
shipment, actor, attempt identifier and reason. Attempt IDs are references, not
credentials; if preallocated for proof capture their trusted binding must be
verified by the gateway. Cancellation/return/exception privileges are also
gateway decisions. Client roles, actors, approvals and monetary fields are
rejected. Former agents cannot perform new operations or replay after losing
authorization. Customer reads enforce ownership; agent reads require active
assignment; public reads require explicit grants. Missing and denied records
share a generic error. Endpoint rate limiting and enumeration protection remain
future integration requirements.

## Proof verification

Commands accept only opaque proof handles with OTP, SIGNATURE, PHOTO or
CONFIRMATION kind. Never pass OTP values, signature bytes, image URLs or storage
credentials through these contracts. An injected verifier checks actual proof
authenticity, integrity, authorization and binding, returning restricted metadata:
proof ID/kind, shipment, attempt, assigned agent, capture/verification/expiry
times, integrity digest and revision. Metadata validation does not itself verify
a signature, photograph or OTP. Those are future adapter responsibilities.

Required proof kinds must be present. Duplicated handles/kinds, mismatches,
invalid digest syntax, unverified, unauthorized, used and expired proof fail.
Verified metadata goes only to a separate private section of the atomic command;
history/audit/notifications never contain OTP secrets or proof references.
Receipt envelopes contain opaque handles and reasons and require restricted
retention; they must never be logged or returned publicly.

Verification must be read-only/reservational, not irreversibly consume proof.
Commit must recheck proof revision, binding, authorization, expiry against the
commit clock, and globally unique proof consumption. This closes the race after
verification and prevents cross-attempt reuse. A retry of a completed receipt
does not verify/consume proof again. No real OTP sending, file uploads, storage
access, malware scanning or external confirmation is implemented.

## Operational records and requests

Each record is immutable and sequenced in a shipment operations stream separate
from assignment and tracking versions. Attempt IDs are unique per shipment
across idempotency keys. Repeated failed attempts need distinct IDs and reasons.
Operational and recorded times remain distinct; events cannot precede creation
or the active agent's assignment, or be in the future.

Cancellation and return commands require a reason and create decision metadata
with REQUESTED and null decision actor/time/reason. This is request metadata,
not a new shipment lifecycle status. They cannot map to an automatic transition,
approval, refund or fee. Future decision processing must append a separate,
authorized audit record. Exceptions use policy-controlled outcomes and restricted
notes. Only an explicitly configured transition creates a tracking event; it
must pass the existing approved lifecycle validator. Successful delivery requires
an explicit target status and all policy-mandated proof.

## Atomic persistence and retries

The repository must resolve a consistent shipment/assignment/operations snapshot.
History reads must match that snapshot or fail. The future commit implementation
must, within one transaction:

1. Revalidate actor permissions/revision, active assignment and proof conditions.
2. Return an existing scoped receipt before new-write CAS checks.
3. Compare shipment status/version, assignment ID/version and operations version.
4. Enforce unique attempt ID, record ID, stream sequence and scoped receipt key.
5. Append operational record and audit, consume proof, append the optional tracking
   event and update shipment status/version, advance operations version, persist
   receipt and notification intents together, or write nothing.

Assignment history is never rewritten. A no-transition operation still compares
the shipment version inside the transaction. Canonical commands bind policy and
normalized request including proof handles, but exclude generated record ID and
recorded time. Policy version semantics must be immutable. Same-key payload
changes conflict. Commit exceptions may represent unknown success: retry the
same key after recovery. Never generate a new attempt to recover a lost response.
No automatic rollback, refund or external dispatch is performed.

The outbox intents contain references/template/policy only. A future approved
worker resolves authorized recipients, deduplicates by record/template/policy,
and delivers after commit with its own retry/security policy. This foundation
does not claim notification delivery or database atomicity guarantees.

## Privacy, COD and production dependencies

Read projections expose only permitted action/outcome/timestamps; notes require
an explicit operations grant. Actors, assignment IDs, agent identities, contacts,
addresses, decision internals and proof metadata are never in public projections.
Agent histories are limited to their own records with public/provider visibility.
History is bounded; production pagination requires a reviewed checkpoint design.

COD is not implemented, even when a caller supplies BDT. Future approved COD work
needs expected/collected amount, collector, collection time/state, discrepancy
reason, immutable reconciliation history, financial authorization and retention.
Reuse existing BDT decimal-string contracts and ৳ formatting; no float arithmetic,
new currency, settlement, payment, commission or refund policy is introduced.

Production depends on stakeholder approval of outcomes/lifecycle, proof kinds and
retention/consent, agent permissions, cancellation/return decisions, notification
recipients, shared schema and transaction/locking design. Integration must verify
real concurrency, proof-consumption races, rollback, recovery and privacy on an
approved isolated database. Synthetic in-memory tests establish only orchestration
and contract behavior, not PostgreSQL durability, isolation or atomicity.

SRS mapping: 4.3 LOG-01/02/03/06/07, section 6 atomic lifecycle rules, sections
11/12 audit and privacy, AC-04/10/11. COD requirements remain conditional and
unimplemented. Prompt 37 coverage was reviewed and remains in regression tests.
Next recommended milestone: Vehicle and Driver Management; not started here.
