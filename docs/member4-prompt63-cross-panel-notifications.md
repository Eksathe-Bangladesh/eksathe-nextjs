# Member-4 PROMPT 63 — Cross-Panel Integration, Notifications & Adapter Readiness

Date: 2026-12-15. Branch: `feature/member-4-transport-pricing`.
No commit/push/reset/stash/worktree. Port 5432 never accessed. All monetary
values BDT.

## Score correction

Prompt 62 mislabeled requirements and its table summed to 38/48 while claiming
37/48. Corrected against the original Panel 13 structure, P61 baseline
[3,3,3,3,3,3,3,2,2,3,3,3] = 34/48. Only requirement 8 (movement & delivery
tracking 2→3) is raised by verified PG persistence + authorized tracking API +
notification wiring; database constraints/fixtures alone are not scored as
end-to-end (4). Corrected total: **35/48 = 72.92%**.

## Cross-panel integration (`transport-integration.ts`)

Panel numbers 2/3/8/9/11/12/14/18 have no authoritative name mapping in repo
docs/README (searched); no names were invented. Integration is implemented
against existing authoritative models read-only, ownership-checked, fail-closed:

- `marketplace_request` → `MarketplaceRequest.buyerId`
- `order` → `Order.buyerId` (+ its `requestId` booking link)
- `agriculture_service_request` → `ServiceRequest.userId` (Int id)
- `marketplace_listing` → listing provider's user

`resolveCrossPanelReference`, `validateBookingCrossPanelRequest` (wired into
booking creation in `transport-booking-prisma.ts`: a non-null `requestId` must
resolve to a marketplace/agriculture request owned by the booking customer or
the commit is denied), and `getTransportDeliveryStatus` (read-only status
projection). Member-4 never mutates other panels' records; unknown/missing/
foreign references return NOT_FOUND/NOT_ALLOWED.

## Notifications (`transport-notifications.ts`, migration `20261215000000`)

New additive table `transport_notification_intents` (unique
recipient+resource+template+sequence; status PENDING/SENT/FAILED, attempts,
notificationId) applied to isolated `eksathe_test` only (29 migrations total).
Canonical templates with en/bn copy for: booking submitted, quote received,
quote accepted, driver assigned, pickup confirmed, goods in transit, delivery
completed/failed, complaint submitted/resolved, warehouse receiving, payment
verified, COD collected, settlement completed. Copy contains no amounts, OTPs
or secrets. Dispatch creates existing `Notification` rows + en/bn translations;
failure increments attempts, terminal FAILED at 3; replay is a no-op.

Wired transactionally (same Serializable tx as the business commit):
booking transitions (policy intents), complaint create + operations, quote
ESTIMATED/ACCEPTED, warehouse receiving (alongside existing outbox rows),
finance payment-verified/COD-collected/settlement-completed. Policies that
emit unknown templates fall back to generic localized copy addressed to
customer+provider; production policies currently emit no booking templates
(creation list is capped empty), so canonical wiring carries the events.

## Frontend

Transport dashboard gains a connected-navigation row (e-commerce orders,
agriculture dashboard, notifications with live unread count) with new
`transport.integration.*` keys in en + bn. Existing finance/warehouse/complaint
navigation, booking→tracking/delivery links, and loading/empty states retained.
All links point at existing routes; no dead buttons added.

## Production adapters

Payment/COD/settlement gateways remain fail-closed (`productionTransportGateways`
empty; no provider invented). OTP dispatch and live S3 remain external
blockers; storage-hardening migration still needs the duplicate-key pre-flight
on populated databases. Actor-recipient FK for intents uses
`TransportNotificationRecipient` relation.

## Verification (actual)

| Check | Result |
|---|---|
| `bun run test:unit` | 1206 pass, 0 fail (56 files), exit 0 |
| `bun run test:integration` (isolated PG 5433) | 29 pass, 0 fail (7 files), exit 0 |
| New unit tests (notifications + integration) | 8 pass |
| New PG tests (`member4-notifications-integration`) | 3 pass (dedupe, rollback, seeded marketplace request isolation) |
| `bun run typecheck` | exit 0 |
| Targeted `oxlint` (new/changed files) | exit 0; `transport-finance-engine.ts` retains pre-existing `unbound-method` findings (2 unused type imports removed) |
| Targeted `oxfmt --check` | exit 0 (20 files formatted) |
| `prisma validate` / `generate` / `migrate deploy` (isolated only) | exit 0 |
| `bun run build` | exit 0 |
| Playwright member4 suite | 8 passed, exit 0 |
| `git diff --check` | exit 0 |
| Graphify | CLI not installed in this shell (`graphify` not found; hook requires it) — not refreshed |

## PROMPT 64 tasks

1. Supply approved gateway provider/protocol/credentials; implement adapters
   behind `TransportFinanceGateway`; keep empty-registry fail-closed test.
2. Provision `transport.finance.policy` via approved workflow.
3. Staging duplicate-`storage_key` pre-flight + apply storage-hardening
   migration; live S3 verification on a non-production bucket.
4. OTP SMS dispatch via approved provider (rate limiting, expiry), preserving
   single-use consumption; wire pickup/in-transit/delivered events into the
   evidence/tracking commit paths that currently rely on booking-policy
   templates.
5. Authenticated Playwright journeys with real sessions on the isolated DB
   (all roles, both locales, six viewports), including notification read-state.
6. Add a background/retry sweeper for PENDING notification intents
   (currently dispatched in-tx; standalone dispatcher exists and is tested).
7. Clean-cache CI build; repo-wide lint/fmt debt waiver or cleanup.
8. Install Graphify CLI in commit environment and refresh
   `graphify-out/graph.json`; commit only on explicit approval.
