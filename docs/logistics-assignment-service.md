# Delivery agent assignment foundation

`createLogisticsAssignmentService` provides `assign(request)` for explicit assign
or reassign actions, and `get({ shipmentId })` for current/history projections.
This is Panel 07 application logic only: no routes, persistence adapter, auth
implementation, dispatch algorithm, database changes or notification transport.
Existing booking/tracking contracts, BDT boundaries and coming-soon sectors stay
unchanged. SRS v3.0 is a draft, not evidence of approved operational policies.

## Composition and policies

Inject a request-bound shared-auth identity adapter, exact-operation authorization
gateway, eligibility gateway, repository, clock, secure unique assignment-ID
generator, and an approved versioned assignment/notification policy. No actor,
role, authorization, assignment ID or server timestamp is accepted from input.
SYSTEM actors reuse the existing service allowlist validator. Authorization must
check shipment ownership/scope and the exact proposed agent/action/reason.

Eligibility independently verifies agent identity, verification, availability,
service-area compatibility and shipment eligibility. Its returned facts must bind
the requested agent/shipment and policy version. The injected status allowlist
supplies eligible shipment states; no statuses, service areas or workload limits
are invented. Missing or malformed policies/facts fail closed. Revisions must
cover mutable permission and eligibility facts and be rechecked at commit.

An empty notification list must be an explicit approved policy. Intents identify
customer, provider, new agent or (for reassignment only) previous agent and template.
They contain no contacts, addresses or reason text. Dispatch occurs elsewhere,
after commit, with deduplication by assignment/action/recipient/template/policy.

## Immutable stream and atomic persistence

Assignment version is independent of the shipment tracking version. Version zero
has no active assignment. Initial assignment appends version one; reassignment
requires a nonblank bounded reason, a different agent and a previous-assignment
link. Latest record is active. Previous records are never edited; supersession is
derived from the next link. Release/cancellation and lifecycle synchronization
need separately approved contracts and are not implemented here.

No shipment status or tracking version is changed by this service. Tracking and
assignment repositories must still coordinate concurrency: commit compares BOTH
shipment version/status and assignment version/current pointer, and revalidates
the authorization and eligibility revisions in the same atomic boundary.

The future repository must commit the assignment, immutable audit event, active
pointer/version, receipt and notification intents together or write none. Enforce
unique assignment IDs, one current pointer per shipment, sequential stream
versions, and unique actor/shipment/operation/key receipt scope. Same-key races
return the existing receipt before attempting assignment CAS. Do not partially
retire an old assignment before a new assignment commits. New ID collisions fail
without writes and can be retried with the same key.

The request envelope binds action, agent, expected shipment/assignment versions,
reason and policy versions. Generated identifiers and time are excluded. It may
contain sensitive reason text: protect receipt storage, retention and logs. No
secret management or persistence fingerprint implementation is supplied.

Replay always reauthorizes but returns an existing immutable acknowledgement
before checking new-work eligibility. An agent becoming unavailable must not
cause a completed command to execute twice. Changed payload conflicts. A lost
commit response is recovered with the same key, not a new command/key. No
automatic rollback or dispatch is attempted.

## Reads and privacy

The gateway supplies action-bound projection grants, not new authentication roles.
Public projections can reveal only explicitly granted assignment presence.
Customer projections can reveal presence/time, with an additional owner check.
Agent grants must bind authenticated user to the currently assigned agent; their
history excludes other agents and never contains reasons or actor information.
Operations receive only explicitly requested/granted fields. Public/customer
attempts to widen the privacy ceiling fail closed. No projection includes private
addresses or contacts; operational reason text is available only if specifically
granted and must be treated as sensitive.

Missing and unauthorized records use ASSIGNMENT_UNAVAILABLE. IDs are not access
credentials. Production endpoints still require approved access policy, rate
limits and enumeration controls. No public endpoint is added. History reads must
be consistent with the resolved assignment version; a concurrent change must
fail/retry, never return a mixed snapshot. Full history is bounded by an injected
limit; future pagination requires a verified cursor/checkpoint design.

## Verification and approval boundaries

Synthetic in-memory tests cover assignment/reassignment, eligibility rejection,
permissions, history integrity, privacy, retries, competing commands, audit/outbox
consistency and failures. They do not prove PostgreSQL transaction isolation,
durability or rollback behavior. Production integration needs a separately
approved schema/adapter, policy ownership, actor-to-agent mapping, revision and
locking strategy, retention and notification worker, followed by database-backed
integration/concurrency/security tests.

Traceability: SRS section 3 record-level permissions; 4.2 LOG-01 eligible-agent
assignment/reassignment with reason/audit; sections 10.1/11 transactional critical
writes; section 12 privacy/audit; NFR-03 consistency. Full operations UI, search,
delivery attempts and proof/COD workflows are not supplied by this milestone.
