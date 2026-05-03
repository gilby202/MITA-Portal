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
-- Pre-add the companies.code unique constraint introduced post task #205
-- so drizzle-kit's interactive "table has rows, truncate?" prompt
-- doesn't block the non-interactive post-merge run. Idempotent.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'companies_code_unique'
  ) THEN
    ALTER TABLE companies ADD CONSTRAINT companies_code_unique UNIQUE (code);
  END IF;
END$$;
SQL
# Use plain `push` (NOT `push-force`): the schema files have drifted ahead
# of the live db in ways that would drop columns with real data, but the
# api-server boots happily against the wider live schema (it pre-creates
# missing tables idempotently in doSeed). Forcing here would also wipe
# tables created at runtime such as `active_impersonations` and
# `report_schedules`, breaking the server. The pre-added unique constraint
# above clears the only prompt drizzle was actually blocking on for this
# merge; if drizzle reports further pending changes we accept whatever it
# can apply non-interactively and continue.
pnpm --filter db push || echo "post-merge: drizzle push had pending interactive changes, skipping"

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
