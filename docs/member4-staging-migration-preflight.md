# Member-4 staging migration pre-flight procedure (read-only)

Purpose: verify a staging (or production-candidate) database is safe to migrate
with the Member-4 transport migrations **before** running any migration.
Every query in this procedure is read-only (`SELECT` only). Do not execute
`migrate deploy`, `migrate reset`, or any DDL as part of pre-flight.

Scope: the ten Member-4 migrations, in order:

| #   | Migration                                                   |
| --- | ----------------------------------------------------------- |
| 1   | `20261204000000_add_member4_transport_persistence`          |
| 2   | `20261206000000_add_member4_transport_quote_persistence`    |
| 3   | `20261210000000_add_member4_goods_complaints`               |
| 4   | `20261210010000_add_member4_driver_identity_service_areas`  |
| 5   | `20261210020000_add_member4_delivery_evidence_tracking`     |
| 6   | `20261210030000_harden_transport_evidence_storage`          |
| 7   | `20261212000000_member4_otp_verification`                   |
| 8   | `20261212010000_member4_warehouse_handover`                 |
| 9   | `20261214000000_add_member4_transport_finance`              |
| 10  | `20261215000000_add_member4_transport_notification_intents` |

## 0. Identity and backup gate (blocking)

1. Confirm the target is the intended staging database — never a production
   database and never the isolated local test cluster:

   ```sql
   SELECT current_database(), inet_server_port(), version();
   ```

2. Take a verified backup first and prove it restores into a scratch database:

   ```bash
   pg_dump "$STAGING_DATABASE_URL" -Fc -f pre-member4-backup.dump
   pg_restore --list pre-member4-backup.dump   # must succeed
   ```

3. Record backup path, size, timestamp, and the restore-test result in the
   change ticket. **No backup + successful restore test = stop.**

## 1. Migration ordering and current state (read-only)

```sql
SELECT migration_name, finished_at IS NOT NULL AS finished, rolled_back_at
FROM "_prisma_migrations"
ORDER BY started_at;
```

Pass criteria:

- Applied migrations form a strict prefix of the repository migration list
  (no gaps, no rolled-back rows, no unknown names).
- The next pending Member-4 migration is the first unapplied item in the
  table above — migrations must never be applied out of order.
- `started_at`/`finished_at` show no half-applied migration from a killed run
  (a row with `started_at` set and `finished_at` NULL requires owner review
  before proceeding).

## 2. Duplicate evidence storage keys (blocking for migration 6)

`20261210030000_harden_transport_evidence_storage` creates a UNIQUE index on
`transport_evidence.storage_key`. It intentionally **fails** on duplicate keys
rather than deleting evidence. Pre-flight must prove there are none:

```sql
SELECT storage_key, COUNT(*) AS copies
FROM transport_evidence
WHERE storage_key IS NOT NULL
GROUP BY storage_key
HAVING COUNT(*) > 1;
```

Pass criteria: zero rows returned. Any row is a hard stop — preserve the
evidence objects, resolve ownership of the duplicated keys with the storage
owner, and only then re-run pre-flight. Never delete or rewrite evidence rows
to make the index pass without an audited decision.

## 3. Legacy evidence records (review)

```sql
SELECT COUNT(*) AS evidence_rows,
       COUNT(*) FILTER (WHERE storage_key IS NULL) AS null_storage_key,
       COUNT(*) FILTER (WHERE booking_id IS NULL) AS null_booking
FROM transport_evidence;
```

Notes:

- Multiple `NULL` storage keys are compatible with the unique index
  (PostgreSQL treats NULLs as distinct).
- Rows predating migration 6 will have NULL `storage_content_type`,
  `storage_size_bytes`, `storage_etag`, and `storage_version_id` — expected;
  the migration adds these columns without backfilling fabricated metadata.
- Any `null_booking` rows need owner review (evidence should always belong
  to a booking).

## 4. Foreign-key compatibility (orphan scan)

The Member-4 tables are new, but orphan rows would break later FK-dependent
queries. Confirm zero orphans across the booking-centric graph
(adjust if a table does not exist yet because its migration is still pending):

```sql
SELECT (SELECT COUNT(*) FROM transport_trips t
        LEFT JOIN transport_booking_records b ON b.id = t.booking_id
        WHERE b.id IS NULL) AS orphan_trips,
       (SELECT COUNT(*) FROM transport_evidence e
        LEFT JOIN transport_booking_records b ON b.id = e.booking_id
        WHERE e.booking_id IS NOT NULL AND b.id IS NULL) AS orphan_evidence,
       (SELECT COUNT(*) FROM transport_notification_intents i
        LEFT JOIN "user" u ON u.id = i.recipient_user_id
        WHERE u.id IS NULL) AS orphan_intent_recipients;
```

Pass criteria: all counts zero. (Run only the clauses whose tables exist at
the current migration position.)

## 5. Required policy configuration (fail-closed inventory)

Member-4 services fail closed when policy rows are missing or malformed.
Inventory — do not invent production values during pre-flight:

```sql
SELECT key FROM platform_settings
WHERE key IN (
  'transport.finance.policy',
  'goods.complaint.policy', 'goods.complaint.projections',
  'goods.complaint.eligibility', 'goods.complaint.deadlines',
  'goods.complaint.duplicates', 'goods.complaint.actions',
  'goods.complaint.references', 'goods.complaint.evidence'
) ORDER BY key;
```

Pass criteria for **deployment** (not for migration): each required key is
present and approved by the project owner. Missing complaint/finance policies
keep those features unavailable (fail-closed) after migration — that is safe
but must be an explicit, recorded decision, not a surprise.

## 6. Capacity and locking sanity (review)

```sql
SELECT relname, pg_size_pretty(pg_total_relation_size(relid)) AS size
FROM pg_catalog.pg_statio_user_tables
ORDER BY pg_total_relation_size(relid) DESC
LIMIT 10;

SELECT COUNT(*) AS active_connections FROM pg_stat_activity WHERE state = 'active';
```

Confirm disk headroom for index builds (migration 6 and the finance/notification
indexes) and schedule the migration window to avoid peak traffic.

## 7. Go / no-go checklist

- [ ] Target identity confirmed (staging, not production, not local test DB)
- [ ] Backup taken **and** restore-tested
- [ ] `_prisma_migrations` is a clean prefix; next migration is in order
- [ ] Zero duplicate `transport_evidence.storage_key` values
- [ ] Legacy evidence reviewed (NULL-key/NULL-booking counts understood)
- [ ] Zero FK orphans in existing transport tables
- [ ] Policy inventory recorded; gaps explicitly accepted as fail-closed
- [ ] Disk headroom + low-traffic window confirmed
- [ ] Rollback plan agreed: restore from the §0 backup (migrations are not
      reverse-applied by hand)
- [ ] Owner approval recorded before `migrate deploy`

Only after every blocking item passes may an operator run, on staging first:

```bash
bunx prisma migrate deploy --config prisma7.config.ts
bunx prisma migrate status --config prisma7.config.ts   # expect: up to date
```

Then run the Member-4 integration suite against the migrated staging-shaped
database before promoting anything toward production.
