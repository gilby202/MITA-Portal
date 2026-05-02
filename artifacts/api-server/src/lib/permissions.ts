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

type PermCache = Record<string, Record<string, boolean>>;
let dbPermCache: { roles: Record<Role, PermCache>; expiresAt: number } | null = null;
const PERM_CACHE_TTL_MS = 60_000;

export async function loadDbPermissions(): Promise<Record<Role, PermCache>> {
  if (dbPermCache && Date.now() < dbPermCache.expiresAt) return dbPermCache.roles;
  const result = await pool.query<{ role: string; feature_key: string; action: string; allowed: boolean }>(
    `SELECT role, feature_key, action, allowed FROM role_permissions`
  );
  const roles: Record<Role, PermCache> = {} as any;
  for (const row of result.rows) {
    const r = row.role as Role;
    if (!roles[r]) roles[r] = {};
    if (!roles[r][row.feature_key]) roles[r][row.feature_key] = {};
    roles[r][row.feature_key][row.action] = row.allowed;
  }
  dbPermCache = { roles, expiresAt: Date.now() + PERM_CACHE_TTL_MS };
  return roles;
}

export function invalidatePermCache(): void {
  dbPermCache = null;
}

export async function canDb(role: Role, featureKey: string, action: string): Promise<boolean> {
  if (role === "super_admin") return true;
  try {
    const perms = await loadDbPermissions();
    return perms[role]?.[featureKey]?.[action] === true;
  } catch {
    return can(role, featureKey);
  }
}

export async function canDbWithOverride(userId: string, role: Role, featureKey: string, action: string): Promise<boolean> {
  if (role === "super_admin") return true;
  try {
    const override = await pool.query<{ allowed: boolean }>(
      `SELECT allowed FROM user_permission_overrides WHERE user_id = $1 AND feature_key = $2 AND action = $3`,
      [userId, featureKey, action]
    );
    if (override.rows.length > 0) return override.rows[0].allowed;
  } catch { /* fall through */ }
  return canDb(role, featureKey, action);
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
    const allowed = await canDbWithOverride(user.id, user.role, featureKey, action);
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
