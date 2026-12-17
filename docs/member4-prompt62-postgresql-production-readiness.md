# Member-4 PROMPT 62 — PostgreSQL Integration, Migration Validation & Production Readiness

Date: 2026-12-15. Branch: `feature/member-4-transport-pricing`.
Workspace: `C:\Users\Snake210\AppData\Local\Temp\eksathe-prompt43b-transport-pricing`.
HEAD at start: `f7ed47d feat(transport): add COD settlement foundation`.
All pre-existing modified and untracked files were preserved. No commit, push,
reset, stash, revert, or new worktree was performed.

## 1. Database isolation (exact environmental finding)

- Docker is **not installed** on this host (`docker` not recognized), so
  `bun run db:up` / the compose `db-test` service (port 5433) cannot be used.
- A local PostgreSQL 18 service listens on port 5432 but requires a password
  that is not available in this environment; it was **not accessed** beyond a
  failed non-interactive authentication probe. No production or unrelated
  database was touched.
- Instead, an isolated PostgreSQL 18 cluster was initialized in the
  pre-approved temp directory (`%TEMP%\kilo\eksathe-pg62-test`), bound to
  `127.0.0.1:5433` only, and a dedicated database **`eksathe_test`** was
  created. Identity was verified before use:
  `select current_database(), inet_server_port()` →
  `eksathe_test | 5433`.
- `TEST_DATABASE_URL=postgresql://eksathe_test@127.0.0.1:5433/eksathe_test`
  satisfies the existing guard in `prisma/scripts/test-database.ts`
  (database name contains `test`; distinct from any application URL).
  Migrations were applied **only** to this database.

## 2. Migration verification

All **28 migrations** applied cleanly (`prisma migrate deploy`, exit 0;
`migrate status`: "Database schema is up to date!"). The nine Member-4
additive migrations, in order:

| Migration | Contents verified |
| --- | --- |
| `20261204000000_add_member4_transport_persistence` | Fleet, booking, audit, receipt, reservation, trip tables; FKs to `provider_profiles`/`user` (RESTRICT); unique receipt/sequence indexes |
| `20261206000000_add_member4_transport_quote_persistence` | Quote tables; partial unique index `transport_quote_records_one_accepted_per_booking_key` (one ACCEPTED quote per booking); FKs RESTRICT |
| `20261210000000_add_member4_goods_complaints` | Complaints + audits + receipts; unique reference/duplicate key |
| `20261210010000_add_member4_driver_identity_service_areas` | Driver associations (enum), service areas, vehicle service areas; unique provider/user/driver combinations |
| `20261210020000_add_member4_delivery_evidence_tracking` | Evidence (enums), audits, receipts, tracking events/receipts; unique `(booking, kind, ownership_reference)` and `(trip, sequence)` |
| `20261210030000_harden_transport_evidence_storage` | Nullable storage metadata columns; unique `storage_key`. **Deployment caveat:** on a populated database this migration intentionally fails if duplicate storage keys exist — pre-flight duplicate check required before production deploy |
| `20261212000000_member4_otp_verification` | OTP verifications; unique `evidence_id`; CHECK `otp_consumption_pair` (consumed_at/consumption_key both null or both set) |
| `20261212010000_member4_warehouse_handover` | Handovers/events/receipts/receivings/outbox; unique `trip_id`, reference, inspection, `(handover, warehouse)` |
| `20261214000000_add_member4_transport_finance` | Payments, transactions, verifications, audits, receipts, COD, settlements, allocations, ledger, reconciliations, discrepancies, refunds; unique booking/quote/reference per payment & COD, unique ledger `source_key`, unique allocation `collection_id`, unique refund `payment_id`; all money `DECIMAL(12,2)` default currency BDT |

Post-apply catalog evidence on `eksathe_test`: 28 finished migrations,
521 transport-related constraints, 139 transport indexes, partial accepted-quote
index and `otp_consumption_pair` check present. Ordering is chronological and
FK-safe (parent tables precede children). All Member-4 migrations are additive:
no existing columns dropped, no data backfilled with fabricated values.
Idempotency is enforced by unique receipt scopes in every aggregate.

`prisma validate` exit 0; `prisma generate` exit 0.

## 3. PostgreSQL integration tests (real database, no mocks for persistence)

New file: `tests/integration/member4-transport-finance.test.ts` — **14 tests,
69 assertions, all pass** against the isolated cluster.
Full suite (`bun run test:integration`): **26 passed, 0 failed** across 6 files.

Coverage (issue → verified behavior):

- Booking FK rejection (nonexistent customer); one ACCEPTED quote per booking
  (partial unique index, P2002).
- Payment amount derives from accepted quote snapshot (BDT 110.00; snapshot
  byte-equal to quote); single commission 11.00 / payable 99.00 ledger entries;
  exact idempotent replay creates no second payment; forged client `amount`
  field rejected `INVALID_INPUT`.
- Forged trusted amount (BDT 0.01) → `AMOUNT_MISMATCH`, payment stays PENDING,
  OPEN discrepancy created, no COLLECTED ledger entry.
- Empty production gateway registry → `GATEWAY_UNAVAILABLE`, zero payment rows
  (fail-closed).
- COD collected once (expected/collected 110.00, commission 11.00, payable
   99.00); duplicate collection rejected; settlement prepared/verified once,
  duplicate preparation rejected, allocation unique, SETTLED ledger once;
  reconciliation `MATCHED` with empty problems and **ledger count unchanged**
  (reconciliation never rewrites financial records).
- Online payment + COD on same booking → second path `CONFLICT`, no COD row.
- Refund: exactly one full refund (110.00) with COMMISSION_REVERSAL and
  PAYABLE_REVERSAL append-only entries; second refund rejected; refund total
  cannot exceed collected amount.
- Cross-customer and cross-provider reads/writes: `NOT_ALLOWED`; other
  provider workspace excludes the booking.
- Driver association revocation blocks COD (`NOT_ALLOWED`, no COD row).
- Concurrency: two parallel payment initiations → exactly one succeeds, one
  payment row; two parallel COD collections → exactly one succeeds, one
  commission entry. The finance engine runs these paths in
  `Serializable` transactions (`createTransportFinanceEngine` →
  `$transaction(..., { isolationLevel: "Serializable" })`).
- Transaction rollback: forced failure inside a Serializable transaction
  leaves zero ledger rows.
- Pickup evidence single-use consumption (version-guarded updateMany consumed
  by exactly one caller); OTP consumption-pair CHECK rejects
  `consumedAt` without `consumptionKey`.
- Warehouse: one handover per trip (P2002 on second); service-area row
  persisted and queryable by provider/district/active.

Note: the gateway in these tests is a test-only implementation of the existing
`TransportFinanceGateway` interface returning trusted results. It is **not**
registered in production (`productionTransportGateways` remains frozen empty,
asserted by test).

## 4. Financial integrity summary

Verified on PostgreSQL: quote-derived amounts; no forged success; COD
single-collection; online/COD mutual exclusion; single commission; single
settlement allocation; refund bounded by eligible full amount with reversals;
append-only ledger (reconciliation is read-only w.r.t. ledger); idempotent
receipts under unique scopes; Serializable isolation for concurrent mutations.

## 5. Production gateway readiness (blockers, no invented providers)

`src/lib/application/transport-finance-gateway.ts` keeps
`productionTransportGateways = Object.freeze({})`. Before any production
financial mutation can succeed, an approved provider adapter must be supplied
and registered per method, implementing the existing interface:

- `initiate({paymentReference, amount(BDT), methodCode, idempotencyKey, signal})`
  → `{transactionReference, paymentReference, checkoutUrl}`; checkout origin
  must be allow-listed in `PlatformSetting transport.finance.policy`
  (`gateways[].checkoutOrigins`, HTTPS only).
- `verify(...)` / `cancel?.(...)` → strict `gatewayResultSchema`
  (`verified: true`, BDT amount, status enum, `verificationReference`,
  `verifiedAt` ISO with offset). The engine cross-checks resource reference,
  transaction reference, adapter identity, amount vs accepted quote, and
  timestamp window; mismatches open discrepancies instead of confirming.
- `authenticateCallback?.(...)` — replay protection already enforced by the
  engine when a callback is used: HMAC-SHA256 hex signature via
  `authenticateHmacCallback` (secret ≥ 32 chars, timing-safe compare,
  `issuedAt` freshness ≤ configured `maxAgeSeconds` ≤ 900s), event/payment/
  transaction binding, and a unique `callback:<adapter>:<eventId>` receipt so
  a replayed event returns the stored result instead of re-applying.
- `verifyCollection?.(...)` (COD) and `verifySettlement?.(...)` (payout) and
  `verifyRefund?.(...)` must return the same verified-result shape; COD also
  requires delivered-trip evidence consumption and an ACTIVE driver
  association for the collecting driver.
- Required configuration (server-side only, never `NEXT_PUBLIC_*`):
  finance policy row in `platform_settings` (`transport.finance.policy`:
  methods, gateways, commission, cod, settlement, refund sections with
  revisions/effective windows), plus provider credentials held by the future
  adapter implementation. Until an adapter is registered, all production
  financial mutations fail closed with `GATEWAY_UNAVAILABLE` — verified by
  test above.

## 6. Frontend / browser verification

New Playwright test in `tests/member4-browser.spec.tsx`:
"finance role fixtures render in English and Bangla without horizontal
overflow" — renders the real `TransportFinanceWorkspace` with customer,
driver (COD), provider, operations, and finance fixtures in both locales at
360/390/768/1024/1440/1920 widths, asserting the localized payments title,
"BDT" presence, and no horizontal overflow. This uses the suite's existing
isolated-fixture pattern (no authentication bypass; unauthenticated API
fail-closed tests also pass).

Member-4 Playwright suite (`playwright.member4.config.ts`, dev server against
the isolated database): **8 passed**.

## 7. Build and environment

- Previous Windows SWC/native-binding cache failures did not recur when using
  a dedicated `NEXT_DIST_DIR` (`.next-build-62`) and the standard dev cache
  (`.next-member4-62`). No OS permissions were changed.
- Production build initially **failed** (exit 1) for a real reason unrelated
  to SWC: fifteen Member-4 route handlers exported
  `export const dynamic = "force-dynamic"`, which is incompatible with
  `cacheComponents: true` in this Next.js version (per
  `node_modules/next/dist/docs/guides/keeping-pages-static.md`, request APIs
  such as `headers()`/auth sessions now drive dynamic rendering). Removed the
  segment config from the 15 transport routes and formatted them.
- Rebuild: **exit 0**; all `/api/transport/*` routes listed as dynamic (ƒ).
  Build used only the isolated test database URL and local-only secrets.

## 8. Regression results (exact)

| Command | Exit | Result |
| --- | --- | --- |
| `bunx prisma migrate deploy` (isolated `eksathe_test` only) | 0 | 28 migrations applied |
| `bunx prisma validate --config prisma7.config.ts` | 0 | schema valid |
| `bunx prisma generate --config prisma7.config.ts` | 0 | client generated |
| `bun prisma/scripts/test-database.ts setup` (TEST_DATABASE_URL=isolated) | 0 | seeded catalog + demo fixtures |
| `bun test tests/integration/member4-transport-finance.test.ts` | 0 | 14 pass, 0 fail |
| `bun run test:integration` | 0 | 26 pass, 0 fail (6 files) |
| `bun run test:unit` | 0 | 1198 pass, 0 fail (54 files) |
| `bun run typecheck` | 0 | no errors |
| `bunx oxlint src/app/api/transport tests/member4-browser.spec.tsx tests/integration/member4-transport-finance.test.ts` | 0 | no errors |
| `bunx oxfmt --check` (same changed files) | 0 | formatted |
| `bun run lint:check` (repo-wide) | 1 | pre-existing: 169 errors in vendored `.opencode/skills/impeccable` JS; 0 in changed files |
| `bun run fmt:check` (repo-wide) | 1 | pre-existing: 418 files; changed files pass targeted check |
| `bunx playwright test --config playwright.member4.config.ts` | 0 | 8 passed |
| `bun run build` (isolated env, `NEXT_DIST_DIR=.next-build-62`) | 0 after fix | compiled; transport routes dynamic |
| `git diff --check` | see report | — |

## 9. Changed files in PROMPT 62

- `tests/integration/member4-transport-finance.test.ts` (new) — real PostgreSQL
  integration suite.
- `tests/member4-browser.spec.tsx` — finance role/locale/viewport browser
  fixture test.
- 15 files under `src/app/api/transport/**` — removed incompatible
  `force-dynamic` segment config; formatted.
- `docs/member4-prompt62-postgresql-production-readiness.md` (this file).
- Ephemeral logs/screenshots from verification runs remain untracked and were
  not committed (no commit performed).

## 10. Updated requirement scores (out of 48)

Previous documented score: 34/48 (70.83%). Prompt 62 adds PostgreSQL-level
verification (previously the main cap) and a passing production build:

| Requirement | Previous | Updated | Basis |
| --- | ---: | ---: | --- |
| Pickup proof | 3/4 | 4/4 | Single-use evidence consumption verified on PostgreSQL |
| Delivery tracking | 2/4 | 3/4 | PG persistence + delivery-confirmation consumed evidence gating COD verified; live driver GPS ingestion still external |
| Receiver confirmation | 2/4 | 3/4 | OTP pair CHECK + single-use consumption verified on PG; OTP dispatch channel still unavailable |
| Warehouse handover/receiving | 3/4 | 4/4 | PG uniqueness/persistence verified; external shipment adapters unavailable (unchanged cap noted) |

All other requirements retain previous scores. Overall:
**34/48 (70.83%) → 37/48 (77.08%)**. No requirement involving a real payment
gateway, OTP dispatch, or live S3 provider is claimed end-to-end verified.

## 11. Exact PROMPT 63 tasks

1. Obtain approved payment-gateway provider(s), protocols, credentials, and
   checkout origins; implement adapter(s) behind `TransportFinanceGateway`
   (initiate/verify/cancel/callback/collection/settlement/refund) in a new
   server-only module; register in `productionTransportGateways` only with
   written approval. Re-run fail-closed test inverted (empty registry still
   fails closed).
2. Configure and verify the production finance policy row
   (`transport.finance.policy`) through the approved admin/finance workflow;
   no direct production DB writes without change approval.
3. Pre-flight duplicate `storage_key` check, then apply
   `20261210030000_harden_transport_evidence_storage` to staging; wire live
   S3-compatible storage verification (content-type/size/etag/version) in a
   staging environment with a non-production bucket.
4. Implement OTP dispatch via an approved messaging provider (SMS) with
   rate limiting and expiry messaging; keep single-use consumption semantics.
5. Authenticated Playwright journeys with real sessions (seeded finance/
   provider/driver/customer accounts in the isolated DB): payment initiation
   states, COD collection, settlement verification, refund, reconciliation
   discrepancy resolution — both locales, six viewports.
6. Production-readiness: run `bun run build` in CI-like clean cache, fix or
   formally waive repo-wide `lint:check`/`fmt:check` pre-existing failures
   (vendored `.opencode` JS, 418 unformatted files) in a separate change.
7. Decide Docker vs host-PostgreSQL as the standard isolated test runtime;
   document the chosen path in `docs/operations.md` so `db:test:setup` works
   without a Docker installation (or require Docker explicitly).
8. Refresh Graphify (`graphify update .`) where the CLI is available and
   commit only after explicit approval (still uncommitted by design).
