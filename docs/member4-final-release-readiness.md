# Member-4 (Panel 13) — Final Release Readiness & Handover

Prompt 65 close-out for `feature/member-4-transport-pricing`.
Workspace: `C:\Users\Snake210\AppData\Local\Temp\eksathe-prompt43b-transport-pricing`

This document separates three different readiness levels that are often
conflated. They must not be merged into one percentage.

| Level                      | Verdict                                           |
| -------------------------- | ------------------------------------------------- |
| A. Member-4 implementation | Complete within independently testable scope      |
| B. Test / integration      | Strong; listed HTTP-journey gaps remain           |
| C. Production deployment   | **Not ready** — external adapters/policies absent |

---

## 1. Implemented features (cumulative, Prompts 43b–65)

- Transport pricing domain: distance/weight/cargo/additional rules, vehicle
  classes, deterministic quote calculation snapshots (`pricing_v1`).
- Booking lifecycle service + Prisma persistence, idempotent commands,
  optimistic versioning, audit/receipt append-only records.
- Provider quotation flow: request → provider submission → operations review
  → customer accept/expire, single ACCEPTED quote per booking enforced in DB.
- Fleet: vehicle/driver registration, driver associations, identity/service
  areas, capacity validation, assignment + trip reservation conflict guards.
- Pickup/delivery evidence: single-use evidence consumption, OTP verification
  records (hashed, expiring), tracking events, receiver confirmation paths.
- Warehouse handover: creation, receiving/inspection quantities, discrepancies,
  custody transfer, acknowledgement, outbox + audit history.
- Goods complaints: full policy-driven lifecycle (categories, deadlines,
  duplicates, actions, references, evidence modes) — see §7.
- Finance: quote-snapshot payments, COD collection, provider earnings,
  settlements, refunds (single reversal), reconciliation and discrepancy
  resolution; BDT only; production gateway registry intentionally empty.
- Cross-panel integration: marketplace order/request, agriculture service
  request, and marketplace listing references resolved fail-closed by owner.
- Notifications: persisted intents with canonical en/bn templates, idempotent
  dispatch, bounded retries, worker endpoint (§5).
- Frontend: localized (en/bn) transport dashboard for customer, provider,
  driver, operations, and finance roles at 360–1920px.

## 2. Architecture overview

- **Routes** (`src/app/api/transport/**`, 45 route files): thin adapters over
  server services; mutation origin checks in `transport-http.ts`;
  `Cache-Control: private, no-store` on responses.
- **Server composition** (`src/lib/application/transport-*-server.ts`):
  session-bound actor resolution (`auth.api.getSession`), staff-grant checks,
  policy loading from `platform_settings` (fail-closed when missing/invalid).
- **Domain services** (`src/lib/application/transport-*.ts`,
  `goods-complaints.ts`): pure command handling, idempotency receipts,
  optimistic concurrency, audit appends inside the same transaction.
- **Persistence adapters** (`*-prisma.ts`): Prisma repositories; Serializable
  transactions for quote acceptance, evidence consumption, and warehouse
  handover where exactly-one-winner semantics are required.
- **Finance engine** (`transport-finance-engine.ts`): gateway abstraction with
  HMAC callback verification contract; test doubles exist only in tests —
  the production registry (`transport-finance-gateway.ts`) is empty by design.
- **Notifications** (`transport-notifications.ts`): outbox-style intents
  enqueued inside business transactions, dispatched synchronously on the happy
  path and by the worker endpoint for retries (§5).

## 3. Database models and migrations

29 migrations total in `prisma/migrations/`; the 10 Member-4 migrations are
listed in `docs/member4-staging-migration-preflight.md`. Verified on the
isolated cluster: `prisma migrate status` = up to date (29/29), schema valid.

Key tables (45 `transport_*` tables): booking records/audits/receipts,
quote records/audits/receipts, fleet records, driver associations (+audits/
receipts), service areas, trips, reservations, evidence (+audits/receipts),
OTP verifications, tracking events (+receipts), warehouse handovers/receivings/
events/outbox/receipts, goods complaints (+audits/receipts), payment records/
transactions, COD collection records, provider settlements/allocations,
refund records, finance ledger/audits/reconciliations/discrepancies,
financial receipts/verifications, notification intents.

## 4. API inventory

45 route files under `src/app/api/transport/`: bookings (create/list/get,
trip, pickup, pickup/confirm, delivery, evidence, evidence/otp, tracking,
cod, finance), quotes (request/list/get, accept, review, expire, history),
fleet (vehicles, drivers, assignments, associations, `[id]`), service-areas,
estimate, earnings, payments (initiate/list/get, verify, cancel, refunds,
history), settlements (prepare/list, `[id]/verify`), reconciliation,
discrepancies (+`[id]/resolve`), warehouse (create/list/get, receiving),
complaints (create/list, `[id]`, `[id]/operation`, `[id]/history`), and
**new in P65**: `POST /api/transport/notifications/dispatch` (worker, §5).

## 5. Notification architecture & scheduler status

- Intents: `transport_notification_intents`, unique
  `(recipient, resourceKind, resourceId, template, sequence)`; enqueued inside
  the originating business transaction (booking, quote, warehouse, complaint,
  finance, evidence events).
- Dispatch: creates `Notification` + `en`/`bn` translations; attempts bounded
  at 3 → terminal `FAILED`/`DISPATCH_FAILED`; worker claims rows
  `PENDING → PROCESSING` with guarded `updateMany` (concurrent-worker safe);
  stale `PROCESSING` (>5 min) reclaimed.
- **Scheduler-ready entry point (new in P65):**
  `POST /api/transport/notifications/dispatch?limit=<1..500>`
  with `Authorization: Bearer <TRANSPORT_NOTIFICATION_WORKER_SECRET>`.
  - Secret unset → `503 CONFIGURATION_UNAVAILABLE` (fail-closed).
  - Missing/wrong token → `401` (constant-time digest comparison).
  - Invalid limit → `400`. Success → `{ok:true, sent, failed}`, `no-store`.
  - Unit-tested (`transport-notifications.test.ts`) and verified over HTTP in
    `member4-workflows.spec.ts`.
- **Not claimed:** no in-repo scheduler/cron/queue runtime exists. An external
  platform scheduler must call the endpoint on a schedule. Until then, dispatch
  still happens synchronously on the happy path; the worker covers retries.

## 6. Frontend page inventory

`src/app/[locale]/dashboard/transport/page.tsx` (customer/provider/driver/
operations/finance workspaces) + `src/app/[locale]/dashboard/transport/finance`
page. Components in `src/components/transport/`: booking form/table, quote
request/provider/accept/review forms, fleet registration, assignment
management, driver workspace, delivery evidence workspace, trip progress,
warehouse workspace, complaint form/workspace, finance summary/workspace.

P65 fix: the dashboard listed notifications but had **no mark-read control**.
Added `markTransportNotificationReadAction`
(`src/app/actions/transport-notifications.ts`, scoped `updateMany` by
`id + userId + readAt IS NULL` — recipient isolation) and a localized
“Mark as read” button per unread notification (`transport.integration.markRead`
in en/bn). Verified by authenticated browser test (badge clears).

Responsive: authenticated runs at 360/390/1024/1440 (en) + 1440 (bn);
fixture suite covers 360/390/768/1024/1440/1920 × en/bn with overflow asserts.

## 7. Authentication and authorization model

- Better Auth email/password sessions; every API route resolves the actor
  server-side; UI hiding is never treated as authorization.
- Customer: own bookings/quotes/complaints only (cross-customer reads denied).
- Provider: own fleet/assignments/quotes; provider profile must be `APPROVED`
  and match the booking provider for complaint audience resolution.
- Driver: assigned trips only; revoked/expired associations block COD/evidence.
- Operations: `OPERATIONS` staff grant (scope `transport`) or `super_admin`;
  complaint review/approve/reject/close, quote review.
- Finance: `FINANCE` staff grant; settlements, refunds, reconciliation.
  Operations and finance grants are separate permissions — neither implies
  the other.
- Mutations require same-origin (`NOT_ALLOWED` 403 otherwise); idempotency
  keys + expected versions prevent replay/stale writes; amounts are always
  re-derived server-side from quote snapshots (forged amounts rejected).

Complaint authorization (verified E2E in P65): owner=complainant, provider=
booking provider, operations=staff grant. The complainant attempting
`approve-resolution` is rejected; a non-party driver cannot list the complaint.

## 8. Cross-panel integration contracts

`src/lib/application/transport-integration.ts`: resolves
`marketplace_request` (buyer), `order` (buyer), `agriculture_service_request`
(request owner; integer IDs), `marketplace_listing` (provider user) references
fail-closed (`NOT_FOUND` / `NOT_ALLOWED` / `UNSUPPORTED`). Booking creation
validates the optional cross-panel request before persisting. Panel numbers
are not defined in repo docs; contracts are taken from domain code only.

## 9. Production configuration requirements (owner must supply)

Nothing below was invented or seeded into production-shaped config. All items
fail closed until supplied by the project owner:

| Area                   | Required                                                                                          | Current state                                      |
| ---------------------- | ------------------------------------------------------------------------------------------------- | -------------------------------------------------- |
| Online payment gateway | Approved provider adapter + credentials, HMAC callback contract (≤900s freshness, unique receipt) | Registry empty; initiation → `GATEWAY_UNAVAILABLE` |
| COD verification       | Approved provider/verification contract                                                           | Fail-closed                                        |
| Settlement provider    | Approved payout adapter + credentials                                                             | Fail-closed                                        |
| Finance policy         | `transport.finance.policy` owner values (fees, windows)                                           | Absent in prod-shaped DB                           |
| Complaint policies     | Owner-approved `goods.complaint.*` values                                                         | Absent; test fixtures exist only for isolated DB   |
| OTP SMS                | SMS provider + templates + sender                                                                 | Not implemented; no real SMS sent                  |
| S3 storage             | Bucket, credentials, endpoint (`S3_*`)                                                            | Test adapter only; live S3 unverified              |
| Notification scheduler | External cron/queue calling §5 endpoint + `TRANSPORT_NOTIFICATION_WORKER_SECRET`                  | Endpoint ready; no runtime configured              |
| Booking/route policies | `transport.booking.*`, route-distance/pricing policies for HTTP booking/quote journeys            | Absent in isolated DB (see §12 gaps)               |

## 10. Test results (Prompt 65, actual)

| Check                                            | Result                                                     |
| ------------------------------------------------ | ---------------------------------------------------------- |
| `bun run typecheck`                              | exit 0                                                     |
| `bun run test:unit`                              | **1214 pass, 0 fail** (57 files)                           |
| `bun run test:integration` (isolated PG 5433)    | **33 pass, 0 fail** (8 files)                              |
| Playwright `member4-authenticated`               | 7 passed                                                   |
| Playwright `member4-browser` (fixtures)          | 8 passed                                                   |
| Playwright `member4-workflows` (new)             | 3 passed                                                   |
| `bun run build` (`NEXT_DIST_DIR=.next-build-65`) | exit 0; `/api/transport/notifications/dispatch` present    |
| `bunx prisma validate`                           | exit 0                                                     |
| Targeted `oxlint` (P65 files)                    | exit 0                                                     |
| Targeted `oxfmt --check` (P65 files)             | exit 0 after format-fix                                    |
| `git diff --check`                               | exit 0 (LF→CRLF warnings only)                             |
| Graphify update                                  | exit 0 — **7,152 nodes / 17,972 edges**; 0 `.next` sources |

Repo-wide `lint:check`/`fmt:check` still fail on pre-existing vendored/other-
member files (`.opencode/skills/impeccable` etc.) — unchanged by this prompt;
P65-changed files are clean (table above).

New P65 tests: notification worker auth/limit/stale-claim unit tests (5),
complaint fixture validator tests (3), PostgreSQL worker concurrency/stale/
limit integration tests (4), authenticated Playwright workflows (3):
mark-read badge clearing, full complaint journey (submit → review → assign →
findings → propose → reject → propose → approve → closed, plus forbidden
self-approve and driver isolation), worker-endpoint fail-closed behavior.

## 11. Screenshots

`test-results/member4-auth/customer-en-360.png`, `customer-bn-1440.png`,
`provider-en-390.png`, `driver-en-390.png`, `operations-en-1024.png`,
`finance-en-1440.png`, `customer-mark-read.png` (new).

## 12. Known limitations & unverified HTTP journeys

- **Workflow A (booking→quote→accept over HTTP)** not exercised end-to-end:
  booking creation requires booking/route-distance policy rows that do not
  exist in the isolated DB. Service/PG-level coverage exists from P62–63.
- **Workflow B (fleet/assignment over HTTP)** not exercised via API in P65;
  seeded fleet/association data + earlier service tests cover the logic.
- **Workflow C (evidence/OTP over HTTP)** not exercised: needs storage
  adapter + OTP dispatch. Test storage ≠ live S3 verification.
- **Workflow D (warehouse over HTTP)** not exercised in P65; service-level
  coverage from earlier prompts (single handover/trip, outbox).
- Finance success paths are verified at service/PG level with test doubles
  (P62); no HTTP payment journey because the production registry is empty
  by design. Missing-adapter fail-closed behavior **is** verified over HTTP.
- Complaint duplicate policy (`ACTOR_CATEGORY_BOOKING`) allows one open
  complaint per actor+category+booking in the test fixture; rerunning the
  E2E journey needs a different category (spec rotates by timestamp).
- Isolated test DB incident (P65): runtime subdirectories (`pg_notify`,
  `pg_stat`, …) were missing from the data dir, causing startup failure;
  recreated empty and recovered (data verified: 109 tables, migrations
  intact). Production analogue: include data-dir integrity checks in
  staging pre-flight (§9 of the pre-flight doc).

## 13. Deployment instructions

1. Provision production policies/adapters per §9 (owner decisions).
2. Run `docs/member4-staging-migration-preflight.md` against staging
   (read-only) — duplicate `storage_key` check is blocking for migration 6.
3. `bunx prisma migrate deploy --config prisma7.config.ts` on staging, then
   `migrate status` must report up to date.
4. Set `TRANSPORT_NOTIFICATION_WORKER_SECRET` and schedule
   `POST /api/transport/notifications/dispatch?limit=100` externally.
5. Run integration + Playwright suites against the staging-shaped DB.
6. Only then promote toward production with a fresh backup + restore test.

## 14. Requirement scores (original 12, rubric-strict)

Rubric: 0 none · 1 foundation · 2 persistence/service · 3 authorized API +
frontend · 4 end-to-end verified workflow.

| #   | Requirement                                     | P64 | P65   | Evidence for change                                                                                                                                    |
| --- | ----------------------------------------------- | --- | ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1   | Provider, vehicle, driver profiles              | 3   | 3     | —                                                                                                                                                      |
| 2   | Vehicle types, capacity, service areas          | 3   | 3     | —                                                                                                                                                      |
| 3   | Pickup/destination addresses                    | 3   | 3     | —                                                                                                                                                      |
| 4   | Scheduling and quotations                       | 3   | 3     | —                                                                                                                                                      |
| 5   | Distance/weight/cargo/additional pricing        | 3   | 3     | —                                                                                                                                                      |
| 6   | Driver/delivery assignment                      | 3   | 3     | —                                                                                                                                                      |
| 7   | Pickup evidence                                 | 3   | 3     | —                                                                                                                                                      |
| 8   | Movement/delivery tracking                      | 3   | 3     | —                                                                                                                                                      |
| 9   | Receiver confirmation/signature/OTP/photo       | 2   | 2     | HTTP evidence journey still blocked on storage/OTP adapters                                                                                            |
| 10  | Lost/damaged/missing/failed-delivery complaints | 3   | **4** | Authenticated HTTP journey submit→review→assign→findings→propose→reject→propose→approve→closed + authorization negatives (`member4-workflows.spec.ts`) |
| 11  | Warehouse handover/receiving                    | 3   | 3     | —                                                                                                                                                      |
| 12  | Charges, delivery fees, reconciliation          | 3   | 3     | Worker endpoint added; no HTTP payment success journey (prod registry empty by design)                                                                 |

**Total: 36/48 = 75.00%** (P64 baseline 35/48 = 72.92%; +1 from #10 only).

## 15. Git staging recommendations & merge readiness

- No commit/push was made (per instructions). 165 working-tree status entries
  are mostly the accumulated untracked Member-4 implementation/docs from
  Prompts 43b–65 plus agent-generated logs (`*.txt`, `lint_out.txt`, …).
- Before any commit: stage only Member-4 paths (`src/app/api/transport/**`,
  `src/app/[locale]/dashboard/transport/**`, `src/components/transport/**`,
  `src/lib/application/*transport*`, `src/lib/application/goods-complaints*`,
  `src/lib/application/member4-*`, `prisma/migrations/202612*`,
  `prisma/schema.prisma`, `prisma/scripts/seed-member4-*`,
  `tests/member4-*`, `tests/integration/member4-*`, `messages/*.json`,
  `docs/member4-*`, `docs/transport-complaint-policy-configuration.md`,
  `.graphifyignore`, `.env.example`, `graphify-out/graph.json`).
  Exclude agent scratch files (`diff_*.txt`, `git_*.txt`, `lint_*.txt`,
  `typecheck_*.txt`, `unit_*.txt`, `.prompt61-finance-tests.log`).
- `tsconfig.json`: builds append `.next-build-*/types/**` includes; the P65
  build entries were removed with a targeted edit (no diff remains). Expect
  the same two-line cleanup after any future custom-dist-dir build.
- Merge readiness: code-complete for Member-4 scope; merge is blocked only
  by (a) owner review of the accumulated diff, (b) the external dependencies
  in §9 for production use — not by failing tests.

## 16. Exact actions required from the project owner

1. **Approve and supply** payment gateway, COD, and settlement providers
   (contracts + credentials) — or explicitly defer online payments.
2. **Approve production values** for `transport.finance.policy` and the eight
   `goods.complaint.*` policies (test fixtures must never be promoted).
3. **Provide** OTP SMS provider/sender/templates; approve live-S3 bucket and
   run the staging evidence-storage pre-flight (duplicate keys).
4. **Schedule** the notification worker externally and set
   `TRANSPORT_NOTIFICATION_WORKER_SECRET` in every environment.
5. **Run** the staging pre-flight + migrate deploy on staging; verify with
   the integration/Playwright suites before any production window.
6. **Decide** the remaining HTTP-journey gaps (booking/quote and evidence
   policy fixtures for the isolated DB) if score-4 evidence is required for
   requirements 4, 7, 9, and 12 before launch.

---

### Separate conclusions

- **A. Member-4 implementation readiness:** Ready within testable scope.
  All services, APIs, persistence, frontend, notifications, and fail-closed
  external-adapter boundaries are implemented and regression-green.
- **B. Test/integration readiness:** High. 1214 unit + 33 PostgreSQL
  integration + 18 Playwright tests pass, production build passes. Known
  gaps are enumerated in §12 (HTTP journeys A–D partially unverified).
- **C. Production deployment readiness:** Not ready. Blocked solely on
  owner-supplied providers, credentials, policies, SMS/S3 verification,
  scheduler wiring, and staging migration execution (§9, §13, §16).
