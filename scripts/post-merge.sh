#!/bin/bash
set -e
pnpm install --frozen-lockfile
pnpm --filter db push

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
