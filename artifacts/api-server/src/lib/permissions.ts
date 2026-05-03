import { type Request, type Response, type NextFunction } from "express";
import { pool } from "@workspace/db";

export type Role =
  | "super_admin"
  | "admin"
  | "manager"
  | "technician"
  | "dispatcher"
  | "sales"
  | "billing"
  | "read_only";

export type PortalUser = {
  id: string;
  clerkId?: string | null;
  name: string;
  email: string;
  role: Role;
  department: string;
  managerId?: string | null;
  status: string;
  lastLoginAt?: string | null;
  lastSeenAt?: string | null;
  isOnline: boolean;
  ptoBalanceHours: number;
  avatarUrl?: string | null;
  companyId: string;
  globalSuperAdmin?: boolean;
  monitoringAcknowledgedAt?: string | null;
};

export type AuthedRequest = Request & {
  portalUser?: PortalUser;
  permissions?: string[];
  /** Set when the portal user is being impersonated by a super admin. */
  actualSuperAdmin?: PortalUser;
  /** Set when a Global Super Admin is viewing a different company via company code. */
  gsaTargetCompanyId?: string;
};

export const rolePermissions: Record<Role, string[]> = {
  super_admin: ["*"],
  admin: ["manage_users", "manage_operations", "manage_clients", "view_sensitive", "edit_time", "approve_pto", "publish", "reporting", "export", "view_user_screenshots"],
  manager: ["manage_team", "manage_tickets", "manage_tasks", "view_management", "edit_time", "approve_pto", "publish", "reporting", "export"],
  technician: ["work_tickets", "work_tasks", "time_clock", "view_clients", "view_general_notes"],
  dispatcher: ["dispatch", "manage_tickets", "schedule", "view_clients", "publish_limited"],
  sales: ["view_clients", "view_sales_notes", "manage_sales_notes"],
  billing: ["billing", "view_clients", "view_billing_notes"],
  read_only: ["read_only", "view_general_notes"],
};

export function can(role: Role, permission: string): boolean {
  const permissions = rolePermissions[role] ?? [];
  return permissions.includes("*") || permissions.includes(permission);
}

// ──────────────────────────────────────────────────────────────────────────
// Role hierarchy (Task #203)
//
// A user with `manage_users` can only create / edit / delete other users
// whose role ranks strictly below their own. This keeps a manager from
// promoting themselves (or another manager) up to admin once we open
// `manage_users` to non-super-admins.
//
// Ranking (higher number = more authority):
//   super_admin > admin > manager
//     > {technician, dispatcher, sales, billing}    (peer roles)
//     > read_only
//
// `super_admin` is exempt from the rank check entirely so existing
// super-admin-only flows (including super-admin → super-admin assignment)
// are preserved.
// ──────────────────────────────────────────────────────────────────────────
const ROLE_RANK: Record<Role, number> = {
  super_admin: 100,
  admin: 80,
  manager: 60,
  technician: 40,
  dispatcher: 40,
  sales: 40,
  billing: 40,
  read_only: 20,
};

export function roleRank(role: Role): number {
  return ROLE_RANK[role] ?? 0;
}

/**
 * True iff `actor` is allowed to assign `target` as a role on a user they
 * are creating or editing. Super admins are unrestricted; all other roles
 * may only assign roles strictly below their own rank.
 */
export function canAssignRole(actor: Role, target: Role): boolean {
  if (actor === "super_admin") return true;
  return roleRank(actor) > roleRank(target);
}

/**
 * True iff `actor` is allowed to edit / delete a user whose current role
 * is `targetCurrent`. Same rank rule as `canAssignRole`. Self-management
 * (e.g. editing your own email) is handled separately by callers.
 */
export function canManageUserRole(actor: Role, targetCurrent: Role): boolean {
  if (actor === "super_admin") return true;
  return roleRank(actor) > roleRank(targetCurrent);
}

/**
 * The set of roles `actor` may assign. Super admins get every role
 * (preserving the existing "super admin can promote anyone, including
 * to super_admin" behavior); everyone else gets the strict-below set.
 * Returned in the canonical role declaration order.
 */
const ALL_ROLES: Role[] = [
  "super_admin",
  "admin",
  "manager",
  "technician",
  "dispatcher",
  "sales",
  "billing",
  "read_only",
];

export function assignableRolesFor(actor: Role): Role[] {
  if (actor === "super_admin") return [...ALL_ROLES];
  const a = roleRank(actor);
  return ALL_ROLES.filter((r) => roleRank(r) < a);
}

type PermCache = Record<string, Record<string, boolean>>;

// Cache is keyed by companyId — role_permissions is per-tenant. Mixing
// rows across tenants would let one company's customizations leak into
// another's permission decisions (the original cross-tenant bug).
const dbPermCache = new Map<string, { roles: Record<Role, PermCache>; expiresAt: number }>();
const PERM_CACHE_TTL_MS = 60_000;

export async function loadDbPermissions(companyId: string): Promise<Record<Role, PermCache>> {
  const cached = dbPermCache.get(companyId);
  if (cached && Date.now() < cached.expiresAt) return cached.roles;
  // RLS on role_permissions requires either matching app.current_company_id
  // GUC or app.admin_mode. Within a request handler the GUC is set by
  // tenantClient and matches user.companyId, so the explicit WHERE is
  // redundant for filtering but defends against future callers without
  // tenant context (and against developer error).
  const result = await pool.query<{ role: string; feature_key: string; action: string; allowed: boolean }>(
    `SELECT role, feature_key, action, allowed FROM role_permissions WHERE company_id = $1`,
    [companyId],
  );
  const roles: Record<Role, PermCache> = {} as any;
  for (const row of result.rows) {
    const r = row.role as Role;
    if (!roles[r]) roles[r] = {};
    if (!roles[r][row.feature_key]) roles[r][row.feature_key] = {};
    roles[r][row.feature_key][row.action] = row.allowed;
  }
  dbPermCache.set(companyId, { roles, expiresAt: Date.now() + PERM_CACHE_TTL_MS });
  return roles;
}

export function invalidatePermCache(companyId?: string): void {
  if (companyId) dbPermCache.delete(companyId);
  else dbPermCache.clear();
}

export async function canDb(companyId: string, role: Role, featureKey: string, action: string): Promise<boolean> {
  if (role === "super_admin") return true;
  try {
    const perms = await loadDbPermissions(companyId);
    return perms[role]?.[featureKey]?.[action] === true;
  } catch {
    return can(role, featureKey);
  }
}

export async function canDbWithOverride(companyId: string, userId: string, role: Role, featureKey: string, action: string): Promise<boolean> {
  if (role === "super_admin") return true;
  try {
    const override = await pool.query<{ allowed: boolean }>(
      `SELECT allowed FROM user_permission_overrides WHERE user_id = $1 AND feature_key = $2 AND action = $3`,
      [userId, featureKey, action],
    );
    if (override.rows.length > 0) return override.rows[0].allowed;
  } catch { /* fall through */ }
  return canDb(companyId, role, featureKey, action);
}

export function requirePermission(permission: string) {
  return (req: AuthedRequest, res: Response, next: NextFunction) => {
    const user = req.portalUser;
    if (!user || !can(user.role, permission)) {
      res.status(403).json({ message: "Forbidden" });
      return;
    }
    next();
  };
}

export function requirePermissionDb(featureKey: string, action: string) {
  return async (req: AuthedRequest, res: Response, next: NextFunction) => {
    const user = req.portalUser;
    if (!user) {
      res.status(401).json({ message: "Unauthorized" });
      return;
    }
    const allowed = await canDbWithOverride(user.companyId, user.id, user.role, featureKey, action);
    if (!allowed) {
      res.status(403).json({ message: "Forbidden" });
      return;
    }
    next();
  };
}

export function requireAnyPermission(...permissions: string[]) {
  return (req: AuthedRequest, res: Response, next: NextFunction) => {
    const user = req.portalUser;
    if (!user || !permissions.some((p) => can(user.role, p))) {
      res.status(403).json({ message: "Forbidden" });
      return;
    }
    next();
  };
}
