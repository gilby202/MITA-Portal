#!/bin/bash
set -e
pnpm install --frozen-lockfile
# Pre-create tables that drizzle-kit's interactive "rename or create?"
# prompt would otherwise block on in CI. Idempotent so it's safe to keep
# even after the table is established. Added in task #87.
psql "$DATABASE_URL" <<'SQL'
CREATE TABLE IF NOT EXISTS asset_import_batches (
  id text PRIMARY KEY,
  actor_id text NOT NULL,
  filename text,
  imported_count integer NOT NULL DEFAULT 0,
  skipped_count integer NOT NULL DEFAULT 0,
  asset_ids jsonb NOT NULL DEFAULT '[]'::jsonb,
  undone_at timestamp with time zone,
  undone_by_id text,
  undone_count integer NOT NULL DEFAULT 0,
  created_at timestamp with time zone NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS asset_import_batches_created_at_idx
  ON asset_import_batches (created_at DESC, id DESC);
SQL

# NOTE: We deliberately do NOT run `pnpm --filter db push` here.
#
# The api-server applies all real schema changes idempotently at boot
# (see the long migration block in artifacts/api-server/src/routes/portal.ts:
# adds company_id to TENANT_TABLES, swaps PKs to composite (company_id, key),
# enables RLS, attaches triggers and policies, etc.).
#
# The drizzle schema in lib/db/src/schema/portal.ts is only used as a type
# source — the api-server never queries through drizzle, only through the raw
# `pool` export. Running drizzle-kit push against the live DB would diff
# against that stale schema and try to drop company_id columns, revert
# composite PKs, and TRUNCATE ~30 tables to "reconcile". That's exactly the
# destructive plan the May 2026 post-merge surfaced (see attached log on
# task QA bug hunt). Letting the api-server own schema migrations keeps the
# two from fighting each other.
#
# If you ever want to re-introduce drizzle-kit push, first bring the schema
# in lib/db/src/schema/portal.ts back in sync with the runtime DDL.

# Idempotent backfill for the new split primary-contact columns added in
# task #78. Only touches rows where the new columns are still blank — so
# this is safe to re-run on every merge.
psql "$DATABASE_URL" <<'SQL'
UPDATE clients
SET
  main_contact_first = CASE
    WHEN position(' ' in trim(main_contact)) > 0
      THEN split_part(trim(main_contact), ' ', 1)
    ELSE trim(main_contact)
  END,
  main_contact_last = CASE
    WHEN position(' ' in trim(main_contact)) > 0
      THEN trim(substring(trim(main_contact) from position(' ' in trim(main_contact)) + 1))
    ELSE ''
  END
WHERE
  coalesce(main_contact, '') <> ''
  AND coalesce(main_contact_first, '') = ''
  AND coalesce(main_contact_last, '') = '';
SQL

# Add permanent password columns for portal-only users (Task #237).
psql "$DATABASE_URL" <<'SQL'
ALTER TABLE portal_users ADD COLUMN IF NOT EXISTS password_hash TEXT;
ALTER TABLE portal_users ADD COLUMN IF NOT EXISTS must_change_password BOOLEAN NOT NULL DEFAULT FALSE;
SQL
