# Transport booking and trip foundation

## Scope and architecture

PROMPT 40 adds pure domain contracts and `createTransportBookingService` with
`execute(command)` and `get(bookingId)`. It introduces no route, database adapter,
authentication system, schema or financial model. Existing PROMPT 35–39 files
remain unchanged. SRS v3.0 is a Final Draft for Stakeholder Approval. Its Transport
scope is Panel 08; the prompt's Panel 13 label does not rename or activate a sector.
Both Mobility sectors remain COMING_SOON.

The aggregate is a proposed transport extension of an authorized marketplace
Listing/Request, not a replacement for marketplace Request/Quote/Order or Logistics
Shipment booking. A future gateway must route only Transport requests here.
Request-to-booking cardinality and persistence mapping require group approval.
For a non-null request, the synthetic adapter demonstrates one booking per request;
this is an explicit adapter example, not a finalized shared-model constraint.

New files separate journey/lifecycle rules, trip identity, reservation eligibility,
application orchestration, synthetic tests and this integration guide.

## Commands and dependencies

Every command supplies domain, action, expected aggregate version, idempotency key,
and nullable bookingId/listingId/requestId/journey/quote/reservation/reason fields.
Only creation supplies listingId/requestId; only create/update supplies journey;
only accept-quote supplies a quote ID/version; only reserve supplies vehicle ID,
driver ID and requested expiry. Unknown fields and caller ownership claims fail.
The clock, identifiers, policies, identity, authorization, pricing, fleet facts,
evidence and repository are injected. No external service is called by this core.

Identity must come from request-bound shared authentication or an allowlisted SYSTEM
worker context. The authorization gateway must inspect the exact command and load
independent listing, request, provider membership, booking ownership, assignment,
commercial rules and policy approvals. It must authorize reservation expiry as well
as vehicle/driver choices, volume and permitted operations. Neither an `approved`
literal nor an environment variable establishes stakeholder approval.

Secure IDs/references need a server CSPRNG (references at least 128 bits of entropy),
uniqueness constraints and collision handling. Syntax validation cannot prove
entropy. A reference is never an authentication credential.

## Booking and trip lifecycle

Operation names are fixed; persisted status names and transitions are injected.
Booking supports creation, update, submission, review, quote acceptance,
confirmation, rejection, cancellation, expiration, reservation/release/expiration
and trip creation. Trip supports confirmation, preparation, pickup initiation,
pickup confirmation, departure, in-transit updates, arrival, delivery confirmation,
completion, cancellation and operational exceptions. Rules explicitly specify
quote/reservation/reason/evidence requirements, release behaviour and notification
templates. No production transition map or cancellation/refund policy is supplied.

Booking and trip statuses remain independent from Shipment. No Shipment state is
written. Every command increments the aggregate version and appends a minimal audit;
trip operations also advance the trip version. After a trip exists, independent
booking mutations fail closed to prevent contradictory cancellation/release.
Journey edits are denied after any reservation/trip and invalidate accepted pricing.
Historical policies must be immutable; history currently requires the compatible
current policy version. Future version dispatch/pagination needs separate review.
The configured history bound rejects further writes rather than creating unreadable
history. Exception reasons are restricted audit data, never notifications.

## Reservation and scheduling

Intervals are normalized UTC half-open `[start,end)`; adjacent intervals do not
overlap. A conflicting active reservation for either resource rejects selection.
Released and expired holds do not block; expiration is effective from the injected
clock even before explicit expiration processing. No timer/background worker exists.
Reservation expiry is caller-requested but must be authorized by the gateway;
there is no invented hold duration. A trip requires a reservation lasting through
the requested journey end. Progress after expiry fails closed; cancellation and
exceptions remain policy-authorized. Overrun/extension policy is not invented.

Fleet validation reuses PROMPT 39 vehicle, driver and scheduling functions. It checks
category, passenger/weight capacities, licence window, availability, maintenance,
blocked periods and provider compatibility. Trip creation/progress recheck Fleet.
The existing Fleet contract has no cargo volume capacity: the trusted fleet gateway
must return explicit volume approval. Unknown capacity is never assumed sufficient.
Fleet revisions and versions travel to commit for atomic revalidation. Availability
queries are advisory; actual exclusion requires a transactional database adapter.

## BDT pricing

The caller supplies only a quote ID/version, never an amount or snapshot. The
trusted pricing gateway resolves an accepted, unexpired quote tied to the booking,
returns a stable calculation, approved transport fee and approved named charges.
The existing versioned Logistics snapshot and BDT decimal-string helpers are reused.
Addition uses integer poisha internally; no floating-point money arithmetic occurs.

Adapter composition must explicitly establish that snapshot `amount` is the base
excluding the separately supplied fee/charges. Total is base + transport fee +
approved charges, calculated exactly; never split or double-count an existing total.
This is a proposed integration contract requiring financial/shared-platform review,
not a change to existing Quote/Order semantics. No charges are generated by default.
The future authorization/commit boundary must recheck accepted quote version,
ownership, expiry, pricing revision and immutability before confirmation. Existing
`formatBdtMoney` supplies the ৳ display. Payments and settlement remain out of scope.

## Tracking and proof integration

Evidence-requiring trip rules need a separately approved versioned linkage policy
and trusted evidence resolver. It binds booking, trip, Shipment, customer/provider,
revision, tracking policy/history and optional verified delivery proof. Existing
`orderTrackingHistory` and `validateDeliveryProof` perform validation; this module
does not implement OTP/photo/signature verification or synchronize Shipment status.
The gateway must establish the approved booking-to-Shipment relation and assigned
delivery-agent/attempt relation. A driver is not implicitly a delivery agent.

Proof must be authorized, unused, valid and unexpired. Commit must atomically compare
and consume its revision with the trip audit; otherwise reuse protection is absent.
Evidence snapshots contain private metadata and must never enter public responses,
notifications or logs. Pickup proof and warehouse handover are not implemented here.

## Authorization and privacy

No public projection exists. Missing and unauthorized records return the same
generic unavailable result. Customers are checked against trusted actor IDs;
provider grants must match record scope and gateways must check provider membership.
Driver grants bind authenticated user to the assigned driver and permit only granted
trip operations/reads. Driver reads exclude pricing and non-trip history. Only an
operations grant can include private reason notes. Read responses omit customer,
provider and actor identities, licence data, proof details and raw receipt material.
Authorized journey reads contain private addresses; never cache them publicly.
The gateway must limit which trip details each driver may see and endpoints need
rate limits, safe cache headers and enumeration controls. No endpoints are added.

## Atomicity, idempotency and notifications

Receipt scope is actor + transport operation namespace + key. The versioned canonical
envelope binds normalized command, policy versions and owner/provider facts, excluding
generated IDs and clock. It contains private input: encrypt/restrict storage and
approve retention; do not log it or call it a cryptographic fingerprint. Same-key
replays require fresh authorization, then return the existing result before mutable
eligibility checks. Payload changes conflict. Retry unknown outcomes using the same
key; no automatic rollback, fee, notification send or new booking is attempted.

The future repository must atomically:

1. Return an existing receipt before CAS, while enforcing current authorization.
2. Recheck authorization, pricing, Fleet and evidence revisions and expiry.
3. Compare aggregate version and resource state; enforce approved business-request,
   reference/ID/receipt uniqueness and resource interval exclusion for both resources.
4. Persist booking/trip/reservation changes, append-only audit, proof consumption,
   receipt and notification intents together or write none.

Reservation reads alone cannot prevent races. The synthetic adapter demonstrates
CAS and overlap checks, not PostgreSQL locking/isolation/durability. Real adapters
need transaction/concurrency/crash recovery testing on a separately approved database.
Notifications are approved template intents containing references/sequence/policy,
not addresses or notes. A future outbox worker resolves authorized recipients,
deduplicates, retries and records failures after commit. No worker or transport exists.

## Decisions, traceability and next integration

SRS mapping: section 5.1 TRN-04 (reference/schedule), TRN-06 (journey/load input,
partial: contacts/UI remain shared integration), TRN-07 (duplicate submission);
section 5.2 TRN-01 (eligible assignment), TRN-03 (authorized trip states), TRN-05
(maintenance exclusion), TRN-08 (assignment history); sections 6, 11, 12 and NFR-03
(atomicity, privacy, consistency contracts). Duplicate TRN identifiers retain their
subsection context. Full UI/search, incident resolution and shared persistence are
not claimed complete.

Group decisions: lifecycle/status rules; request cardinality; permitted role and
provider/driver mappings; contact/special-load requirements; capacity/volume approval;
reservation expiry/overrun/cancellation; pricing basis/fees; Shipment evidence linkage
and agent mapping; proof retention/consent; outbox recipients; history/receipt retention;
shared schema and transaction/reviewer ownership. Recommendations are not approvals.

API/server-action composition, UI forms and detail screens, schema/migrations, shared
authorization adapters, notification workers and production database tests are future
work. Integrate only after review; keep sectors COMING_SOON. No shared models change
in this milestone. Recommended next milestone: **Pickup Proof & Warehouse Handover**.
PROMPT 41 is not started.
