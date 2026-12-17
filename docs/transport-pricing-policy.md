# Transport pricing and financial foundation

This database-independent foundation provides versioned, approval-bound
contracts for transport pricing and related financial records. It supplies no
commercial rates, category taxonomy, commission percentage, cancellation fee or
default policy. A trusted server adapter must load the policy and its approval;
request data cannot establish approval or authorization.

## Pricing policy

An exact goods-category and vehicle-category pair selects a rule with a base and
minimum fare, distance pricing, weight pricing, delivery fees and additional
charges. Distance is expressed in kilometres and goods weight in kilograms.
Rates may be per unit or use contiguous, unbounded progressive or single-tier
slabs. The versioned calculation policy explicitly selects the formula, whether
dimension charges are summed or combined by maximum, minimum-fare basis, and
rounding rule. Monetary inputs reuse the Logistics BDT decimal-string contract;
calculation uses integer arithmetic and rounds products per component or slab
before exact addition. The resulting fare snapshot records policy and
calculation revisions, measurements, component amounts and charge lines.

Charge definitions have an enable flag, category and measurement applicability,
calculation method, BDT amount/rate, effective interval, policy revision and
approval status. Duplicate charge codes, stale revisions, enabled unapproved
charges and invalid applicability intervals fail validation. Configuration
contracts cover policy create/update/review/approval/activation and immutable
version-history persistence. They do not implement an Admin Panel or a runtime
repository.

## Provider quotations

An enabled provider constraint binds a provider to a specific policy version and
revision, effective interval, permitted adjustment fields, and BDT min/max
bounds. Submitted proposals must match configured category pairs, the exact
policy revision, allowed adjustment rules and every configured bound. Approval
returns a frozen proposal snapshot; rejection requires a reason. The trusted
authorization adapter and atomic persistence layer must recheck policy and quote
ownership at commit time.

## Quote requests and acceptance

The transport quote service accepts customer-owned booking requests and resolves
an approved pricing policy plus its trusted approval. It records a system
estimate when the pricing mode permits one; a confirmation-required rule keeps
the request pending without displaying a fabricated amount. Expiration comes
from an injected expiry policy. Providers submit bounded proposals against the
request's exact policy revision, and an actor with the injected approval grant
approves or rejects them. The foundation does not select which authority may
receive that grant. Rejection requires a reason.

Customer acceptance requires quote ownership, a nonexpired quote, an allowed
state and a fresh matching pricing-policy/calculation revision. Acceptance
stores an immutable itemized BDT snapshot. Its distinct price lines must sum
exactly to the total, including any minimum-fare adjustment, so base fare,
transport fees and additional charges are not added twice. Idempotency receipts
bind actor, action, key and canonical payload; repository commits must atomically
claim the receipt, compare the expected version, append audit history and save
the quote. Lost-response retries return the same result; competing acceptance
commands at one version conflict. Customer, provider and operations reads use
separate allowlisted projections and record-level authorization.

The quote service is a database-independent application contract. Trusted
identity, authorization, pricing/expiry policy resolution and atomic repository
behavior are injected; no approval authority or commercial terms are embedded.

## Commission and cancellation

Commission policies bind to a pricing-policy revision and select an explicit fare
basis, rounding rule, and either a percentage in integer basis points or a fixed
BDT amount explicitly marked as permitted. A calculated transaction record
includes the transaction reference, policy revision, basis amount and commission.
No percentage or basis is selected by this foundation.

Cancellation rules match timing, booking and trip stages, reason code and
responsible party. A rule must be approved and match exactly one case; otherwise
the decision fails closed. Exceptions carry an approval reference. A returned
cancellation charge code must refer to an enabled, approved charge in the
matching pricing-policy revision. The contract does not impose a fee or decide
liability.

## COD, settlement and persistence

COD records require delivery confirmation, transaction and collection references,
expected and collected BDT amounts, a commission deduction, policy revision,
idempotency key and expected version. Exact subtraction yields provider payable;
an expected/collected difference is retained as a reconciliation discrepancy.
Reconciliation and settlement status changes append immutable, reasoned history
entries and require action-specific grants plus an injected transition policy.
Marking a discrepancy `CORRECTED` requires an opaque correction-record reference;
the foundation records that reference without rewriting the collected amount or
executing the external correction.
Allowlisted projections expose only fields permitted for customer, provider,
finance or operations audiences.

`TransportFinancialRepository` defines the atomic boundary: adapters must enforce
scoped idempotency and transaction uniqueness, payload-fingerprint conflict
detection, fresh authorization, optimistic version checks, append-only audit
records, and all-or-none persistence. A retry after an unknown response must use
the same actor/scope/key and payload. The pure
contracts do not provide a storage adapter, database integration, payment
processing, bank transfer, wallet operation, refund or settlement execution.

## Decisions and integration still required

Stakeholders must approve the actual rates, categories, charge applicability,
measurement source, pricing formula, rounding and minimum-fare basis, provider
adjustment bounds, commission basis/rate, cancellation rules and exception
governance. Production adapters must supply trusted approvals and authorization,
persist immutable snapshots atomically, and define quote/booking and accounting
integration. No financial transfer is performed by this foundation.

## COD collection and provider settlement

`createTransportCodSettlementService` records a COD collection only against a
trusted confirmed-booking and delivery-confirmation link and a delivery-agent
grant. Expected and collected amounts, commission-policy revision, pricing
revision, provider payable, references and append-only events are captured in
an immutable BDT snapshot. Short, partial and excess collections keep the
original amounts and produce discrepancy records; reconciliation appends a
correction reference and correction amount without rewriting collection data.

Settlement batches are prepared per provider from the records and eligibility
statuses allowed by an injected approved policy. Partial settlement is accepted
only when that policy permits it. Success and failure instructions are records
only; the foundation does not send money. Repository adapters must enforce
atomic scoped idempotency, per-booking collection and transaction uniqueness,
version compare-and-swap, receipt recovery and append-only audit history.
Audience projections are field allowlists. Trusted booking/delivery linkage,
commission policy resolution, settlement eligibility, authorization, storage
and reconciliation sources remain integration dependencies; commercial rates
and settlement execution are not defined here.
