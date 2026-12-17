# Logistics tracking foundation

`createLogisticsTrackingService` in `src/lib/application/logistics-tracking.ts`
provides `lookup({ trackingReference })` and `transition(command)` without Prisma,
database access, routes, auth implementation, or notification transport. Domain
validation lives in `src/lib/domain/logistics-tracking.ts` and reuses the existing
actor, idempotency-key, lifecycle and event-integrity contracts. Booking and BDT
contracts remain unchanged. Both sectors remain coming-soon.

## Trusted composition

- Supply request-bound identity from shared authentication or a configured worker.
  Do not deserialize trusted identity, grants or policy from the request body.
- Supply an explicit approved lifecycle/integrity policy and version. No statuses
  or default public-access policy are supplied. The injected historical policy
  must validate the complete history, including the booking initial event.
  Policy evolution requires a reviewed historical-policy resolution design;
  do not silently reinterpret old events under an incompatible new policy.
- Authorization must check the exact record, actor, operation, requested target
  status and visibility. Provider membership, assignment and operations authority
  remain gateway responsibilities. Customer ownership and provider-record matching
  are also checked in the service. No new roles or permissions are introduced.
- Resolve the existing booking reference through the repository. No new random
  identifier is needed: event identity is shipment ID plus sequence. Booking's
  injected CSPRNG remains responsible for references with at least 128 bits of
  entropy. Reference syntax validation cannot prove randomness.
- Supply a clock and consistent snapshot/history adapters. Event retrieval occurs
  after authorization. Full histories are bounded by an injected limit (at most
  10,000 rows); over-limit or incomplete histories fail closed. Production paging
  needs a separately designed verified checkpoint/cursor contract.

## History and privacy

The history validator orders by sequence, collapses identical duplicate rows,
rejects conflicting duplicates/gaps/status inconsistencies, and verifies agreement
with the current shipment version/status. Recorded times cannot regress; event
times may arrive late but cannot precede creation or exceed their recorded time.
Timestamps require explicit timezone and at most millisecond precision.

Read responses expose only reference and permitted event statuses/timestamps.
Actors, customer/provider IDs, private addresses, contacts, notes, receipts and
internal events are excluded. Latest displayed status comes from the last visible
event, not the possibly confidential current shipment state. With no permitted
events, status is null and history empty. Public access requires an explicit
gateway grant, even for anonymous callers; authenticated-only deployment can
deny every public request.

Missing and denied shipments share TRACKING_UNAVAILABLE. Errors do not echo
payloads or dependency exceptions. These measures do not independently prevent
enumeration: future endpoints must enforce approved authentication/public access,
rate limits, abuse monitoring and appropriate timing/error controls. Never use
a reference alone as an authorization credential or add unrestricted list/search.

## Atomic persistence and retry obligations

Transition input includes reference, idempotency key, expected version/status,
target status, visibility and operational timestamp. Actor and recorded timestamp
come from trusted adapters. Scope is actor + shipment + fixed operation + key.
The canonical command binds expected version/status, target, visibility, event
time and policy version; generated recorded time is excluded so retries remain
stable. Every attempt including replay requires current authorization.

`commitTransition` must transactionally:

1. Recheck authorization/revision, actor scope, ownership and policy applicability.
2. Return an existing scoped receipt before attempting version mutation; the core
   checks envelope equality and acknowledgement on both early and raced receipts.
3. Compare the expected version/status, append the next immutable event, update
   shipment state/version, and persist its receipt together, or write nothing.
4. Enforce receipt-scope and shipment/sequence uniqueness; no overwritten history.
5. Return conflict/missing/denied without partial writes. An exception can mean
   unknown commit outcome; retry the same key, never generate a replacement key.

No automatic conflict retry invents a new expected version. A changed request
under the same key conflicts. Existing event visibility cannot be edited here.
Missing records are never recreated by tracking; retry after repository recovery.
Adapter and policy failures are generic and do not trigger rollback commands.

If status notifications are enabled later, extend the atomic command with reviewed
outbox intents and their deduplication/retention contract. This foundation does not
send notifications or claim to implement notification durability.

## Verification and limits

Focused synthetic tests use an in-memory adapter for history, privacy, duplicate
commands, lost responses and competing updates. They demonstrate orchestration
only, not real PostgreSQL locking, isolation, atomicity, durability or recovery.
Integration approval and database-backed adapter tests remain required before
production. Repository schema, shared DB-safety files, authentication, commercial
models, environment and Git hooks are not changed.

Next proposed milestone: Delivery Assignment System. It is not implemented here.
