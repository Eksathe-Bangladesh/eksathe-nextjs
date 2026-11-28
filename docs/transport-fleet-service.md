# Vehicle and driver management foundation

Panel 08 exposes a database-independent `createTransportFleetService` with
`save`, `get`, and `eligibility`. Isolated vehicle, driver and availability domain
modules reuse existing identifier, actor, timestamp, idempotency and measurement
contracts. Physical fleet records are not listings: no Listing, vehicle-details,
Request, Quote, Order, booking, assignment or delivery contracts are modified.
SRS v3.0 is a draft and does not approve the injected business policies.

## Management contracts

`save` accepts vehicle/driver kind, register/update action, record ID (null for
registration), expected version, idempotency key and a complete validated data
snapshot. Updates replace that snapshot under optimistic concurrency; they are
not unrestricted mass-assignment patches. Registration, availability, maintenance
and restrictions all require exact-change authorization. Client provider IDs,
roles, actors, generated IDs and timestamps are rejected.

Provider ownership/authorized control comes from the trusted authorization gateway.
Updates cannot transfer providers. The gateway must resolve shared authentication
membership, control agreements and privilege to clear restrictions/change license
metadata; provider equality alone does not establish those facts. No new roles,
owner-transfer workflow or external regulatory checks are implemented.

Vehicle policy injects registration format/case normalization and uniqueness scope
(global or provider), categories, passenger/cargo limits and whether any capacity
is required. Cargo reuses the Decimal(12,3)-compatible measurement validator;
unknown capacities are null, not fabricated. This does not approve Bangladesh
registration formats or capacity rules: examples in tests are synthetic.

Driver policy injects license format/case, permitted issuers and vehicle categories.
Only license number/issuer/validity interval is collected: no contacts, birth dates,
document images or unrelated personal information. Driver identity is the server
record ID; mapping to a shared User/driver login needs a later approved adapter.
Metadata checks do not verify legal license authenticity. New writes require a
currently valid license, with expiry exclusive. Expired existing records remain
readable to authorized users and are displayed unavailable. Renewal is needed
before further writes with an expired license; an emergency restriction override
is not silently invented here and requires a separately approved workflow.

## Scheduling semantics

All windows are normalized UTC half-open intervals `[start,end)`, with explicit
timezone and millisecond-or-less input precision. Start must precede end.
Adjacency is not overlap. Adjacent/overlapping available intervals can jointly
cover a request; gaps cannot. Empty availability means unavailable, never unlimited.
Blocked and maintenance windows are unioned logically by overlap checks.

An eligibility snapshot rejects unavailable/restricted vehicles or drivers,
maintenance flags/windows, blocked schedule overlaps, uncovered intervals, driver
category incompatibility and licenses not valid for the entire requested interval.
Same-provider compatibility is explicit injected policy. Future operations must
independently enforce any approved cross-provider control agreement. No workload
limits, transport booking, driver assignment, GPS or dispatch algorithm is added.

The application `eligibility` method authorizes both records and returns versioned
facts, not a reservation. Availability fields and schedule snapshots must be
loaded from authoritative data. Future booking/assignment must recheck versions,
eligibility and actual cross-booking conflicts in an atomic database transaction.
These pure overlap checks cannot prevent races or prove a slot remains available.

## Privacy and audit

Public access is denied unless an explicit read grant is returned. Public grants
cannot request private fields or history. Projections exclude registrations,
license metadata, notes, schedules, provider identity and audit actors unless
separately granted through a nonpublic context. No contacts/documents are stored.
Authenticated private retrieval is still authorized per record; missing and
unauthorized records share FLEET_UNAVAILABLE. IDs are not credentials. Future
endpoints need approved access/rate-limit/enumeration controls.

Every successful write proposes an immutable versioned audit snapshot with actor,
authorization revision and policy version. Private histories and canonical receipt
payloads contain license/operational data: restrict storage, retention, logging,
exports and backup handling. No retention duration or automatic purge is assumed.
History reads require a complete version-consistent bounded stream. Historical
policy evolution must preserve validation/canonicalization of previous versions;
do not reinterpret old records with incompatible current policies.

## Idempotency and production persistence

Receipts are scoped by trusted actor, provider, fixed operation and key. The
canonical request binds entity kind/action, target ID, expected version, policy
version and normalized data. Generated ID/time are excluded. Every retry requires
current authorization; successful historical receipts can replay before license
freshness checks because replay does not create another driver. Changed payloads
conflict. Lost responses recover with the same key.

The repository must atomically reauthorize exact proposed changes, enforce
provider ownership and canonical registration uniqueness, compare record version,
write record and append audit and receipt, or write none. Concurrent same-key
commands return the winning receipt; distinct keys cannot bypass the registration
constraint. Updates changing registration must enforce uniqueness too. The
configured uniqueness scope and normalization must remain stable or undergo an
approved data migration. Secure ID generation and unique constraints are required.
No adapter is included; no real database uniqueness/atomicity is claimed.

## Verification and stakeholder decisions

Synthetic in-memory tests cover validation, license expiry, maintenance, scheduling,
permissions, privacy, retries, version races, failure/lost-response recovery and
immutable histories alongside existing Logistics regression tests. They do not
establish database durability, transaction isolation or cross-booking uniqueness.

Required decisions: provider control and driver/User association; registration
format/normalization/uniqueness scope; license issuer/expiry and external verification
policy; supported categories/capacities; availability and maintenance ownership;
cross-provider eligibility; emergency restrictions; privacy/retention; schema and
transaction design. Database adapters and authorized integration/concurrency tests
are prerequisites to production. Existing BDT/৳ financial contracts are unchanged;
no pricing or financial operation is introduced.

SRS coverage: section 5.2 TRN-04/05 vehicle/maintenance foundation, sections 5.1
TRN-02 and 5.2 TRN-02 eligibility/overlap primitives, sections 11/12 model boundaries
and security, NFR-03 consistency. Booking and trip assignment remain future work.
Next recommended milestone: Transport Booking & Trip Lifecycle. Prompt 40 is not
started by this implementation.
