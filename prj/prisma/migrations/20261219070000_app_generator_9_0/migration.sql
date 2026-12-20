-- Catch app-template's database up with app-generator 9.0.0 (submodule bump
-- dd5ba62 -> eb1b1f4, covering the 8.0.0 and 9.0.0 releases). The generator
-- ships no migrations; this file is hand-written from its CHANGELOG and the
-- templates in app-generator/prisma/sql/.
--
--   1. user.api_key_hash (one key per user) -> api_key (several keys per user,
--      each optionally limited to roles), plus audit_log.api_key_id
--      (Issue #1124). From prisma/sql/api_key_multi_migration.sql. NOT the
--      plain DROP COLUMN `prisma migrate diff` proposes: that would lose every
--      key. Existing keys keep working with the same permissions.
--   2. dashboard_widget.filter_field / filter_value -> filter_conditions
--      (Issue #907). From prisma/sql/dashboard_widget_filter_conditions_migration.sql.
--      Existing filters are carried over as one `equals` condition.
--   3. dashboard_widget.aggregate / value_field (Issue #1473). Existing
--      widgets keep counting.
--   4. user.home_preferences, the top page's display settings (Issue #1517).
--   5. payable.expires_at and its index (Issue #789). Existing pending rows
--      keep NULL; the reconciliation task falls back to created_at for them.
--
-- Run as the table owner. audit_log is range-partitioned
-- (20261011235500_audit_log_append_only): ALTER TABLE on the parent reaches
-- every partition, and adding a nullable column fires no append-only trigger.
-- The app_runtime role gets its rights on the new tables from the default
-- privileges set by that same migration, when the same owner runs this one.
--
-- After deploying, re-run `npm run db:seed-baseline` (idempotent): reading the
-- audit log now needs an audit_log permission row, which it adds for the
-- Administrator role.
--
-- Not idempotent on purpose: a second run fails at the first statement because
-- api_key already exists. Test it on a copy of the database first: keys that
-- authenticated before must authenticate after.

BEGIN;

-- 1) API keys move to their own table.
CREATE TABLE "api_key" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "key_hash" TEXT NOT NULL,
    "key_hint" TEXT NOT NULL,
    "restricted" BOOLEAN NOT NULL DEFAULT false,
    "issued_at" TIMESTAMPTZ(0) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expires_at" TIMESTAMPTZ(0),

    CONSTRAINT "api_key_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "_ApiKeyRoles" (
    "A" TEXT NOT NULL,
    "B" TEXT NOT NULL,

    CONSTRAINT "_ApiKeyRoles_AB_pkey" PRIMARY KEY ("A","B")
);

CREATE UNIQUE INDEX "api_key_key_hash_key" ON "api_key"("key_hash");
CREATE INDEX "api_key_user_id_idx" ON "api_key"("user_id");
CREATE INDEX "_ApiKeyRoles_B_index" ON "_ApiKeyRoles"("B");

ALTER TABLE "api_key" ADD CONSTRAINT "api_key_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "_ApiKeyRoles" ADD CONSTRAINT "_ApiKeyRoles_A_fkey" FOREIGN KEY ("A") REFERENCES "api_key"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "_ApiKeyRoles" ADD CONSTRAINT "_ApiKeyRoles_B_fkey" FOREIGN KEY ("B") REFERENCES "role"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- One key per user that has one. A key of an erased user is not carried over
-- (anonymizeUser() cleared it; a non-empty value there would be stale). Only
-- the hash of a stored key exists, so its hint is '(migrated)'.
INSERT INTO "api_key" ("id", "user_id", "name", "key_hash", "key_hint", "restricted", "issued_at", "expires_at")
SELECT 'migrated_' || "id", "id", 'Default', "api_key_hash", '(migrated)', false,
       COALESCE("api_key_issued_at", CURRENT_TIMESTAMP), "api_key_expires_at"
FROM "user"
WHERE "api_key_hash" IS NOT NULL AND "api_key_hash" <> '' AND "anonymized_at" IS NULL;

DROP INDEX IF EXISTS "user_api_key_hash_idx";
ALTER TABLE "user" DROP COLUMN "api_key_expires_at",
DROP COLUMN "api_key_hash",
DROP COLUMN "api_key_issued_at";

-- The API key a request authenticated with, on each audit row written from now on.
ALTER TABLE "audit_log" ADD COLUMN "api_key_id" TEXT;

-- 2) Dashboard widget filters: one exact-match filter -> a list of conditions.
ALTER TABLE "dashboard_widget" ADD COLUMN "filter_conditions" JSONB NOT NULL DEFAULT '[]';

UPDATE "dashboard_widget"
SET "filter_conditions" = jsonb_build_array(
  jsonb_build_object('field', "filter_field", 'operator', 'equals', 'value', "filter_value")
)
WHERE "filter_field" IS NOT NULL AND "filter_field" <> ''
  AND "filter_value" IS NOT NULL AND "filter_value" <> '';

ALTER TABLE "dashboard_widget" DROP COLUMN "filter_field",
DROP COLUMN "filter_value";

-- 3) Dashboard widgets can sum a numeric field instead of counting records.
CREATE TYPE "DashboardWidgetAggregate" AS ENUM ('count', 'sum');
ALTER TABLE "dashboard_widget" ADD COLUMN "aggregate" "DashboardWidgetAggregate" NOT NULL DEFAULT 'count',
ADD COLUMN "value_field" TEXT;

-- 4) Top-page display settings of each user.
ALTER TABLE "user" ADD COLUMN "home_preferences" JSONB NOT NULL DEFAULT '{}';

-- 5) When a payable's Checkout Session stops being payable.
ALTER TABLE "payable" ADD COLUMN "expires_at" TIMESTAMPTZ(0);
DROP INDEX "payable_status_idx";
CREATE INDEX "payable_status_expires_at_idx" ON "payable"("status", "expires_at");

COMMIT;
