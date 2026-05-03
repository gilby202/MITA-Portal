// Server mirror of the Permissions admin N/A matrix. The client copy lives
// in `artifacts/it-employee-portal/src/lib/permissions-matrix.ts` — keep
// the two in sync. Used by:
//   - PUT /permissions/roles/:role and PUT /permissions/users/:userId to
//     drop incoming rows that target N/A cells (so admins can't bypass
//     the UI by replaying a hand-crafted request).
//   - cleanupNaPermissions(), called from bootstrap() on startup, to
//     deactivate any pre-existing rows for N/A cells across all tenants.

import { pool } from "@workspace/db";

export const ACTIONS = [
  "view",
  "add",
  "edit",
  "delete",
  "assign",
  "export",
  "approve",
  "manage",
] as const;

export type Action = (typeof ACTIONS)[number];

export const NA_MATRIX: Record<string, ReadonlyArray<Action>> = {
  admin:         ["add", "delete", "assign", "export", "approve"],
  permissions:   ["add", "delete", "assign", "export", "approve"],
  users:         ["assign", "approve"],
  announcements: ["assign", "approve"],
  sops:          ["assign", "approve"],
  clients:       ["approve"],
  billing:       ["assign", "approve"],
  reports:       ["add", "edit", "delete", "assign", "approve"],
  pto:           ["assign"],
  schedule:      ["approve", "export"],
  timeclock:     ["assign"],
  assets:        ["approve"],
  checklists:    ["assign", "approve", "export"],
  leaderboards:  ["add", "edit", "delete", "assign", "export", "approve", "manage"],
  tasks:         ["approve"],
  vault:         ["assign", "approve", "export"],
  tickets:       ["approve"],
};

export function isNaCell(featureKey: string, action: string): boolean {
  const list = NA_MATRIX[featureKey];
  if (!list) return false;
  return (list as readonly string[]).includes(action);
}

/** Filter out rows whose feature/action pair is marked N/A. Used by both
 *  PUT /permissions/roles/:role and PUT /permissions/users/:userId. */
export function stripNaEntries<T extends { featureKey: string; action: string }>(
  entries: T[],
): { kept: T[]; dropped: T[] } {
  const kept: T[] = [];
  const dropped: T[] = [];
  for (const e of entries) {
    if (isNaCell(e.featureKey, e.action)) dropped.push(e);
    else kept.push(e);
  }
  return { kept, dropped };
}

/** One-time idempotent cleanup. For every (featureKey, action) marked N/A:
 *   - role_permissions: set allowed = false (kept around so admins can see
 *     in the row that the value was intentionally cleared, and so the
 *     per-tenant uniq seed in seedCompanyDefaults stays consistent).
 *   - user_permission_overrides: deleted outright (an override row only
 *     exists when an admin explicitly set one, and "no override" is the
 *     correct end state for an N/A pair).
 *
 *  Runs without a tenant GUC so it sweeps all companies in one pass.
 *  RLS is bypassed because index.ts calls bootstrap() before any per-
 *  request tenant context is established. */
export async function cleanupNaPermissions(): Promise<void> {
  const pairs: { featureKey: string; action: string }[] = [];
  for (const [featureKey, actions] of Object.entries(NA_MATRIX)) {
    for (const action of actions) pairs.push({ featureKey, action });
  }
  if (pairs.length === 0) return;
  const featureKeys = pairs.map((p) => p.featureKey);
  const actions = pairs.map((p) => p.action);
  // unnest($1::text[], $2::text[]) pairs the two arrays positionally so
  // the cleanup is a single statement rather than N round-trips.
  await pool.query(
    `update role_permissions
        set allowed = false
       from unnest($1::text[], $2::text[]) as na(feature_key, action)
      where role_permissions.feature_key = na.feature_key
        and role_permissions.action = na.action
        and role_permissions.allowed = true`,
    [featureKeys, actions],
  );
  await pool.query(
    `delete from user_permission_overrides
       using unnest($1::text[], $2::text[]) as na(feature_key, action)
      where user_permission_overrides.feature_key = na.feature_key
        and user_permission_overrides.action = na.action`,
    [featureKeys, actions],
  );
}
