import { AsyncLocalStorage } from "node:async_hooks";
import { Readable } from "node:stream";
import archiver from "archiver";
import { Router, type IRouter, type Request, type Response, type NextFunction } from "express";
import { getAuth, createClerkClient } from "@clerk/express";
import { pool } from "@workspace/db";
import * as api from "@workspace/api-zod";
import { logger } from "../lib/logger";
import { extractMentions, serializeMention, diffMentions } from "../lib/mentions";
import {
  NOTIFICATION_CATEGORIES,
  publishNotificationCreated,
  publishNotificationRead,
  registerSseClient,
  sseClientCount,
  type NotificationCategory,
  type NotificationPayload,
} from "../lib/notificationsBus";
import {
  CATEGORY_META,
  CATEGORY_META_BY_KEY,
  DEFAULT_QUIET_HOURS,
  NOTIFICATION_CHANNELS,
  decideDelivery,
  isKnownCategory,
  mergePreferences,
  parseHHMM,
  type ChannelPrefs,
  type NotificationChannel,
  type PreferenceMatrix,
  type QuietHours,
} from "../lib/notificationPreferences";
import {
  getCachedVapidPublicKey,
  isPushConfigured,
  loadVapid,
  sendWebPush,
  validatePushEndpoint,
  type WebPushPayload,
} from "../lib/webPush";
import { decryptVaultBody, encryptVaultBody, type VaultBody } from "../lib/vault-crypto";
import { getAnthropic, isAnthropicConfigured } from "@workspace/integrations-anthropic-ai";
import { ObjectStorageService, ObjectNotFoundError, objectStorageClient } from "../lib/objectStorage";
import { assertUploadAllowed, safeDownloadContentType } from "../lib/uploadPolicy";
import { z } from "zod";
import { stripNaEntries, cleanupNaPermissions } from "../lib/permissionsMatrix";
import {
  renderUserReport,
  type ReportType,
  type TimeEntryRow,
  type TicketRow,
  type TaskRow,
  type AssetRow,
  type BadgeRow,
} from "../lib/pdfReport";
import { sendMail } from "../lib/mailer";
import {
  defaultLinkFor,
  filterAnnouncementPushRecipients,
  notificationFromRow,
  resolveAnnouncementPushRoles,
  resolveRecipientIds,
  type CreateNotificationInput,
} from "../lib/notificationHelpers";
import {
  type Role,
  type PortalUser,
  type AuthedRequest,
  rolePermissions,
  can,
  loadDbPermissions,
  invalidatePermCache,
  canDb,
  canDbWithOverride,
  requirePermission,
  requirePermissionDb,
  requireAnyPermission,
} from "../lib/permissions";

export type { CreateNotificationInput } from "../lib/notificationHelpers";
export { defaultLinkFor } from "../lib/notificationHelpers";

const router: IRouter = Router();

let seeded = false;

function id(prefix: string) {
  return `${prefix}-${crypto.randomUUID().slice(0, 8)}`;
}

function iso(value: unknown) {
  if (!value) return null;
  return new Date(value as string).toISOString();
}

function today(offsetDays = 0) {
  const date = new Date();
  date.setDate(date.getDate() + offsetDays);
  return date.toISOString();
}

function dateOnly() {
  return new Date().toISOString().slice(0, 10);
}

function userRow(row: any, timeoutMinutes = 5): PortalUser {
  const lastSeenAt = iso(row.last_seen_at);
  const isOnline = lastSeenAt ? (Date.now() - new Date(lastSeenAt).getTime()) < timeoutMinutes * 60 * 1000 : false;
  return {
    id: row.id,
    clerkId: row.clerk_id ?? null,
    name: row.name,
    email: row.email,
    role: row.role,
    department: row.department,
    managerId: row.manager_id ?? null,
    status: row.status,
    lastLoginAt: iso(row.last_login_at),
    lastSeenAt,
    isOnline,
    ptoBalanceHours: Number(row.pto_balance_hours ?? 0),
    avatarUrl: row.avatar_url ?? null,
    companyId: row.company_id ?? "co-demo",
    globalSuperAdmin: Boolean(row.global_super_admin),
    monitoringAcknowledgedAt: iso(row.monitoring_acknowledged_at),
  };
}

function ticketRow(row: any) {
  return {
    id: row.id,
    ticketNumber: Number(row.ticket_number ?? 0),
    ticketCode: row.ticket_code ?? null,
    title: row.title,
    description: row.description ?? "",
    clientId: row.client_id,
    clientName: row.client_name,
    category: row.category,
    source: row.source ?? "Portal",
    priority: row.priority,
    status: row.status,
    slaLevelId: row.sla_level_id ?? null,
    slaLevelName: row.sla_level_name ?? null,
    slaResponseHours: row.sla_response_hours ? Number(row.sla_response_hours) : null,
    assignedToId: row.assigned_to_id ?? null,
    assignedToName: row.assigned_to_name ?? null,
    createdById: row.created_by_id ?? null,
    createdByName: row.created_by_name ?? "",
    billingStatus: row.billing_status ?? "Non-billable",
    dueDate: iso(row.due_date) ?? today(),
    updatedAt: iso(row.updated_at) ?? today(),
    totalWorkedMinutes: Number(row.total_worked_minutes ?? 0),
    hasActiveWork: Boolean(row.has_active_work),
    activeWorkerNames: row.active_worker_names
      ? (row.active_worker_names as string).split("||").filter(Boolean)
      : [],
    allowedRoles: Array.isArray(row.allowed_roles) ? row.allowed_roles : [],
  };
}

// Mirrors the postgres `portal_role` enum. Used when we need to enumerate
// every possible role (e.g. computing which roles are allowed to see a
// specific ticket given its allowed_roles + visibility settings).
const PORTAL_ROLES = [
  "super_admin",
  "admin",
  "manager",
  "technician",
  "dispatcher",
  "sales",
  "billing",
  "read_only",
] as const;

const DEFAULT_TICKET_VISIBILITY = { defaultVisibility: "all", adminCanOverride: true, managerCanSeeAll: false };
async function getTicketVisibilitySettings() {
  const result = await pool.query("select value from system_settings where key = 'ticket_visibility'");
  return { ...DEFAULT_TICKET_VISIBILITY, ...(result.rows[0]?.value ?? {}) };
}
function canSeeTicket(role: string, allowedRoles: string[], vis: typeof DEFAULT_TICKET_VISIBILITY): boolean {
  if (role === "super_admin") return true;
  if (vis.adminCanOverride && role === "admin") return true;
  if (vis.managerCanSeeAll && role === "manager") return true;
  if (!allowedRoles || allowedRoles.length === 0) return vis.defaultVisibility === "all";
  return allowedRoles.includes(role);
}

// Shared guard for ticket sub-endpoints (comments, work sessions, etc.).
// Loads `tickets.allowed_roles` + cached visibility settings and enforces
// the same `canSeeTicket` rule as `GET /tickets/:id` and `PATCH /tickets/:id`.
// Returns { allowedRoles, title } when access is permitted, or null after
// sending the appropriate 404 / 403 response — callers must `return` on null.
async function assertCanSeeTicket(
  req: AuthedRequest,
  res: import("express").Response,
  ticketId: string,
): Promise<{ allowedRoles: string[]; title: string } | null> {
  const row = await pool.query<{ title: string; allowed_roles: string[] | null }>(
    "select title, allowed_roles from tickets where id = $1",
    [ticketId],
  );
  if (!row.rows[0]) {
    res.status(404).json({ message: "Ticket not found" });
    return null;
  }
  const allowedRoles: string[] = Array.isArray(row.rows[0].allowed_roles)
    ? (row.rows[0].allowed_roles as string[])
    : [];
  const vis = await getTicketVisibilitySettings();
  if (!canSeeTicket(req.portalUser!.role, allowedRoles, vis)) {
    res.status(403).json({ message: "Access denied — you do not have permission to view this ticket." });
    return null;
  }
  return { allowedRoles, title: row.rows[0].title };
}

function taskRow(row: any) {
  return {
    id: row.id,
    title: row.title,
    assignedToId: row.assigned_to_id ?? null,
    assignedToName: row.assigned_to_name ?? null,
    assignedRole: row.assigned_role ?? null,
    clientId: row.client_id ?? null,
    clientName: row.client_name ?? null,
    ticketId: row.ticket_id ?? null,
    dueDate: iso(row.due_date) ?? today(),
    priority: row.priority,
    status: row.status,
    recurring: Boolean(row.recurring),
    sourceRuleId: row.source_rule_id ?? null,
    sourceRuleTitle: row.source_rule_title ?? null,
    notes: row.notes ?? "",
    createdAt: iso(row.created_at) ?? "",
    completedById: row.completed_by_id ?? null,
    completedByName: row.completed_by_name ?? null,
    completedAt: iso(row.completed_at),
  };
}

// SQL fragment that resolves a client's display name with the same fallback
// the JS `clientDisplayName()` helper uses: business name -> "first last"
// -> legacy main_contact -> the literal "(unnamed client)". Pass the alias
// the clients table is bound to in the surrounding query (e.g. "c", "pc",
// "clients").
function clientDisplayNameSql(alias: string): string {
  return `coalesce(nullif(trim(${alias}.business_name), ''), nullif(trim(coalesce(${alias}.main_contact_first, '') || ' ' || coalesce(${alias}.main_contact_last, '')), ''), nullif(trim(${alias}.main_contact), ''), '(unnamed client)')`;
}

function clientDisplayName(row: { business_name?: string | null; main_contact_first?: string | null; main_contact_last?: string | null; main_contact?: string | null }): string {
  const business = (row.business_name ?? "").trim();
  if (business) return business;
  const first = (row.main_contact_first ?? "").trim();
  const last = (row.main_contact_last ?? "").trim();
  const combined = `${first} ${last}`.trim();
  if (combined) return combined;
  return (row.main_contact ?? "").trim();
}

function clientRow(row: any) {
  // Prefer the new split columns when present, but fall back to splitting
  // the legacy `main_contact` string so legacy rows that haven't been
  // backfilled yet still surface usable first/last values to the UI
  // (otherwise the inline edit form would render blank inputs and a
  // subsequent save would erase the contact's name entirely).
  let first = (row.main_contact_first ?? "").trim();
  let last = (row.main_contact_last ?? "").trim();
  if (!first && !last) {
    const legacy = (row.main_contact ?? "").trim();
    if (legacy) {
      const sp = legacy.indexOf(" ");
      if (sp > 0) { first = legacy.slice(0, sp); last = legacy.slice(sp + 1).trim(); }
      else { first = legacy; last = ""; }
    }
  }
  // mainContact stays in the response as the canonical "First Last" string,
  // derived so any legacy client (tickets, assets, vault, dashboards) that
  // still reads `client.mainContact` keeps working unchanged.
  const derivedFullName = `${first} ${last}`.trim() || (row.main_contact ?? "");
  return {
    id: row.id,
    businessName: row.business_name ?? "",
    mainContact: derivedFullName,
    mainContactFirst: first,
    mainContactLast: last,
    phone: row.phone,
    email: row.email,
    address: row.address,
    website: row.website ?? "",
    industry: row.industry ?? "",
    status: row.status ?? "active",
    assignedManagerId: row.assigned_manager_id ?? null,
    accountManager: row.account_manager ?? "",
    tags: row.tags ?? [],
    slaLevelId: row.sla_level_id ?? null,
    slaLevelName: row.sla_level_name ?? null,
    openTickets: Number(row.open_tickets ?? 0),
    deviceCount: Number(row.device_count ?? (row.devices?.length ?? 0)),
    createdAt: iso(row.created_at) ?? today(),
    updatedAt: iso(row.updated_at) ?? today(),
  };
}

function contactRow(row: any) {
  return {
    id: row.id,
    clientId: row.client_id,
    name: row.name,
    title: row.title ?? "",
    phone: row.phone ?? "",
    email: row.email ?? "",
    isPrimary: Boolean(row.is_primary),
    notes: row.notes ?? "",
    createdAt: iso(row.created_at) ?? today(),
  };
}

function noteRow(row: any) {
  return {
    id: row.id,
    clientId: row.client_id,
    body: row.body,
    visibility: row.visibility,
    createdByName: row.created_by_name,
    updatedAt: iso(row.updated_at) ?? today(),
  };
}

function activityRow(row: any) {
  return {
    id: row.id,
    actorId: row.actor_id,
    actorName: row.actor_name,
    actorAvatarUrl: row.actor_avatar_url ?? null,
    action: row.action,
    entityType: row.entity_type,
    entityId: row.entity_id,
    summary: row.summary,
    createdAt: iso(row.created_at) ?? today(),
  };
}

function visibleTo(role: Role, visibility: string) {
  if (role === "super_admin" || role === "admin") return true;
  if (visibility === "general_internal") return true;
  if (visibility === "sales_only") return role === "sales";
  if (visibility === "management_only") return role === "manager";
  if (visibility === "billing_only") return role === "billing";
  return false;
}

// When a super admin is impersonating another user, all audit records are
// written under the real super admin's ID (not the impersonated user's ID).
// AsyncLocalStorage carries the real actor through the async call chain so
// all existing audit() call-sites automatically produce the right actor —
// no changes to individual route handlers required.
const impersonationAuditCtx = new AsyncLocalStorage<{ realAdminId: string }>();

// ────────────────────────────────────────────────────────────────────────
// MULTI-TENANT INFRASTRUCTURE (Task #146)
//
// `tenantCtx` carries the per-request DB client (which has begun a tx and
// `set local app.current_company_id = $1`) through the async call chain.
// Every `pool.query(...)` call inside an authed route handler routes
// through this client thanks to the monkey-patches below — so existing
// queries automatically pick up RLS isolation and the BEFORE INSERT
// trigger that auto-stamps company_id.
//
// When `tenantCtx` has no active store (seed code, background sweeps,
// pre-auth lookups) queries fall back to the raw pool. Seed/migration code
// wraps cross-tenant work in withAdminContext (which sets admin_mode='true')
// so RLS lets it see every tenant's rows without requiring a company GUC.
// ────────────────────────────────────────────────────────────────────────
// Structural shape of the bits of `pg.PoolClient` we use here. We avoid
// importing from `@types/pg` (this package doesn't depend on it; see the
// matching comment near `PtoTxClient` further down). Keeping this typed
// (instead of `any`) lets the rest of the section be strictly typed.
type PoolClient = {
  query: typeof pool.query;
  release(err?: unknown): void;
};
type TenantStore = { client: PoolClient; companyId: string; adminMode?: boolean };
const tenantCtx = new AsyncLocalStorage<TenantStore>();

// Tenant-aware monkey patch for pg's Pool.query / Pool.connect.
//
// pg's Pool/PoolClient.query is heavily overloaded — TypeScript's
// `Parameters<>` only resolves the last overload, so the wrapper itself
// has to do dynamic dispatch. We isolate the dispatch to one tiny helper
// and keep callers fully typed.
//
// eslint-disable @typescript-eslint/no-explicit-any -- pg.Pool's query/connect
// are overloaded methods; the wrapper must forward arbitrary argument
// shapes. Casts are confined to this section.
type PoolQueryFn = typeof pool.query;
type PoolConnectFn = typeof pool.connect;

const _origPoolQuery: PoolQueryFn = pool.query.bind(pool) as PoolQueryFn;
const _origPoolConnect: PoolConnectFn = pool.connect.bind(pool) as PoolConnectFn;

type DynamicFn = (...args: unknown[]) => unknown;

function dispatchQuery(target: PoolQueryFn, args: unknown[]): unknown {
  return (target as unknown as DynamicFn)(...args);
}

// Route pool.query through the active context-bound client when one is
// active.
const tenantAwareQuery = function tenantAwareQuery(...args: unknown[]): unknown {
  const store = tenantCtx.getStore();
  if (store) {
    const clientQuery = store.client.query.bind(store.client) as PoolQueryFn;
    return dispatchQuery(clientQuery, args);
  }
  return dispatchQuery(_origPoolQuery, args);
} as unknown as PoolQueryFn;
(pool as unknown as { query: PoolQueryFn }).query = tenantAwareQuery;

// Wrap a client so the first `BEGIN` it sees automatically follows with
// `select set_config('app.current_company_id', $1, true)` — letting RLS
// and the BEFORE INSERT trigger pick up the tenant inside the
// transaction. Used by the explicit `pool.connect()` transaction
// callers (delete-client cascade, profile updates, etc.) so they need
// no per-call edits.
function wrapClientForTenant(client: PoolClient, store: TenantStore): void {
  const clientQuery = client.query.bind(client) as PoolQueryFn;
  let beganLocal = false;
  const wrappedQuery = async function wrappedQuery(...args: unknown[]): Promise<unknown> {
    const first = args[0];
    const sqlText: string | undefined =
      typeof first === "string"
        ? first
        : typeof (first as { text?: unknown })?.text === "string"
          ? ((first as { text: string }).text)
          : undefined;
    const result = await dispatchQuery(clientQuery, args);
    if (!beganLocal && sqlText && /^\s*begin\b/i.test(sqlText)) {
      beganLocal = true;
      // Drop superuser privileges then set the tenant GUC so RLS applies.
      if (!store.adminMode) {
        await clientQuery("set local role portal_app");
        await clientQuery(
          "select set_config('app.current_company_id', $1, true)",
          [store.companyId],
        );
      } else {
        await clientQuery("set local role portal_app");
        await clientQuery("select set_config('app.admin_mode', 'true', true)");
      }
    }
    return result;
  };
  (client as unknown as { query: PoolQueryFn }).query = wrappedQuery as unknown as PoolQueryFn;
}

// Route pool.connect() — supports BOTH calling conventions:
//   - Callback: `pool.connect((err, client, release) => …)` — pg uses
//     this INTERNALLY to acquire a client for pool.query. Dropping the
//     callback would hang every query indefinitely.
//   - Promise: `await pool.connect()` — used by explicit transaction
//     blocks in route handlers (12 call sites).
// We wrap the client only when a tenant store is active.
const tenantAwareConnect = function tenantAwareConnect(...args: unknown[]): unknown {
  const store = tenantCtx.getStore();
  const cb = args[0];
  if (typeof cb === "function") {
    type ConnectCb = (err: Error | undefined, client: PoolClient, release: () => void) => void;
    const callback = cb as ConnectCb;
    return (_origPoolConnect as unknown as (cb: ConnectCb) => void)(
      (err, client, release) => {
        if (!err && client && store) wrapClientForTenant(client, store);
        callback(err, client, release);
      },
    );
  }
  const result = (_origPoolConnect as unknown as () => Promise<PoolClient>)();
  // Skip tenant-wrapping in admin-mode context — the client will not set
  // a company GUC and must not acquire a nested tenant transaction.
  if (!store || store.adminMode) return result;
  return result.then((client) => {
    wrapClientForTenant(client, store);
    return client;
  });
} as unknown as PoolConnectFn;
(pool as unknown as { connect: PoolConnectFn }).connect = tenantAwareConnect;
// eslint-enable @typescript-eslint/no-explicit-any

// Per-request middleware: opens a pooled client, BEGINs a tx, sets the
// company GUC, runs the handler inside the tenantCtx async store, and
// commits/rollbacks + releases on response end. Mounted AFTER currentUser
// so we know which company the request belongs to.
/**
 * Run a background-job callback inside a per-tenant transaction so the
 * BEFORE INSERT trigger and RLS policies see the right
 * `app.current_company_id` GUC. Without this wrapper, any INSERT issued
 * from a sweep / recurring rule / cron would fall through the trigger's
 * legacy `'co-demo'` fallback and silently mis-stamp the row.
 *
 * Use it any time non-request code (sweeps, recurring rules, cron, CLI)
 * needs to write tenant-scoped data:
 *
 *   await withTenantContext(rule.company_id, async () => {
 *     await pool.query("insert into tasks ..."); // scoped by GUC
 *   });
 *
 * Reads inside the callback are also scoped — pass the system tenant
 * context (e.g. iterate companies in the outer loop, do the per-rule
 * select+insert inside) when you need that.
 */
export async function withTenantContext<T>(companyId: string, fn: () => Promise<T>): Promise<T> {
  if (!companyId) throw new Error("withTenantContext: companyId required");
  const client = await _origPoolConnect();
  let committed = false;
  try {
    await client.query("begin");
    // Switch from the postgres superuser to portal_app (non-superuser) so
    // that RLS policies on tenant tables are actually enforced. Without this
    // the postgres superuser bypasses RLS entirely regardless of GUC values.
    await client.query("set local role portal_app");
    // `SET LOCAL` does not accept bind parameters in Postgres, so use the
    // `set_config(name, value, is_local)` function instead. is_local=true
    // makes it transaction-scoped (resets on commit/rollback).
    await client.query("select set_config('app.current_company_id', $1, true)", [companyId]);
    const result = await tenantCtx.run({ client, companyId }, fn);
    await client.query("commit");
    committed = true;
    return result;
  } finally {
    if (!committed) {
      try { await client.query("rollback"); } catch { /* ignore */ }
    }
    try { client.release(); } catch { /* ignore */ }
  }
}

/**
 * Run a callback that needs to read/update rows across ALL tenants — e.g. a
 * cross-tenant lookup by clerk_id, a GSA scan, or a migration that touches
 * every tenant's rows in one pass. Sets `app.admin_mode = 'true'` so the RLS
 * policy grants access to every row regardless of company_id GUC.
 *
 * Rules:
 *  - Do NOT use this for single-tenant reads/writes; use withTenantContext instead.
 *  - Do NOT INSERT into tenant tables here; the trigger requires either a
 *    non-null company_id or the GUC to be set.
 *  - All pool.query() calls inside fn() are routed through the admin client via
 *    AsyncLocalStorage — do not call pool.connect() inside fn() because that
 *    bypasses the tenant-aware routing.
 */
export async function withAdminContext<T>(fn: () => Promise<T>): Promise<T> {
  const client = await _origPoolConnect();
  let committed = false;
  try {
    await client.query("begin");
    // Same role switch as withTenantContext: portal_app is non-superuser so
    // RLS actually runs. admin_mode='true' is then the only GUC-level bypass.
    await client.query("set local role portal_app");
    await client.query("select set_config('app.admin_mode', 'true', true)");
    const result = await tenantCtx.run({ client, companyId: "", adminMode: true }, fn);
    await client.query("commit");
    committed = true;
    return result;
  } finally {
    if (!committed) {
      try { await client.query("rollback"); } catch { /* ignore */ }
    }
    try { client.release(); } catch { /* ignore */ }
  }
}

/**
 * Seed default per-company data for a newly created company (or backfill
 * for companies that existed before per-company defaults were introduced).
 * All INSERTs use ON CONFLICT DO NOTHING, making this safe to re-run.
 *
 * Covers: badge_definitions (12 built-ins), system_settings (profile_settings,
 * ticket_visibility, leaderboard defaults), role_profile_permissions (8 roles),
 * checklist_templates (per-company deterministic IDs).
 */
export async function seedCompanyDefaults(companyId: string): Promise<void> {
  await withTenantContext(companyId, async () => {
    // ── Platform admin (Kyle) ────────────────────────────────────────────
    // Kyle only lives in co-demo. He accesses other companies via Global Super
    // Admin (GSA) without being a team member there — he appears as
    // "My IT Assistance Support" rather than as a regular employee.
    if (companyId === "co-demo") {
      await pool.query(
        `insert into portal_users
           (id, name, email, role, department, status, global_super_admin, company_id)
         values ('u-super', 'Kyle Gilbert', 'kyle.gilbert@myitassistance.com', 'super_admin', 'Executive', 'active', true, 'co-demo')
         on conflict (id) do nothing`,
      );
    }

    // ── Default SLA levels ───────────────────────────────────────────────
    await pool.query(`
      insert into sla_levels (id, name, response_hours, resolution_hours, color) values
      ($1||'-sla-basic',    'Basic',    16,  72, '#6B7280'),
      ($1||'-sla-standard', 'Standard',  8,  24, '#3B82F6'),
      ($1||'-sla-priority', 'Priority',  4,   8, '#F59E0B'),
      ($1||'-sla-critical', 'Critical',  1,   4, '#EF4444')
      on conflict (id) do nothing
    `, [companyId]);

    // ── Badge definitions (built-ins) ────────────────────────────────
    await pool.query(`
      insert into badge_definitions (key, name, description, icon, category, rule_type, rule_config, enabled, default_public, built_in) values
      ('first-ticket-closed','First Ticket Closed','Resolved or closed your very first ticket.','award','tickets','tickets_closed_total',$1::jsonb,true,true,true),
      ('ten-tickets-closed','10 Tickets Closed','Resolved or closed 10 tickets.','medal','tickets','tickets_closed_total',$2::jsonb,true,true,true),
      ('hundred-tickets-closed','100 Tickets Closed','Resolved or closed 100 tickets.','crown','tickets','tickets_closed_total',$3::jsonb,true,true,true),
      ('fast-responder','Fast Responder','Posted the first reply on 5 tickets within 15 minutes of creation.','zap','tickets','fast_response',$4::jsonb,true,true,true),
      ('top-closer','Top Closer','Closed 20 tickets in a single 7-day window.','flame','tickets','tickets_closed_in_window',$5::jsonb,true,true,true),
      ('perfect-week','Perfect Week','Clocked in on 5 different days within the past week.','star','time','perfect_week',$6::jsonb,true,true,true),
      ('no-missed-clockouts','No Missed Clock-Outs','30 days without an auto clock-out.','shield-check','time','no_missed_clockouts_streak',$7::jsonb,true,true,true),
      ('asset-manager','Asset Manager','Personally assigned 10 assets to teammates or clients.','boxes','assets','assets_assigned_total',$8::jsonb,true,true,true),
      ('documentation-contributor','Documentation Contributor','Made 5 SOP edits.','file-text','sops','sop_edits_total',$9::jsonb,true,true,true),
      ('maintenance-pro','Maintenance Pro','Completed 10 recurring maintenance tasks.','wrench','tasks','recurring_tasks_completed_total',$10::jsonb,true,true,true),
      ('security-watchdog','Security Watchdog','Added 5 entries to a client vault.','key-round','security','vault_items_added_total',$11::jsonb,true,true,true),
      ('team-player','Team Player','Posted 20 ticket comments.','users','engagement','comments_total',$12::jsonb,true,true,true),
      ('first-ticket-opened','First Ticket Opened','Created your very first ticket.','award','tickets','tickets_opened_total',$13::jsonb,true,true,true),
      ('ticket-reporter','Ticket Reporter','Opened 25 tickets.','file-text','tickets','tickets_opened_total',$14::jsonb,true,true,true)
      on conflict (company_id, key) do nothing
    `, [
      JSON.stringify({ count: 1 }),
      JSON.stringify({ count: 10 }),
      JSON.stringify({ count: 100 }),
      JSON.stringify({ thresholdMinutes: 15, count: 5 }),
      JSON.stringify({ count: 20, windowDays: 7 }),
      JSON.stringify({ daysWorked: 5 }),
      JSON.stringify({ days: 30 }),
      JSON.stringify({ count: 10 }),
      JSON.stringify({ count: 5 }),
      JSON.stringify({ count: 10 }),
      JSON.stringify({ count: 5 }),
      JSON.stringify({ count: 20 }),
      JSON.stringify({ count: 1 }),
      JSON.stringify({ count: 25 }),
    ]);

    // ── Role profile permissions (8 default roles) ───────────────────────
    await pool.query(`
      insert into role_profile_permissions (role, can_edit_own, can_view_hidden_stats, can_appear_on_leaderboard, can_export_report) values
      ('super_admin', true, true, true, true),
      ('admin', true, true, true, true),
      ('manager', true, true, true, true),
      ('technician', true, false, true, false),
      ('dispatcher', true, false, true, false),
      ('sales', true, false, true, false),
      ('billing', true, false, true, false),
      ('read_only', false, false, false, false)
      on conflict (company_id, role) do nothing
    `);

    // ── Checklist templates ─────────────────────────────────────────────
    // IDs are deterministic: <pfx><baseId> so this is idempotent.
    // co-demo uses no prefix to remain compatible with rows seeded before
    // seedCompanyDefaults was introduced; all other tenants use "<companyId>-".
    const pfx = companyId === "co-demo" ? "" : `${companyId}-`;
    await pool.query(`
      insert into checklist_templates (id, role, label, sort_order) values
      ($1||'clt-tech-1','technician','Review assigned tickets and SLA risk',0),
      ($1||'clt-tech-2','technician','Verify backup alerts',1),
      ($1||'clt-tech-3','technician','Document ticket notes before handoff',2),
      ($1||'clt-dispatch-1','dispatcher','Review unassigned ticket queue',0),
      ($1||'clt-dispatch-2','dispatcher','Confirm today scheduled work',1),
      ($1||'clt-dispatch-3','dispatcher','Triage overnight emergency tickets',2),
      ($1||'clt-manager-1','manager','Review overdue tickets and time clock exceptions',0),
      ($1||'clt-manager-2','manager','Approve pending PTO requests',1),
      ($1||'clt-manager-3','manager','Check team utilization for the day',2),
      ($1||'clt-billing-1','billing','Check ready-to-bill tickets',0),
      ($1||'clt-billing-2','billing','Reconcile invoices flagged for review',1),
      ($1||'clt-super-1','super_admin','Review system audit log for unusual activity',0),
      ($1||'clt-super-2','super_admin','Confirm overnight backups completed',1),
      ($1||'clt-admin-1','admin','Review new user requests and role changes',0),
      ($1||'clt-admin-2','admin','Audit timesheet exceptions',1),
      ($1||'clt-sales-1','sales','Follow up on open quotes and proposals',0),
      ($1||'clt-sales-2','sales','Log sales calls and update opportunity notes',1),
      ($1||'clt-readonly-1','read_only','Review compliance dashboards',0)
      on conflict (id) do nothing
    `, [pfx]);

    // ── System settings — defaults ───────────────────────────────────────
    await pool.query(`
      insert into system_settings (key, value) values
      ('profile_settings', $1::jsonb),
      ('ticket_visibility', $2::jsonb),
      ('leaderboards',      $3::jsonb)
      on conflict (company_id, key) do nothing
    `, [
      JSON.stringify({
        enabled: true,
        statVisibility: {
          ticketsClosed: true, activeTickets: true, completedTickets: true,
          totalTimeWorked: false, totalAssignedAssets: true, avgResolutionTime: false,
        },
      }),
      JSON.stringify({ showClientName: true, showPriority: true, showSLA: true }),
      JSON.stringify({ enabled: true, showPoints: true, showBadges: true }),
    ]);

    // ── App settings — branding defaults ────────────────────────────────
    // app_settings has PK (company_id, key) and stores per-company config
    // such as the logo. Seed with a null logo so the key always exists.
    await pool.query(`
      insert into app_settings (key, value) values ('logo_data_url', null)
      on conflict (company_id, key) do nothing
    `);

    // ── Checklist default templates + settings ───────────────────────────
    // Pre-configure the standard daily checklist defaults for every role so
    // that new employees immediately see a useful starting checklist.
    // IDs are deterministic: <pfx><baseId> (same prefix logic as checklist_templates).
    const cdtPfx = companyId === "co-demo" ? "" : `${companyId}-`;
    const roles = [
      "technician", "dispatcher", "manager", "billing",
      "super_admin", "admin", "sales", "read_only",
    ] as const;
    // The same default items apply across all roles for the daily cadence.
    const defaultItems = [
      "Review assigned work",
      "Update notes before handoff",
      "Check notifications",
    ];
    for (const role of roles) {
      await pool.query(
        `insert into checklist_default_templates (id, role, cadence, label, sort_order) values
         ($1||$2||'-cdt-1',$2,'daily',$3,0),
         ($1||$2||'-cdt-2',$2,'daily',$4,1),
         ($1||$2||'-cdt-3',$2,'daily',$5,2)
         on conflict (id) do nothing`,
        [cdtPfx, role, ...defaultItems],
      );
      await pool.query(
        `insert into checklist_default_settings (role, cadence, configured_at, configured_by)
         values ($1,'daily',now(),'system')
         on conflict (company_id, role, cadence) do nothing`,
        [role],
      );
    }

    // ── Default PTO policy ───────────────────────────────────────────────
    // Every tenant needs exactly one PTO policy row (id='global'). The
    // BEFORE INSERT trigger fills in company_id from the GUC, so the
    // composite PK (company_id, id) is satisfied. The ON CONFLICT guard
    // makes this idempotent — it is a no-op once the admin has saved their
    // own policy via PUT /pto/policy.
    await pool.query(`
      insert into pto_policies (id, min_notice_days, max_consecutive_days, max_balance_hours, max_overlap_per_day, blackout_ranges, updated_at, updated_by)
      values ('global', 3, 5, 240, 1, '[]'::jsonb, now(), 'system')
      on conflict (company_id, id) do nothing
    `);
  });

  // ── Per-tenant role_permissions seed ─────────────────────────────────
  // role_permissions is per-tenant (see "Per-tenant role_permissions
  // migration" in doSeed). For brand-new tenants we copy the co-demo
  // template so they get a working baseline of feature/action toggles
  // for every role; admins can then customize via the Permissions UI
  // without affecting any other tenant. Skipped for co-demo itself,
  // which is seeded by doSeed (and via the migration backfill).
  //
  // We deliberately run this OUTSIDE withTenantContext: the SELECT side
  // reads co-demo rows, which RLS would block under the new tenant's
  // GUC. withAdminContext bypasses RLS for the duration of the copy;
  // the explicit `c.id, ...` projection still anchors every inserted
  // row to the new tenant.
  if (companyId !== "co-demo") {
    await withAdminContext(async () => {
      await pool.query(
        `insert into role_permissions (id, company_id, role, feature_key, action, allowed)
         select 'rp-' || $1 || '-' || rp.role || '-' || rp.feature_key || '-' || rp.action,
                $1, rp.role, rp.feature_key, rp.action, rp.allowed
           from role_permissions rp
          where rp.company_id = 'co-demo'
         on conflict (company_id, role, feature_key, action) do nothing`,
        [companyId]
      );
    });
  }
}

async function tenantClient(req: AuthedRequest, res: Response, next: NextFunction) {
  const companyId = req.gsaTargetCompanyId ?? req.portalUser?.companyId;
  if (!companyId) {
    res.status(401).json({ message: "Tenant context unavailable" });
    return;
  }
  const client = await _origPoolConnect();
  try {
    await client.query("begin");
    // Drop superuser privileges for this transaction so RLS is enforced.
    await client.query("set local role portal_app");
    await client.query("select set_config('app.current_company_id', $1, true)", [companyId]);
  } catch (err) {
    client.release();
    next(err);
    return;
  }
  let finished = false;
  const finish = async (commit: boolean) => {
    if (finished) return;
    finished = true;
    try {
      const result = await client.query(commit ? "commit" : "rollback");
      // Postgres responds to COMMIT with the command tag "ROLLBACK" when the
      // transaction was already aborted (e.g. an earlier statement errored
      // and was never recovered). Without this guard the silent rollback
      // looks like a successful 200 to the caller while no row actually
      // changed — exactly the bug class that motivated this log line.
      if (commit && result?.command === "ROLLBACK") {
        logger.error(
          {
            method: req.method,
            url: req.originalUrl ?? req.url,
            userId: req.portalUser?.id,
            companyId,
          },
          "tenantClient: COMMIT was converted to ROLLBACK — request transaction was aborted before finish; client changes were discarded",
        );
      }
    } catch (err) {
      // Connection may be gone; we cannot recover, but make the failure
      // visible — silently dropping commit/rollback errors hides the same
      // class of "the response said 200 but nothing changed" bug.
      logger.warn(
        {
          err,
          commit,
          method: req.method,
          url: req.originalUrl ?? req.url,
          userId: req.portalUser?.id,
          companyId,
        },
        "tenantClient: failed to finalize request transaction",
      );
    } finally {
      try { client.release(); } catch { /* already released */ }
    }
  };
  res.on("finish", () => { void finish(true); });
  res.on("close", () => { if (!res.writableEnded) void finish(false); });
  tenantCtx.run({ client, companyId }, () => next());
}

async function audit(actorId: string, action: string, entityType: string, entityId: string, summary: string, metadata: Record<string, unknown> = {}) {
  const ctx = impersonationAuditCtx.getStore();
  const effectiveActorId = ctx?.realAdminId ?? actorId;
  await pool.query(
    "insert into activity_logs (id, actor_id, action, entity_type, entity_id, summary, metadata) values ($1,$2,$3,$4,$5,$6,$7)",
    [id("act"), effectiveActorId, action, entityType, entityId, summary, metadata],
  );
}

/**
 * Load the merged preference matrix and quiet hours for one or more users.
 * The result always contains an entry per user id passed in, even when the
 * user has never customized anything (defaults are returned in that case).
 */
async function loadPreferencesFor(userIds: string[]): Promise<Map<string, { prefs: PreferenceMatrix; quiet: QuietHours }>> {
  const out = new Map<string, { prefs: PreferenceMatrix; quiet: QuietHours }>();
  if (userIds.length === 0) return out;
  const users = await pool.query<{
    id: string;
    quiet_hours_enabled: boolean;
    quiet_hours_start: string;
    quiet_hours_end: string;
    quiet_hours_timezone: string;
  }>(
    "select id, quiet_hours_enabled, quiet_hours_start, quiet_hours_end, quiet_hours_timezone from portal_users where id = any($1::text[])",
    [userIds],
  );
  const quietByUser = new Map<string, QuietHours>();
  for (const row of users.rows) {
    quietByUser.set(row.id, {
      enabled: !!row.quiet_hours_enabled,
      start: row.quiet_hours_start || DEFAULT_QUIET_HOURS.start,
      end: row.quiet_hours_end || DEFAULT_QUIET_HOURS.end,
      timezone: row.quiet_hours_timezone || DEFAULT_QUIET_HOURS.timezone,
    });
  }
  const prefRows = await pool.query<{ user_id: string; category: string; channel: string; enabled: boolean }>(
    "select user_id, category, channel, enabled from notification_preferences where user_id = any($1::text[])",
    [userIds],
  );
  const grouped = new Map<string, { category: string; channel: string; enabled: boolean }[]>();
  for (const row of prefRows.rows) {
    let arr = grouped.get(row.user_id);
    if (!arr) { arr = []; grouped.set(row.user_id, arr); }
    arr.push({ category: row.category, channel: row.channel, enabled: row.enabled });
  }
  for (const uid of userIds) {
    out.set(uid, {
      prefs: mergePreferences(grouped.get(uid) ?? []),
      quiet: quietByUser.get(uid) ?? { ...DEFAULT_QUIET_HOURS },
    });
  }
  return out;
}

/**
 * Hand a delivery action off to an out-of-process channel.
 *
 * - `in_app` is a no-op here; the row insert + SSE fan-out already happened.
 * - `email` is still a stub; the email task will own real delivery.
 * - `push` is wired up: we kick off Web Push to all of the recipient's
 *   subscriptions in the background so the synchronous notification create
 *   path stays fast. The push helper itself logs and cleans up dead
 *   endpoints, so we just swallow errors here.
 */
function deliverChannel(channel: NotificationChannel, recipientId: string, payload: NotificationPayload): void {
  if (channel === "in_app") return;
  logger.info(
    { channel, recipientId, category: payload.category, notificationId: payload.id },
    "notification.channel.deliver",
  );
  if (channel === "push") {
    const wp: WebPushPayload = {
      title: payload.title,
      body: payload.body,
      url: payload.link ?? null,
      tag: payload.entityType && payload.entityId ? `${payload.entityType}:${payload.entityId}` : payload.id,
      // The SW resolves these against its scope, so a relative path stays
      // inside the portal's BASE_PATH (e.g. /it-employee-portal/favicon.svg).
      icon: "favicon.svg",
      badge: "favicon.svg",
      data: {
        notificationId: payload.id,
        category: payload.category,
        type: payload.type,
        entityType: payload.entityType,
        entityId: payload.entityId,
      },
    };
    // Escape the request's tenant AsyncLocalStorage before firing the
    // background push delivery. sendWebPush only touches global tables
    // (`app_settings`, `push_subscriptions`) and must NOT join the open
    // request transaction — if it did, any failure inside push delivery
    // (e.g. portal_app lacking CREATE on schema public during the
    // ensureAppSettingsTable bootstrap) would mark the transaction as
    // aborted and silently turn the request's COMMIT into a ROLLBACK,
    // discarding the actual write the user requested.
    tenantCtx.exit(() => {
      void sendWebPush(recipientId, wp).catch((err) => {
        logger.warn(
          { err, recipientId, notificationId: payload.id },
          "notification.channel.push.error",
        );
      });
    });
  }
}

/**
 * Create notifications, gated by each recipient's preferences.
 *
 * - Critical categories always deliver on every channel.
 * - A muted in_app channel skips the row insert entirely.
 * - Non-in_app channels (email/push) are dropped during the recipient's quiet
 *   hours; the in_app row still arrives so the inbox remains the source of
 *   truth and nothing is silently lost.
 */
export async function createNotification(input: CreateNotificationInput): Promise<NotificationPayload[]> {
  if (!NOTIFICATION_CATEGORIES.includes(input.category)) {
    throw new Error(`Unknown notification category: ${input.category}`);
  }
  const recipientIds = await resolveRecipientIds(input.recipients, async (role) => {
    const result = await pool.query<{ id: string }>(
      "select id from portal_users where role = $1 and status = 'active'",
      [role],
    );
    return result.rows.map((r) => r.id);
  });
  if (recipientIds.size === 0) return [];

  const link = input.link ?? defaultLinkFor(input.entityType, input.entityId);
  const now = new Date();
  const prefMap = await loadPreferencesFor([...recipientIds]);
  const created: NotificationPayload[] = [];

  for (const recipientId of recipientIds) {
    const userPrefs = prefMap.get(recipientId) ?? { prefs: mergePreferences([]), quiet: { ...DEFAULT_QUIET_HOURS } };
    const channelDecisions = NOTIFICATION_CHANNELS.map((ch) =>
      decideDelivery({
        category: input.category,
        channel: ch,
        prefs: userPrefs.prefs[input.category],
        quiet: userPrefs.quiet,
        now,
      }),
    );
    const inAppDecision = channelDecisions.find((d) => d.channel === "in_app")!;

    let payload: NotificationPayload | null = null;
    if (inAppDecision.action === "deliver") {
      const notifId = id("notif");
      const result = await pool.query(
        "insert into notifications (id, user_id, role, title, body, type, category, link, entity_type, entity_id, read) values ($1,$2,null,$3,$4,$5,$6,$7,$8,$9,false) returning *",
        [notifId, recipientId, input.title, input.body, input.type, input.category, link, input.entityType ?? null, input.entityId ?? null],
      );
      payload = notificationFromRow(result.rows[0]);
      created.push(payload);
      publishNotificationCreated(recipientId, payload);
    }

    for (const decision of channelDecisions) {
      if (decision.channel === "in_app" || decision.action !== "deliver") continue;
      if (input.suppressChannels?.includes(decision.channel)) continue;
      const stub: NotificationPayload = payload ?? {
        id: id("notif"),
        title: input.title,
        body: input.body,
        type: input.type,
        category: input.category,
        link,
        read: false,
        createdAt: now.toISOString(),
        entityType: input.entityType ?? null,
        entityId: input.entityId ?? null,
      };
      deliverChannel(decision.channel, recipientId, stub);
    }
  }
  return created;
}

/**
 * Backwards-compatible shim around {@link createNotification}. Existing call
 * sites can keep using `notify(...)` while we incrementally tag them with a
 * proper {@link NotificationCategory}.
 */
async function notify(opts: {
  userId?: string | null;
  role?: Role | null;
  title: string;
  body: string;
  type: string;
  category?: NotificationCategory;
  link?: string | null;
  entityType?: string | null;
  entityId?: string | null;
  suppressChannels?: readonly NotificationChannel[];
}) {
  if (!opts.userId && !opts.role) return;
  await createNotification({
    recipients: { userId: opts.userId ?? null, role: opts.role ?? null },
    category: opts.category ?? inferCategory(opts.type, opts.entityType),
    title: opts.title,
    body: opts.body,
    type: opts.type,
    link: opts.link ?? null,
    entityType: opts.entityType ?? null,
    entityId: opts.entityId ?? null,
    suppressChannels: opts.suppressChannels,
  });
}

function inferCategory(type: string, entityType: string | null | undefined): NotificationCategory {
  if (entityType === "ticket") return "ticket.updated";
  if (entityType === "task") return "task.assigned";
  if (entityType === "announcement") return "announcement.new";
  if (entityType === "sop") return "sop.updated";
  if (entityType === "pto") return "pto.updated";
  if (entityType === "asset") return "asset.assigned";
  if (type === "announcement") return "announcement.new";
  return "system";
}

/**
 * Insert a notification only if no row exists with the same recipient,
 * category, entity_type, and entity_id. Used by background sweeps and any
 * event flow that should be idempotent within a logical scope (e.g. one
 * "due soon" notification per task per user). Use a date suffix in entityId
 * (`${id}:${YYYY-MM-DD}`) for daily idempotency.
 */
async function notifyOnce(opts: {
  userId: string;
  category: NotificationCategory;
  title: string;
  body: string;
  type: string;
  entityType: string;
  entityId: string;
  link?: string | null;
}): Promise<boolean> {
  const exists = await pool.query(
    "select 1 from notifications where user_id=$1 and category=$2 and entity_type=$3 and entity_id=$4 limit 1",
    [opts.userId, opts.category, opts.entityType, opts.entityId],
  );
  if (exists.rows[0]) return false;
  await createNotification({
    recipients: { userId: opts.userId },
    category: opts.category,
    title: opts.title,
    body: opts.body,
    type: opts.type,
    entityType: opts.entityType,
    entityId: opts.entityId,
    link: opts.link ?? null,
  });
  return true;
}

/**
 * Send the same notification to a set of users, automatically dropping the
 * actor (if provided). Centralizes the "don't notify the actor about their
 * own action" rule across portal events.
 */
async function notifyUsers(opts: {
  userIds: Iterable<string | null | undefined>;
  excludeUserId?: string | null;
  category: NotificationCategory;
  title: string;
  body: string;
  type: string;
  entityType?: string | null;
  entityId?: string | null;
  link?: string | null;
}) {
  const recipients = new Set<string>();
  for (const uid of opts.userIds) {
    if (!uid) continue;
    if (opts.excludeUserId && uid === opts.excludeUserId) continue;
    recipients.add(uid);
  }
  if (recipients.size === 0) return;
  await createNotification({
    recipients: { userIds: [...recipients] },
    category: opts.category,
    title: opts.title,
    body: opts.body,
    type: opts.type,
    entityType: opts.entityType ?? null,
    entityId: opts.entityId ?? null,
    link: opts.link ?? null,
  });
}

/**
 * Resolve the @[Name](id) tokens in `body` against the active portal users
 * table, drop the actor, and send each surviving recipient one `mention`
 * notification. Returns the set of recipient ids that actually received a
 * mention notification, so the caller can suppress the generic "new
 * comment" / "new announcement" notification for the same people and avoid
 * double-pinging.
 */
type MentionEntityType = "ticket" | "announcement" | "task" | "client" | "asset" | "user";

const MENTION_ENTITY_PROSE: Record<MentionEntityType, { surface: string; noun: string }> = {
  ticket:       { surface: "on",  noun: "ticket" },
  announcement: { surface: "in",  noun: "announcement" },
  task:         { surface: "on",  noun: "task" },
  client:       { surface: "in",  noun: "client note" },
  asset:        { surface: "on",  noun: "asset" },
  user:         { surface: "on",  noun: "profile" },
};

function mentionLinkFor(entityType: MentionEntityType, entityId: string): string {
  switch (entityType) {
    case "ticket":       return `/tickets/${entityId}`;
    case "announcement": return `/announcements`;
    case "task":         return `/tasks`;
    case "client":       return `/clients/${entityId}`;
    case "asset":        return `/assets`;
    case "user":         return `/users/${entityId}`;
  }
}

async function notifyMentions(opts: {
  body: string;
  actorId: string;
  actorName: string;
  /** Short context string used in the notification title (e.g. "ticket: Printer offline"). */
  contextLabel: string;
  entityType: MentionEntityType;
  entityId: string;
  /**
   * Authz gate. We don't want a sender to leak the existence/title of a
   * restricted entity to someone who isn't authorized to see it just by
   * mentioning them. Recipients whose role is NOT in this set are silently
   * dropped from the fan-out. Pass `null` to skip the check (e.g. for
   * announcements with no targetRoles, which are visible to everyone).
   */
  allowedRoles: Set<string> | null;
}): Promise<Set<string>> {
  const tokens = extractMentions(opts.body);
  if (tokens.length === 0) return new Set();
  // Drop the actor before the DB round-trip so we never query for them.
  const candidateIds = tokens
    .map((t) => t.userId)
    .filter((uid) => uid !== opts.actorId);
  if (candidateIds.length === 0) return new Set();
  // Only notify active portal users; silently drop archived / unknown ids.
  // Pull the role too so we can apply the authz filter below.
  const valid = await pool.query<{ id: string; role: string }>(
    "select id, role from portal_users where status = 'active' and id = any($1::text[])",
    [candidateIds],
  );
  const recipients = opts.allowedRoles
    ? valid.rows.filter((r) => opts.allowedRoles!.has(r.role)).map((r) => r.id)
    : valid.rows.map((r) => r.id);
  if (recipients.length === 0) return new Set();
  const { surface, noun } = MENTION_ENTITY_PROSE[opts.entityType];
  const link = mentionLinkFor(opts.entityType, opts.entityId);
  // Strip a leading "<entityType>: " prefix if the caller already namespaced
  // the contextLabel — keeps titles like "Alice mentioned you on ticket: X"
  // instead of "...on ticket: ticket: X".
  const cleanLabel = opts.contextLabel.replace(/^(ticket|announcement|task|client|asset|user|profile)s?:\s*/i, "");
  await createNotification({
    recipients: { userIds: recipients },
    category: "mention",
    title: `${opts.actorName} mentioned you ${surface} ${noun}: ${cleanLabel}`,
    body: `${opts.actorName} @mentioned you ${surface} a ${noun}.`,
    type: opts.entityType,
    entityType: opts.entityType,
    entityId: opts.entityId,
    link,
  });
  return new Set(recipients);
}

async function getActiveUserIdsByRole(role: string): Promise<string[]> {
  const r = await pool.query<{ id: string }>(
    "select id from portal_users where status = 'active' and role = $1",
    [role],
  );
  return r.rows.map((row) => row.id);
}

async function getTicketStakeholderIds(ticketId: string): Promise<string[]> {
  const r = await pool.query<{ user_id: string }>(
    `select created_by_id as user_id from tickets where id = $1
     union
     select assigned_to_id as user_id from tickets where id = $1 and assigned_to_id is not null
     union
     select author_id as user_id from ticket_comments where ticket_id = $1`,
    [ticketId],
  );
  return r.rows.map((row) => row.user_id).filter(Boolean);
}

/**
 * Lightweight bootstrap that must run before any withAdminContext /
 * withTenantContext call. Creates the portal_app role (non-superuser) so RLS
 * policies are actually enforced. Idempotent — safe to call multiple times.
 * Called in index.ts BEFORE starting the background sweep timers.
 */
let bootstrapDone = false;
export async function bootstrap(): Promise<void> {
  if (bootstrapDone) return;
  await pool.query(`
    do $$ begin
      if not exists (select from pg_roles where rolname = 'portal_app') then
        create role portal_app nologin nosuperuser nocreatedb nocreaterole nobypassrls inherit;
      end if;
    end $$;
  `);
  await pool.query(`grant usage on schema public to portal_app`);
  await pool.query(`grant all privileges on all tables in schema public to portal_app`);
  await pool.query(`grant all privileges on all sequences in schema public to portal_app`);
  await pool.query(`grant execute on all functions in schema public to portal_app`);
  // Grant portal_app membership to whatever role the app connects as so that
  // `SET LOCAL ROLE portal_app` (used by withAdminContext / withTenantContext /
  // tenantClient) actually succeeds. In dev this is `postgres` (superuser, would
  // succeed anyway); in production (Neon) this is `neondb_owner`, which is NOT
  // a member by default and otherwise gets `permission denied to set role
  // "portal_app"` (SQLSTATE 42501) — taking down /companies/lookup, currentUser,
  // and every other endpoint that calls seed() / withAdminContext. Idempotent.
  await pool.query(`do $$ begin execute format('grant portal_app to %I', current_user); end $$;`);
  // Task #200: deactivate any existing role_permissions / user_permission_overrides
  // rows that target feature/action pairs marked N/A in the shared matrix.
  // Idempotent and safe to run on every boot — see permissionsMatrix.ts.
  try {
    await cleanupNaPermissions();
  } catch (err) {
    logger.error({ err }, "permissions.cleanup_na_failed");
  }
  bootstrapDone = true;
}

let seedPromise: Promise<void> | null = null;
async function seed() {
  if (seeded) return;
  // Concurrent callers (boot-time runNotificationSweeps + the first inbound
  // request hitting currentUser) can otherwise race the `create table if not
  // exists` statements below, which Postgres does not synchronize and which
  // periodically surfaces as a `pg_type_typname_nsp_index` duplicate-key
  // error. Funnel everyone through the same in-flight promise.
  if (seedPromise) return seedPromise;
  seedPromise = doSeed().finally(() => {
    seedPromise = null;
  });
  return seedPromise;
}

async function doSeed() {
  if (seeded) return;

  // ── portal_app role — MUST be first ─────────────────────────────────────
  // withAdminContext, withTenantContext, and tenantClient all do
  // `SET LOCAL ROLE portal_app` so that RLS policies actually run (postgres
  // superuser bypasses RLS entirely). The role must exist before any of
  // those helpers are called further down in this function.
  await pool.query(`
    do $$ begin
      if not exists (select from pg_roles where rolname = 'portal_app') then
        create role portal_app nologin nosuperuser nocreatedb nocreaterole nobypassrls inherit;
      end if;
    end $$;
  `);
  await pool.query(`grant usage on schema public to portal_app`);
  await pool.query(`grant all privileges on all tables in schema public to portal_app`);
  await pool.query(`grant all privileges on all sequences in schema public to portal_app`);
  await pool.query(`grant execute on all functions in schema public to portal_app`);
  // See identical comment in bootstrap() above — required for prod (Neon) so
  // that `SET LOCAL ROLE portal_app` doesn't throw permission denied (42501).
  await pool.query(`do $$ begin execute format('grant portal_app to %I', current_user); end $$;`);

  // ── Fresh-DB safety net ────────────────────────────────────────────────
  // The DB on the canonical Replit environment accumulated a number of
  // tables (features, role_permissions, user_permission_overrides) and a
  // `company_id text` column on every tenant table through historical
  // migrations that are no longer present in source control. On a brand-
  // new local DB created by `drizzle-kit push`, those tables/columns do
  // not exist yet, and several queries below (sla_levels.sort_order
  // backfill, tenant_objects markdown rescue, the leaderboards feature
  // upsert, cleanupNaPermissions on next boot, etc.) crash with
  // `column "company_id" does not exist` / `relation "features" does
  // not exist`.
  //
  // All three blocks below are idempotent — they no-op on an already-
  // seeded DB and unblock first boot on a fresh one.
  await pool.query(`
    create table if not exists features (
      id text primary key,
      key text not null unique,
      name text not null,
      description text not null default '',
      category text not null default 'general'
    )
  `);
  await pool.query(`
    create table if not exists role_permissions (
      id text primary key,
      company_id text,
      role text not null,
      feature_key text not null,
      action text not null,
      allowed boolean not null default false
    )
  `);
  await pool.query(`
    create table if not exists user_permission_overrides (
      id text primary key,
      user_id text not null,
      feature_key text not null,
      action text not null,
      allowed boolean not null default false,
      unique (user_id, feature_key, action)
    )
  `);
  await pool.query(`
    create table if not exists client_contacts (
      id text primary key,
      client_id text not null,
      name text not null default '',
      title text not null default '',
      phone text not null default '',
      email text not null default '',
      is_primary boolean not null default false,
      notes text not null default '',
      created_at timestamptz not null default now()
    )
  `);
  await pool.query(`
    do $$
    declare r record;
    begin
      for r in
        select table_name from information_schema.tables
        where table_schema = 'public' and table_type = 'BASE TABLE'
      loop
        execute format(
          'alter table %I add column if not exists company_id text',
          r.table_name
        );
      end loop;
    end $$;
  `);

  await pool.query("alter table portal_users add column if not exists last_seen_at timestamptz");
  await pool.query("alter table portal_users add column if not exists last_activity_at timestamptz");
  await pool.query("alter table portal_users add column if not exists quiet_hours_enabled boolean not null default false");
  await pool.query("alter table portal_users add column if not exists quiet_hours_start text not null default '20:00'");
  await pool.query("alter table portal_users add column if not exists quiet_hours_end text not null default '08:00'");
  await pool.query("alter table portal_users add column if not exists quiet_hours_timezone text not null default 'UTC'");
  await pool.query(`
    create table if not exists notification_preferences (
      user_id text not null,
      category text not null,
      channel text not null,
      enabled boolean not null default true,
      updated_at timestamptz not null default now(),
      primary key (user_id, category, channel)
    )
  `);
  await pool.query(`
    create table if not exists dashboard_layouts (
      user_id text primary key,
      tile_order jsonb not null default '[]'::jsonb,
      updated_at timestamptz not null default now()
    )
  `);
  await pool.query("alter table recurring_rules add column if not exists ticket_id text");
  await pool.query("alter table recurring_rules add column if not exists day_of_week integer");
  await pool.query("alter table recurring_rules add column if not exists day_of_month integer");
  await pool.query("alter table recurring_rules add column if not exists time_of_day text");
  await pool.query("alter table recurring_rules add column if not exists priority text not null default 'Medium'");
  // SLA levels: explicit ordering column. Defaults to 0; on first run we
  // backfill from response_hours so existing rows keep their visual order.
  await pool.query("alter table sla_levels add column if not exists sort_order integer not null default 0");
  // Optional upper bounds so admins can express ranges like 4–6h response,
  // 12–24h resolution. Null = single value (legacy behaviour).
  await pool.query("alter table sla_levels add column if not exists response_hours_max numeric");
  await pool.query("alter table sla_levels add column if not exists resolution_hours_max numeric");
  await pool.query(`
    with ranked as (
      select id, row_number() over (partition by company_id order by response_hours asc, name asc) as rn
      from sla_levels
      where sort_order = 0
    )
    update sla_levels s set sort_order = ranked.rn
    from ranked where ranked.id = s.id and s.sort_order = 0
  `);
  await pool.query("alter table announcements add column if not exists updated_at timestamptz");
  await pool.query(`
    create table if not exists announcement_edits (
      id text primary key,
      announcement_id text not null,
      editor_id text not null,
      field text not null,
      old_value text,
      new_value text,
      created_at timestamptz not null default now()
    )
  `);
  await pool.query("create index if not exists announcement_edits_announcement_idx on announcement_edits (announcement_id, created_at desc)");
  await pool.query("alter table notifications add column if not exists entity_type text");
  await pool.query("alter table notifications add column if not exists entity_id text");
  await pool.query("alter table notifications add column if not exists link text");
  await pool.query("alter table notifications add column if not exists category text not null default 'system'");
  // Backfill category for older notification rows that were inserted before the
  // closed taxonomy existed. Use the existing `type` and `entity_type` columns
  // as best-effort hints; everything else falls through to `system`.
  await pool.query(`
    update notifications set category = case
      when entity_type = 'ticket' then 'ticket.updated'
      when entity_type = 'task' then 'task.assigned'
      when entity_type = 'announcement' then 'announcement.new'
      when entity_type = 'sop' then 'sop.updated'
      when entity_type = 'pto' then 'pto.updated'
      when entity_type = 'asset' then 'asset.assigned'
      when type = 'announcement' then 'announcement.new'
      else 'system'
    end
    where category = 'system'
  `);
  await pool.query(`
    create table if not exists checklist_templates (
      id text primary key,
      role text not null,
      label text not null,
      sort_order integer not null default 0
    )
  `);
  await pool.query("create index if not exists checklist_templates_role_idx on checklist_templates (role, sort_order)");
  await pool.query("alter table checklist_templates add column if not exists cadence text not null default 'daily'");
  await pool.query("create index if not exists checklist_templates_role_cadence_idx on checklist_templates (role, cadence, sort_order)");
  await pool.query("alter table daily_checklists add column if not exists cadence text not null default 'daily'");
  await pool.query("alter table daily_checklists add column if not exists period_key text");
  await pool.query("update daily_checklists set period_key = date where period_key is null");
  await pool.query("create unique index if not exists daily_checklists_user_cadence_period_uniq on daily_checklists (user_id, cadence, period_key)");
  // Tracks which (role, cadence) checklist templates have been explicitly set
  // by an admin (including being explicitly cleared to disable that cadence's
  // checklist for the role). The presence of a row means "do not fall back to
  // default placeholder items if the template is empty"; the absence of a row
  // means "no admin has touched this, so fall back to defaults if empty".
  await pool.query(`
    create table if not exists checklist_template_settings (
      role text not null,
      cadence text not null default 'daily',
      configured_at timestamptz not null default now(),
      configured_by text,
      primary key (role, cadence)
    )
  `);
  // Add the cadence column on legacy databases that created the table before
  // cadence existed. The column ships with a default so existing rows are
  // safely backfilled to "daily", which matches the prior single-cadence
  // behavior.
  await pool.query("alter table checklist_template_settings add column if not exists cadence text not null default 'daily'");
  // On legacy DBs the primary key was just (role); we now need (role, cadence)
  // for the per-cadence ON CONFLICT upsert in PUT /checklist-templates/:role/:cadence
  // to work. This is a no-op when the PK already includes both columns.
  await pool.query(`
    do $$
    begin
      -- Upgrade single-column PK (role) to (role, cadence). Skip entirely if
      -- company_id is already in the PK — the composite PK migration later in
      -- seed() has already run and we must not disturb it.
      if not exists (
        select 1 from information_schema.key_column_usage kcu
        join information_schema.table_constraints tc using (constraint_name, table_schema)
        where tc.table_schema = 'public'
          and kcu.table_name = 'checklist_template_settings'
          and tc.constraint_type = 'PRIMARY KEY'
          and kcu.column_name = 'company_id'
      ) and exists (
        select 1
        from pg_constraint
        where conrelid = 'checklist_template_settings'::regclass
          and contype = 'p'
          and array_length(conkey, 1) = 1
      ) then
        alter table checklist_template_settings drop constraint checklist_template_settings_pkey;
        alter table checklist_template_settings add primary key (role, cadence);
      end if;
    end$$;
  `);
  // Admin-editable per-role default checklists per cadence. When a role does
  // not have its own configured template, this per-role default is used as
  // the fallback (instead of the hardcoded DEFAULT_CHECKLIST_LABELS or empty
  // for non-daily). Each role gets its OWN customizable default — admins can
  // tailor what unconfigured roles see on a role-by-role basis.
  await pool.query(`
    create table if not exists checklist_default_templates (
      id text primary key,
      cadence text not null default 'daily',
      label text not null,
      sort_order integer not null default 0
    )
  `);
  // Migration: add `role` column for per-role defaults. The original shape
  // was per-cadence-only; any pre-existing rows from the brief global-default
  // window are not useful as per-role data so we drop them on first migration.
  await pool.query("alter table checklist_default_templates add column if not exists role text");
  await pool.query("delete from checklist_default_templates where role is null");
  await pool.query("alter table checklist_default_templates alter column role set not null");
  await pool.query("create index if not exists checklist_default_templates_role_cadence_idx on checklist_default_templates (role, cadence, sort_order)");
  // Drop the legacy index that had no role context.
  await pool.query("drop index if exists checklist_default_templates_cadence_idx");
  // Marker table: rows mean "an admin has explicitly configured the default
  // for this role+cadence" — including saving an empty list to mean "no
  // default; fall back to empty for this role". Mirrors the per-role
  // checklist_template_settings behavior.
  await pool.query(`
    create table if not exists checklist_default_settings (
      cadence text not null,
      role text,
      configured_at timestamptz not null default now(),
      configured_by text
    )
  `);
  // Migration: legacy schema had cadence as the sole PK. Add role and rebuild
  // PK on (role, cadence). Same reasoning as the templates table — any
  // pre-existing global-default rows are dropped.
  await pool.query("alter table checklist_default_settings add column if not exists role text");
  await pool.query("delete from checklist_default_settings where role is null");
  await pool.query("alter table checklist_default_settings alter column role set not null");
  await pool.query(`do $$
    declare has_composite_pk boolean;
    declare has_duplicate_pairs boolean;
    begin
      -- Check if the composite (company_id, role, cadence) PK already exists.
      select exists(
        select 1 from information_schema.key_column_usage kcu
        join information_schema.table_constraints tc using (constraint_name, table_schema)
        where tc.table_schema = 'public'
          and kcu.table_name = 'checklist_default_settings'
          and tc.constraint_type = 'PRIMARY KEY'
          and kcu.column_name = 'company_id'
      ) into has_composite_pk;

      if not has_composite_pk then
        -- Check if multi-tenant (role, cadence) duplicates already exist,
        -- which would make the legacy (role, cadence) PK impossible to add.
        select exists(
          select role, cadence from checklist_default_settings
          group by role, cadence having count(*) > 1
        ) into has_duplicate_pairs;

        if not has_duplicate_pairs then
          -- No multi-tenant data yet — safe to add the legacy interim PK so
          -- the composite PK migration loop can upgrade it next.
          alter table checklist_default_settings drop constraint if exists checklist_default_settings_pkey;
          alter table checklist_default_settings drop constraint if exists checklist_default_settings_role_cadence_pkey;
          if not exists (
            select 1 from information_schema.table_constraints
            where table_schema = 'public'
              and table_name = 'checklist_default_settings'
              and constraint_type = 'PRIMARY KEY'
          ) then
            alter table checklist_default_settings add constraint checklist_default_settings_role_cadence_pkey primary key (role, cadence);
          end if;
        end if;
        -- If has_duplicate_pairs = true, skip the legacy PK entirely. The
        -- composite PK migration loop further down in seed() will add
        -- (company_id, role, cadence) as the definitive PK.
      end if;
    end$$;
  `);
  await pool.query(`
    create table if not exists sop_revisions (
      id text primary key,
      sop_id text not null,
      version text not null,
      title text not null,
      description text not null,
      content text not null,
      category text not null,
      allowed_roles jsonb not null default '[]'::jsonb,
      changed_fields jsonb not null default '[]'::jsonb,
      edited_by_id text not null,
      edited_at timestamptz not null default now()
    )
  `);
  await pool.query("create index if not exists sop_revisions_sop_idx on sop_revisions (sop_id, edited_at desc)");
  await pool.query(`
    create table if not exists asset_assignment_history (
      id text primary key,
      asset_id text not null,
      prev_user_id text,
      prev_client_id text,
      new_user_id text,
      new_client_id text,
      changed_by text not null,
      changed_at timestamptz not null default now()
    )
  `);
  await pool.query("create index if not exists asset_assignment_history_asset_idx on asset_assignment_history (asset_id, changed_at desc)");
  // Tracks edits to other asset fields (status, location, …) on the same
  // timeline that asset_assignment_history records assignment changes, so
  // techs can answer "when did this laptop go from In Service to In Repair?"
  // or "when did we move this firewall to the new rack?" alongside
  // assignment history in the asset detail Sheet.
  await pool.query(`
    create table if not exists asset_field_history (
      id text primary key,
      asset_id text not null,
      field text not null,
      prev_value text,
      new_value text,
      changed_by text not null,
      changed_at timestamptz not null default now()
    )
  `);
  await pool.query("create index if not exists asset_field_history_asset_idx on asset_field_history (asset_id, changed_at desc)");
  // ── Activity screenshots & events (admin shift review) ─────────────────
  // Per-tenant rows; company_id column + RLS attached by the TENANT_TABLES
  // loop below. capturedAt + (user_id, captured_at desc) index lets the
  // user-profile Screenshots tab paginate quickly.
  await pool.query(`
    create table if not exists activity_screenshots (
      id text primary key,
      user_id text not null,
      time_entry_id text not null,
      captured_at timestamptz not null default now(),
      route_path text not null default '',
      object_path text not null,
      thumb_object_path text not null default '',
      width integer not null default 0,
      height integer not null default 0,
      bytes integer not null default 0
    )
  `);
  await pool.query("alter table activity_screenshots add column if not exists thumb_object_path text not null default ''");
  await pool.query("create index if not exists activity_screenshots_user_captured_at_idx on activity_screenshots (user_id, captured_at desc)");
  await pool.query("create index if not exists activity_screenshots_time_entry_idx on activity_screenshots (time_entry_id)");
  await pool.query(`
    create table if not exists activity_screenshot_events (
      id text primary key,
      user_id text not null,
      time_entry_id text not null,
      occurred_at timestamptz not null default now(),
      kind text not null,
      detail text not null default ''
    )
  `);
  await pool.query("create index if not exists activity_screenshot_events_user_occurred_at_idx on activity_screenshot_events (user_id, occurred_at desc)");
  await pool.query("create index if not exists activity_screenshot_events_time_entry_idx on activity_screenshot_events (time_entry_id)");
  await pool.query("alter table checklist_items add column if not exists sort_order integer not null default 0");
  await pool.query("alter table checklist_items add column if not exists task_id text");
  await pool.query("create index if not exists checklist_items_task_idx on checklist_items (task_id)");
  await pool.query("create unique index if not exists checklist_items_checklist_task_uniq on checklist_items (checklist_id, task_id) where task_id is not null");
  await pool.query("alter table tasks add column if not exists source_rule_id text");
  await pool.query("create index if not exists tasks_source_rule_id_idx on tasks (source_rule_id) where source_rule_id is not null");
  // Stamp who closed a task and when, so the UI can surface "by Alex 2h ago"
  // next to the status pill on the recurring rule's expanded task list
  // without making one extra round-trip per task.
  await pool.query("alter table tasks add column if not exists completed_by_id text");
  await pool.query("alter table tasks add column if not exists completed_at timestamptz");
  await pool.query(`
    create table if not exists push_subscriptions (
      id text primary key,
      user_id text not null,
      endpoint text not null unique,
      p256dh text not null,
      auth text not null,
      user_agent text,
      label text,
      created_at timestamptz not null default now(),
      last_seen_at timestamptz not null default now(),
      last_success_at timestamptz,
      last_error_at timestamptz,
      last_error_message text,
      failure_count integer not null default 0
    )
  `);
  await pool.query("create index if not exists push_subscriptions_user_idx on push_subscriptions (user_id)");
  await pool.query(`
    create table if not exists app_settings (
      key text primary key,
      value text,
      updated_at timestamptz not null default now()
    )
  `);
  // Visibility/health readout for the periodic notification sweep (Task #38).
  // Single-row table keyed on id='singleton' that runNotificationSweeps()
  // updates on each tick so admins can see when it last ran, what it sent,
  // and any recent failures.
  await pool.query(`
    create table if not exists notification_sweep_status (
      id text primary key,
      last_run_at timestamptz,
      last_success_at timestamptz,
      last_duration_ms integer,
      last_due_soon_count integer not null default 0,
      last_overdue_count integer not null default 0,
      last_forgot_clock_out_count integer not null default 0,
      last_error_at timestamptz,
      last_error_message text,
      total_runs bigint not null default 0,
      total_failures bigint not null default 0,
      lifetime_due_soon_count bigint not null default 0,
      lifetime_overdue_count bigint not null default 0,
      lifetime_forgot_clock_out_count bigint not null default 0,
      updated_at timestamptz not null default now()
    )
  `);
  await pool.query(`
    insert into notification_sweep_status (id) values ('singleton')
    on conflict (id) do nothing
  `);

  // ---- Public profile system (Task #60) ----
  // Profile fields on portal_users: bio, skills, job_title, contact_phone,
  // contact_links (jsonb of {label,url} pairs), profile_visibility (jsonb
  // map of {field: 'hidden'|'visible'} where the user has explicitly hidden
  // a field from their public view). avatar_url is added defensively in
  // case it's missing on legacy databases (the userRow() helper already
  // reads row.avatar_url).
  await pool.query("alter table portal_users add column if not exists monitoring_acknowledged_at timestamptz");
  await pool.query("alter table portal_users add column if not exists avatar_url text");
  await pool.query("alter table portal_users add column if not exists job_title text not null default ''");
  await pool.query("alter table portal_users add column if not exists bio text not null default ''");
  await pool.query("alter table portal_users add column if not exists skills jsonb not null default '[]'::jsonb");
  await pool.query("alter table portal_users add column if not exists contact_phone text not null default ''");
  await pool.query("alter table portal_users add column if not exists contact_links jsonb not null default '[]'::jsonb");
  await pool.query("alter table portal_users add column if not exists profile_visibility jsonb not null default '{}'::jsonb");

  // ── tenant_objects: ACL registry for /storage/objects/* (Task #193) ────
  // Every object served via /api/storage/objects/* must be registered here
  // bound to the tenant whose user uploaded it. The /storage/objects/*
  // route looks up the row and refuses to serve when the caller's tenant
  // doesn't match (and they're not a GSA). Paths not in this registry
  // return 404 — that closes the IDOR risk where a leaked plaintext
  // object_path could be fetched by any authenticated user across tenants.
  //
  // No RLS: the storage middleware has no tenant GUC set, so it queries
  // this table via withAdminContext. Wipe cleans it up via TENANT_WIPE_ORDER.
  await pool.query(`
    create table if not exists tenant_objects (
      object_path text primary key,
      company_id text not null,
      created_at timestamptz not null default now()
    )
  `);
  await pool.query(
    "create index if not exists tenant_objects_company_idx on tenant_objects (company_id)",
  );

  // ── activity_screenshot_upload_grants: per-USER upload grants (Task #192) ─
  // The tenant_objects table above gates /storage/objects/* by tenant. That
  // alone does NOT stop a user inside a tenant from learning a peer's
  // (or another tenant's) object_path and POSTing it as if it were their own
  // capture. Each row here records that we issued a presigned upload URL for
  // `object_path` to `user_id`, with a short TTL. The activity-screenshots
  // POST consumes one row at insert time and refuses any path that wasn't
  // issued to the submitting user (or whose grant has expired). One-shot:
  // grant rows are deleted on successful claim.
  await pool.query(`
    create table if not exists activity_screenshot_upload_grants (
      object_path text primary key,
      user_id text not null,
      company_id text not null,
      expires_at timestamptz not null,
      created_at timestamptz not null default now()
    )
  `);
  await pool.query(
    "create index if not exists ascug_user_idx on activity_screenshot_upload_grants (user_id)",
  );
  await pool.query(
    "create index if not exists ascug_expires_idx on activity_screenshot_upload_grants (expires_at)",
  );
  // Backfill from existing avatar references so previously-uploaded avatars
  // remain reachable after the gate goes live. Idempotent — primary key
  // conflicts on object_path are no-ops.
  await pool.query(`
    insert into tenant_objects (object_path, company_id)
    select avatar_url, company_id
    from portal_users
    where avatar_url is not null and avatar_url like '/objects/%'
    on conflict (object_path) do nothing
  `);
  // Broader backfill: scan markdown body columns across tenant tables for
  // embedded /objects/<id> references (e.g. images pasted into tickets,
  // SOP content, announcements). Without this, legitimate same-tenant
  // reads of pre-existing references would now 404. regexp_matches with
  // the 'g' flag returns one row per match per source row; the distinct
  // + on-conflict-do-nothing keeps it idempotent.
  //
  // Path shape from normalizeObjectEntityPath: /objects/<entityId>. The
  // charset [A-Za-z0-9_/-] stops the match at markdown delimiters like
  // ')' or whitespace, and is a superset of UUID characters.
  const MARKDOWN_BODY_COLUMNS: Array<[string, string]> = [
    ["tickets", "description"],
    ["tickets", "internal_notes"],
    ["ticket_comments", "body"],
    ["ticket_work_sessions", "notes"],
    ["client_notes", "body"],
    ["tasks", "notes"],
    ["announcements", "body"],
    ["sops", "description"],
    ["sops", "content"],
    ["sop_revisions", "description"],
    ["sop_revisions", "content"],
    ["assets", "notes"],
  ];
  for (const [table, col] of MARKDOWN_BODY_COLUMNS) {
    await pool.query(`
      insert into tenant_objects (object_path, company_id)
      select distinct
        (regexp_matches(coalesce(${col}, ''), '/objects/[A-Za-z0-9_/-]+', 'g'))[1] as object_path,
        company_id
      from ${table}
      where ${col} like '%/objects/%'
      on conflict (object_path) do nothing
    `);
  }

  // Per-role profile permissions: can_edit_own, can_view_hidden_stats,
  // can_appear_on_leaderboard, can_export_report. super_admin always has
  // full access regardless of this table.
  await pool.query(`
    create table if not exists role_profile_permissions (
      role text primary key,
      can_edit_own boolean not null default true,
      can_view_hidden_stats boolean not null default false,
      can_appear_on_leaderboard boolean not null default true,
      can_export_report boolean not null default false,
      updated_at timestamptz not null default now()
    )
  `);
  // Per-user admin overrides: admin can force public_enabled true/false on
  // a specific user (overriding the global master switch + the user's own
  // preference) and override individual field visibility.
  await pool.query(`
    create table if not exists user_profile_overrides (
      user_id text primary key,
      public_enabled boolean,
      field_overrides jsonb not null default '{}'::jsonb,
      admin_notes text not null default '',
      updated_at timestamptz not null default now(),
      updated_by text
    )
  `);

  // Profile-changes audit log. Records every visibility/permission/override/
  // settings/field-edit write with actor, target, field, before/after.
  await pool.query(`
    create table if not exists profile_audit_log (
      id text primary key,
      actor_id text not null,
      actor_role text not null,
      target_user_id text,
      scope text not null,
      field text not null,
      old_value text,
      new_value text,
      summary text not null default '',
      created_at timestamptz not null default now()
    )
  `);
  await pool.query("create index if not exists profile_audit_log_target_idx on profile_audit_log (target_user_id, created_at desc)");
  await pool.query("create index if not exists profile_audit_log_actor_idx on profile_audit_log (actor_id, created_at desc)");

  // ---- Badges & achievements (Task #62) ----
  await pool.query(`
    create table if not exists badge_definitions (
      key text primary key,
      name text not null,
      description text not null default '',
      icon text not null default 'award',
      category text not null default 'general',
      rule_type text not null default 'manual',
      rule_config jsonb not null default '{}'::jsonb,
      enabled boolean not null default true,
      default_public boolean not null default true,
      built_in boolean not null default false,
      created_at timestamptz not null default now(),
      updated_at timestamptz not null default now()
    )
  `);
  await pool.query(`
    create table if not exists user_badges (
      id text primary key,
      user_id text not null,
      badge_key text not null,
      earned_at timestamptz not null default now(),
      source text not null default 'auto',
      awarded_by_id text,
      reason text not null default '',
      hidden boolean not null default false
    )
  `);
  await pool.query("create unique index if not exists user_badges_user_badge_uniq on user_badges (user_id, badge_key)");
  await pool.query("create index if not exists user_badges_user_idx on user_badges (user_id, earned_at desc)");
  await pool.query("create index if not exists user_badges_badge_idx on user_badges (badge_key, earned_at desc)");
  // ---- Leaderboards (Task #63) ----
  // Per-user opt-out from leaderboards. Role-level opt-out lives in
  // role_profile_permissions.can_appear_on_leaderboard. Global config
  // (master switch, per-category enabled, sensitive flags, manager scope)
  // lives in system_settings under key 'leaderboards'.
  await pool.query(`
    alter table tickets add column if not exists ticket_code text
  `);
  await pool.query(`
    create table if not exists leaderboard_excluded_users (
      user_id text primary key,
      excluded_by_id text,
      reason text not null default '',
      created_at timestamptz not null default now()
    )
  `);
  // Register the leaderboards feature in the existing permission system so
  // sidebar/route gating and the GET /leaderboards endpoint can use the same
  // useCanPermission/requirePermissionDb mechanism every other feature uses.
  await pool.query(`
    insert into features (id, key, name, description, category)
    values ('leaderboards','leaderboards','Leaderboards','Performance leaderboards across the team','operations')
    on conflict (key) do nothing
  `);
  // Make sure the per-tenant column exists before any seed below tries to
  // populate it. The full migration (drop old uniq, replicate per-company,
  // add new uniq, NOT NULL via TENANT_TABLES) runs after the companies
  // upsert further down.
  await pool.query(`alter table role_permissions add column if not exists company_id text`);

  // role_permissions has a NOT NULL `id text` PK with no default, so each row
  // needs an explicit id. These 8 leaderboard rows are seeded for the demo
  // tenant explicitly; they get replicated to every other tenant by the
  // per-tenant role_permissions migration further down (see "Per-tenant
  // role_permissions migration"), and to brand-new tenants by
  // seedCompanyDefaults.
  //
  // The id format `rp-<companyId>-<role>-<feature_key>-<action>` matches
  // the format the migration uses when it replicates legacy NULL-tenant
  // rows. Keeping them identical means ON CONFLICT (id) is sufficient on
  // every boot: pre-migration the row may not exist yet (insert), and
  // post-migration it always exists with this id (no-op). Using a
  // different id here would create a duplicate row on the (company_id,
  // role, feature_key, action) tenant uniq once the migration ran.
  await pool.query(`
    insert into role_permissions (id, role, feature_key, action, allowed, company_id) values
      ('rp-co-demo-super_admin-leaderboards-view','super_admin','leaderboards','view',true,'co-demo'),
      ('rp-co-demo-admin-leaderboards-view','admin','leaderboards','view',true,'co-demo'),
      ('rp-co-demo-manager-leaderboards-view','manager','leaderboards','view',true,'co-demo'),
      ('rp-co-demo-technician-leaderboards-view','technician','leaderboards','view',true,'co-demo'),
      ('rp-co-demo-dispatcher-leaderboards-view','dispatcher','leaderboards','view',true,'co-demo'),
      ('rp-co-demo-sales-leaderboards-view','sales','leaderboards','view',true,'co-demo'),
      ('rp-co-demo-billing-leaderboards-view','billing','leaderboards','view',true,'co-demo'),
      ('rp-co-demo-read_only-leaderboards-view','read_only','leaderboards','view',false,'co-demo')
    on conflict (id) do nothing
  `);

  await pool.query(`
    create table if not exists badge_audit_log (
      id text primary key,
      badge_key text not null,
      user_id text,
      actor_id text,
      action text not null,
      reason text not null default '',
      metadata jsonb not null default '{}'::jsonb,
      created_at timestamptz not null default now()
    )
  `);
  await pool.query("create index if not exists badge_audit_badge_idx on badge_audit_log (badge_key, created_at desc)");
  await pool.query("create index if not exists badge_audit_user_idx on badge_audit_log (user_id, created_at desc)");
  await pool.query("create index if not exists badge_audit_actor_idx on badge_audit_log (actor_id, created_at desc)");

  // ---- Scheduled reports (Task #133) ---------------------------------
  // Managers/admins can schedule recurring (monthly) PDF report generation
  // for a single user, an entire role, or all users they manage. The cron
  // sweep `runDueReportSchedules()` (called from index.ts on the same 60s
  // tick as recurring rules) generates and persists the PDFs and, when
  // delivery is "email", emails them to the recipient. Generated PDFs are
  // listed/downloadable from the user's profile page.
  await pool.query(`
    create table if not exists report_schedules (
      id text primary key,
      owner_id text not null,
      scope text not null,
      target_user_id text,
      target_role text,
      report_type text not null default 'full',
      include_time boolean not null default true,
      include_tickets boolean not null default true,
      include_tasks boolean not null default true,
      include_assets boolean not null default true,
      include_badges boolean not null default true,
      include_manager_notes boolean not null default false,
      delivery text not null default 'store',
      recipient_email text,
      cadence text not null default 'monthly',
      day_of_month integer not null default 1,
      time_of_day text not null default '06:00',
      active boolean not null default true,
      label text not null default '',
      last_run_at timestamptz,
      next_run_at timestamptz not null default now(),
      created_at timestamptz not null default now(),
      updated_at timestamptz not null default now(),
      company_id text
    )
  `);
  // company_id NOT NULL is enforced by the TENANT_TABLES seed loop further
  // below, which also attaches the BEFORE-INSERT trigger that auto-stamps
  // company_id from the tenant GUC and the row-level security policy.
  await pool.query("create index if not exists report_schedules_owner_idx on report_schedules (owner_id)");
  await pool.query("create index if not exists report_schedules_target_user_idx on report_schedules (target_user_id)");
  await pool.query("create index if not exists report_schedules_next_run_idx on report_schedules (active, next_run_at)");

  await pool.query(`
    create table if not exists scheduled_report_runs (
      id text primary key,
      schedule_id text not null,
      target_user_id text not null,
      report_type text not null,
      filename text not null default '',
      file_size integer not null default 0,
      pdf_bytes bytea,
      delivery text not null default 'store',
      delivered_to text,
      status text not null default 'success',
      error_message text,
      generated_at timestamptz not null default now(),
      company_id text
    )
  `);
  // company_id NOT NULL + trigger + RLS attached by the TENANT_TABLES loop.
  await pool.query("create index if not exists scheduled_report_runs_user_idx on scheduled_report_runs (target_user_id, generated_at desc)");
  await pool.query("create index if not exists scheduled_report_runs_schedule_idx on scheduled_report_runs (schedule_id, generated_at desc)");
  // Backfill schedule defaults for legacy recurring rules created before the
  // day_of_week / day_of_month / time_of_day / priority columns existed. These
  // updates only touch rows where the column is still NULL, so they are safe
  // to run on every boot.
  // Backfill recurring_rules defaults — withAdminContext so these updates work
  // on subsequent boots when RLS is already enabled on recurring_rules.
  await withAdminContext(async () => {
    await pool.query("update recurring_rules set time_of_day = '09:00' where time_of_day is null");
    await pool.query("update recurring_rules set day_of_week = 1 where cadence = 'weekly' and day_of_week is null");
    await pool.query("update recurring_rules set day_of_month = 1 where cadence = 'monthly' and day_of_month is null");
    await pool.query("update recurring_rules set day_of_month = 15 where cadence = 'quarterly' and day_of_month is null");
    await pool.query("update recurring_rules set priority = 'Medium' where priority is null");
  });
  // Backfill sort_order on legacy checklist_items rows. The column was added
  // later with `default 0`, so historical rows all share sort_order = 0 and
  // therefore render in id-only order (since the read path sorts
  // `order by sort_order, id`). For each checklist whose items still all
  // share sort_order = 0 (and that has more than one item), restore the
  // template-defined order: look up the matching `checklist_templates` row
  // by the parent checklist's role + the item's label and copy that
  // template's sort_order onto the item. Items whose label has no template
  // match (e.g. ad-hoc rows from older code paths) fall back to a stable
  // id-ranked value placed AFTER all template-mapped items so they sort
  // last in a deterministic order rather than colliding at 0.
  //
  // The work is wrapped in a transaction so a partial failure can't leave
  // a checklist half-converted, and the predicate is naturally idempotent:
  // once template-mapped values land, the "all items still have
  // sort_order = 0" precondition no longer holds for any non-degenerate
  // checklist, so subsequent boots match nothing and update no rows.
  // Use withAdminContext so the UPDATE can see checklist_items / daily_checklists
  // / checklist_templates across all tenants without a tenant GUC.
  await withAdminContext(async () => {
    await pool.query(`
      with legacy_checklists as (
        select checklist_id
        from checklist_items
        group by checklist_id
        having count(*) > 1
           and count(*) filter (where sort_order = 0) = count(*)
      ),
      mapped as (
        select
          ci.id,
          coalesce(
            (
              select t.sort_order
              from checklist_templates t
              where t.role = dc.role::text and t.label = ci.label
              order by t.sort_order, t.id
              limit 1
            ),
            1000 + (row_number() over (partition by ci.checklist_id order by ci.id) - 1)
          ) as new_order
        from checklist_items ci
        join daily_checklists dc on dc.id = ci.checklist_id
        where ci.checklist_id in (select checklist_id from legacy_checklists)
      )
      update checklist_items ci
      set sort_order = mapped.new_order
      from mapped
      where ci.id = mapped.id
        and ci.sort_order is distinct from mapped.new_order
    `);
  });
  // Active impersonation sessions. One row per super admin (PK = super_admin_id).
  // Expires_at enforces the 1-hour idle limit checked at auth time.
  await pool.query(`
    create table if not exists active_impersonations (
      super_admin_id text primary key,
      target_user_id text not null,
      started_at timestamptz not null default now(),
      expires_at timestamptz not null
    )
  `);

  // Tracks which company a Global Super Admin is actively supporting.
  // Updated on every authenticated request while in GSA cross-company mode.
  // Used by /api/presence to show GSA support staff on tenant Team Status pages.
  await pool.query(`
    create table if not exists support_presences (
      gsa_user_id  text        not null,
      company_id   text        not null,
      last_seen_at timestamptz not null default now(),
      primary key (gsa_user_id, company_id)
    )
  `);

  // ──────────────────────────────────────────────────────────────────────
  // Multi-tenant infrastructure (Task #146).
  //
  // Architecture:
  //   1. `companies` table holds tenant metadata (id, name, code).
  //   2. Every tenant-scoped table gets a `company_id text not null` column.
  //   3. A BEFORE INSERT trigger reads the per-request session GUC
  //      `app.current_company_id` and overrides NEW.company_id with it
  //      (when set). This means existing INSERTs across the codebase
  //      automatically stamp the right tenant without code changes.
  //   4. Postgres RLS (FORCE) enforces SELECT/UPDATE/DELETE isolation:
  //        USING (current_setting(...) = '' OR company_id = current_setting(...))
  //      Empty GUC → unrestricted (system code: seeds, sweeps).
  //      Set GUC  → only that tenant's rows visible.
  //   5. A request middleware (tenantClient, defined below) acquires a
  //      pool client, BEGINs a tx, sets `app.current_company_id`, and
  //      runs the handler in an AsyncLocalStorage context. Pool.query is
  //      monkey-patched to route through this client when present.
  //
  // Demo data lives in 'co-demo'. New signups create their own company.
  // ──────────────────────────────────────────────────────────────────────
  await pool.query(`
    create table if not exists companies (
      id text primary key,
      name text not null,
      code text not null unique,
      owner_user_id text,
      created_at timestamptz not null default now()
    )
  `);
  await pool.query(`
    insert into companies (id, name, code, owner_user_id) values
      ('co-demo','My IT Assistance','MYTA3K',null)
    on conflict (id) do nothing
  `);

  // ---- Per-tenant role_permissions migration (security fix) -----------
  // Originally role_permissions was a single global table. A tenant admin
  // could call PUT /permissions/roles/:role and modify rows that affected
  // every other tenant (e.g. enable assets/export for technicians across
  // every customer). Make the table per-tenant before TENANT_TABLES locks
  // in the NOT NULL company_id constraint.
  //
  // Steps (all idempotent, run on every boot):
  //   1. Drop the OLD unique (role, feature_key, action) constraint if
  //      present — it would prevent two tenants from each holding their
  //      own copy of the same (role, feature_key, action) triple.
  //   2. Replicate any pre-existing global rows (company_id IS NULL — the
  //      historical "shared template") into every existing company. The
  //      new id is "rp-<companyId>-<role>-<feature>-<action>" so it stays
  //      deterministic and conflict-safe across re-runs.
  //   3. Delete the original NULL-tenant rows now that they have been
  //      copied per-company. Leaving them around would either trip the
  //      forthcoming NOT NULL or get force-renamed to co-demo by the
  //      TENANT_TABLES backfill below (silently donating other tenants'
  //      data to co-demo).
  //   4. Add the per-tenant unique index. Use a regular UNIQUE INDEX
  //      (not constraint) so it is safe under "create if not exists".
  //   5. The TENANT_TABLES loop below adds the NOT NULL constraint, the
  //      BEFORE INSERT trigger that auto-stamps company_id from the GUC,
  //      and the row-level security policy.
  await pool.query(`alter table role_permissions drop constraint if exists role_permissions_role_feature_key_action_key`);
  await pool.query(`
    insert into role_permissions (id, company_id, role, feature_key, action, allowed)
    select 'rp-' || c.id || '-' || rp.role || '-' || rp.feature_key || '-' || rp.action,
           c.id, rp.role, rp.feature_key, rp.action, rp.allowed
      from companies c
      cross join role_permissions rp
     where rp.company_id is null
    on conflict (id) do nothing
  `);
  await pool.query(`delete from role_permissions where company_id is null`);
  await pool.query(`create unique index if not exists role_permissions_tenant_uniq on role_permissions (company_id, role, feature_key, action)`);

  const TENANT_TABLES = [
    "portal_users",
    "clients",
    "client_contacts",
    "client_notes",
    "tickets",
    "ticket_comments",
    "ticket_work_sessions",
    "sla_levels",
    "tasks",
    "recurring_rules",
    "sops",
    "sop_revisions",
    "assets",
    "asset_assignment_history",
    "asset_field_history",
    "asset_import_batches",
    "vault_items",
    "document_access_logs",
    "announcements",
    "announcement_edits",
    "announcement_reads",
    "time_entries",
    "time_entry_edits",
    "daily_checklists",
    "checklist_items",
    "checklist_templates",
    "checklist_template_settings",
    "checklist_default_templates",
    "checklist_default_settings",
    "pto_requests",
    "pto_policies",
    "user_schedules",
    "badge_definitions",
    "user_badges",
    "badge_audit_log",
    "leaderboard_excluded_users",
    "notifications",
    "notification_preferences",
    "push_subscriptions",
    "profile_audit_log",
    "user_profile_overrides",
    "user_permission_overrides",
    "activity_logs",
    "activity_screenshots",
    "activity_screenshot_events",
    "role_permissions",
    "role_profile_permissions",
    "system_settings",
    "app_settings",
    "active_impersonations",
    "report_schedules",
    "scheduled_report_runs",
  ];

  // Define the trigger function that auto-fills company_id.
  // GUC takes precedence; explicit company_id in the INSERT is kept when GUC
  // is absent. Neither path available → RAISE to prevent silent co-demo bleed.
  await pool.query(`
    create or replace function _set_company_id() returns trigger as $$
    declare gid text := current_setting('app.current_company_id', true);
    begin
      if gid is not null and gid != '' then
        new.company_id := gid;
      elsif new.company_id is null then
        raise exception
          'Cannot determine company_id for INSERT into %. '
          'Set app.current_company_id GUC (via withTenantContext) or provide company_id explicitly.',
          TG_TABLE_NAME;
      end if;
      return new;
    end;
    $$ language plpgsql
  `);

  // For each tenant table:
  //   1. Add nullable company_id (idempotent)
  //   2. Backfill NULLs to 'co-demo' (existing data is the demo tenant)
  //   3. Set NOT NULL
  //   4. Add index for fast tenant filtering
  //   5. Attach the BEFORE INSERT trigger
  //   6. Enable + FORCE RLS, attach the tenant_isolation policy
  for (const t of TENANT_TABLES) {
    await pool.query(`alter table ${t} add column if not exists company_id text`);
    await pool.query(`update ${t} set company_id = 'co-demo' where company_id is null`);
    await pool.query(`alter table ${t} alter column company_id set not null`);
    await pool.query(`create index if not exists ${t}_company_id_idx on ${t} (company_id)`);
    await pool.query(`drop trigger if exists ${t}_set_company_id on ${t}`);
    await pool.query(`create trigger ${t}_set_company_id before insert on ${t} for each row execute function _set_company_id()`);
    await pool.query(`alter table ${t} enable row level security`);
    await pool.query(`alter table ${t} force row level security`);
    await pool.query(`drop policy if exists tenant_isolation on ${t}`);
    // Two ways to pass RLS:
    //   1. app.admin_mode = 'true'  — explicitly granted cross-tenant access
    //      (withAdminContext), used for migrations and GSA cross-tenant scans.
    //   2. company_id = GUC         — normal tenant-scoped request via tenantClient.
    // There is NO empty-GUC bypass. Queries that lack both a GUC and admin_mode
    // are denied by RLS, surfacing bugs immediately instead of silently
    // reading all tenants' data.
    await pool.query(`
      create policy tenant_isolation on ${t}
      using (
        current_setting('app.admin_mode', true) = 'true'
        or company_id = current_setting('app.current_company_id', true)
      )
      with check (
        current_setting('app.admin_mode', true) = 'true'
        or company_id = current_setting('app.current_company_id', true)
      )
    `);
  }

  // ── Email uniqueness: global → per-company ──────────────────────────────
  // The original schema had a single global unique constraint on email.
  // In a multi-tenant system the same email can legitimately exist in
  // multiple companies (e.g. the platform admin Kyle). Drop the global
  // constraint if it exists and replace it with a per-company unique index.
  await pool.query("alter table portal_users drop constraint if exists portal_users_email_unique");
  await pool.query(`
    create unique index if not exists portal_users_company_email_uniq
      on portal_users (company_id, lower(email))
  `);

  // Future objects created in this schema will also be accessible to portal_app.
  // Apply for the current connecting role (works in all environments).
  await pool.query(`alter default privileges in schema public grant all on tables to portal_app`);
  await pool.query(`alter default privileges in schema public grant all on sequences to portal_app`);
  await pool.query(`alter default privileges in schema public grant execute on functions to portal_app`);
  // Also apply for the `postgres` superuser role if it exists (dev/local only).
  await pool.query(`
    do $$ begin
      if exists (select from pg_roles where rolname = 'postgres') then
        execute 'alter default privileges for role postgres in schema public grant all on tables to portal_app';
        execute 'alter default privileges for role postgres in schema public grant all on sequences to portal_app';
        execute 'alter default privileges for role postgres in schema public grant execute on functions to portal_app';
      end if;
    end $$
  `);

  // ── Composite PK migrations for per-company settings tables ────────────
  // These tables were created with single-column PKs before multi-tenancy.
  // We must drop the old constraint and add a composite one so each company
  // can hold its own copy of defaults. These are idempotent: they check if the
  // composite constraint already exists before trying to add it.
  for (const [tbl, cols] of [
    ["badge_definitions", "company_id, key"],
    ["system_settings", "company_id, key"],
    ["role_profile_permissions", "company_id, role"],
    ["app_settings", "company_id, key"],
    ["checklist_default_settings", "company_id, role, cadence"],
    ["checklist_template_settings", "company_id, role, cadence"],
    ["pto_policies", "company_id, id"],
  ] as const) {
    // Check whether the composite PK (including company_id) already exists.
    const { rows: pkCheck } = await pool.query<{ exists: boolean }>(
      `select exists(
         select 1 from information_schema.key_column_usage kcu
         join information_schema.table_constraints tc using (constraint_name, table_schema)
         where tc.table_schema = 'public'
           and kcu.table_name = $1
           and tc.constraint_type = 'PRIMARY KEY'
           and kcu.column_name = 'company_id'
       )`,
      [tbl],
    );
    if (!pkCheck[0]?.exists) {
      // Dynamically find the existing PK constraint name (may differ from
      // the default "<table>_pkey" — e.g. checklist_default_settings uses
      // "checklist_default_settings_role_cadence_pkey").
      const { rows: existing } = await pool.query<{ constraint_name: string }>(
        `select tc.constraint_name
           from information_schema.table_constraints tc
          where tc.table_schema = 'public'
            and tc.table_name = $1
            and tc.constraint_type = 'PRIMARY KEY'
          limit 1`,
        [tbl],
      );
      if (existing[0]) {
        await pool.query(`alter table ${tbl} drop constraint if exists "${existing[0].constraint_name}" cascade`);
      }
      await pool.query(`alter table ${tbl} add primary key (${cols})`);
    }
  }

  // Deferred co-demo seed blocks removed — seedCompanyDefaults("co-demo") in
  // the backfill loop below is fully idempotent and covers all defaults.

  // Seed Kyle's super admin into the My IT Assistance tenant.
  // Uses withAdminContext because seed() runs without a tenant GUC; admin_mode
  // lets us see Kyle's row for the ON CONFLICT DO UPDATE path.
  await withAdminContext(async () => {
    await pool.query(`
      insert into portal_users (id, name, email, role, department, manager_id, status, pto_balance_hours, last_login_at, company_id) values
      ('u-super','Kyle Gilbert','kyle.gilbert@myitassistance.com','super_admin','Executive',null,'active',120,now(),'co-demo')
      on conflict (id) do update set
        name  = excluded.name,
        email = excluded.email
    `);
  });

  // Mark the My IT Assistance company's owner.
  await pool.query(`update companies set owner_user_id = 'u-super' where id = 'co-demo' and owner_user_id is null`);

  // ─────────────────────────────────────────────────────────────────────
  // Task #149 migrations: Global Super Admin + 6-char codes + remove demo
  // ─────────────────────────────────────────────────────────────────────

  // 1. Add global_super_admin flag to portal_users.
  await pool.query("alter table portal_users add column if not exists global_super_admin boolean not null default false");

  // 2. Add is_active flag to companies (soft-disable without deleting).
  await pool.query("alter table companies add column if not exists is_active boolean not null default true");

  // 3. Global actions audit log (cross-tenant, outside RLS scope).
  await pool.query(`
    create table if not exists global_actions_log (
      id text primary key,
      actor_id text not null,
      action text not null,
      target_type text not null,
      target_id text,
      summary text not null,
      metadata jsonb not null default '{}'::jsonb,
      created_at timestamptz not null default now()
    )
  `);
  await pool.query("create index if not exists global_actions_log_actor_idx on global_actions_log (actor_id, created_at desc)");
  await pool.query("create index if not exists global_actions_log_created_idx on global_actions_log (created_at desc)");

  // 4. Rename co-demo → "My IT Assistance" (idempotent; only runs when old name/code still present).
  await pool.query("update companies set name = 'My IT Assistance' where id = 'co-demo' and name = 'Demo'");
  await pool.query("update companies set code = 'MYTA3K' where id = 'co-demo' and code = 'MIA-DEMO'");

  // 5. Remove co-clean company and any unclaimed users attached to it.
  // 6. Remove demo fixture accounts (@demo.local and e2e-*@test.local).
  // 7. Promote Kyle to Global Super Admin.
  // All DML on portal_users needs withAdminContext since the table has RLS.
  await withAdminContext(async () => {
    await pool.query("delete from portal_users where company_id = 'co-clean' and clerk_id is null");
    await pool.query("delete from portal_users where email like '%@demo.local' and clerk_id is null");
    await pool.query("delete from portal_users where email like 'e2e-%@test.local' and clerk_id is null");
    await pool.query("update portal_users set global_super_admin = true where id = 'u-super'");
    // Remove ghost Kyle rows from non-home companies — Kyle accesses other
    // tenants as "My IT Assistance Support" via GSA, not as a team member.
    await pool.query(
      "delete from portal_users where global_super_admin = true and company_id != 'co-demo'",
    );
  });
  await pool.query("delete from companies where id = 'co-clean'");

  // 8. Backfill 6-char codes for any company still on the old format
  //    (8-char generated codes or old hyphenated codes).
  //    The alphabet is ABCDEFGHJKMNPQRSTUVWXYZ23456789 (30 unambiguous chars).
  await pool.query(`
    do $$
    declare
      r record;
      alphabet text := 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
      new_code text;
    begin
      for r in
        select id from companies
        where length(code) != 6
           or code !~ '^[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{6}$'
      loop
        loop
          new_code := '';
          for i in 1..6 loop
            new_code := new_code || substr(alphabet, (floor(random() * length(alphabet))::int) + 1, 1);
          end loop;
          begin
            update companies set code = new_code where id = r.id;
            exit;
          exception when unique_violation then
            null;
          end;
        end loop;
      end loop;
    end $$;
  `);

  // Re-grant portal_app access to any tables created during this boot's
  // TENANT_TABLES loop (above). The initial grant at the top of doSeed()
  // covered tables from previous boots; this catches the newly created ones.
  await pool.query(`grant all privileges on all tables in schema public to portal_app`);
  await pool.query(`grant all privileges on all sequences in schema public to portal_app`);
  await pool.query(`grant execute on all functions in schema public to portal_app`);

  // ── Backfill per-company defaults for ALL companies ─────────────────────
  // seedCompanyDefaults is idempotent (ON CONFLICT DO NOTHING), so it is safe
  // to run on every boot for every company. Inactive companies are included
  // because they may be reactivated, and skipping them would leave them
  // without required configuration rows when they become active again.
  // Failures are collected and rethrown so that seeded=true is never set on a
  // partially-seeded database; the next boot will retry the full migration.
  {
    const companies = await _origPoolQuery<{ id: string }>(
      "select id from companies",
    );
    const seedFailures: string[] = [];
    for (const co of companies.rows) {
      try {
        await seedCompanyDefaults(co.id);
      } catch (err) {
        logger.error({ err, companyId: co.id }, "seedCompanyDefaults backfill failed");
        seedFailures.push(co.id);
      }
    }
    if (seedFailures.length > 0) {
      throw new Error(`seedCompanyDefaults failed for ${seedFailures.length} tenant(s): ${seedFailures.join(", ")}`);
    }
  }

  // ── Production clean-slate ───────────────────────────────────────────────
  // In production:
  //   a) ONE-TIME: remove all companies/users except the 'co-demo' home tenant.
  //      Gated by a DB marker in app_settings so it runs exactly once and never
  //      again — future company creation is unaffected after first boot.
  //   b) EVERY BOOT (idempotent): provision Kyle Gilbert's Clerk account and
  //      link his clerk_id to the u-super portal_users row.
  // This block is a no-op in NODE_ENV !== "production".
  if (process.env.NODE_ENV === "production") {
    // ── (a) One-time tenant wipe ──────────────────────────────────────────
    // app_settings is PER-TENANT (PK: company_id, key). We store the marker
    // under company_id='co-demo' so it lives in the home tenant and is not
    // deleted by the wipe. All reads/writes use withTenantContext('co-demo')
    // so RLS and the company_id auto-stamp trigger fire correctly.
    // The marker key is versioned so a deliberate future re-run can use v2.
    const CLEAN_SLATE_MARKER = "production_clean_slate_v1";
    const markerRow = await withTenantContext("co-demo", () =>
      pool.query<{ value: string }>(
        "select value from app_settings where key = $1 and company_id = 'co-demo'",
        [CLEAN_SLATE_MARKER],
      ),
    );
    if (!markerRow.rows[0]) {
      logger.info("production-clean-slate: running one-time tenant wipe");
      const extraCompanies = await _origPoolQuery<{ id: string }>(
        "select id from companies where id != 'co-demo'",
      );
      const cleanSlateFailures: string[] = [];
      for (const { id: companyId } of extraCompanies.rows) {
        try {
          // wipeTenantData deletes all tenant rows in FK-safe order.
          await wipeTenantData(companyId);
          // role_permissions is not in TENANT_WIPE_ORDER (global table historically).
          await pool.query("delete from role_permissions where company_id = $1", [companyId]);
          await pool.query("delete from companies where id = $1", [companyId]);
          logger.info({ companyId }, "production-clean-slate: removed tenant");
        } catch (err) {
          logger.error({ err, companyId }, "production-clean-slate: failed to remove tenant");
          cleanSlateFailures.push(companyId);
        }
      }
      // Fail-fast: do NOT set the marker (or seeded=true) if any tenant removal failed.
      if (cleanSlateFailures.length > 0) {
        throw new Error(
          `production-clean-slate: failed to remove ${cleanSlateFailures.length} tenant(s): ${cleanSlateFailures.join(", ")} — next boot will retry`,
        );
      }
      // Safety net: delete any portal_users left in non-co-demo companies
      // (orphans from a partial wipeTenantData), and any co-demo users that are
      // not Kyle's u-super row. Admin context bypasses RLS for both deletes.
      await withAdminContext(async () => {
        await pool.query("delete from portal_users where company_id != 'co-demo'");
        await pool.query("delete from portal_users where company_id = 'co-demo' and id != 'u-super'");
      });
      // Post-cleanup invariant: exactly one company and exactly one user must remain.
      const companyCount = await _origPoolQuery<{ n: string }>("select count(*)::text as n from companies");
      const userCount = await withAdminContext(() =>
        pool.query<{ n: string }>("select count(*)::text as n from portal_users"),
      );
      const nCompanies = parseInt(companyCount.rows[0]?.n ?? "0", 10);
      const nUsers = parseInt(userCount.rows[0]?.n ?? "0", 10);
      if (nCompanies !== 1 || nUsers !== 1) {
        throw new Error(
          `production-clean-slate: invariant failed after wipe — expected 1 company and 1 user, got ${nCompanies} companies and ${nUsers} users — next boot will retry`,
        );
      }
      // Stamp the marker under co-demo so this wipe never runs again.
      await withTenantContext("co-demo", () =>
        pool.query(
          "insert into app_settings (key, value, updated_at) values ($1, $2, now()) on conflict (company_id, key) do update set value = excluded.value, updated_at = now()",
          [CLEAN_SLATE_MARKER, new Date().toISOString()],
        ),
      );
      logger.info("production-clean-slate: one-time tenant wipe complete; marker set");
    } else {
      logger.info("production-clean-slate: one-time tenant wipe already done, skipping");
    }

    // ── (b) Clerk account provisioning — fail-fast if secrets are absent ─────
    // Runs every boot (idempotent). Throws to prevent seeded=true if Kyle cannot
    // be linked, because a production boot with a broken login state is worse
    // than a boot that retries next deploy. If Clerk is transiently unavailable
    // after the account is already linked, the error surfaces as a startup failure
    // so operations knows to investigate before traffic is served.
    const adminPassword = process.env.PRODUCTION_ADMIN_PASSWORD;
    if (!adminPassword || !process.env.CLERK_SECRET_KEY) {
      throw new Error(
        "production-clean-slate: PRODUCTION_ADMIN_PASSWORD or CLERK_SECRET_KEY is not set — cannot provision Kyle Clerk account; set the secrets and redeploy",
      );
    }
    const clerk = getClerkApiClient();
    const kylesEmail = "kyle.gilbert@myitassistance.com";

    // Check whether a Clerk account already exists for this email.
    const existing = await clerk.users.getUserList({ emailAddress: [kylesEmail] });
    let clerkUserId: string;
    if (existing.data.length > 0) {
      clerkUserId = existing.data[0].id;
      logger.info({ clerkUserId }, "production-clean-slate: Clerk account already exists for Kyle");
    } else {
      const created = await clerk.users.createUser({
        emailAddress: [kylesEmail],
        password: adminPassword,
        firstName: "Kyle",
        lastName: "Gilbert",
        skipPasswordChecks: false,
      });
      clerkUserId = created.id;
      logger.info({ clerkUserId }, "production-clean-slate: created Clerk account for Kyle");
    }

    // Link the Clerk ID to Kyle's portal_users row (no-op if already correct).
    await withAdminContext(() =>
      pool.query(
        "update portal_users set clerk_id = $1 where id = 'u-super' and (clerk_id is null or clerk_id != $1)",
        [clerkUserId],
      ),
    );

    // Final invariant: confirm the link was actually persisted.
    const linkedRow = await withAdminContext(() =>
      pool.query<{ clerk_id: string | null }>(
        "select clerk_id from portal_users where id = 'u-super'",
      ),
    );
    if (linkedRow.rows[0]?.clerk_id !== clerkUserId) {
      throw new Error(
        "production-clean-slate: u-super.clerk_id was not persisted correctly — next boot will retry",
      );
    }
    logger.info({ clerkUserId }, "production-clean-slate: clerk_id linked and verified on u-super");
  }

  seeded = true;
}

// Lazy Clerk API client — created on first use so the secret key is read after
// env is fully loaded and only when production auth is actually needed.
let _clerkApiClient: ReturnType<typeof createClerkClient> | null = null;
function getClerkApiClient() {
  if (!_clerkApiClient) {
    _clerkApiClient = createClerkClient({ secretKey: process.env.CLERK_SECRET_KEY ?? "" });
  }
  return _clerkApiClient;
}

// Test-only auth bypass for the multi-tenant isolation suite. Active only
// when BOTH guards are satisfied:
//   * NODE_ENV !== "production"
//   * PORTAL_TEST_AUTH_BYPASS === "1"
// In a deployed environment either guard alone (a missing env var, or a
// production build) keeps the bypass dormant — even if a request arrives
// with the x-test-portal-user-id header, currentUser will simply ignore it
// and fall through to real Clerk auth. This is enforced by both checks
// being read on every request (no module-level caching of the decision).
function readTestBypassUserId(req: AuthedRequest): string | null {
  if (process.env.NODE_ENV === "production") return null;
  if (process.env.PORTAL_TEST_AUTH_BYPASS !== "1") return null;
  const raw = req.header("x-test-portal-user-id");
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  return trimmed ? trimmed : null;
}

async function currentUser(req: AuthedRequest, res: Response, next: NextFunction) {
  await seed();
  const auth = getAuth(req);
  const testBypassUserId = readTestBypassUserId(req);

  // All DB queries in currentUser run before tenantClient middleware sets a
  // company GUC. We use withAdminContext so the admin_mode RLS bypass lets us
  // read across all companies (needed for global clerk_id lookup and Kyle GSA).
  // next() is called OUTSIDE withAdminContext so tenantClient gets a clean
  // AsyncLocalStorage slot with no admin-mode interference.
  type AuthResult =
    | { type: "bail"; status: number; message: string }
    | { type: "impersonate"; user: PortalUser; realAdmin: PortalUser; gsaTargetCompanyId?: string }
    | { type: "ok"; user: PortalUser; gsaTargetCompanyId?: string };

  const authResult = await withAdminContext(async (): Promise<AuthResult> => {
    // Multi-tenant: optional X-Company-Code header. Resolve to company_id
    // but do NOT narrow the clerk_id lookup — wrong-code users get a 403
    // with a clear message rather than a generic 401.
    const rawCode = req.header("x-company-code");
    let requestedCompanyId: string | null = null;
    if (rawCode) {
      const code = rawCode.trim().toUpperCase();
      if (code) {
        // companies table has no RLS — this query works without admin context too,
        // but we're already inside withAdminContext here.
        const r = await pool.query<{ id: string }>("select id from companies where code = $1", [code]);
        if (!r.rows[0]) {
          return { type: "bail", status: 401, message: "Unknown company code" };
        }
        requestedCompanyId = r.rows[0].id;
      }
    }

    let user: PortalUser | null = null;
    let freshClerkAuth = false;

    // Test-only auth bypass (see readTestBypassUserId for the strict guards).
    // Resolves the seeded portal user directly by primary key so the multi-
    // tenant isolation suite can act as different tenants' users without
    // standing up real Clerk sessions. Skipped entirely when the bypass is
    // not active.
    if (testBypassUserId) {
      const result = await pool.query(
        "select * from portal_users where id = $1 and status = 'active'",
        [testBypassUserId],
      );
      if (result.rows[0]) { user = userRow(result.rows[0]); freshClerkAuth = true; }
    }

    if (!user && auth?.userId) {
      // 1. Look up by clerk_id GLOBALLY (no company narrowing). Clerk userIds
      //    are globally unique so a hit is unambiguous regardless of tenant.
      const result = await pool.query(
        "select * from portal_users where clerk_id = $1 and status = 'active'",
        [auth.userId],
      );
      if (result.rows[0]) { user = userRow(result.rows[0]); freshClerkAuth = true; }

      // 2. Email auto-link (first sign-in). Narrow by company when a code was
      //    provided to avoid accidentally binding to another tenant's row.
      if (!user) {
        try {
          const clerkUser = await getClerkApiClient().users.getUser(auth.userId);
          const primaryEmail = clerkUser.emailAddresses.find(
            (e) => e.id === clerkUser.primaryEmailAddressId,
          )?.emailAddress;
          if (primaryEmail) {
            const linkSql = requestedCompanyId
              ? "select * from portal_users where email = $1 and company_id = $2 and clerk_id is null and status = 'active'"
              : "select * from portal_users where email = $1 and clerk_id is null and status = 'active'";
            const linkParams = requestedCompanyId ? [primaryEmail, requestedCompanyId] : [primaryEmail];
            const emailResult = await pool.query(linkSql, linkParams);
            if (emailResult.rows.length === 1) {
              await pool.query("update portal_users set clerk_id = $1 where id = $2", [
                auth.userId,
                emailResult.rows[0].id,
              ]);
              user = userRow({ ...emailResult.rows[0], clerk_id: auth.userId });
              freshClerkAuth = true;
            }
          }
        } catch (err) {
          logger.warn({ err }, "Clerk email auto-link failed");
        }
      }
    }

    if (!user) {
      return { type: "bail", status: 401, message: "Not authenticated for portal" };
    }

    let gsaTargetCompanyId: string | undefined;

    // Explicit company-code mismatch: user is authenticated but under the
    // wrong tenant code → 403. GSAs may access any company's code.
    if (requestedCompanyId && user.companyId !== requestedCompanyId) {
      if (user.globalSuperAdmin) {
        gsaTargetCompanyId = requestedCompanyId;
      } else {
        return { type: "bail", status: 403, message: "This code does not match your company." };
      }
    }

    // Company suspension check: block non-GSA users whose company has been
    // deactivated. GSAs are always allowed through so they can view and
    // reactivate the company from the Global Admin panel.
    if (!user.globalSuperAdmin) {
      const activeCheck = await pool.query<{ is_active: boolean }>(
        "select is_active from companies where id = $1",
        [user.companyId],
      );
      if (activeCheck.rows[0] && !activeCheck.rows[0].is_active) {
        return { type: "bail", status: 403, message: "Your company account has been suspended. Please contact support." };
      }
    }

    // Inactivity timeout: skip for users who just authenticated via Clerk.
    // Pass user.companyId so the settings read is scoped to this tenant —
    // we're inside withAdminContext which has no tenant GUC set.
    if (!freshClerkAuth) {
      const settings = await getCachedSettings(user.companyId);
      const timeoutMs = (settings.sessionTimeoutMinutes ?? 30) * 60 * 1000;
      const lastSeen = user.lastSeenAt ? new Date(user.lastSeenAt).getTime() : null;
      if (lastSeen !== null && Date.now() - lastSeen > timeoutMs) {
        return { type: "bail", status: 401, message: "Session expired due to inactivity. Please sign in again." };
      }
    }

    // Update last_seen_at for this user (real admin when impersonating).
    await pool.query("update portal_users set last_seen_at = now() where id = $1", [user.id]);

    // Track which company a GSA is currently supporting so their presence
    // shows up on that company's Team Status page.
    if (gsaTargetCompanyId && user.globalSuperAdmin) {
      await pool.query(
        `insert into support_presences (gsa_user_id, company_id, last_seen_at)
         values ($1, $2, now())
         on conflict (gsa_user_id, company_id) do update set last_seen_at = now()`,
        [user.id, gsaTargetCompanyId],
      );
    }

    // Impersonation: check for an active session on the super admin.
    if (user.role === "super_admin") {
      const imp = await pool.query(
        "select * from active_impersonations where super_admin_id = $1 and expires_at > now()",
        [user.id],
      );
      if (imp.rows[0]) {
        const targetResult = await pool.query(
          "select * from portal_users where id = $1 and status = 'active'",
          [imp.rows[0].target_user_id],
        );
        if (targetResult.rows[0]) {
          return { type: "impersonate", user: userRow(targetResult.rows[0]), realAdmin: user, gsaTargetCompanyId };
        }
        // Target user gone/disabled — clean up stale impersonation row.
        await pool.query("delete from active_impersonations where super_admin_id = $1", [user.id]);
      }
    }

    return { type: "ok", user, gsaTargetCompanyId };
  });

  // Act on the collected state OUTSIDE the admin context so next() doesn't
  // inherit the admin-mode tenantCtx store (tenantClient must get a clean slot).
  if (authResult.type === "bail") {
    // Dev-only diagnostic so we can tell *why* an authed request 401/403s —
    // without it the request log just shows "GET /api/tickets 401" and we
    // can't distinguish "no clerk_id on this token", "wrong company code",
    // "email auto-link race lost", "session expired", etc.
    if (process.env.NODE_ENV !== "production") {
      logger.warn(
        {
          url: req.originalUrl ?? req.url,
          status: authResult.status,
          reason: authResult.message,
          clerkUserId: auth?.userId ?? null,
          companyCodeHeader: req.header("x-company-code") ?? null,
        },
        "currentUser.bail",
      );
    }
    res.status(authResult.status).json({ message: authResult.message });
    return;
  }

  if (authResult.type === "impersonate") {
    if (authResult.gsaTargetCompanyId) req.gsaTargetCompanyId = authResult.gsaTargetCompanyId;
    req.actualSuperAdmin = authResult.realAdmin;
    req.portalUser = authResult.user;
    req.permissions = rolePermissions[authResult.user.role] ?? [];
    // Wrap next() so audit() throughout the request uses the real admin's ID.
    impersonationAuditCtx.run({ realAdminId: authResult.realAdmin.id }, () => { next(); });
    return;
  }

  // type === "ok"
  if (authResult.gsaTargetCompanyId) req.gsaTargetCompanyId = authResult.gsaTargetCompanyId;
  req.portalUser = authResult.user;
  req.permissions = rolePermissions[authResult.user.role] ?? [];
  next();
}

async function tickets(where = "", params: unknown[] = []) {
  const result = await pool.query(
    `select t.*, ${clientDisplayNameSql("c")} as client_name, assignee.name as assigned_to_name, creator.name as created_by_name,
            sl.name as sla_level_name, sl.response_hours as sla_response_hours,
            coalesce(
              (select sum(extract(epoch from (coalesce(ws.stopped_at, now()) - ws.started_at))/60)
               from ticket_work_sessions ws where ws.ticket_id = t.id), 0
            )::int as total_worked_minutes,
            exists(
              select 1 from ticket_work_sessions ws where ws.ticket_id = t.id and ws.stopped_at is null
            ) as has_active_work,
            (
              select string_agg(u.name, '||' order by ws.started_at)
              from ticket_work_sessions ws
              join portal_users u on u.id = ws.user_id
              where ws.ticket_id = t.id and ws.stopped_at is null
            ) as active_worker_names
     from tickets t
     join clients c on c.id = t.client_id
     left join portal_users assignee on assignee.id = t.assigned_to_id
     left join portal_users creator on creator.id = t.created_by_id
     left join sla_levels sl on sl.id = t.sla_level_id
     ${where}
     order by t.updated_at desc`,
    params,
  );
  return result.rows.map(ticketRow);
}

async function tasks(where = "", params: unknown[] = []) {
  const result = await pool.query(
    `select tasks.*, users.name as assigned_to_name, ${clientDisplayNameSql("clients")} as client_name,
            rr.title as source_rule_title,
            closer.name as completed_by_name
     from tasks
     left join portal_users users on users.id = tasks.assigned_to_id
     left join clients on clients.id = tasks.client_id
     left join recurring_rules rr on rr.id = tasks.source_rule_id
     left join portal_users closer on closer.id = tasks.completed_by_id
     ${where}
     order by tasks.due_date asc`,
    params,
  );
  return result.rows.map(taskRow);
}

async function checklistFromRow(row: any) {
  const itemsResult = await pool.query("select * from checklist_items where checklist_id = $1 order by sort_order, id", [row.id]);
  const items = itemsResult.rows.map((item) => ({ id: item.id, label: item.label, completed: Boolean(item.completed), notes: item.notes ?? "" }));
  const done = items.filter((item) => item.completed).length;
  return {
    id: row.id,
    role: row.role,
    date: row.date,
    cadence: (row.cadence as Cadence) ?? "daily",
    periodKey: (row.period_key as string) ?? row.date,
    completionPercent: items.length ? Math.round((done / items.length) * 100) : 0,
    items,
  };
}

type Cadence = "daily" | "weekly" | "monthly";
const CADENCES: readonly Cadence[] = ["daily", "weekly", "monthly"] as const;

function isCadence(value: unknown): value is Cadence {
  return value === "daily" || value === "weekly" || value === "monthly";
}

function periodKeyFor(cadence: Cadence, dateStr: string): string {
  if (cadence === "daily") return dateStr;
  const d = new Date(`${dateStr}T00:00:00Z`);
  if (cadence === "monthly") {
    const y = d.getUTCFullYear();
    const m = String(d.getUTCMonth() + 1).padStart(2, "0");
    return `${y}-${m}`;
  }
  // ISO week (Mon-Sun). Algorithm per ISO 8601.
  const target = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  const dayNum = (target.getUTCDay() + 6) % 7;
  target.setUTCDate(target.getUTCDate() - dayNum + 3);
  const firstThursday = new Date(Date.UTC(target.getUTCFullYear(), 0, 4));
  const week = 1 + Math.round(((target.getTime() - firstThursday.getTime()) / 86400000 - 3 + ((firstThursday.getUTCDay() + 6) % 7)) / 7);
  return `${target.getUTCFullYear()}-W${String(week).padStart(2, "0")}`;
}

// Hardcoded last-resort placeholders used the very first time a role
// generates a daily checklist when neither a per-role template nor an
// admin-set system default exists. Admins can override these by configuring
// the system default for a cadence on the admin page; once they do, the
// admin default takes over and these built-ins are never used again. Non-
// daily cadences have no built-in defaults — they only fall back to admin-
// set defaults (if any) or empty.
const DEFAULT_CHECKLIST_LABELS = [
  "Review assigned work",
  "Update notes before handoff",
  "Check notifications",
];

// Fallback labels for a role+cadence whose own template is empty AND has not
// been explicitly configured. Reads the admin-set per-role default first,
// then falls back to DEFAULT_CHECKLIST_LABELS for daily, or empty for
// everything else. When the admin has saved an empty default for this
// role+cadence, that wins (returns []) — same "explicit empty disables
// fallback" semantics the per-role active-template flow uses.
async function fallbackChecklistLabels(role: string, cadence: Cadence): Promise<string[]> {
  const tpl = await pool.query(
    "select label from checklist_default_templates where role = $1 and cadence = $2 order by sort_order, id",
    [role, cadence],
  );
  if (tpl.rows.length > 0) return tpl.rows.map((r) => r.label as string);
  const cfg = await pool.query(
    "select 1 from checklist_default_settings where role = $1 and cadence = $2",
    [role, cadence],
  );
  if (cfg.rows.length > 0) return [];
  return cadence === "daily" ? DEFAULT_CHECKLIST_LABELS : [];
}

async function currentChecklist(user: PortalUser, cadence: Cadence) {
  const periodKey = periodKeyFor(cadence, dateOnly());
  let result = await pool.query(
    "select * from daily_checklists where user_id = $1 and cadence = $2 and period_key = $3",
    [user.id, cadence, periodKey],
  );
  if (!result.rows[0]) {
    const checklistId = id("cl");
    await pool.query(
      "insert into daily_checklists (id, user_id, role, date, cadence, period_key) values ($1,$2,$3,$4,$5,$6) on conflict (user_id, cadence, period_key) do nothing",
      [checklistId, user.id, user.role, dateOnly(), cadence, periodKey],
    );
    result = await pool.query(
      "select * from daily_checklists where user_id = $1 and cadence = $2 and period_key = $3",
      [user.id, cadence, periodKey],
    );
    if (result.rows[0]?.id === checklistId) {
      const tplResult = await pool.query(
        "select label from checklist_templates where role = $1 and cadence = $2 order by sort_order, id",
        [user.role, cadence],
      );
      let labels: string[];
      if (tplResult.rows.length > 0) {
        labels = tplResult.rows.map((r) => r.label as string);
      } else {
        // No template rows for this (role, cadence). Distinguish "admin
        // explicitly cleared the template" (row present in
        // checklist_template_settings → leave empty) from "no admin has ever
        // configured this" (no row → fall back to admin-set system defaults
        // for the cadence, or built-in placeholders for daily as a last
        // resort) so a new role isn't silently checklist-less on day one.
        const cfg = await pool.query(
          "select 1 from checklist_template_settings where role = $1 and cadence = $2",
          [user.role, cadence],
        );
        labels = cfg.rows.length > 0 ? [] : await fallbackChecklistLabels(user.role, cadence);
      }
      for (let i = 0; i < labels.length; i++) {
        await pool.query(
          "insert into checklist_items (id, checklist_id, label, completed, notes, sort_order) values ($1,$2,$3,false,'',$4)",
          [id("cli"), checklistId, labels[i], i],
        );
      }
    }
  }
  return checklistFromRow(result.rows[0]);
}

async function todayChecklist(user: PortalUser) {
  return currentChecklist(user, "daily");
}

/**
 * Add an ad-hoc item to a user's checklist for `today`. Used when a manager
 * creates or updates a task and wants the assignee to see it on their daily
 * checklist alongside the templated items. Idempotent per (checklist, taskId)
 * so calling it twice for the same task does not produce duplicates.
 */
async function addTaskToTodayChecklist(
  assigneeId: string,
  taskId: string,
  label: string,
): Promise<{ checklistId: string; itemId: string; created: boolean } | null> {
  const userRow = await pool.query("select id, role from portal_users where id = $1 and status = 'active'", [assigneeId]);
  if (!userRow.rows[0]) return null;
  const role = userRow.rows[0].role as string;
  const date = dateOnly();
  const periodKey = periodKeyFor("daily", date);

  let checklist = await pool.query(
    "select id from daily_checklists where user_id = $1 and cadence = 'daily' and period_key = $2",
    [assigneeId, periodKey],
  );
  if (!checklist.rows[0]) {
    const newId = id("cl");
    await pool.query(
      "insert into daily_checklists (id, user_id, role, date, cadence, period_key) values ($1,$2,$3,$4,'daily',$5) on conflict (user_id, cadence, period_key) do nothing",
      [newId, assigneeId, role, date, periodKey],
    );
    checklist = await pool.query(
      "select id from daily_checklists where user_id = $1 and cadence = 'daily' and period_key = $2",
      [assigneeId, periodKey],
    );
    if (checklist.rows[0]?.id === newId) {
      const tplResult = await pool.query(
        "select label from checklist_templates where role = $1 and cadence = 'daily' order by sort_order, id",
        [role],
      );
      // Mirror currentChecklist's fallback chain: per-role template wins,
      // otherwise admin-set system defaults for daily, otherwise built-in
      // placeholders. Keeps task-injected checklists consistent with what the
      // role would have seen on /checklists.
      const labels = tplResult.rows.length > 0
        ? tplResult.rows.map((r) => r.label as string)
        : await fallbackChecklistLabels(role, "daily");
      for (let i = 0; i < labels.length; i++) {
        await pool.query(
          "insert into checklist_items (id, checklist_id, label, completed, notes, sort_order) values ($1,$2,$3,false,'',$4)",
          [id("cli"), newId, labels[i], i],
        );
      }
    }
  }
  const checklistId = checklist.rows[0].id as string;

  // Dedupe by (checklistId, taskId). If it's already there, return the
  // existing item id so callers can render success without surprising the user.
  const existing = await pool.query(
    "select id from checklist_items where checklist_id = $1 and task_id = $2",
    [checklistId, taskId],
  );
  if (existing.rows[0]) {
    return { checklistId, itemId: existing.rows[0].id as string, created: false };
  }

  const nextSort = await pool.query(
    "select coalesce(max(sort_order), -1) + 1 as next from checklist_items where checklist_id = $1",
    [checklistId],
  );
  const itemId = id("cli");
  const inserted = await pool.query<{ id: string }>(
    "insert into checklist_items (id, checklist_id, label, completed, notes, sort_order, task_id) values ($1,$2,$3,false,'',$4,$5) on conflict (checklist_id, task_id) where task_id is not null do nothing returning id",
    [itemId, checklistId, label, nextSort.rows[0].next as number, taskId],
  );
  if (inserted.rows[0]) {
    return { checklistId, itemId: inserted.rows[0].id, created: true };
  }
  const winner = await pool.query<{ id: string }>(
    "select id from checklist_items where checklist_id = $1 and task_id = $2",
    [checklistId, taskId],
  );
  return { checklistId, itemId: winner.rows[0]?.id ?? itemId, created: false };
}

async function checklistHistory(user: PortalUser, limit: number, cadence: Cadence | null) {
  const today = dateOnly();
  const currentByCadence: Record<Cadence, string> = {
    daily: periodKeyFor("daily", today),
    weekly: periodKeyFor("weekly", today),
    monthly: periodKeyFor("monthly", today),
  };
  const result = cadence
    ? await pool.query(
        "select * from daily_checklists where user_id = $1 and cadence = $2 and (period_key is null or period_key <> $3) order by date desc, id desc limit $4",
        [user.id, cadence, currentByCadence[cadence], limit],
      )
    : await pool.query(
        `select * from daily_checklists
         where user_id = $1
           and (period_key is null
             or not ((cadence = 'daily' and period_key = $2)
                  or (cadence = 'weekly' and period_key = $3)
                  or (cadence = 'monthly' and period_key = $4)))
         order by date desc, id desc limit $5`,
        [user.id, currentByCadence.daily, currentByCadence.weekly, currentByCadence.monthly, limit],
      );
  return Promise.all(result.rows.map(checklistFromRow));
}

// ────────────────────────────────────────────────────────────────────────
// MULTI-TENANT — pre-auth company endpoints
// These run BEFORE currentUser so unauthenticated visitors can hit the
// landing page, look up a company by code, and sign up to create a brand
// new tenant. Authed company endpoints (e.g. /companies/me) live AFTER
// the currentUser + tenantClient mount further below.
// ────────────────────────────────────────────────────────────────────────

const COMPANY_CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"; // omit I,L,O,0,1 (ambiguous chars)
async function generateUniqueCompanyCode(): Promise<string> {
  for (let attempt = 0; attempt < 25; attempt++) {
    let code = "";
    for (let i = 0; i < 6; i++) {
      code += COMPANY_CODE_ALPHABET[Math.floor(Math.random() * COMPANY_CODE_ALPHABET.length)];
    }
    const r = await pool.query("select 1 from companies where code = $1", [code]);
    if (r.rows.length === 0) return code;
  }
  throw new Error("Could not allocate a unique company code");
}

// Public list of discoverable companies. Demo and Clean Slate concepts
// have been removed — this now returns an empty list. Kept for API
// backward compatibility with older frontend builds.
router.get("/companies/public", async (_req, res) => {
  await seed();
  res.json({ companies: [] });
});

// Lookup a company by code. Used by the /sign-in page to display the
// company name once the user has typed their code, and to validate the
// code before sending the user through Clerk.
router.post("/companies/lookup", async (req, res) => {
  await seed();
  const code = String((req.body ?? {}).code ?? "").trim().toUpperCase();
  // All company codes are exactly 6 chars from the unambiguous alphabet
  // ABCDEFGHJKMNPQRSTUVWXYZ23456789 (no I,L,O,0,1). The DB lookup is
  // the source of truth — this regex just rejects obvious garbage.
  if (!/^[A-HJ-KM-NP-Z2-9]{6}$/.test(code)) {
    res.status(400).json({ message: "Invalid code format — company codes are 6 characters" });
    return;
  }
  const r = await pool.query<{ id: string; name: string }>(
    "select id, name from companies where code = $1",
    [code],
  );
  if (!r.rows[0]) {
    res.status(404).json({ message: "No company matches that code" });
    return;
  }
  res.json({ id: r.rows[0].id, name: r.rows[0].name });
});

// Create a brand-new tenant. Pre-seeds a super_admin portal_users row
// (without clerk_id) for the owner; the owner then signs up via Clerk
// and the auto-link in currentUser binds the Clerk userId on first
// sign-in. Returns the company code (sensitive — show once on success).
router.post("/companies", async (req, res) => {
  await seed();
  const body = (req.body ?? {}) as Record<string, unknown>;
  const name = String(body.name ?? "").trim();
  const email = String(body.email ?? "").trim().toLowerCase();
  const firstName = String(body.firstName ?? "").trim();
  const lastName = String(body.lastName ?? "").trim();
  const position = String(body.position ?? "Owner").trim() || "Owner";

  if (!name) { res.status(400).json({ message: "Company name is required" }); return; }
  if (name.length > 120) { res.status(400).json({ message: "Company name is too long" }); return; }
  if (!email || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
    res.status(400).json({ message: "A valid email is required" });
    return;
  }
  if (!firstName || !lastName) {
    res.status(400).json({ message: "First and last name are required" });
    return;
  }

  // Reject duplicate emails globally (one Clerk user → one portal user).
  // Must use withAdminContext — portal_users is RLS-protected and at this
  // point there is no tenant GUC (pre-auth endpoint). admin_mode lets us
  // do the cross-tenant uniqueness check without bypassing RLS entirely.
  const dup = await withAdminContext(async () =>
    pool.query<{ id: string }>(
      "select id from portal_users where lower(email) = $1",
      [email],
    ),
  );
  if (dup.rows[0]) {
    res.status(409).json({
      message: "An account with that email already exists. Sign in instead.",
    });
    return;
  }

  const companyId = id("co");
  const code = await generateUniqueCompanyCode();
  const userId = id("u");
  const ownerName = `${firstName} ${lastName}`.trim();

  // Atomic: the company row + its owner portal_users row must be
  // created together. A partial failure between them would leave an
  // orphan tenant that nobody can ever sign into. We pass company_id
  // explicitly so the BEFORE INSERT trigger keeps our value rather than
  // raising (which it does when GUC is absent AND company_id is NULL).
  const client = await _origPoolConnect();
  try {
    await client.query("begin");
    // admin_mode lets the portal_users INSERT pass RLS WITH CHECK even though
    // no company GUC is set yet. The trigger keeps the explicit company_id we
    // pass rather than raising (new.company_id is not null).
    await client.query("select set_config('app.admin_mode', 'true', true)");
    await client.query(
      "insert into companies (id, name, code, owner_user_id) values ($1, $2, $3, $4)",
      [companyId, name, code, userId],
    );
    await client.query(
      `insert into portal_users
         (id, name, email, role, department, status, pto_balance_hours, company_id)
       values ($1, $2, $3, 'super_admin', $4, 'active', 0, $5)`,
      [userId, ownerName, email, position, companyId],
    );
    await client.query("commit");
  } catch (err) {
    try { await client.query("rollback"); } catch { /* ignore */ }
    throw err;
  } finally {
    client.release();
  }

  // Seed default per-company data. If seeding fails, clean up the just-committed
  // rows so no orphaned (un-enterable) tenant is left in the database.
  try {
    await seedCompanyDefaults(companyId);
  } catch (err) {
    logger.error({ err, companyId }, "seedCompanyDefaults failed after company creation — rolling back tenant rows");
    await withAdminContext(async () => {
      await pool.query("delete from portal_users where company_id = $1", [companyId]);
      await pool.query("delete from companies where id = $1", [companyId]);
    });
    throw err;
  }

  logger.info({ companyId, ownerEmail: email }, "Created new tenant company");
  res.status(201).json({ id: companyId, name, code });
});

// Claim an EXISTING company that has no super_admin yet (Clean Slate).
// Mirrors POST /companies but reuses the company row. Idempotent:
// returns 409 if a super_admin already exists for that company.
router.post("/companies/claim", async (req, res) => {
  await seed();
  const body = (req.body ?? {}) as Record<string, unknown>;
  const code = String(body.code ?? "").trim().toUpperCase();
  const email = String(body.email ?? "").trim().toLowerCase();
  const firstName = String(body.firstName ?? "").trim();
  const lastName = String(body.lastName ?? "").trim();
  const position = String(body.position ?? "Owner").trim() || "Owner";

  if (!/^[A-HJ-KM-NP-Z2-9]{6}$/.test(code)) {
    res.status(400).json({ message: "Invalid code format — company codes are 6 characters" });
    return;
  }
  if (!email || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
    res.status(400).json({ message: "A valid email is required" });
    return;
  }
  if (!firstName || !lastName) {
    res.status(400).json({ message: "First and last name are required" });
    return;
  }

  // Atomic claim: SELECT FOR UPDATE on the companies row serializes
  // concurrent claims for the same code, and the `owner_user_id is null`
  // check + UPDATE inside the same tx make double-claim impossible —
  // the second concurrent request sees the now-set owner and gets 409.
  // We set app.admin_mode='true' for the transaction so the RLS-protected
  // portal_users SELECTs (dup-email check, existing-admin check) can see
  // all tenants. The INSERT passes company_id explicitly, so the trigger
  // keeps it rather than raising.
  const userId = id("u");
  const ownerName = `${firstName} ${lastName}`.trim();
  const client = await _origPoolConnect();
  let companyId: string;
  let companyName: string;
  try {
    await client.query("begin");
    await client.query("select set_config('app.admin_mode', 'true', true)");
    const co = await client.query<{ id: string; name: string; owner_user_id: string | null }>(
      "select id, name, owner_user_id from companies where code = $1 for update",
      [code],
    );
    if (!co.rows[0]) {
      await client.query("rollback");
      res.status(404).json({ message: "No company matches that code" });
      return;
    }
    companyId = co.rows[0].id;
    companyName = co.rows[0].name;
    if (co.rows[0].owner_user_id) {
      await client.query("rollback");
      res.status(409).json({
        message: "This company already has an owner. Sign in with your account instead.",
      });
      return;
    }
    // Defense-in-depth: also reject if any non-GSA super_admin already exists
    // for this company (covers manually-seeded super_admins not reflected in
    // companies.owner_user_id). Global super admins (Kyle) are seeded into
    // every company by seedCompanyDefaults and must NOT count as an owner.
    const existingAdmin = await client.query<{ id: string }>(
      "select id from portal_users where company_id = $1 and role = 'super_admin' and (global_super_admin is null or global_super_admin = false) limit 1",
      [companyId],
    );
    if (existingAdmin.rows[0]) {
      await client.query("rollback");
      res.status(409).json({
        message: "This company already has an owner. Sign in with your account instead.",
      });
      return;
    }
    const dup = await client.query<{ id: string }>(
      "select id from portal_users where lower(email) = $1",
      [email],
    );
    if (dup.rows[0]) {
      await client.query("rollback");
      res.status(409).json({
        message: "An account with that email already exists. Sign in instead.",
      });
      return;
    }
    await client.query(
      `insert into portal_users
         (id, name, email, role, department, status, pto_balance_hours, company_id)
       values ($1, $2, $3, 'super_admin', $4, 'active', 0, $5)`,
      [userId, ownerName, email, position, companyId],
    );
    // Stamp the owner so the SELECT FOR UPDATE check is the source of
    // truth for "is this Clean Slate already claimed?".
    await client.query(
      "update companies set owner_user_id = $1 where id = $2",
      [userId, companyId],
    );
    await client.query("commit");
  } catch (err) {
    try { await client.query("rollback"); } catch { /* ignore */ }
    throw err;
  } finally {
    client.release();
  }

  // Seed default per-company data. If seeding fails, revert the portal_users
  // insert and owner_user_id stamp so the company stays in an unclaimed state.
  try {
    await seedCompanyDefaults(companyId);
  } catch (err) {
    logger.error({ err, companyId }, "seedCompanyDefaults failed after claim — reverting claim");
    await withAdminContext(async () => {
      await pool.query("delete from portal_users where id = $1", [userId]);
      await pool.query("update companies set owner_user_id = null where id = $1", [companyId]);
    });
    throw err;
  }

  logger.info({ companyId, ownerEmail: email }, "Claimed empty tenant company");
  res.status(201).json({ id: companyId, name: companyName, code });
});

router.use(currentUser);

// ─────────────────────────────────────────────────────────────────────────────
// Global Super Admin routes — authenticated via currentUser but before
// tenantClient. All queries that touch tenant tables (portal_users, etc.)
// must be wrapped in withAdminContext so RLS's admin_mode bypass applies.
// Routes that only query non-RLS tables (companies, global_actions_log) can
// call pool.query directly.
// ─────────────────────────────────────────────────────────────────────────────

function requireGSA(req: AuthedRequest, res: Response, next: NextFunction) {
  if (!req.portalUser?.globalSuperAdmin) {
    res.status(403).json({ message: "Global Super Admin access required" });
    return;
  }
  next();
}

async function logGlobalAction(
  actorId: string,
  action: string,
  targetType: string,
  targetId: string | null,
  summary: string,
  metadata: Record<string, unknown> = {},
) {
  await pool.query(
    "insert into global_actions_log (id,actor_id,action,target_type,target_id,summary,metadata) values ($1,$2,$3,$4,$5,$6,$7)",
    [id("gal"), actorId, action, targetType, targetId, summary, metadata],
  );
}

// List all companies (cross-tenant).
router.get("/global/companies", requireGSA, async (req: AuthedRequest, res) => {
  // portal_users is RLS-protected — use withAdminContext so owner_name and
  // user_count subquery can see rows from all tenants.
  const rows = await withAdminContext(async () =>
    pool.query<{
      id: string; name: string; code: string; is_active: boolean;
      owner_name: string | null; user_count: string; created_at: string;
    }>(`
      select c.id, c.name, c.code, c.is_active, c.created_at,
             u.name as owner_name,
             (select count(*)::text from portal_users pu where pu.company_id = c.id) as user_count
        from companies c
        left join portal_users u on u.id = c.owner_user_id
       order by c.created_at asc
    `),
  );
  res.json({
    companies: rows.rows.map((r) => ({
      id: r.id,
      name: r.name,
      code: r.code,
      isActive: r.is_active,
      createdAt: r.created_at,
      ownerName: r.owner_name,
      userCount: Number(r.user_count),
    })),
  });
});

// Regenerate the join code for a company.
router.post("/global/companies/:id/regenerate-code", requireGSA, async (req: AuthedRequest, res) => {
  const companyId = req.params.id as string;
  const co = await pool.query<{ id: string; name: string }>("select id, name from companies where id = $1", [companyId]);
  if (!co.rows[0]) { res.status(404).json({ message: "Company not found" }); return; }
  const newCode = await generateUniqueCompanyCode();
  await pool.query("update companies set code = $1 where id = $2", [newCode, companyId]);
  await logGlobalAction(req.portalUser!.id, "regenerate_code", "company", companyId,
    `Regenerated join code for ${co.rows[0].name}`, { newCode });
  res.json({ id: companyId, name: co.rows[0].name, code: newCode });
});

// Toggle is_active on a company.
router.patch("/global/companies/:id/status", requireGSA, async (req: AuthedRequest, res) => {
  const companyId = req.params.id as string;
  if (companyId === "co-demo") {
    res.status(400).json({ message: "Cannot deactivate the primary company" });
    return;
  }
  const body = (req.body ?? {}) as Record<string, unknown>;
  const isActive = Boolean(body.isActive ?? true);
  const co = await pool.query<{ id: string; name: string }>("select id, name from companies where id = $1", [companyId]);
  if (!co.rows[0]) { res.status(404).json({ message: "Company not found" }); return; }
  await pool.query("update companies set is_active = $1 where id = $2", [isActive, companyId]);
  await logGlobalAction(req.portalUser!.id, isActive ? "activate_company" : "deactivate_company",
    "company", companyId, `${isActive ? "Activated" : "Deactivated"} company ${co.rows[0].name}`);
  res.json({ id: companyId, name: co.rows[0].name, isActive });
});

// All tenant-scoped tables in safe deletion order (FK-dependent tables first).
// Mirrors the TENANT_TABLES list in doSeed but ordered to respect FK constraints:
//   - user_permission_overrides.user_id → portal_users  (must come first)
//   - client_contacts.client_id → clients               (must come before clients)
// Authoritative list kept in sync with the DB: SELECT table_name FROM
// information_schema.columns WHERE column_name='company_id' AND table_schema='public'.
const TENANT_WIPE_ORDER = [
  "user_permission_overrides",  // FK → portal_users
  "client_contacts",            // FK → clients
  "client_notes",
  "user_profile_overrides",
  "profile_audit_log",
  "notification_preferences",
  "push_subscriptions",
  "support_presences",
  "notifications",
  "badge_audit_log",
  "user_badges",
  "badge_definitions",
  "leaderboard_excluded_users",
  "time_entry_edits",
  "time_entries",
  "checklist_items",
  "daily_checklists",
  "checklist_default_templates",
  "checklist_default_settings",
  "checklist_templates",
  "checklist_template_settings",
  "pto_requests",
  "pto_policies",
  "user_schedules",
  "announcement_reads",
  "announcement_edits",
  "announcements",
  "document_access_logs",
  "vault_items",
  "asset_import_batches",
  "asset_field_history",
  "asset_assignment_history",
  "assets",
  "sop_revisions",
  "sops",
  "recurring_rules",
  "tasks",
  "ticket_work_sessions",
  "ticket_comments",
  "tickets",
  "sla_levels",
  "clients",
  "activity_logs",
  "activity_screenshots",
  "activity_screenshot_events",
  "active_impersonations",
  "role_profile_permissions",
  "system_settings",
  "app_settings",
  "tenant_objects",              // ACL registry (Task #193)
  "activity_screenshot_upload_grants", // per-user upload grants (Task #192)
  "scheduled_report_runs",
  "report_schedules",
  "portal_users",
] as const;

export async function wipeTenantData(companyId: string): Promise<void> {
  await withAdminContext(async () => {
    // Delete screenshot files before any row cascade. The /storage/objects
    // denylist gates files via their activity_screenshots row, so we must
    // not orphan a file by dropping its gating row. Fail fast on any delete
    // error so the wipe stays atomic: admin retries after fixing storage.
    const screenshotRows = await pool.query<{ id: string; object_path: string; thumb_object_path: string }>(
      "select id, object_path, thumb_object_path from activity_screenshots where company_id = $1",
      [companyId],
    );
    const failedRowIds: string[] = [];
    for (const row of screenshotRows.rows) {
      let allFilesGone = true;
      for (const path of [row.object_path, row.thumb_object_path].filter(Boolean)) {
        try {
          await objectStorageService.deleteObjectByEntityPath(path);
        } catch (err) {
          allFilesGone = false;
          logger.warn(
            { err, companyId, objectPath: path, screenshotId: row.id },
            "wipe.activity_screenshot_file_delete_failed",
          );
        }
      }
      if (!allFilesGone) failedRowIds.push(row.id);
    }
    if (failedRowIds.length > 0) {
      logger.error(
        { companyId, unremovable: failedRowIds.length, total: screenshotRows.rows.length },
        "wipe.aborted_due_to_file_delete_failures",
      );
      throw new Error(
        `wipeTenantData aborted: ${failedRowIds.length}/${screenshotRows.rows.length} screenshot file(s) could not be deleted from object storage; retry after resolving the storage failure`,
      );
    }
    for (const table of TENANT_WIPE_ORDER) {
      await pool.query(`delete from ${table} where company_id = $1`, [companyId]);
    }
  });
}

// Daily sweep: remove activity_screenshots older than each tenant's
// retentionDays. File first, row second — same rationale as wipeTenantData.
export const ACTIVITY_RETENTION_SWEEP_INTERVAL_MS = 24 * 60 * 60 * 1000;

let activityRetentionPromise: Promise<void> | null = null;

export async function runActivityRetentionSweep(): Promise<void> {
  if (activityRetentionPromise) return activityRetentionPromise;
  activityRetentionPromise = (async () => {
    try {
      const tenants = await withAdminContext(() =>
        pool.query<{ company_id: string; value: unknown }>(
          "select company_id, value from system_settings where key = 'activity_monitoring'",
        ),
      );
      for (const t of tenants.rows) {
        const stored = (t.value ?? {}) as { retentionDays?: number };
        const retentionDays =
          typeof stored.retentionDays === "number" ? stored.retentionDays : 30;
        // Settings POST validates 7-90; clamp to >=1 against hand-written rows.
        const effectiveDays = Math.max(retentionDays, 1);
        const expired = await withAdminContext(() =>
          pool.query<{ id: string; object_path: string; thumb_object_path: string }>(
            `select id, object_path, thumb_object_path from activity_screenshots
              where company_id = $1
                and captured_at < now() - ($2 || ' days')::interval`,
            [t.company_id, String(effectiveDays)],
          ),
        );
        if (expired.rows.length === 0) continue;
        // Drop only rows whose file(s) all deleted cleanly; rest get retried.
        const removableRowIds: string[] = [];
        for (const row of expired.rows) {
          let allFilesGone = true;
          for (const path of [row.object_path, row.thumb_object_path].filter(Boolean)) {
            try {
              await objectStorageService.deleteObjectByEntityPath(path);
            } catch (err) {
              allFilesGone = false;
              logger.warn(
                { err, companyId: t.company_id, objectPath: path, screenshotId: row.id },
                "activity_retention.file_delete_failed",
              );
            }
          }
          if (allFilesGone) removableRowIds.push(row.id);
        }
        if (removableRowIds.length > 0) {
          await withAdminContext(() =>
            pool.query(
              `delete from activity_screenshots where id = any($1::text[])`,
              [removableRowIds],
            ),
          );
        }
        logger.info(
          {
            companyId: t.company_id,
            removed: removableRowIds.length,
            skipped: expired.rows.length - removableRowIds.length,
            retentionDays: effectiveDays,
          },
          "activity_retention.swept",
        );
        // Platform-wide audit (global_actions_log, not per-tenant activity_logs)
        // since the sweep is system-originated. Actor is the tenant's first
        // super_admin to satisfy the FK; metadata flags origin=system.
        try {
          const actor = await withAdminContext(() =>
            pool.query<{ id: string }>(
              "select id from portal_users where company_id = $1 and role = 'super_admin' order by created_at asc limit 1",
              [t.company_id],
            ),
          );
          const actorId = actor.rows[0]?.id;
          if (actorId) {
            await logGlobalAction(
              actorId,
              "activity_retention_sweep",
              "company",
              t.company_id,
              `Retention sweep removed ${removableRowIds.length} screenshot${removableRowIds.length === 1 ? "" : "s"} older than ${effectiveDays}d`,
              {
                companyId: t.company_id,
                removed: removableRowIds.length,
                skipped: expired.rows.length - removableRowIds.length,
                retentionDays: effectiveDays,
                origin: "system",
              },
            );
          }
        } catch (err) {
          logger.warn(
            { err, companyId: t.company_id },
            "activity_retention.audit_log_write_failed",
          );
        }
      }
    } catch (err) {
      logger.error({ err }, "activity_retention_sweep_failed");
    } finally {
      activityRetentionPromise = null;
    }
  })();
  return activityRetentionPromise;
}

async function deleteCompanyClerkAccounts(
  companyId: string,
  excludeClerkIds: string[] = [],
): Promise<{ removed: number; failed: number; failedClerkIds: string[] }> {
  const result = await withAdminContext(() =>
    pool.query<{ clerk_id: string }>(
      "select clerk_id from portal_users where company_id = $1 and clerk_id is not null",
      [companyId],
    ),
  );
  const clerkIds = [...new Set(
    result.rows.map((r) => r.clerk_id).filter((id) => !excludeClerkIds.includes(id)),
  )];
  return deleteSpecificClerkAccounts(clerkIds);
}

async function deleteSpecificClerkAccounts(
  clerkIds: string[],
): Promise<{ removed: number; failed: number; failedClerkIds: string[] }> {
  let removed = 0;
  let failed = 0;
  const failedClerkIds: string[] = [];
  const clerk = getClerkApiClient();
  for (const clerkId of clerkIds) {
    try {
      await clerk.users.deleteUser(clerkId);
      removed++;
    } catch (err) {
      failed++;
      failedClerkIds.push(clerkId);
      logger.warn({ clerkId, err }, "Failed to delete Clerk account during company cleanup");
    }
  }
  return { removed, failed, failedClerkIds };
}

// ---------------------------------------------------------------------------
// Export tenant data as a ZIP of CSVs
// ---------------------------------------------------------------------------

/** Convert an array of row objects to a RFC-4180 CSV string. */
function rowsToCsv(rows: Record<string, unknown>[]): string {
  if (rows.length === 0) return "";
  const headers = Object.keys(rows[0]);
  const escape = (v: unknown): string => {
    if (v === null || v === undefined) return "";
    const s = v instanceof Date ? v.toISOString() : String(v);
    // Neutralize spreadsheet formula injection (Task #260): values that begin
    // with a formula trigger character are prefixed with a single quote so
    // Excel / LibreOffice treat the cell as plain text.
    const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
    if (safe.includes('"') || safe.includes(",") || safe.includes("\n") || safe.includes("\r")) {
      return `"${safe.replace(/"/g, '""')}"`;
    }
    return safe;
  };
  const header = headers.map(escape).join(",");
  const body = rows.map((row) => headers.map((h) => escape(row[h])).join(",")).join("\n");
  return `${header}\n${body}`;
}

// Major tenant tables to include in the export (order doesn't matter for reads).
const EXPORT_TABLES = [
  "portal_users",
  "clients",
  "client_contacts",
  "client_notes",
  "tickets",
  "ticket_comments",
  "assets",
  "asset_assignment_history",
  "asset_field_history",
  "sops",
  "sop_revisions",
  "announcements",
  "time_entries",
  "pto_requests",
  "tasks",
  "activity_logs",
  "activity_screenshots",
  "activity_screenshot_events",
  "vault_items",
  "badge_definitions",
  "user_badges",
] as const;

// Export all tenant data for a company as a ZIP archive containing CSVs.
router.get("/global/companies/:id/export", requireGSA, async (req: AuthedRequest, res) => {
  const companyId = req.params.id as string;
  const co = await pool.query<{ id: string; name: string }>(
    "select id, name from companies where id = $1",
    [companyId],
  );
  if (!co.rows[0]) {
    res.status(404).json({ message: "Company not found" });
    return;
  }
  const companyName = co.rows[0].name.replace(/[^a-z0-9_\-]/gi, "_");
  const timestamp = new Date().toISOString().slice(0, 10);
  const filename = `${companyName}_export_${timestamp}.zip`;

  res.setHeader("Content-Type", "application/zip");
  res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);

  const archive = archiver("zip", { zlib: { level: 6 } });
  archive.on("error", (err) => {
    req.log.error({ err }, "Error creating company data export archive");
    if (!res.headersSent) res.status(500).end();
  });
  archive.pipe(res);

  const succeeded: string[] = [];
  const failed: Array<{ table: string; error: string }> = [];

  for (const table of EXPORT_TABLES) {
    try {
      const result = await withAdminContext(() =>
        pool.query(`select * from ${table} where company_id = $1`, [companyId]),
      );
      const csv = rowsToCsv(result.rows as Record<string, unknown>[]);
      const buf = Buffer.from(csv, "utf8");
      archive.append(Readable.from(buf), { name: `${table}.csv` });
      succeeded.push(table);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      req.log.warn({ err, table }, "Table export failed; recording in manifest");
      failed.push({ table, error: msg });
    }
  }

  // Always include a manifest so the recipient knows what is and isn't in the ZIP.
  const manifest = {
    exportedAt: new Date().toISOString(),
    companyId,
    companyName: co.rows[0].name,
    succeeded,
    failed,
  };
  archive.append(Readable.from(Buffer.from(JSON.stringify(manifest, null, 2), "utf8")), {
    name: "_manifest.json",
  });

  await archive.finalize();
  await logGlobalAction(
    req.portalUser!.id,
    "export_company_data",
    "company",
    companyId,
    `Exported data for ${co.rows[0].name}; ${succeeded.length} table(s) exported${failed.length > 0 ? `, ${failed.length} table(s) failed` : ""}`,
    { succeeded: succeeded.length, failed: failed.length },
  );
});

// Wipe all tenant data for a company (keeps the companies row).
//
// The primary `co-demo` company is NOT blocked here. Wiping co-demo is safe
// for global super admins because: (1) seedCompanyDefaults re-seeds GSAs
// into co-demo automatically after the wipe, and (2) the GSA-preservation
// branch below already excludes global_super_admin rows from the manual
// re-insert list specifically because seedCompanyDefaults handles them.
// Permanent DELETE of co-demo IS still blocked further down — that's a
// different, irreversible operation that would remove Kyle's home tenant.
router.post("/global/companies/:id/wipe", requireGSA, async (req: AuthedRequest, res) => {
  const companyId = req.params.id as string;
  const co = await pool.query<{ id: string; name: string; owner_user_id: string | null }>(
    "select id, name, owner_user_id from companies where id = $1", [companyId]);
  if (!co.rows[0]) { res.status(404).json({ message: "Company not found" }); return; }
  const companyName = co.rows[0].name;

  // Save admin and super_admin users before wiping so they can log back in
  // and re-provision the company. Exclude global super admins (Kyle etc.)
  // from this re-insert list — seedCompanyDefaults re-seeds them automatically.
  // NOTE: GSA Clerk accounts must STILL be preserved below, otherwise the
  // re-seeded portal_users row ends up with a stale/null clerk_id and the
  // GSA loses sign-in entirely (regression: wipe of co-demo deleted Kyle's
  // Clerk account because he wasn't in the preserve list).
  type PreservedAdminRow = {
    id: string; clerk_id: string | null; name: string; email: string;
    role: "admin" | "super_admin"; department: string | null; status: string;
  };
  const preservedAdminResult = await withAdminContext(() =>
    pool.query<PreservedAdminRow>(
      `select id, clerk_id, name, email, role, department, status
       from portal_users
       where company_id = $1
         and role in ('admin', 'super_admin')
         and (global_super_admin is null or global_super_admin = false)`,
      [companyId],
    ),
  );
  const preservedAdmins = preservedAdminResult.rows;
  const preservedSuperAdmins = preservedAdmins.filter((u) => u.role === "super_admin").length;
  const preservedRegularAdmins = preservedAdmins.filter((u) => u.role === "admin").length;

  // Separately collect GSA clerk_ids so we can spare them from Clerk deletion
  // even though their portal_users rows are handled by seedCompanyDefaults
  // rather than the manual re-insert loop below.
  const gsaClerkResult = await withAdminContext(() =>
    pool.query<{ clerk_id: string | null }>(
      `select clerk_id
       from portal_users
       where company_id = $1
         and global_super_admin = true
         and clerk_id is not null`,
      [companyId],
    ),
  );

  // Preserve admin/super_admin Clerk accounts (including GSAs) so they can still log in after the wipe.
  const preserveClerkIds = [
    ...preservedAdmins.map((u) => u.clerk_id),
    ...gsaClerkResult.rows.map((r) => r.clerk_id),
  ].filter((id): id is string => id !== null);
  const clerkCleanup = await deleteCompanyClerkAccounts(companyId, preserveClerkIds);

  await wipeTenantData(companyId);

  // Re-create all preserved admin/super_admin users so they can sign back in
  // and re-provision the company. Each user keeps their original role.
  if (preservedAdmins.length > 0) {
    await withTenantContext(companyId, async () => {
      for (const admin of preservedAdmins) {
        await pool.query(
          `insert into portal_users (id, clerk_id, name, email, role, department, status, company_id)
           values ($1, $2, $3, $4, $5, $6, 'active', $7)
           on conflict (id) do nothing`,
          [admin.id, admin.clerk_id, admin.name, admin.email, admin.role, admin.department || "Executive", companyId],
        );
      }
    });
  }

  // Re-seed defaults so the company has a usable baseline (PTO policy, SLA levels, etc.)
  await seedCompanyDefaults(companyId);
  // Audit summary distinguishes preserve buckets so ops can tell at a glance
  // whether GSA accounts were spared (relevant if a GSA wipes their own home
  // tenant — Kyle's lockout regression) and how many regular admins were kept.
  const gsaPreserved = gsaClerkResult.rows.length;
  const preservedSummaryParts = [
    `${preservedSuperAdmins} super admin(s)`,
    `${preservedRegularAdmins} admin(s)`,
  ];
  if (gsaPreserved > 0) preservedSummaryParts.push(`${gsaPreserved} global super admin Clerk account(s)`);
  await logGlobalAction(req.portalUser!.id, "wipe_company", "company", companyId,
    `Wiped all tenant data for ${companyName}; preserved ${preservedSummaryParts.join(", ")}; removed ${clerkCleanup.removed} Clerk account(s)${clerkCleanup.failed > 0 ? `, ${clerkCleanup.failed} failed` : ""}`, {
      companyName,
      superAdminsPreserved: preservedSuperAdmins,
      adminsPreserved: preservedRegularAdmins,
      gsaClerkAccountsPreserved: gsaPreserved,
      clerkAccountsRemoved: clerkCleanup.removed,
      clerkAccountsFailed: clerkCleanup.failed,
      failedClerkIds: clerkCleanup.failedClerkIds,
    });
  res.json({ id: companyId, name: companyName, wiped: true, clerkAccountsRemoved: clerkCleanup.removed, clerkAccountsFailed: clerkCleanup.failed });
});

// Permanently delete a company and all its data.
router.delete("/global/companies/:id", requireGSA, async (req: AuthedRequest, res) => {
  const companyId = req.params.id as string;
  if (companyId === "co-demo") {
    res.status(400).json({ message: "The primary My IT Assistance company cannot be deleted" });
    return;
  }
  const co = await pool.query<{ id: string; name: string }>("select id, name from companies where id = $1", [companyId]);
  if (!co.rows[0]) { res.status(404).json({ message: "Company not found" }); return; }
  const companyName = co.rows[0].name;
  const clerkCleanup = await deleteCompanyClerkAccounts(companyId);
  await wipeTenantData(companyId);
  await pool.query("delete from companies where id = $1", [companyId]);
  await logGlobalAction(req.portalUser!.id, "delete_company", "company", companyId,
    `Permanently deleted company ${companyName}; removed ${clerkCleanup.removed} Clerk account(s)${clerkCleanup.failed > 0 ? `, ${clerkCleanup.failed} failed` : ""}`, {
      companyName,
      clerkAccountsRemoved: clerkCleanup.removed,
      clerkAccountsFailed: clerkCleanup.failed,
      failedClerkIds: clerkCleanup.failedClerkIds,
    });
  res.json({ id: companyId, name: companyName, deleted: true, clerkAccountsRemoved: clerkCleanup.removed, clerkAccountsFailed: clerkCleanup.failed });
});

// Return count of Clerk accounts (from an audit entry's failedClerkIds) that still exist in Clerk.
router.get("/global/audit/:entryId/clerk-orphans", requireGSA, async (req: AuthedRequest, res) => {
  const entryId = req.params.entryId as string;
  const entryResult = await pool.query<{ id: string; metadata: Record<string, unknown> }>(
    "select id, metadata from global_actions_log where id = $1",
    [entryId],
  );
  const entry = entryResult.rows[0];
  if (!entry) { res.status(404).json({ message: "Audit entry not found" }); return; }
  const failedClerkIds = Array.isArray(entry.metadata?.failedClerkIds)
    ? (entry.metadata.failedClerkIds as unknown[]).filter((id): id is string => typeof id === "string")
    : [];
  if (failedClerkIds.length === 0) {
    res.status(400).json({ message: "Audit entry has no failed Clerk IDs" });
    return;
  }
  const clerk = getClerkApiClient();
  let orphanCount = 0;
  for (const clerkId of failedClerkIds) {
    try {
      await clerk.users.getUser(clerkId);
      orphanCount++;
    } catch (err) {
      // Only treat a true 404 (account gone) as "not an orphan"; any other error is unexpected
      const status = (err as { status?: number })?.status;
      if (status !== 404) {
        req.log.warn({ clerkId, err }, "Unexpected error checking Clerk orphan status");
        // Do not count this ID but continue; surface via orphanCount being conservative
      }
    }
  }
  res.json({ entryId, orphanCount });
});

// Shared core logic used by both single-entry and bulk Clerk cleanup retry routes.
// Deletes the given Clerk IDs, logs a retry_clerk_cleanup audit entry for the source
// wipe/delete entry, and returns the removed/failed counts.
async function executeClerkRetryForEntry(
  actorId: string,
  sourceEntryId: string,
  companyId: string,
  companyName: string,
  failedClerkIds: string[],
  extra: Record<string, unknown> = {},
): Promise<{ removed: number; failed: number }> {
  const clerkCleanup = await deleteSpecificClerkAccounts(failedClerkIds);
  await logGlobalAction(
    actorId,
    "retry_clerk_cleanup",
    "company",
    companyId,
    `${extra.bulkRetry ? "Bulk retry — " : ""}Clerk cleanup for ${companyName}; removed ${clerkCleanup.removed} account(s)${clerkCleanup.failed > 0 ? `, ${clerkCleanup.failed} failed` : ""}`,
    {
      companyName,
      clerkAccountsRemoved: clerkCleanup.removed,
      clerkAccountsFailed: clerkCleanup.failed,
      failedClerkIds: clerkCleanup.failedClerkIds,
      retriedEntryId: sourceEntryId,
      ...extra,
    },
  );
  return { removed: clerkCleanup.removed, failed: clerkCleanup.failed };
}

// Bulk-retry all wipe/delete entries that still have unresolved Clerk cleanup failures.
//
// Resolves the full retry chain in TypeScript (no SQL recursion depth limit) so that
// historical data with multi-level chains (retry-of-retry) is handled correctly:
//   1. Load all wipe/delete source entries with recorded Clerk failures.
//   2. Load every retry_clerk_cleanup entry with its retriedEntryId + metadata.
//   3. Build a complete map: retryId → canonical wipe/delete source ID by iterating
//      until stable (handles arbitrary chain depth, cycle-safe with a depth limit).
//   4. For each source, find the LATEST retry (by created_at) mapped to it.
//   5. Filter sources that are still unresolved (no retry, or latest still has failures).
//   6. Process each unresolved source individually (matching per-entry retry semantics).
router.post("/global/retry-all-clerk-cleanups", requireGSA, async (req: AuthedRequest, res) => {
  // Step 1: wipe/delete entries that originally recorded Clerk failures.
  const sourceResult = await pool.query<{
    id: string; target_id: string | null; metadata: Record<string, unknown>;
  }>(
    `select id, target_id, metadata
     from global_actions_log
     where action = any($1)
       and (metadata->>'clerkAccountsFailed')::int > 0
       and jsonb_array_length(coalesce(metadata->'failedClerkIds','[]'::jsonb)) > 0
     order by created_at asc`,
    [["wipe_company", "delete_company"]],
  );
  const sourceEntries = sourceResult.rows;
  if (sourceEntries.length === 0) {
    res.json({ entriesRetried: 0, totalRemoved: 0, totalFailed: 0 });
    return;
  }

  // Step 2: all retry entries (we load all of them to resolve arbitrary chains).
  type RetryRow = { id: string; retried_entry_id: string; metadata: Record<string, unknown>; created_at: Date };
  const retryResult = await pool.query<RetryRow>(
    `select id, metadata->>'retriedEntryId' as retried_entry_id, metadata, created_at
     from global_actions_log
     where action = 'retry_clerk_cleanup'
       and metadata->>'retriedEntryId' is not null`,
  );
  const allRetries = retryResult.rows;

  // Step 3: build retryId → canonical source (wipe/delete) id by following chains iteratively.
  const sourceIds = new Set(sourceEntries.map((s) => s.id));
  const retryById = new Map(allRetries.map((r) => [r.id, r]));
  const canonicalOf = new Map<string, string>(); // retryId → wipe/delete sourceId

  function resolveCanonical(startId: string): string | null {
    const visited = new Set<string>();
    let current = startId;
    for (let depth = 0; depth < 50; depth++) {
      if (visited.has(current)) return null; // cycle guard
      visited.add(current);
      if (sourceIds.has(current)) return current; // reached a wipe/delete source
      const row = retryById.get(current);
      if (!row) return null; // dangling reference
      current = row.retried_entry_id;
    }
    return null; // exceeded depth limit
  }

  for (const retry of allRetries) {
    const canonical = resolveCanonical(retry.retried_entry_id);
    if (canonical) canonicalOf.set(retry.id, canonical);
  }

  // Step 4: for each wipe/delete source, find the most recent retry that maps to it.
  const latestRetryBySource = new Map<string, RetryRow>();
  for (const retry of allRetries) {
    const sourceId = canonicalOf.get(retry.id);
    if (!sourceId) continue;
    const current = latestRetryBySource.get(sourceId);
    if (!current || retry.created_at > current.created_at) {
      latestRetryBySource.set(sourceId, retry);
    }
  }

  // Step 5: filter to sources that are still unresolved.
  const unresolved = sourceEntries.filter((s) => {
    const latestRetry = latestRetryBySource.get(s.id);
    if (!latestRetry) return true; // no retry yet
    const failed = typeof latestRetry.metadata.clerkAccountsFailed === "number"
      ? latestRetry.metadata.clerkAccountsFailed : 0;
    const hasIds = Array.isArray(latestRetry.metadata.failedClerkIds)
      && (latestRetry.metadata.failedClerkIds as unknown[]).length > 0;
    return failed > 0 && hasIds;
  });

  const entriesRetried = unresolved.length;
  if (entriesRetried === 0) {
    res.json({ entriesRetried: 0, totalRemoved: 0, totalFailed: 0 });
    return;
  }

  // Step 6: process each unresolved entry (same per-entry semantics as single retryClerkCleanup).
  // Use the latest retry's failedClerkIds so we never re-attempt already-removed IDs.
  let totalRemoved = 0;
  let totalFailed = 0;
  const CONCURRENCY = 3;
  for (let i = 0; i < unresolved.length; i += CONCURRENCY) {
    const batch = unresolved.slice(i, i + CONCURRENCY);
    // Process each entry with per-entry error isolation: try/catch inside each item so
    // one company failure doesn't abort others. On error, count all attempted IDs as failed
    // so totalFailed accurately reflects the account-level impact.
    const results = await Promise.all(batch.map(async (sourceEntry) => {
      const latestRetry = latestRetryBySource.get(sourceEntry.id);
      const effectiveMetadata = latestRetry?.metadata ?? sourceEntry.metadata;
      const failedClerkIds = Array.isArray(effectiveMetadata.failedClerkIds)
        ? (effectiveMetadata.failedClerkIds as string[]).filter((id) => typeof id === "string")
        : [];
      if (failedClerkIds.length === 0) return { removed: 0, failed: 0 };

      const companyId = sourceEntry.target_id ?? "unknown";
      const companyName = typeof sourceEntry.metadata.companyName === "string"
        ? sourceEntry.metadata.companyName : companyId;
      try {
        return await executeClerkRetryForEntry(
          req.portalUser!.id,
          sourceEntry.id,
          companyId,
          companyName,
          failedClerkIds,
          { bulkRetry: true },
        );
      } catch (err) {
        // Unexpected error (e.g. DB outage): report all attempted IDs as failed for accuracy.
        req.log.warn({ err, sourceEntryId: sourceEntry.id }, "Bulk Clerk cleanup retry error for entry");
        return { removed: 0, failed: failedClerkIds.length };
      }
    }));

    for (const { removed, failed } of results) {
      totalRemoved += removed;
      totalFailed += failed;
    }
  }

  res.json({ entriesRetried, totalRemoved, totalFailed });
});

// Retry Clerk account cleanup using the failed Clerk IDs stored in an audit log entry.
// Works for both wipe_company and delete_company entries (even after the company is deleted)
// because it reads the failedClerkIds directly from the audit entry metadata.
router.post("/global/audit/:entryId/retry-clerk-cleanup", requireGSA, async (req: AuthedRequest, res) => {
  const entryId = req.params.entryId as string;
  const entryResult = await pool.query<{
    id: string; action: string; target_id: string | null;
    metadata: Record<string, unknown>;
  }>(
    "select id, action, target_id, metadata from global_actions_log where id = $1",
    [entryId],
  );
  const entry = entryResult.rows[0];
  if (!entry) { res.status(404).json({ message: "Audit entry not found" }); return; }
  const allowedActions = new Set(["wipe_company", "delete_company", "retry_clerk_cleanup"]);
  if (!allowedActions.has(entry.action)) {
    res.status(400).json({ message: "Audit entry is not a Clerk cleanup action" });
    return;
  }
  const failedClerkIds = Array.isArray(entry.metadata.failedClerkIds)
    ? (entry.metadata.failedClerkIds as string[]).filter((id) => typeof id === "string")
    : [];
  if (failedClerkIds.length === 0) {
    res.status(400).json({ message: "No failed Clerk IDs recorded in this audit entry" });
    return;
  }
  const companyId = entry.target_id ?? "unknown";
  const companyName = typeof entry.metadata.companyName === "string" ? entry.metadata.companyName : companyId;

  // Normalize retriedEntryId: always point back to the original wipe/delete source entry so
  // that bulk retry chain resolution (which iterates retryId → canonical source) works correctly
  // regardless of how many prior retries exist. We walk the chain iteratively.
  let canonicalSourceId = entryId;
  if (entry.action === "retry_clerk_cleanup") {
    let cursor: string | null = typeof entry.metadata.retriedEntryId === "string"
      ? entry.metadata.retriedEntryId : null;
    const visited = new Set<string>([entryId]);
    while (cursor && !visited.has(cursor)) {
      visited.add(cursor);
      const parentResult = await pool.query<{ id: string; action: string; metadata: Record<string, unknown> }>(
        "select id, action, metadata from global_actions_log where id = $1",
        [cursor],
      );
      const parent = parentResult.rows[0];
      if (!parent) break;
      if (parent.action !== "retry_clerk_cleanup") {
        canonicalSourceId = parent.id; // found the wipe/delete root
        break;
      }
      cursor = typeof parent.metadata.retriedEntryId === "string" ? parent.metadata.retriedEntryId : null;
    }
  }

  const clerkResult = await executeClerkRetryForEntry(
    req.portalUser!.id,
    canonicalSourceId,
    companyId,
    companyName,
    failedClerkIds,
  );
  res.json({ entryId, removed: clerkResult.removed, failed: clerkResult.failed });
});

// Global audit log.
router.get("/global/audit", requireGSA, async (_req, res) => {
  // portal_users join requires withAdminContext so actor_name is visible
  // across all tenants regardless of which tenant the actor belongs to.
  const [rows, countResult] = await Promise.all([
    withAdminContext(async () =>
      pool.query<{
        id: string; actor_id: string; actor_name: string | null; action: string;
        target_type: string; target_id: string | null; summary: string;
        metadata: Record<string, unknown>; created_at: string;
      }>(`
        select g.*, u.name as actor_name
          from global_actions_log g
          left join portal_users u on u.id = g.actor_id
         order by g.created_at desc
         limit 200
      `),
    ),
    // Count wipe/delete entries still unresolved, using the same chain-resolution logic
    // as the bulk retry endpoint: walk the full retry chain to find the LATEST retry
    // regardless of depth. A recursive CTE anchors on direct retries of each source
    // entry and follows retriedEntryId links to arbitrary depth, capped at 50 to match
    // the TypeScript MAX_DEPTH and prevent infinite loops on malformed legacy cycles.
    pool.query<{ count: string }>(`
      with recursive chain(id, metadata, created_at, source_id, depth) as (
        -- Anchor: retries pointing directly to a wipe/delete source entry.
        select r.id, r.metadata, r.created_at, s.id as source_id, 0 as depth
          from global_actions_log r
          join global_actions_log s on s.id = r.metadata->>'retriedEntryId'
         where r.action = 'retry_clerk_cleanup'
           and s.action = any($1)
           and (s.metadata->>'clerkAccountsFailed')::int > 0
           and jsonb_array_length(coalesce(s.metadata->'failedClerkIds','[]'::jsonb)) > 0
        union all
        -- Recursive: retries of retries (pre-normalization chains), keeping original source_id.
        -- Depth capped at 50 (matches TypeScript bulk endpoint MAX_DEPTH) to prevent
        -- infinite loops on cycles in malformed legacy data.
        select r.id, r.metadata, r.created_at, c.source_id, c.depth + 1
          from global_actions_log r
          join chain c on r.metadata->>'retriedEntryId' = c.id
         where r.action = 'retry_clerk_cleanup'
           and c.depth < 50
      ),
      latest_retry as (
        -- Most recent retry anywhere in the chain for each source entry.
        select distinct on (source_id) source_id, metadata
          from chain
         order by source_id, created_at desc
      )
      select count(s.id)::int as count
        from global_actions_log s
        left join latest_retry lr on lr.source_id = s.id
       where s.action = any($1)
         and (s.metadata->>'clerkAccountsFailed')::int > 0
         and jsonb_array_length(coalesce(s.metadata->'failedClerkIds','[]'::jsonb)) > 0
         and (
           -- No retry yet: source itself is unresolved (already filtered by failedClerkIds above).
           lr.source_id is null
           -- Latest retry still has failures AND has IDs to retry; matches bulk endpoint's
           -- effectiveMetadata check which requires failedClerkIds to be non-empty.
           or (
             (lr.metadata->>'clerkAccountsFailed')::int > 0
             and jsonb_array_length(coalesce(lr.metadata->'failedClerkIds','[]'::jsonb)) > 0
           )
         )
    `, [["wipe_company", "delete_company"]]),
  ]);

  const unresolvedClerkFailureCount = Number(countResult.rows[0]?.count ?? 0);

  res.json({
    entries: rows.rows.map((r) => ({
      id: r.id, actorId: r.actor_id, actorName: r.actor_name ?? r.actor_id,
      action: r.action, targetType: r.target_type, targetId: r.target_id ?? null,
      summary: r.summary, metadata: r.metadata,
      createdAt: new Date(r.created_at).toISOString(),
    })),
    unresolvedClerkFailureCount,
  });
});

router.use(tenantClient);

// Authed: who am I, what's my company. Super-admins see the company code
// (so they can share it with team members); other roles see only the name.
// When a Global Super Admin is cross-company viewing, returns the TARGET
// company's info (not their own home company) so the sidebar stays correct.
router.get("/companies/me", async (req: AuthedRequest, res) => {
  const companyId = req.gsaTargetCompanyId ?? req.portalUser!.companyId;
  const r = await _origPoolQuery<{ id: string; name: string; code: string }>(
    "select id, name, code from companies where id = $1",
    [companyId],
  );
  if (!r.rows[0]) {
    res.status(404).json({ message: "Company not found" });
    return;
  }
  // Show the code to: super_admin viewing their own company, or any GSA.
  const isOwnCompany = !req.gsaTargetCompanyId;
  const isSuperAdmin = req.portalUser!.role === "super_admin";
  const showCode = (isOwnCompany && isSuperAdmin) || req.portalUser!.globalSuperAdmin;
  res.json({
    id: r.rows[0].id,
    name: r.rows[0].name,
    code: showCode ? r.rows[0].code : null,
  });
});

// --- Impersonation endpoints ---
// POST /impersonate/:userId — super_admin only. Starts (or replaces) an active
// impersonation session. The real admin may be req.actualSuperAdmin (if they
// are already impersonating someone) or req.portalUser (if they are not).
router.post("/impersonate/:userId", async (req: AuthedRequest, res) => {
  const realAdmin = req.actualSuperAdmin ?? req.portalUser!;
  if (realAdmin.role !== "super_admin") {
    res.status(403).json({ message: "Forbidden: super_admin only" });
    return;
  }
  const targetId = req.params.userId as string;
  if (targetId === realAdmin.id) {
    res.status(400).json({ message: "Cannot impersonate yourself" });
    return;
  }
  const targetResult = await pool.query(
    "select * from portal_users where id = $1 and status = 'active'",
    [targetId],
  );
  if (!targetResult.rows[0]) {
    res.status(404).json({ message: "User not found or inactive" });
    return;
  }
  const targetUser = userRow(targetResult.rows[0]);
  await pool.query(
    `insert into active_impersonations (super_admin_id, target_user_id, started_at, expires_at)
     values ($1, $2, now(), now() + interval '1 hour')
     on conflict (super_admin_id) do update
       set target_user_id = $2, started_at = now(), expires_at = now() + interval '1 hour'`,
    [realAdmin.id, targetId],
  );
  await audit(realAdmin.id, "impersonation_start", "user", targetId, `${realAdmin.name} started impersonating ${targetUser.name}`);
  res.status(204).end();
});

// DELETE /impersonate — ends the current impersonation session for the real admin.
router.delete("/impersonate", async (req: AuthedRequest, res) => {
  const realAdmin = req.actualSuperAdmin ?? req.portalUser!;
  if (realAdmin.role !== "super_admin") {
    res.status(403).json({ message: "Forbidden: super_admin only" });
    return;
  }
  const imp = await pool.query(
    "delete from active_impersonations where super_admin_id = $1 returning target_user_id",
    [realAdmin.id],
  );
  if (imp.rows[0]) {
    const targetId = imp.rows[0].target_user_id as string;
    const targetResult = await pool.query("select name from portal_users where id = $1", [targetId]);
    const targetName = targetResult.rows[0]?.name ?? targetId;
    await audit(realAdmin.id, "impersonation_end", "user", targetId, `${realAdmin.name} stopped impersonating ${targetName}`);
  }
  res.status(204).end();
});

router.get("/session", async (req: AuthedRequest, res) => {
  // When impersonating, track session freshness for the REAL admin (not the
  // impersonated user). Skip login audit while impersonating.
  const sessionUserId = req.actualSuperAdmin?.id ?? req.portalUser!.id;
  const sessionUserName = req.actualSuperAdmin?.name ?? req.portalUser!.name;
  // Use withAdminContext so that a GSA cross-company viewing session can still
  // update their OWN user row, which lives in their home company and is
  // invisible when the GUC is set to the target company.
  const prev = await withAdminContext(async () =>
    pool.query("select last_login_at from portal_users where id = $1", [sessionUserId]),
  );
  const lastLoginAt = prev.rows[0]?.last_login_at ? new Date(prev.rows[0].last_login_at) : null;
  const SESSION_GAP_MS = 30 * 60 * 1000;
  const isFreshSession = !lastLoginAt || (Date.now() - lastLoginAt.getTime()) > SESSION_GAP_MS;
  await withAdminContext(async () =>
    pool.query("update portal_users set last_login_at = now() where id = $1", [sessionUserId]),
  );
  if (isFreshSession && !req.actualSuperAdmin) {
    await audit(req.portalUser!.id, "login", "user", req.portalUser!.id, `${sessionUserName} signed in`);
  }
  // If GSA is viewing a different company, look up that company's name for the banner.
  // Also applies when GSA is actively impersonating a user in the target company
  // (in that case req.portalUser = the impersonated user, not the GSA).
  const isGsaSession = req.actualSuperAdmin?.globalSuperAdmin ?? req.portalUser!.globalSuperAdmin;
  let gsaViewingCompany: { id: string; name: string } | null = null;
  if (req.gsaTargetCompanyId && isGsaSession) {
    const coRow = await pool.query<{ id: string; name: string }>(
      "select id, name from companies where id = $1",
      [req.gsaTargetCompanyId],
    );
    if (coRow.rows[0]) gsaViewingCompany = coRow.rows[0];
  }
  res.json(api.GetSessionResponse.parse({
    user: req.portalUser,
    permissions: req.permissions ?? [],
    demoAccounts: [],
    impersonatedBy: req.actualSuperAdmin?.name ?? null,
    gsaViewingCompany,
  }));
});

router.post("/auth/logout", async (req: AuthedRequest, res) => {
  const user = req.portalUser!;
  await audit(user.id, "logout", "user", user.id, `${user.name} signed out`);
  // Clear last_login_at so the next sign-in is recognized as a fresh session.
  // Use withAdminContext so this works even when a GSA is cross-company viewing
  // and their own portal_users row is invisible under the target company's RLS.
  await withAdminContext(async () =>
    pool.query("update portal_users set last_login_at = null where id = $1", [user.id]),
  );
  res.status(204).end();
});

router.get("/dashboard", async (req: AuthedRequest, res) => {
  api.GetDashboardQueryParams.parse(req.query);
  const user = req.portalUser!;
  const clock = await timeStatus(user.id);
  const myTickets = await tickets("where t.assigned_to_id = $1 and t.status not in ('Resolved','Closed')", [user.id]);
  const myTasks = await tasks("where (tasks.assigned_to_id = $1 or tasks.assigned_role = $2) and tasks.status not in ('Completed','Cancelled')", [user.id, user.role]);
  const announcements = await listAnnouncements(user);
  const notifications = await listNotifications(user);
  const checklist = await todayChecklist(user);
  const teamActivity = (await listActivityItems(user)).slice(0, 8);
  const counts = await pool.query(`
    select
      (select count(*)::int from tickets where status not in ('Resolved','Closed')) as open_tickets,
      (select count(*)::int from tickets where assigned_to_id is null and status not in ('Resolved','Closed')) as unassigned_tickets,
      (select count(*)::int from tickets where due_date < now() and status not in ('Resolved','Closed')) as overdue_tickets,
      (select count(*)::int from tasks where due_date < now() and status not in ('Completed','Cancelled')) as overdue_tasks,
      (select count(*)::int from notifications where read = false and (user_id = $1 or role = $2 or (user_id is null and role is null))) as unread_notifications
  `, [user.id, user.role]);
  const c = counts.rows[0];

  // 7-day ticket trend, scoped to the current user. We bucket by the user's
  // local day in UTC (matches how the rest of the dashboard counts already
  // ignore tz). Use a generated date series so days with zero activity still
  // appear in the chart.
  const trend = await pool.query(
    `with days as (
       select (date_trunc('day', now()) - (i || ' day')::interval)::date as d
       from generate_series(0, 6) as i
     )
     select
       to_char(d, 'YYYY-MM-DD') as date,
       to_char(d, 'Dy') as label,
       coalesce((select count(*) from tickets t
                 where (t.assigned_to_id = $1 or t.created_by_id = $1)
                   and t.created_at::date = d), 0)::int as opened,
       coalesce((select count(*) from tickets t
                 where t.assigned_to_id = $1
                   and t.resolved_at is not null
                   and t.resolved_at::date = d), 0)::int as closed
     from days
     order by d asc`,
    [user.id],
  );

  res.json(api.GetDashboardResponse.parse({
    metrics: [
      { label: "Open tickets", value: c.open_tickets, tone: "blue" },
      { label: "Unassigned", value: c.unassigned_tickets, tone: "amber" },
      { label: "Overdue tickets", value: c.overdue_tickets, tone: "red" },
      { label: "Overdue tasks", value: c.overdue_tasks, tone: "orange" },
      { label: "Unread notifications", value: c.unread_notifications, tone: "violet" },
    ],
    clock,
    myTickets,
    myTasks,
    announcements: announcements.slice(0, 4),
    notifications: notifications.slice(0, 5),
    checklist,
    teamActivity,
    ticketTrend: trend.rows,
  }));
});

// ---------------------------------------------------------------------------
// Per-user dashboard layout (tile order persisted across reloads/devices)
// ---------------------------------------------------------------------------

router.get("/me/dashboard-layout", async (req: AuthedRequest, res) => {
  const user = req.portalUser!;
  const result = await pool.query<{ tile_order: string[] }>(
    "select tile_order from dashboard_layouts where user_id = $1",
    [user.id],
  );
  const tileOrder = Array.isArray(result.rows[0]?.tile_order) ? result.rows[0]!.tile_order : [];
  res.json(api.GetDashboardLayoutResponse.parse({ tileOrder }));
});

router.put("/me/dashboard-layout", async (req: AuthedRequest, res) => {
  const user = req.portalUser!;
  const body = api.UpdateDashboardLayoutBody.parse(req.body);
  // Defensive cap so a malicious or buggy client can't park megabytes of ids
  // in the prefs table. Real layouts are <20 ids.
  const tileOrder = body.tileOrder
    .filter((id) => typeof id === "string" && id.length > 0 && id.length <= 64)
    .slice(0, 64);
  await pool.query(
    `insert into dashboard_layouts (user_id, tile_order, updated_at)
     values ($1, $2::jsonb, now())
     on conflict (user_id) do update
       set tile_order = excluded.tile_order, updated_at = now()`,
    [user.id, JSON.stringify(tileOrder)],
  );
  res.json(api.UpdateDashboardLayoutResponse.parse({ tileOrder }));
});

async function timeStatus(userId: string) {
  const active = await pool.query("select * from time_entries where user_id = $1 and clock_out_at is null order by clock_in_at desc limit 1", [userId]);
  // Compute the OVERLAP between each time entry and [today_start, today_end) / [week_start, week_end).
  // This correctly handles entries that span midnight or week boundaries (e.g. clocked in last night, still on the clock).
  const todayHours = await pool.query(
    `select coalesce(sum(
        extract(epoch from (
          least(coalesce(clock_out_at, now()), date_trunc('day', now()) + interval '1 day')
          - greatest(clock_in_at, date_trunc('day', now()))
        )) / 3600
      ), 0)::float as hours
     from time_entries
     where user_id = $1
       and clock_in_at < date_trunc('day', now()) + interval '1 day'
       and coalesce(clock_out_at, now()) > date_trunc('day', now())`,
    [userId]
  );
  const weekHours = await pool.query(
    `select coalesce(sum(
        extract(epoch from (
          least(coalesce(clock_out_at, now()), date_trunc('week', now()) + interval '7 days')
          - greatest(clock_in_at, date_trunc('week', now()))
        )) / 3600
      ), 0)::float as hours
     from time_entries
     where user_id = $1
       and clock_in_at < date_trunc('week', now()) + interval '7 days'
       and coalesce(clock_out_at, now()) > date_trunc('week', now())`,
    [userId]
  );
  return {
    isClockedIn: Boolean(active.rows[0]),
    activeEntryId: active.rows[0]?.id ?? null,
    clockedInAt: iso(active.rows[0]?.clock_in_at),
    todayHours: Number(todayHours.rows[0]?.hours ?? 0),
    weekHours: Number(weekHours.rows[0]?.hours ?? 0),
  };
}

router.get("/time-clock/status", async (req: AuthedRequest, res) => {
  res.json(api.GetTimeClockStatusResponse.parse(await timeStatus(req.portalUser!.id)));
});

router.post("/time-clock/clock-in", async (req: AuthedRequest, res) => {
  api.ClockInBody.parse(req.body ?? {});
  const user = req.portalUser!;
  const active = await timeStatus(user.id);
  if (active.isClockedIn) {
    res.status(409).json({ message: "Already clocked in" });
    return;
  }
  const entryId = id("time");
  await pool.query("insert into time_entries (id, user_id, clock_in_at, note) values ($1,$2,now(),$3)", [entryId, user.id, req.body?.note ?? ""]);
  await audit(user.id, "clock_in", "time_entry", entryId, `${user.name} clocked in`);

  // Activity-monitoring event timeline: only record when the tenant has the
  // feature on, otherwise we'd dirty the events table with no consumer.
  const amSettingsIn = await getActivityMonitoringSettings();
  if (amSettingsIn.enabled) {
    await recordScreenshotEvent({
      userId: user.id,
      timeEntryId: entryId,
      kind: "clock_in",
      detail: req.body?.note ?? "",
    });
  }

  // Fan out to managers/admins who opted in. createNotification gates per-user
  // by saved preferences, so this is a no-op for anyone who hasn't enabled the
  // "Team member clocked in" toggle. Fire-and-forget — supervisor delivery is
  // a side effect of clock-in and must not add latency to the response or
  // fail the request if the notify path errors.
  void (async () => {
    try {
      const supervisors = await pool.query<{ id: string }>(
        "select id from portal_users where role in ('super_admin','admin','manager') and status = 'active' and id <> $1",
        [user.id],
      );
      if (supervisors.rows.length === 0) return;
      await createNotification({
        recipients: { userIds: supervisors.rows.map((r) => r.id) },
        category: "time_clock.clocked_in",
        title: `${user.name} clocked in`,
        body: "Started a shift just now.",
        type: "info",
        entityType: "time_entry",
        entityId: entryId,
        link: "/admin/timesheets",
      });
    } catch (err) {
      logger.warn({ err, entryId }, "clock_in.notify_supervisors_failed");
    }
  })();

  res.json(api.ClockInResponse.parse(await timeStatus(user.id)));
});

router.post("/time-clock/clock-out", async (req: AuthedRequest, res) => {
  api.ClockOutBody.parse(req.body ?? {});
  const user = req.portalUser!;
  const active = await pool.query("select * from time_entries where user_id = $1 and clock_out_at is null order by clock_in_at desc limit 1", [user.id]);
  if (!active.rows[0]) {
    res.status(409).json({ message: "No active clock-in found" });
    return;
  }
  await pool.query("update time_entries set clock_out_at = now(), note = concat(coalesce(note,''), $1::text) where id = $2", [req.body?.note ? ` ${req.body.note}` : "", active.rows[0].id]);
  await audit(user.id, "clock_out", "time_entry", active.rows[0].id, `${user.name} clocked out`);

  const amSettingsOut = await getActivityMonitoringSettings();
  if (amSettingsOut.enabled) {
    await recordScreenshotEvent({
      userId: user.id,
      timeEntryId: active.rows[0].id,
      kind: "clock_out",
      detail: req.body?.note ?? "",
    });
  }

  // Auto-stop any active ticket work sessions for this user
  const stopped = await pool.query(
    "update ticket_work_sessions set stopped_at = now(), notes = concat(coalesce(notes,''), case when coalesce(notes,'') = '' then '' else ' | ' end, 'Auto-stopped on clock out') where user_id = $1 and stopped_at is null returning id, ticket_id",
    [user.id],
  );
  for (const row of stopped.rows) {
    await audit(user.id, "ticket_work_stop", "ticket", row.ticket_id, `${user.name}'s ticket timer was auto-stopped (clocked out)`);
  }

  // Re-evaluate the no-missed-clockouts streak on every clean clock-out.
  void evaluateBadgesForUser(user.id, { triggers: ["no_missed_clockouts_streak", "perfect_week"] });

  res.json(api.ClockOutResponse.parse(await timeStatus(user.id)));
});

function timeEntryRow(row: any) {
  return {
    id: row.id,
    userId: row.user_id,
    userName: row.user_name,
    clockInAt: iso(row.clock_in_at) ?? today(),
    clockOutAt: iso(row.clock_out_at),
    totalHours: Number(row.clock_out_at ? (new Date(row.clock_out_at).getTime() - new Date(row.clock_in_at).getTime()) / 3600000 : 0),
    entryType: row.entry_type ?? "normal",
    autoClockOutReason: row.auto_clock_out_reason ?? null,
    edited: Boolean(row.edited),
    editReason: row.edit_reason ?? null,
    note: row.note ?? "",
  };
}

router.get("/time-clock/entries", async (req: AuthedRequest, res) => {
  const user = req.portalUser!;
  const where = can(user.role, "edit_time") ? "" : "where te.user_id = $1";
  const params = can(user.role, "edit_time") ? [] : [user.id];
  const result = await pool.query(`select te.*, u.name as user_name from time_entries te join portal_users u on u.id = te.user_id ${where} order by te.clock_in_at desc limit 80`, params);
  res.json(api.ListTimeEntriesResponse.parse(result.rows.map(timeEntryRow)));
});

const DEFAULT_TIME_CLOCK_SETTINGS = {
  activityChecksEnabled: true,
  intervalMinutes: 20,
  responseSeconds: 60,
  autoClockOutOnFail: true,
  bannerEnabled: true,
  bannerText: "You are scheduled to be working right now. Please clock in.",
  promptText: "Are you still working? Please confirm you're active.",
  sessionTimeoutMinutes: 30,
  idleThresholdMinutes: 3,
  inactiveThresholdMinutes: 10,
  showActivityTimers: true,
};

async function getTimeClockSettings() {
  const result = await pool.query("select value from system_settings where key = 'time_clock'");
  const stored = result.rows[0]?.value ?? {};
  return { ...DEFAULT_TIME_CLOCK_SETTINGS, ...stored };
}

// Cache keyed by company_id — prevents cross-tenant config bleed where a
// cached setting read under one tenant is served to a different tenant.
const _settingsCache = new Map<string, { value: Awaited<ReturnType<typeof getTimeClockSettings>>; at: number }>();

/**
 * Get time-clock settings for the current (or specified) tenant.
 *
 * Pass `explicitCompanyId` when calling from a context that does NOT already
 * have the tenant GUC set (e.g. inside withAdminContext in currentUser).
 * When a companyId is provided, the DB read runs inside withTenantContext so
 * the query is properly scoped to that company — not an arbitrary admin-mode
 * read that could return any tenant's row.
 */
async function getCachedSettings(explicitCompanyId?: string) {
  const companyId = explicitCompanyId ?? tenantCtx.getStore()?.companyId ?? "__none__";
  const entry = _settingsCache.get(companyId);
  if (!entry || Date.now() - entry.at > 60_000) {
    const value = explicitCompanyId
      ? await withTenantContext(explicitCompanyId, getTimeClockSettings)
      : await getTimeClockSettings();
    _settingsCache.set(companyId, { value, at: Date.now() });
    return value;
  }
  return entry.value;
}
function invalidateSettingsCache() {
  const companyId = tenantCtx.getStore()?.companyId ?? "__none__";
  _settingsCache.delete(companyId);
}

// ─── Date & time format settings ─────────────────────────────────────────────

const DEFAULT_DATE_TIME_FORMAT = {
  datePattern: "MM/dd/yyyy",
  timeFormat: "12h" as "12h" | "24h",
  showSeconds: false,
  weekStartDay: 0,
};

async function getDateTimeFormatSettings() {
  const result = await pool.query("select value from system_settings where key = 'date_time_format'");
  const stored = result.rows[0]?.value ?? {};
  return { ...DEFAULT_DATE_TIME_FORMAT, ...stored } as typeof DEFAULT_DATE_TIME_FORMAT;
}

const _dtfCache = new Map<string, { value: Awaited<ReturnType<typeof getDateTimeFormatSettings>>; at: number }>();

export async function getCachedDateTimeFormat(explicitCompanyId?: string) {
  const companyId = explicitCompanyId ?? tenantCtx.getStore()?.companyId ?? "__none__";
  const entry = _dtfCache.get(companyId);
  if (!entry || Date.now() - entry.at > 60_000) {
    const value = explicitCompanyId
      ? await withTenantContext(explicitCompanyId, getDateTimeFormatSettings)
      : await getDateTimeFormatSettings();
    _dtfCache.set(companyId, { value, at: Date.now() });
    return value;
  }
  return entry.value;
}

function invalidateDtfCache() {
  const companyId = tenantCtx.getStore()?.companyId ?? "__none__";
  _dtfCache.delete(companyId);
}

router.get("/date-time-format", async (_req, res) => {
  res.json(api.GetDateTimeFormatResponse.parse(await getCachedDateTimeFormat()));
});

router.put("/date-time-format", async (req: AuthedRequest, res) => {
  const role = req.portalUser!.role;
  if (role !== "super_admin" && role !== "admin") { res.status(403).json({ message: "Forbidden" }); return; }
  const body = api.UpdateDateTimeFormatBody.parse(req.body);
  const prev = await getDateTimeFormatSettings();
  await pool.query(
    "insert into system_settings (key, value, updated_at) values ('date_time_format', $1, now()) on conflict (company_id, key) do update set value = excluded.value, updated_at = now()",
    [body],
  );
  invalidateDtfCache();
  await audit(
    req.portalUser!.id,
    "settings_update",
    "settings",
    "date_time_format",
    `${req.portalUser!.name} updated date/time format: ${JSON.stringify(prev)} → ${JSON.stringify(body)}`,
  );
  res.json(api.UpdateDateTimeFormatResponse.parse(body));
});

// ─── Time clock settings ──────────────────────────────────────────────────────

router.get("/time-clock/settings", async (_req, res) => {
  res.json(api.GetTimeClockSettingsResponse.parse(await getTimeClockSettings()));
});

router.put("/time-clock/settings", async (req: AuthedRequest, res) => {
  if (req.portalUser!.role !== "super_admin") { res.status(403).json({ message: "Forbidden" }); return; }
  const body = api.UpdateTimeClockSettingsBody.parse(req.body);
  await pool.query(
    "insert into system_settings (key, value, updated_at) values ('time_clock', $1, now()) on conflict (company_id, key) do update set value = excluded.value, updated_at = now()",
    [body],
  );
  invalidateSettingsCache();
  await audit(req.portalUser!.id, "settings_update", "settings", "time_clock", `${req.portalUser!.name} updated time clock settings`);
  res.json(api.UpdateTimeClockSettingsResponse.parse(body));
});

// ─── Activity-screenshot monitoring ──────────────────────────────────────────
//
// Per-tenant config + capture pipeline. Off by default. When enabled, the
// portal frontend rasterizes its own DOM at the configured cadence while a
// user has an open time_entries row, uploads the PNG to object storage, and
// POSTs the resulting objectPath to /activity-screenshots. All file reads
// are gated through /activity-screenshots/:id/file (admin/super_admin or the
// owning user only) so individual screenshot URLs are never publicly
// addressable even though the storage bucket has no per-object ACL.

const DEFAULT_ACTIVITY_MONITORING_SETTINGS = {
  enabled: false,
  intervalMinutes: 10 as 5 | 10 | 15 | 30,
  retentionDays: 30,
};

async function getActivityMonitoringSettings() {
  const result = await pool.query(
    "select value from system_settings where key = 'activity_monitoring'",
  );
  const stored = result.rows[0]?.value ?? {};
  return { ...DEFAULT_ACTIVITY_MONITORING_SETTINGS, ...stored };
}

const objectStorageService = new ObjectStorageService();

async function recordScreenshotEvent(args: {
  userId: string;
  timeEntryId: string;
  kind: string;
  detail?: string;
}): Promise<void> {
  // Best-effort: never block the calling action if event logging fails.
  // Wrapped in withTenantContext is unnecessary because this is invoked from
  // tenant-scoped request handlers where the GUC is already set.
  try {
    await pool.query(
      "insert into activity_screenshot_events (id, user_id, time_entry_id, kind, detail) values ($1, $2, $3, $4, $5)",
      [id("evt"), args.userId, args.timeEntryId, args.kind, args.detail ?? ""],
    );
  } catch (err) {
    logger.warn({ err, ...args }, "activity_screenshot_event.insert_failed");
  }
}

router.get("/admin/activity-monitoring", async (req: AuthedRequest, res) => {
  const role = req.portalUser!.role;
  if (role !== "super_admin" && role !== "admin") {
    res.status(403).json({ message: "Forbidden" });
    return;
  }
  res.json(
    api.GetActivityMonitoringSettingsResponse.parse(await getActivityMonitoringSettings()),
  );
});

// Read-only mirror for any authenticated portal user. The capture loop and
// disclosure badge need the cadence/retention; writes stay on /admin/.
router.get("/me/activity-monitoring", async (_req: AuthedRequest, res) => {
  res.json(
    api.GetMyActivityMonitoringSettingsResponse.parse(await getActivityMonitoringSettings()),
  );
});

router.post("/admin/activity-monitoring", async (req: AuthedRequest, res) => {
  // Both admin and super_admin may toggle / configure (Task #190).
  const role = req.portalUser!.role;
  if (role !== "super_admin" && role !== "admin") {
    res.status(403).json({ message: "Forbidden" });
    return;
  }
  const body = api.UpdateActivityMonitoringSettingsBody.parse(req.body);
  const prev = await getActivityMonitoringSettings();
  await pool.query(
    "insert into system_settings (key, value, updated_at) values ('activity_monitoring', $1, now()) on conflict (company_id, key) do update set value = excluded.value, updated_at = now()",
    [body],
  );
  await audit(
    req.portalUser!.id,
    "settings_update",
    "settings",
    "activity_monitoring",
    `${req.portalUser!.name} updated activity monitoring: ${JSON.stringify(prev)} → ${JSON.stringify(body)}`,
  );
  if (prev.enabled !== body.enabled) {
    // Mark the master-switch flip on every open shift so admins see when
    // monitoring went live for each active user.
    const open = await pool.query<{ id: string; user_id: string }>(
      "select id, user_id from time_entries where clock_out_at is null",
    );
    for (const row of open.rows) {
      await recordScreenshotEvent({
        userId: row.user_id,
        timeEntryId: row.id,
        kind: body.enabled ? "monitoring_enabled" : "monitoring_disabled",
        detail: req.portalUser!.name,
      });
    }
  }
  res.json(api.UpdateActivityMonitoringSettingsResponse.parse(body));
});

router.post("/me/acknowledge-monitoring", async (req: AuthedRequest, res) => {
  const userId = req.portalUser!.id;
  const result = await pool.query<{ monitoring_acknowledged_at: string }>(
    "update portal_users set monitoring_acknowledged_at = coalesce(monitoring_acknowledged_at, now()) where id = $1 returning monitoring_acknowledged_at",
    [userId],
  );
  const acknowledgedAt = result.rows[0]?.monitoring_acknowledged_at;
  // Also record the acknowledgement on the user's currently open shift, if any,
  // so admins can see the acknowledgement in the same per-shift event timeline
  // as the screenshots themselves.
  const open = await pool.query<{ id: string }>(
    "select id from time_entries where user_id = $1 and clock_out_at is null order by clock_in_at desc limit 1",
    [userId],
  );
  if (open.rows[0]) {
    await recordScreenshotEvent({
      userId,
      timeEntryId: open.rows[0].id,
      kind: "acknowledged",
      detail: "User acknowledged activity monitoring",
    });
  }
  res.json(
    api.AcknowledgeMonitoringResponse.parse({
      acknowledgedAt: new Date(acknowledgedAt as unknown as string).toISOString(),
    }),
  );
});

// Short-lived window during which an issued upload grant remains claimable.
// 10 minutes is comfortably longer than a single capture round trip (PUT to
// GCS + POST /activity-screenshots) but short enough that a stolen path
// becomes useless before an attacker can replay it.
const SCREENSHOT_UPLOAD_GRANT_TTL_MS = 10 * 60 * 1000;

/**
 * POST /activity-screenshots/upload-url
 *
 * Dedicated upload-URL issuance for the activity-monitoring capture loop
 * (Task #192). Unlike the generic /storage/uploads/request-url, every
 * issued path is bound to BOTH the caller's tenant (via tenant_objects, so
 * /storage/objects/* tenant ACL keeps working) AND the caller's user_id
 * (via activity_screenshot_upload_grants, with a short TTL). The matching
 * /activity-screenshots POST refuses any object_path that wasn't issued
 * to the same user — closing the IDOR risk where a leaked path from one
 * tenant could be attached to a row in another.
 *
 * Same gates as the screenshot POST itself: monitoring enabled + user
 * acknowledged + currently clocked in. We don't want to leak presigned
 * URLs to someone whose capture POST would have been rejected anyway.
 */
const ActivityScreenshotUploadUrlBody = z.object({
  name: z.string(),
  size: z.number(),
  contentType: z.string(),
});

router.post("/activity-screenshots/upload-url", async (req: AuthedRequest, res) => {
  const parsed = ActivityScreenshotUploadUrlBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ message: "Missing or invalid required fields" });
    return;
  }
  const body = parsed.data;
  const decision = assertUploadAllowed(body);
  if (!decision.ok) {
    res.status(decision.status).json({ message: decision.error });
    return;
  }

  const settings = await getActivityMonitoringSettings();
  if (!settings.enabled) {
    res.status(400).json({ message: "Activity monitoring is disabled for this tenant" });
    return;
  }
  const user = req.portalUser!;
  const ack = await pool.query<{ monitoring_acknowledged_at: string | null }>(
    "select monitoring_acknowledged_at from portal_users where id = $1",
    [user.id],
  );
  if (!ack.rows[0]?.monitoring_acknowledged_at) {
    res.status(403).json({ message: "Acknowledgement required" });
    return;
  }
  const open = await pool.query<{ id: string }>(
    "select id from time_entries where user_id = $1 and clock_out_at is null limit 1",
    [user.id],
  );
  if (!open.rows[0]) {
    res.status(400).json({ message: "Not clocked in" });
    return;
  }

  try {
    const uploadURL = await objectStorageService.getObjectEntityUploadURL();
    const objectPath = objectStorageService.normalizeObjectEntityPath(uploadURL);

    // Bind to tenant (mirrors /storage/uploads/request-url) AND to user with
    // a short TTL. Both inserts live in tables without RLS, but this handler
    // already runs under a tenant GUC, which is fine for these no-RLS tables.
    await pool.query(
      "insert into tenant_objects (object_path, company_id) values ($1, $2) on conflict (object_path) do nothing",
      [objectPath, user.companyId],
    );
    await pool.query(
      `insert into activity_screenshot_upload_grants
         (object_path, user_id, company_id, expires_at)
       values ($1, $2, $3, now() + ($4::bigint || ' milliseconds')::interval)
       on conflict (object_path) do update
         set user_id = excluded.user_id,
             company_id = excluded.company_id,
             expires_at = excluded.expires_at`,
      [objectPath, user.id, user.companyId, SCREENSHOT_UPLOAD_GRANT_TTL_MS],
    );

    res.json({
      uploadURL,
      objectPath,
      metadata: { name: body.name, size: body.size, contentType: body.contentType },
    });
  } catch (err) {
    req.log.error({ err }, "activity_screenshot_upload_url.failed");
    res.status(500).json({ message: "Failed to generate upload URL" });
  }
});

router.post("/activity-screenshots", async (req: AuthedRequest, res) => {
  const body = api.RecordActivityScreenshotBody.parse(req.body);
  if (!body.objectPath.startsWith("/objects/")) {
    res.status(400).json({ message: "objectPath must be a normalized /objects/* path" });
    return;
  }
  if (body.thumbObjectPath && !body.thumbObjectPath.startsWith("/objects/")) {
    res.status(400).json({ message: "thumbObjectPath must be a normalized /objects/* path" });
    return;
  }
  const settings = await getActivityMonitoringSettings();
  if (!settings.enabled) {
    res.status(400).json({ message: "Activity monitoring is disabled for this tenant" });
    return;
  }
  const user = req.portalUser!;
  // The user must have already acknowledged the monitoring banner. We don't
  // want to silently start capturing screenshots before the user has seen and
  // accepted the consent modal — that's the whole point of the gate.
  const ack = await pool.query<{ monitoring_acknowledged_at: string | null }>(
    "select monitoring_acknowledged_at from portal_users where id = $1",
    [user.id],
  );
  if (!ack.rows[0]?.monitoring_acknowledged_at) {
    res.status(403).json({ message: "Acknowledgement required" });
    return;
  }

  // SECURITY (Task #192): every submitted object path must match an upload
  // grant we previously issued to THIS user. Closes the IDOR window where a
  // leaked /objects/<id> path (from another user / another tenant) could be
  // attached to this user's screenshot row. Grants TTL out after a few
  // minutes and are deleted on successful claim (one-shot).
  const requiredPaths = [body.objectPath];
  if (body.thumbObjectPath) requiredPaths.push(body.thumbObjectPath);
  const grants = await pool.query<{ object_path: string }>(
    `select object_path
       from activity_screenshot_upload_grants
      where object_path = any($1::text[])
        and user_id = $2
        and expires_at > now()`,
    [requiredPaths, user.id],
  );
  const grantedSet = new Set(grants.rows.map((r) => r.object_path));
  if (!grantedSet.has(body.objectPath)) {
    res.status(400).json({ message: "objectPath was not issued to this user (missing or expired upload grant)" });
    return;
  }
  if (body.thumbObjectPath && !grantedSet.has(body.thumbObjectPath)) {
    res.status(400).json({ message: "thumbObjectPath was not issued to this user (missing or expired upload grant)" });
    return;
  }

  const newPath = body.routePath ?? "";
  const screenshotId = id("ss");
  // SECURITY: a TOCTOU race exists between checking for an open shift and
  // inserting the screenshot — a near-simultaneous clock-out could otherwise
  // record a screenshot after the shift closed. We close the race by doing
  // the open-shift lookup and the insert in a single statement: the INSERT
  // ... SELECT only fires when an open time_entries row exists at insert
  // time. If no open shift, the INSERT is a no-op and we surface 400.
  const inserted = await pool.query(
    `insert into activity_screenshots
       (id, user_id, time_entry_id, route_path, object_path, thumb_object_path, width, height, bytes)
     select $1, $2, te.id, $3, $4, $5, $6, $7, $8
       from time_entries te
      where te.user_id = $2 and te.clock_out_at is null
      order by te.clock_in_at desc
      limit 1
     returning id, user_id, time_entry_id, captured_at, route_path, object_path, thumb_object_path, width, height, bytes`,
    [
      screenshotId,
      user.id,
      newPath,
      body.objectPath,
      body.thumbObjectPath ?? "",
      body.width,
      body.height,
      body.bytes,
    ],
  );
  if (!inserted.rows[0]) {
    res.status(400).json({ message: "Not clocked in" });
    return;
  }
  const r = inserted.rows[0];
  const timeEntryId = r.time_entry_id;
  // One-shot: consume the grants so the same path can't be reused on a
  // subsequent POST. Also opportunistically GC expired grants for this user
  // (cheap — index on user_id + a handful of rows in flight at a time).
  await pool.query(
    `delete from activity_screenshot_upload_grants
      where (object_path = any($1::text[]) and user_id = $2)
         or (user_id = $2 and expires_at <= now())`,
    [requiredPaths, user.id],
  );
  // Detect a route change since the previous capture for this shift so the
  // events timeline records when the user navigated to a different page. We
  // do this AFTER the insert so the lookup-then-insert race can't surface a
  // duplicate route_change event for a clocked-out shift.
  const prev = await pool.query<{ route_path: string }>(
    `select route_path from activity_screenshots
      where time_entry_id = $1 and id <> $2
      order by captured_at desc limit 1`,
    [timeEntryId, r.id],
  );
  if (prev.rows[0] && prev.rows[0].route_path !== newPath) {
    await recordScreenshotEvent({
      userId: user.id,
      timeEntryId,
      kind: "route_change",
      detail: `${prev.rows[0].route_path} → ${newPath}`,
    });
  }
  // Orval doesn't emit a dedicated zod schema when the response body is a
  // pure $ref, so we hand-shape the response object. Keys must match the
  // generated `ActivityScreenshot` interface verbatim.
  res.status(201).json({
    id: r.id,
    userId: r.user_id,
    timeEntryId: r.time_entry_id,
    capturedAt: new Date(r.captured_at).toISOString(),
    routePath: r.route_path,
    objectPath: r.object_path,
    thumbObjectPath: r.thumb_object_path || undefined,
    width: r.width,
    height: r.height,
    bytes: r.bytes,
  });
});

// Client-side activity event recorder. Used to log `tab_hidden` / `tab_visible`
// (capture-skipped) events, etc. Requires open shift + ack — same gates as
// the screenshot capture POST. Allowed kinds are tightly enumerated so the
// client cannot inject arbitrary timeline rows.
const ALLOWED_CLIENT_EVENT_KINDS = new Set([
  "tab_hidden",
  "tab_visible",
  "skipped:noack",
  "skipped:hidden",
]);
router.post("/activity-events", async (req: AuthedRequest, res) => {
  const body = api.RecordActivityEventBody.parse(req.body);
  if (!ALLOWED_CLIENT_EVENT_KINDS.has(body.kind)) {
    res.status(400).json({ message: "Unknown event kind" });
    return;
  }
  const settings = await getActivityMonitoringSettings();
  if (!settings.enabled) {
    res.status(400).json({ message: "Activity monitoring is disabled for this tenant" });
    return;
  }
  const user = req.portalUser!;
  const open = await pool.query<{ id: string }>(
    "select id from time_entries where user_id = $1 and clock_out_at is null order by clock_in_at desc limit 1",
    [user.id],
  );
  if (!open.rows[0]) {
    res.status(400).json({ message: "Not clocked in" });
    return;
  }
  // `skipped:noack` is special: it's the audit trail FOR the missing-ack
  // gap, so it must be writable while ack is still null. Every other event
  // kind requires the user to have acknowledged monitoring first.
  if (body.kind !== "skipped:noack") {
    const ack = await pool.query<{ monitoring_acknowledged_at: string | null }>(
      "select monitoring_acknowledged_at from portal_users where id = $1",
      [user.id],
    );
    if (!ack.rows[0]?.monitoring_acknowledged_at) {
      res.status(403).json({ message: "Acknowledgement required" });
      return;
    }
  }
  await recordScreenshotEvent({
    userId: user.id,
    timeEntryId: open.rows[0].id,
    kind: body.kind,
    detail: body.detail ?? "",
  });
  res.status(204).end();
});

// Stream by row id (RLS-scoped lookup). The generic /storage/objects/* route
// serves any object that exists; this route gates on permission first.
router.get("/activity-screenshots/:id/file", async (req: AuthedRequest, res) => {
  const user = req.portalUser!;
  if (!(await canDbWithOverride(user.companyId, user.id, user.role, "view_user_screenshots", "view"))) {
    res.status(403).json({ message: "Forbidden" });
    return;
  }
  const result = await pool.query<{ user_id: string; object_path: string; thumb_object_path: string }>(
    "select user_id, object_path, thumb_object_path from activity_screenshots where id = $1",
    [req.params.id],
  );
  const row = result.rows[0];
  if (!row) {
    res.status(404).json({ message: "Not found" });
    return;
  }
  // ?thumb=1 streams the lower-resolution 240px JPEG thumbnail uploaded
  // alongside the full PNG. Lightbox/full view drops the param.
  const wantsThumb = req.query.thumb === "1" || req.query.thumb === "true";
  const targetPath =
    wantsThumb && row.thumb_object_path ? row.thumb_object_path : row.object_path;
  try {
    const file = await objectStorageService.getObjectEntityFile(targetPath);
    const response = await objectStorageService.downloadObject(file);
    res.status(response.status);
    response.headers.forEach((value, key) => res.setHeader(key, value));
    // Defense-in-depth (Task #260): override any stored Content-Type so
    // attacker-uploaded active content (HTML/SVG) cannot execute at the
    // portal origin if it somehow reached an activity_screenshots row.
    // Disable MIME sniffing unconditionally.
    //
    // Note: we intentionally do NOT force Content-Disposition: attachment here
    // because screenshots must render inline in the lightbox/review UI. The
    // upload allowlist (assertUploadAllowed) already prevents non-image MIME
    // types from being stored, and safeDownloadContentType collapses any
    // residual dangerous type to application/octet-stream — which browsers
    // will not render inline — so inline display remains safe for the allowed
    // image formats (image/jpeg, image/png, image/webp, etc.).
    const storedType = response.headers.get("Content-Type");
    res.setHeader("Content-Type", safeDownloadContentType(storedType));
    res.setHeader("X-Content-Type-Options", "nosniff");
    if (response.body) {
      const nodeStream = Readable.fromWeb(response.body as ReadableStream<Uint8Array>);
      nodeStream.pipe(res);
    } else {
      res.end();
    }
  } catch (err) {
    if (err instanceof ObjectNotFoundError) {
      res.status(404).json({ message: "File missing" });
      return;
    }
    req.log.error({ err, id: req.params.id }, "activity_screenshot.download_failed");
    res.status(500).json({ message: "Failed to load screenshot" });
  }
});

router.get("/users/:userId/activity-screenshots", async (req: AuthedRequest, res) => {
  const viewer = req.portalUser!;
  if (!(await canDbWithOverride(viewer.companyId, viewer.id, viewer.role, "view_user_screenshots", "view"))) {
    res.status(403).json({ message: "Forbidden" });
    return;
  }
  const { from, to, cursor, limit } = api.ListUserActivityScreenshotsQueryParams.parse(req.query);
  const effectiveLimit = Math.min(Math.max(limit ?? 60, 1), 200);
  const params: unknown[] = [req.params.userId];
  let where = "user_id = $1";
  if (from) {
    params.push(from);
    where += ` and captured_at >= $${params.length}`;
  }
  if (to) {
    params.push(to);
    where += ` and captured_at <= $${params.length}`;
  }
  // `cursor` is the captured_at timestamp of the last item the client already
  // has — we return rows STRICTLY older than it. Combined with the descending
  // sort, this gives stable forward pagination without offset/skip drift.
  if (cursor) {
    params.push(cursor);
    where += ` and captured_at < $${params.length}`;
  }
  params.push(effectiveLimit);
  const result = await pool.query(
    `select id, user_id, time_entry_id, captured_at, route_path, object_path, thumb_object_path, width, height, bytes
       from activity_screenshots
      where ${where}
      order by captured_at desc
      limit $${params.length}`,
    params,
  );
  res.json(
    api.ListUserActivityScreenshotsResponse.parse(
      result.rows.map((r) => ({
        id: r.id,
        userId: r.user_id,
        timeEntryId: r.time_entry_id,
        capturedAt: new Date(r.captured_at).toISOString(),
        routePath: r.route_path,
        objectPath: r.object_path,
        thumbObjectPath: r.thumb_object_path || undefined,
        width: r.width,
        height: r.height,
        bytes: r.bytes,
      })),
    ),
  );
});

router.get("/users/:userId/activity-events", async (req: AuthedRequest, res) => {
  const viewer = req.portalUser!;
  if (!(await canDbWithOverride(viewer.companyId, viewer.id, viewer.role, "view_user_screenshots", "view"))) {
    res.status(403).json({ message: "Forbidden" });
    return;
  }
  const { from, to, cursor, limit } = api.ListUserActivityEventsQueryParams.parse(req.query);
  const effectiveLimit = Math.min(Math.max(limit ?? 200, 1), 500);
  const params: unknown[] = [req.params.userId];
  let where = "user_id = $1";
  if (from) {
    params.push(from);
    where += ` and occurred_at >= $${params.length}`;
  }
  if (to) {
    params.push(to);
    where += ` and occurred_at <= $${params.length}`;
  }
  if (cursor) {
    params.push(cursor);
    where += ` and occurred_at < $${params.length}`;
  }
  params.push(effectiveLimit);
  const result = await pool.query(
    `select id, user_id, time_entry_id, occurred_at, kind, detail
       from activity_screenshot_events
      where ${where}
      order by occurred_at desc
      limit $${params.length}`,
    params,
  );
  res.json(
    api.ListUserActivityEventsResponse.parse(
      result.rows.map((r) => ({
        id: r.id,
        userId: r.user_id,
        timeEntryId: r.time_entry_id,
        occurredAt: new Date(r.occurred_at).toISOString(),
        kind: r.kind,
        detail: r.detail,
      })),
    ),
  );
});

const DEFAULT_SCHEDULE = { daysOfWeek: [1, 2, 3, 4, 5], startTime: "09:00", endTime: "17:00", expectedDailyHours: 8, lunchMinutes: 30, active: true };

async function getSchedule(userId: string) {
  const result = await pool.query("select s.*, u.name as user_name from user_schedules s join portal_users u on u.id = s.user_id where s.user_id = $1", [userId]);
  if (result.rows[0]) {
    const r = result.rows[0];
    return {
      userId: r.user_id,
      userName: r.user_name,
      daysOfWeek: r.days_of_week ?? DEFAULT_SCHEDULE.daysOfWeek,
      startTime: r.start_time,
      endTime: r.end_time,
      expectedDailyHours: Number(r.expected_daily_hours),
      lunchMinutes: r.lunch_minutes,
      active: r.active,
    };
  }
  const u = await pool.query("select name from portal_users where id = $1", [userId]);
  return { userId, userName: u.rows[0]?.name ?? "User", ...DEFAULT_SCHEDULE };
}

router.get("/time-clock/schedule/me", async (req: AuthedRequest, res) => {
  res.json(api.GetMyScheduleResponse.parse(await getSchedule(req.portalUser!.id)));
});

router.get("/admin/schedules", async (req: AuthedRequest, res) => {
  if (!can(req.portalUser!.role, "manage_users") && !can(req.portalUser!.role, "manage_team")) {
    res.status(403).json({ message: "Forbidden" }); return;
  }
  const users = await pool.query("select id from portal_users where status = 'active' order by name");
  const all = await Promise.all(users.rows.map((r) => getSchedule(r.id)));
  res.json(api.ListSchedulesResponse.parse(all));
});

router.put("/admin/schedules/:id", async (req: AuthedRequest, res) => {
  if (!can(req.portalUser!.role, "manage_users") && !can(req.portalUser!.role, "manage_team")) {
    res.status(403).json({ message: "Forbidden" }); return;
  }
  const params = api.UpdateUserScheduleParams.parse(req.params);
  const body = api.UpdateUserScheduleBody.parse(req.body);
  await pool.query(
    `insert into user_schedules (user_id, days_of_week, start_time, end_time, expected_daily_hours, lunch_minutes, active, updated_at)
     values ($1,$2,$3,$4,$5,$6,$7, now())
     on conflict (user_id) do update set days_of_week = excluded.days_of_week, start_time = excluded.start_time, end_time = excluded.end_time,
       expected_daily_hours = excluded.expected_daily_hours, lunch_minutes = excluded.lunch_minutes, active = excluded.active, updated_at = now()`,
    [params.id, JSON.stringify(body.daysOfWeek), body.startTime, body.endTime, String(body.expectedDailyHours), body.lunchMinutes, body.active],
  );
  await audit(req.portalUser!.id, "schedule_update", "user", params.id, `${req.portalUser!.name} updated schedule for user ${params.id}`);
  res.json(api.UpdateUserScheduleResponse.parse(await getSchedule(params.id)));
});

router.get("/time-clock/timesheet", async (req: AuthedRequest, res) => {
  const parsed = api.GetMyTimesheetQueryParams.parse(req.query);
  const user = req.portalUser!;
  const dtf = await getCachedDateTimeFormat();
  const weekStartDay = dtf.weekStartDay ?? 0; // 0=Sun, 1=Mon, …
  const weekStart = parsed.weekStart ? new Date(parsed.weekStart) : (() => {
    const d = new Date();
    const day = d.getDay();
    const diff = (day - weekStartDay + 7) % 7;
    d.setDate(d.getDate() - diff);
    d.setHours(0, 0, 0, 0);
    return d;
  })();
  const weekEnd = new Date(weekStart);
  weekEnd.setDate(weekEnd.getDate() + 7);
  const entries = await pool.query(
    `select te.*, u.name as user_name from time_entries te join portal_users u on u.id = te.user_id
     where te.user_id = $1 and te.clock_in_at >= $2 and te.clock_in_at < $3
     order by te.clock_in_at`,
    [user.id, weekStart, weekEnd],
  );
  const days = Array.from({ length: 7 }, (_, i) => {
    const d = new Date(weekStart);
    d.setDate(d.getDate() + i);
    return { date: d.toISOString().slice(0, 10), dayOfWeek: d.getDay(), hours: 0, entries: [] as ReturnType<typeof timeEntryRow>[] };
  });
  for (const row of entries.rows) {
    const e = timeEntryRow(row);
    const idx = Math.floor((new Date(e.clockInAt).getTime() - weekStart.getTime()) / 86400000);
    if (idx >= 0 && idx < 7) {
      days[idx].entries.push(e);
      days[idx].hours += e.totalHours;
    }
  }
  const todayIso = new Date().toISOString().slice(0, 10);
  const todayHours = days.find((d) => d.date === todayIso)?.hours ?? 0;
  const weekHours = days.reduce((s, d) => s + d.hours, 0);
  res.json(api.GetMyTimesheetResponse.parse({
    weekStart: weekStart.toISOString().slice(0, 10),
    weekEnd: new Date(weekEnd.getTime() - 1).toISOString().slice(0, 10),
    weekHours,
    todayHours,
    days,
  }));
});

router.patch("/time-clock/entries/:id", async (req: AuthedRequest, res) => {
  const params = api.EditTimeEntryParams.parse(req.params);
  const body = api.EditTimeEntryBody.parse(req.body);
  const user = req.portalUser!;
  const result = await pool.query("select * from time_entries where id = $1", [params.id]);
  if (!result.rows[0]) { res.status(404).json({ message: "Entry not found" }); return; }
  const entry = result.rows[0];
  if (!can(user.role, "edit_time")) { res.status(403).json({ message: "You do not have permission to edit time entries" }); return; }
  if (!body.reason || !body.reason.trim()) { res.status(400).json({ message: "Reason required" }); return; }

  const editorName = user.name;
  const updates: string[] = ["edited = true", "edit_reason = $1", "edited_by_id = $2", "updated_at = now()"];
  const values: unknown[] = [body.reason, user.id];
  let i = 3;
  const audits: Array<{ field: string; oldValue: string | null; newValue: string | null }> = [];

  if (body.clockInAt !== undefined && body.clockInAt !== null) {
    audits.push({ field: "clockInAt", oldValue: iso(entry.clock_in_at), newValue: new Date(body.clockInAt).toISOString() });
    updates.push(`clock_in_at = $${i++}`);
    values.push(new Date(body.clockInAt));
  }
  if (body.clockOutAt !== undefined) {
    const newOut = body.clockOutAt ? new Date(body.clockOutAt) : null;
    audits.push({ field: "clockOutAt", oldValue: iso(entry.clock_out_at), newValue: newOut?.toISOString() ?? null });
    updates.push(`clock_out_at = $${i++}`);
    values.push(newOut);
  }
  if (body.note !== undefined && body.note !== null) {
    audits.push({ field: "note", oldValue: entry.note ?? "", newValue: body.note });
    updates.push(`note = $${i++}`);
    values.push(body.note);
  }
  values.push(params.id);
  await pool.query(`update time_entries set ${updates.join(", ")} where id = $${i}`, values);

  for (const a of audits) {
    await pool.query(
      "insert into time_entry_edits (id, entry_id, editor_id, field, old_value, new_value, reason) values ($1,$2,$3,$4,$5,$6,$7)",
      [id("tee"), params.id, user.id, a.field, a.oldValue, a.newValue, body.reason],
    );
  }
  await audit(user.id, "time_entry_edit", "time_entry", params.id, `${editorName} edited time entry: ${body.reason}`);

  const updated = await pool.query(`select te.*, u.name as user_name from time_entries te join portal_users u on u.id = te.user_id where te.id = $1`, [params.id]);
  res.json(api.EditTimeEntryResponse.parse(timeEntryRow(updated.rows[0])));
});

router.delete("/time-clock/entries/:id", async (req: AuthedRequest, res) => {
  const params = api.DeleteTimeEntryParams.parse(req.params);
  const body = api.DeleteTimeEntryBody.parse(req.body);
  const user = req.portalUser!;
  if (!can(user.role, "edit_time")) { res.status(403).json({ message: "You do not have permission to delete time entries" }); return; }
  if (!body.reason || !body.reason.trim()) { res.status(400).json({ message: "Reason required" }); return; }
  const result = await pool.query("select te.*, u.name as user_name from time_entries te join portal_users u on u.id = te.user_id where te.id = $1", [params.id]);
  if (!result.rows[0]) { res.status(404).json({ message: "Entry not found" }); return; }
  const entry = result.rows[0];
  await pool.query("delete from time_entry_edits where entry_id = $1", [params.id]);
  await pool.query("delete from time_entries where id = $1", [params.id]);
  await audit(
    user.id,
    "time_entry_delete",
    "time_entry",
    params.id,
    `${user.name} deleted time entry for ${entry.user_name} (${iso(entry.clock_in_at)} → ${iso(entry.clock_out_at) ?? "in progress"}): ${body.reason}`,
  );
  res.status(204).end();
});

router.get("/time-clock/entries/:id/edits", async (req: AuthedRequest, res) => {
  const params = api.ListTimeEntryEditsParams.parse(req.params);
  const result = await pool.query(
    `select e.*, u.name as editor_name from time_entry_edits e join portal_users u on u.id = e.editor_id
     where e.entry_id = $1 order by e.created_at desc`,
    [params.id],
  );
  res.json(api.ListTimeEntryEditsResponse.parse(result.rows.map((r) => ({
    id: r.id, entryId: r.entry_id, editorId: r.editor_id, editorName: r.editor_name,
    field: r.field, oldValue: r.old_value, newValue: r.new_value, reason: r.reason,
    createdAt: iso(r.created_at) ?? today(),
  }))));
});

router.post("/time-clock/auto-clock-out", async (req: AuthedRequest, res) => {
  const body = api.AutoClockOutBody.parse(req.body);
  const user = req.portalUser!;
  const active = await pool.query("select * from time_entries where user_id = $1 and clock_out_at is null order by clock_in_at desc limit 1", [user.id]);
  if (active.rows[0]) {
    await pool.query(
      "update time_entries set clock_out_at = now(), entry_type = 'auto_clock_out', auto_clock_out_reason = $1, updated_at = now() where id = $2",
      [body.reason, active.rows[0].id],
    );
    await audit(user.id, "auto_clock_out", "time_entry", active.rows[0].id, `${user.name} auto clocked out: ${body.reason}`);

    // Auto-stop any active ticket work sessions for this user, mirroring
    // the manual clock-out behavior so timers don't run after the user is
    // no longer on the clock.
    const stopped = await pool.query<{ id: string; ticket_id: string }>(
      "update ticket_work_sessions set stopped_at = now(), notes = concat(coalesce(notes,''), case when coalesce(notes,'') = '' then '' else ' | ' end, $1::text) where user_id = $2 and stopped_at is null returning id, ticket_id",
      [`Auto-stopped on auto clock out: ${body.reason}`, user.id],
    );
    for (const row of stopped.rows) {
      await audit(user.id, "ticket_work_stop", "ticket", row.ticket_id, `${user.name}'s ticket timer was auto-stopped (auto clocked out: ${body.reason})`);
    }
  }
  res.json(api.AutoClockOutResponse.parse(await timeStatus(user.id)));
});

router.get("/admin/timesheets", async (req: AuthedRequest, res) => {
  if (!can(req.portalUser!.role, "edit_time")) { res.status(403).json({ message: "Forbidden" }); return; }
  const parsed = api.ListAdminTimesheetsQueryParams.parse(req.query);
  const where: string[] = [];
  const params: unknown[] = [];
  if (parsed.userId) { params.push(parsed.userId); where.push(`te.user_id = $${params.length}`); }
  if (parsed.from) { params.push(new Date(parsed.from)); where.push(`te.clock_in_at >= $${params.length}`); }
  if (parsed.to) { params.push(new Date(parsed.to)); where.push(`te.clock_in_at <= $${params.length}`); }
  if (parsed.status === "edited") where.push("te.edited = true");
  if (parsed.status === "auto_clock_out") where.push("te.entry_type = 'auto_clock_out'");
  if (parsed.status === "missed") where.push("te.clock_out_at is null and te.clock_in_at < now() - interval '1 day'");
  const sql = `select te.*, u.name as user_name from time_entries te join portal_users u on u.id = te.user_id ${where.length ? "where " + where.join(" and ") : ""} order by te.clock_in_at desc limit 200`;
  const result = await pool.query(sql, params);
  res.json(api.ListAdminTimesheetsResponse.parse(result.rows.map(timeEntryRow)));
});

router.get("/ticket-visibility-settings", async (req: AuthedRequest, res) => {
  const user = req.portalUser!;
  if (!["super_admin", "admin"].includes(user.role)) { res.status(403).json({ message: "Forbidden" }); return; }
  res.json(await getTicketVisibilitySettings());
});

router.put("/ticket-visibility-settings", async (req: AuthedRequest, res) => {
  const user = req.portalUser!;
  if (user.role !== "super_admin") { res.status(403).json({ message: "Super admin only" }); return; }
  const body = req.body as { defaultVisibility?: string; adminCanOverride?: boolean; managerCanSeeAll?: boolean };
  const current = await getTicketVisibilitySettings();
  const updated = { ...current, ...body };
  await pool.query(
    "insert into system_settings (key, value, updated_at) values ('ticket_visibility', $1, now()) on conflict (company_id, key) do update set value = excluded.value, updated_at = now()",
    [updated],
  );
  await audit(user.id, "settings_update", "settings", "ticket_visibility", `${user.name} updated ticket visibility settings`);
  res.json(updated);
});

router.get("/tickets", async (req: AuthedRequest, res) => {
  const user = req.portalUser!;
  const vis = await getTicketVisibilitySettings();
  const parsed = api.ListTicketsQueryParams.parse(req.query);
  let where = "";
  let params: unknown[] = [];
  if (parsed.view === "unassigned") where = "where t.assigned_to_id is null";
  if (parsed.view === "mine") { where = "where t.assigned_to_id = $1"; params = [req.portalUser!.id]; }
  if (parsed.view === "working") {
    where = "where exists (select 1 from ticket_work_sessions ws where ws.ticket_id = t.id and ws.user_id = $1 and ws.stopped_at is null)";
    params = [req.portalUser!.id];
  }
  if (parsed.view === "overdue") where = "where t.due_date < now() and t.status not in ('Resolved','Closed')";
  if (parsed.view === "highPriority") where = "where t.priority in ('High','Critical')";
  const all = await tickets(where, params);
  const visible = all.filter(t => canSeeTicket(user.role, t.allowedRoles, vis));
  res.json(api.ListTicketsResponse.parse(visible));
});

router.post("/tickets", requirePermission("manage_tickets"), async (req: AuthedRequest, res) => {
  const body = api.CreateTicketBody.parse(req.body);
  const ticketId = id("t");
  const rolesArray = body.allowedRoles && body.allowedRoles.length > 0 ? body.allowedRoles : [];
  const now = new Date();
  const yy = String(now.getUTCFullYear() % 100).padStart(2, "0");
  const mm = String(now.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(now.getUTCDate()).padStart(2, "0");
  const datePart = `${yy}${mm}${dd}`;
  let ticketCode: string | null = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    let rand = "";
    for (let i = 0; i < 5; i++) {
      const n = Math.floor(Math.random() * 36);
      rand += n < 10 ? String(n) : String.fromCharCode(97 + n - 10);
    }
    const candidate = `TKT-${datePart}-${rand.toUpperCase()}`;
    const existing = await pool.query("select 1 from tickets where ticket_code = $1", [candidate]);
    if (existing.rows.length === 0) { ticketCode = candidate; break; }
  }
  await pool.query(
    "insert into tickets (id,ticket_code,title,description,client_id,category,source,priority,status,sla_level_id,assigned_to_id,created_by_id,due_date,billing_status,internal_notes,allowed_roles) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)",
    [ticketId, ticketCode, body.title, body.description ?? "", body.clientId, body.category, body.source ?? "Portal", body.priority, body.status, body.slaLevelId ?? null, body.assignedToId ?? null, req.portalUser!.id, body.dueDate, body.billingStatus ?? "Non-billable", body.internalNotes ?? "", rolesArray],
  );
  await audit(req.portalUser!.id, "ticket_create", "ticket", ticketId, `${req.portalUser!.name} created ticket ${body.title}`, { allowedRoles: rolesArray });
  // @-mention fan-out for the description + internal notes. Authz-gated to
  // roles that can actually see this ticket so a sender can't leak the
  // ticket to a teammate just by mentioning them.
  {
    const visForMentions = await getTicketVisibilitySettings();
    const allowedRolesSet = new Set(
      PORTAL_ROLES.filter((r) => canSeeTicket(r, rolesArray, visForMentions)),
    );
    const mentionBody = `${body.description ?? ""}\n${body.internalNotes ?? ""}`;
    await notifyMentions({
      body: mentionBody,
      actorId: req.portalUser!.id,
      actorName: req.portalUser!.name,
      contextLabel: body.title,
      entityType: "ticket",
      entityId: ticketId,
      allowedRoles: allowedRolesSet,
    });
  }
  // Notify the assignee — including when the creator assigned themselves.
  // Self-assignment notifications give users a single durable record in
  // their inbox so newly-created "mine" tickets are never invisible.
  if (body.assignedToId) {
    const meta = await pool.query<{ ticket_number: number; business_name: string }>(
      `select t.ticket_number, ${clientDisplayNameSql("c")} as business_name from tickets t join clients c on c.id = t.client_id where t.id = $1`,
      [ticketId],
    );
    const ticketNumber = meta.rows[0]?.ticket_number;
    const clientName = meta.rows[0]?.business_name ?? "client";
    const desc = (body.description ?? "").trim().replace(/\s+/g, " ");
    const snippet = desc.length > 140 ? `${desc.slice(0, 140)}…` : desc;
    const titlePrefix = ticketNumber ? `#${ticketNumber} ` : "";
    await notify({
      userId: body.assignedToId,
      title: `New ticket assigned: ${titlePrefix}${body.title}`,
      body: [
        `${req.portalUser!.name} assigned this ${body.priority.toLowerCase()}-priority ${body.category} ticket to you.`,
        `Client: ${clientName}`,
        snippet ? `Details: ${snippet}` : null,
      ].filter(Boolean).join("\n"),
      type: "ticket",
      category: "ticket.assigned",
      entityType: "ticket",
      entityId: ticketId,
    });
  }
  // Re-evaluate "opened" badges for the creator. Fire-and-forget.
  void evaluateBadgesForUser(req.portalUser!.id, {
    triggers: ["tickets_opened_total"],
  });
  const created = await tickets("where t.id = $1", [ticketId]);
  res.status(201).json(api.ListTicketsResponseItem.parse(created[0]));
});

router.delete("/tickets/:id", async (req: AuthedRequest, res) => {
  const user = req.portalUser!;
  const canDelete = await canDbWithOverride(user.companyId, user.id, user.role, "tickets", "delete");
  if (!canDelete) { res.status(403).json({ message: "You do not have permission to delete tickets." }); return; }
  const ticketId = req.params.id as string;
  const existing = await pool.query("select id, title from tickets where id = $1", [ticketId]);
  if (!existing.rows[0]) { res.status(404).json({ message: "Ticket not found" }); return; }
  const ticketTitle = existing.rows[0].title;
  await pool.query("delete from ticket_comments where ticket_id = $1", [ticketId]);
  await pool.query("delete from ticket_work_sessions where ticket_id = $1", [ticketId]);
  await pool.query("delete from activity_logs where entity_type = 'ticket' and entity_id = $1", [ticketId]);
  await pool.query("delete from tickets where id = $1", [ticketId]);
  await audit(user.id, "ticket_delete", "ticket", ticketId, `${user.name} permanently deleted ticket "${ticketTitle}"`);
  res.status(204).end();
});

router.get("/tickets/:id", async (req: AuthedRequest, res) => {
  const user = req.portalUser!;
  const params = api.GetTicketParams.parse(req.params);
  const [ticket] = await tickets("where t.id = $1", [params.id]);
  if (!ticket) { res.status(404).json({ message: "Ticket not found" }); return; }
  const vis = await getTicketVisibilitySettings();
  if (!canSeeTicket(user.role, ticket.allowedRoles, vis)) { res.status(403).json({ message: "Access denied — you do not have permission to view this ticket." }); return; }
  const raw = await pool.query("select internal_notes from tickets where id = $1", [params.id]);
  const comments = await pool.query("select tc.id, tc.author_id as actor_id, u.name as actor_name, u.avatar_url as actor_avatar_url, 'comment' as action, 'ticket' as entity_type, tc.ticket_id as entity_id, tc.body as summary, tc.created_at from ticket_comments tc join portal_users u on u.id = tc.author_id where tc.ticket_id = $1 order by tc.created_at", [params.id]);
  const history = await pool.query("select al.*, u.name as actor_name, u.avatar_url as actor_avatar_url from activity_logs al join portal_users u on u.id = al.actor_id where al.entity_type = 'ticket' and al.entity_id = $1 order by al.created_at desc", [params.id]);
  const workRows = await pool.query(
    "select ws.*, u.name as user_name, u.avatar_url from ticket_work_sessions ws join portal_users u on u.id = ws.user_id where ws.ticket_id = $1 order by ws.started_at desc",
    [params.id],
  );
  const sessions = workRows.rows.map((r: any) => ({
    id: r.id, ticketId: r.ticket_id, userId: r.user_id, userName: r.user_name,
    avatarUrl: r.avatar_url ?? null,
    startedAt: iso(r.started_at) ?? today(), stoppedAt: iso(r.stopped_at) ?? null,
    durationMinutes: r.stopped_at ? (new Date(r.stopped_at).getTime() - new Date(r.started_at).getTime()) / 60000 : null,
    notes: r.notes ?? "",
  }));
  const totalMinutes = sessions.reduce((sum: number, s: any) => sum + (s.durationMinutes ?? 0), 0);
  const activeSession = sessions.find((s: any) => !s.stoppedAt) ?? null;
  const workSummary = { sessions, totalMinutes, activeSession };
  res.json(api.GetTicketResponse.parse({ ...ticket, internalNotes: raw.rows[0]?.internal_notes ?? "", comments: comments.rows.map(activityRow), history: history.rows.map(activityRow), workSummary }));
});

router.patch("/tickets/:id", requirePermission("manage_tickets"), async (req: AuthedRequest, res) => {
  const user = req.portalUser!;
  const params = api.UpdateTicketParams.parse(req.params);
  const body = api.UpdateTicketBody.parse(req.body);
  const current = await pool.query("select * from tickets where id = $1", [params.id]);
  if (!current.rows[0]) { res.status(404).json({ message: "Ticket not found" }); return; }
  const vis = await getTicketVisibilitySettings();
  if (!canSeeTicket(user.role, current.rows[0].allowed_roles ?? [], vis)) { res.status(403).json({ message: "Access denied" }); return; }
  const oldRoles: string[] = current.rows[0].allowed_roles ?? [];
  const newRoles = "allowedRoles" in body ? (body.allowedRoles ?? []) : oldRoles;
  await pool.query(
    `update tickets set
      title = coalesce($1,title),
      description = coalesce($2,description),
      category = coalesce($3,category),
      source = coalesce($4,source),
      priority = coalesce($5,priority),
      status = coalesce($6,status),
      sla_level_id = $7,
      assigned_to_id = $8,
      due_date = coalesce($9,due_date),
      billing_status = coalesce($10,billing_status),
      internal_notes = coalesce($11,internal_notes),
      allowed_roles = $12,
      resolved_at = case when $6 in ('Resolved','Closed') then now() else resolved_at end,
      updated_at = now()
    where id = $13`,
    [body.title ?? null, body.description ?? null, body.category ?? null, body.source ?? null,
     body.priority ?? null, body.status ?? null,
     "slaLevelId" in body ? (body.slaLevelId ?? null) : current.rows[0].sla_level_id,
     "assignedToId" in body ? (body.assignedToId ?? null) : current.rows[0].assigned_to_id,
     body.dueDate ?? null, body.billingStatus ?? null, body.internalNotes ?? null, newRoles, params.id],
  );
  if (JSON.stringify(oldRoles.sort()) !== JSON.stringify([...newRoles].sort())) {
    await audit(user.id, "ticket_visibility_change", "ticket", params.id, `${user.name} changed ticket visibility: [${oldRoles.join(", ")}] → [${newRoles.join(", ")}]`, { oldRoles, newRoles });
  }
  await audit(user.id, "ticket_update", "ticket", params.id, `${user.name} updated ticket ${params.id}`, body);
  const ticketTitleForNotif: string = body.title ?? current.rows[0].title;
  const ticketCreatorId: string | null = current.rows[0].created_by_id ?? null;
  const ticketAssigneeId: string | null = current.rows[0].assigned_to_id ?? null;
  const oldStatus: string = current.rows[0].status;
  const newStatus: string | undefined = body.status;
  if (newStatus && newStatus !== oldStatus) {
    const stakeholders = new Set<string>();
    if (ticketCreatorId) stakeholders.add(ticketCreatorId);
    if (ticketAssigneeId) stakeholders.add(ticketAssigneeId);
    if ("assignedToId" in body && body.assignedToId) stakeholders.add(body.assignedToId);
    await notifyUsers({
      userIds: stakeholders,
      excludeUserId: user.id,
      category: "ticket.updated",
      title: `Ticket status changed: ${ticketTitleForNotif}`,
      body: `${user.name} changed status from ${oldStatus} to ${newStatus}.`,
      type: "ticket",
      entityType: "ticket",
      entityId: params.id,
    });
    if ((newStatus === "Resolved" || newStatus === "Closed") && ticketCreatorId && ticketCreatorId !== user.id) {
      await notifyUsers({
        userIds: [ticketCreatorId],
        category: "ticket.resolved",
        title: `Ticket ${newStatus.toLowerCase()}: ${ticketTitleForNotif}`,
        body: `${user.name} marked your ticket as ${newStatus.toLowerCase()}.`,
        type: "ticket",
        entityType: "ticket",
        entityId: params.id,
      });
    }
    // Re-evaluate ticket-volume rules for the assignee. Fire-and-forget so it never
    // blocks the PATCH response.
    if ((newStatus === "Resolved" || newStatus === "Closed") && ticketAssigneeId) {
      void evaluateBadgesForUser(ticketAssigneeId, {
        triggers: ["tickets_closed_total", "tickets_closed_in_window", "fast_response"],
      });
    }
  }
  // @-mention fan-out for newly-added mentions in description / internal
  // notes. Diff against the previous content so editing a ticket doesn't
  // re-ping users who were already mentioned.
  if (body.description !== undefined || body.internalNotes !== undefined) {
    const prevText = `${current.rows[0].description ?? ""}\n${current.rows[0].internal_notes ?? ""}`;
    const nextText = `${body.description ?? current.rows[0].description ?? ""}\n${body.internalNotes ?? current.rows[0].internal_notes ?? ""}`;
    const prevTokens = extractMentions(prevText);
    const nextTokens = extractMentions(nextText);
    const added = diffMentions(prevTokens, nextTokens);
    if (added.length > 0) {
      const visForMentions = await getTicketVisibilitySettings();
      const allowedRolesSet = new Set(
        PORTAL_ROLES.filter((r) => canSeeTicket(r, newRoles, visForMentions)),
      );
      const syntheticBody = added.map(serializeMention).join(" ");
      await notifyMentions({
        body: syntheticBody,
        actorId: user.id,
        actorName: user.name,
        contextLabel: ticketTitleForNotif,
        entityType: "ticket",
        entityId: params.id,
        allowedRoles: allowedRolesSet,
      });
    }
  }
  if ("assignedToId" in body) {
    const oldAssignee: string | null = current.rows[0].assigned_to_id ?? null;
    const newAssignee: string | null = body.assignedToId ?? null;
    // Notify on every assignee change, including self-assignment, so
    // picking up a ticket leaves a record in the user's inbox.
    if (newAssignee && newAssignee !== oldAssignee) {
      const ticketTitle: string = body.title ?? current.rows[0].title;
      const meta = await pool.query<{ ticket_number: number; business_name: string }>(
        `select t.ticket_number, ${clientDisplayNameSql("c")} as business_name from tickets t join clients c on c.id = t.client_id where t.id = $1`,
        [params.id],
      );
      const ticketNumber = meta.rows[0]?.ticket_number;
      const clientName = meta.rows[0]?.business_name ?? "client";
      const priority: string = (body.priority ?? current.rows[0].priority ?? "Medium");
      const category: string = (body.category ?? current.rows[0].category ?? "");
      const description: string = (body.description ?? current.rows[0].description ?? "");
      const desc = description.trim().replace(/\s+/g, " ");
      const snippet = desc.length > 140 ? `${desc.slice(0, 140)}…` : desc;
      const titlePrefix = ticketNumber ? `#${ticketNumber} ` : "";
      await notify({
        userId: newAssignee,
        title: `Ticket assigned: ${titlePrefix}${ticketTitle}`,
        body: [
          `${user.name} assigned this ${priority.toLowerCase()}-priority${category ? ` ${category}` : ""} ticket to you.`,
          `Client: ${clientName}`,
          snippet ? `Details: ${snippet}` : null,
        ].filter(Boolean).join("\n"),
        type: "ticket",
        category: "ticket.assigned",
        entityType: "ticket",
        entityId: params.id,
      });
    }
  }
  const [updated] = await tickets("where t.id = $1", [params.id]);
  res.json(api.UpdateTicketResponse.parse(updated));
});

router.post("/tickets/:id/comments", async (req: AuthedRequest, res) => {
  const params = api.AddTicketCommentParams.parse(req.params);
  const body = api.AddTicketCommentBody.parse(req.body);
  const guard = await assertCanSeeTicket(req, res, params.id);
  if (!guard) return;
  const commentId = id("tc");
  await pool.query("insert into ticket_comments (id,ticket_id,author_id,body) values ($1,$2,$3,$4)", [commentId, params.id, req.portalUser!.id, body.body]);
  await audit(req.portalUser!.id, "ticket_comment", "ticket", params.id, `${req.portalUser!.name} commented on ticket ${params.id}`);
  const ticketTitle = guard.title ?? "ticket";
  const ticketAllowedRoles: string[] = guard.allowedRoles;
  const stakeholders = await getTicketStakeholderIds(params.id);
  const snippet = body.body.trim().replace(/\s+/g, " ");
  const summary = snippet.length > 140 ? `${snippet.slice(0, 140)}…` : snippet;
  // Mention fan-out: every @[Name](id) token in the body becomes a direct
  // mention notification, even if the recipient wasn't otherwise a
  // stakeholder. Mentioned recipients are removed from the generic
  // "ticket.commented" set so they don't get two notifications for the
  // same comment.
  //
  // Authz gate: only mention users whose role can actually see this ticket
  // (canSeeTicket). Otherwise a sender could leak the ticket title /
  // existence to anyone in the directory just by mentioning them.
  const vis = await getTicketVisibilitySettings();
  const ticketAllowedRolesSet = new Set(
    PORTAL_ROLES.filter((r) => canSeeTicket(r, ticketAllowedRoles, vis)),
  );
  const mentionedIds = await notifyMentions({
    body: body.body,
    actorId: req.portalUser!.id,
    actorName: req.portalUser!.name,
    contextLabel: `ticket: ${ticketTitle}`,
    entityType: "ticket",
    entityId: params.id,
    allowedRoles: ticketAllowedRolesSet,
  });
  const stakeholdersToNotify = stakeholders.filter((uid) => !mentionedIds.has(uid));
  await notifyUsers({
    userIds: stakeholdersToNotify,
    excludeUserId: req.portalUser!.id,
    category: "ticket.commented",
    title: `New comment on: ${ticketTitle}`,
    body: `${req.portalUser!.name}: ${summary}`,
    type: "ticket",
    entityType: "ticket",
    entityId: params.id,
  });
  void evaluateBadgesForUser(req.portalUser!.id, { triggers: ["comments_total", "fast_response"] });
  res.status(201).json(api.ListActivityResponseItem.parse({ id: commentId, actorId: req.portalUser!.id, actorName: req.portalUser!.name, action: "comment", entityType: "ticket", entityId: params.id, summary: body.body, createdAt: today() }));
});

router.post("/tickets/:id/work/start", async (req: AuthedRequest, res) => {
  const { id: ticketId } = api.StartTicketWorkParams.parse(req.params);
  const userId = req.portalUser!.id;

  // Visibility check first so a denied user gets 403, not the 400 below.
  if (!(await assertCanSeeTicket(req, res, ticketId))) return;

  // Require the user to be clocked in before logging work on a ticket
  const clockEntry = await pool.query(
    "select id from time_entries where user_id = $1 and clock_out_at is null limit 1",
    [userId],
  );
  if (!clockEntry.rows[0]) {
    res.status(400).json({ message: "You must be clocked in before starting work on a ticket." });
    return;
  }

  const existing = await pool.query("select id from ticket_work_sessions where ticket_id = $1 and user_id = $2 and stopped_at is null", [ticketId, userId]);
  if (existing.rows[0]) {
    const r = await pool.query("select ws.*, u.name as user_name from ticket_work_sessions ws join portal_users u on u.id = ws.user_id where ws.id = $1", [existing.rows[0].id]);
    const s = r.rows[0];
    res.json({ id: s.id, ticketId: s.ticket_id, userId: s.user_id, userName: s.user_name, startedAt: iso(s.started_at), stoppedAt: null, durationMinutes: null, notes: s.notes ?? "" });
    return;
  }
  const sessionId = id("ws");
  await pool.query("insert into ticket_work_sessions (id,ticket_id,user_id) values ($1,$2,$3)", [sessionId, ticketId, userId]);
  await audit(userId, "work_start", "ticket", ticketId, `${req.portalUser!.name} started work on ticket`);
  const r = await pool.query("select ws.*, u.name as user_name from ticket_work_sessions ws join portal_users u on u.id = ws.user_id where ws.id = $1", [sessionId]);
  const s = r.rows[0];
  res.json({ id: s.id, ticketId: s.ticket_id, userId: s.user_id, userName: s.user_name, startedAt: iso(s.started_at), stoppedAt: null, durationMinutes: null, notes: s.notes ?? "" });
});

router.post("/tickets/:id/work/stop", async (req: AuthedRequest, res) => {
  const { id: ticketId } = api.StopTicketWorkParams.parse(req.params);
  const body = api.StopTicketWorkBody.parse(req.body ?? {});
  const userId = req.portalUser!.id;
  if (!(await assertCanSeeTicket(req, res, ticketId))) return;
  const existing = await pool.query("select id, started_at from ticket_work_sessions where ticket_id = $1 and user_id = $2 and stopped_at is null", [ticketId, userId]);
  if (!existing.rows[0]) { res.status(404).json({ message: "No active work session" }); return; }
  const sessionId = existing.rows[0].id;
  await pool.query("update ticket_work_sessions set stopped_at = now(), notes = coalesce($1, notes) where id = $2", [body.notes ?? null, sessionId]);
  await audit(userId, "work_stop", "ticket", ticketId, `${req.portalUser!.name} stopped work on ticket`);
  const r = await pool.query("select ws.*, u.name as user_name from ticket_work_sessions ws join portal_users u on u.id = ws.user_id where ws.id = $1", [sessionId]);
  const s = r.rows[0];
  const duration = s.stopped_at ? Math.round((new Date(s.stopped_at).getTime() - new Date(s.started_at).getTime()) / 60000) : null;
  res.json({ id: s.id, ticketId: s.ticket_id, userId: s.user_id, userName: s.user_name, startedAt: iso(s.started_at), stoppedAt: iso(s.stopped_at), durationMinutes: duration, notes: s.notes ?? "" });
});

router.get("/tickets/:id/work", async (req: AuthedRequest, res) => {
  const { id: ticketId } = api.ListTicketWorkParams.parse(req.params);
  if (!(await assertCanSeeTicket(req, res, ticketId))) return;
  const workRows = await pool.query(
    "select ws.*, u.name as user_name from ticket_work_sessions ws join portal_users u on u.id = ws.user_id where ws.ticket_id = $1 order by ws.started_at desc",
    [ticketId],
  );
  const sessions = workRows.rows.map((r: any) => ({
    id: r.id, ticketId: r.ticket_id, userId: r.user_id, userName: r.user_name,
    startedAt: iso(r.started_at) ?? today(), stoppedAt: iso(r.stopped_at) ?? null,
    durationMinutes: r.stopped_at ? (new Date(r.stopped_at).getTime() - new Date(r.started_at).getTime()) / 60000 : null,
    notes: r.notes ?? "",
  }));
  const totalMinutes = sessions.reduce((sum: number, s: any) => sum + (s.durationMinutes ?? 0), 0);
  const activeSession = sessions.find((s: any) => !s.stoppedAt) ?? null;
  res.json({ sessions, totalMinutes, activeSession });
});

// Map a sla_levels row to the API DTO. Centralised so the optional
// max-bound columns are handled the same way everywhere.
function slaLevelRow(r: any) {
  return {
    id: r.id,
    name: r.name,
    responseHours: Number(r.response_hours),
    responseHoursMax: r.response_hours_max == null ? null : Number(r.response_hours_max),
    resolutionHours: Number(r.resolution_hours),
    resolutionHoursMax: r.resolution_hours_max == null ? null : Number(r.resolution_hours_max),
    color: r.color,
  };
}

router.get("/sla-levels", async (_req, res) => {
  const result = await pool.query("select id, name, response_hours, response_hours_max, resolution_hours, resolution_hours_max, color from sla_levels order by sort_order asc, response_hours asc, name asc");
  res.json(result.rows.map(slaLevelRow));
});

// Reject inverted ranges (max < min) so we never render nonsense like "6-4h".
function validateSlaRange(
  responseHours: number,
  responseHoursMax: number | null | undefined,
  resolutionHours: number,
  resolutionHoursMax: number | null | undefined,
): string | null {
  if (responseHours <= 0) return "Response hours must be greater than 0";
  if (resolutionHours <= 0) return "Resolution hours must be greater than 0";
  if (responseHoursMax != null && responseHoursMax < responseHours) {
    return "Response max must be greater than or equal to response min";
  }
  if (resolutionHoursMax != null && resolutionHoursMax < resolutionHours) {
    return "Resolution max must be greater than or equal to resolution min";
  }
  return null;
}

router.post("/sla-levels", requirePermission("manage_tickets"), async (req: AuthedRequest, res) => {
  const body = api.CreateSlaLevelBody.parse(req.body);
  const rangeErr = validateSlaRange(
    body.responseHours,
    body.responseHoursMax,
    body.resolutionHours,
    body.resolutionHoursMax,
  );
  if (rangeErr) {
    res.status(400).json({ message: rangeErr });
    return;
  }
  const slaId = id("sla");
  // New rows go to the end of the list rather than jumping to the top of the
  // sort_order = 0 bucket.
  const maxRow = await pool.query<{ m: number | null }>("select coalesce(max(sort_order), 0) as m from sla_levels");
  const nextOrder = Number(maxRow.rows[0]?.m ?? 0) + 1;
  await pool.query(
    "insert into sla_levels (id,name,response_hours,response_hours_max,resolution_hours,resolution_hours_max,color,sort_order) values ($1,$2,$3,$4,$5,$6,$7,$8)",
    [
      slaId,
      body.name,
      body.responseHours,
      body.responseHoursMax ?? null,
      body.resolutionHours,
      body.resolutionHoursMax ?? null,
      body.color,
      nextOrder,
    ],
  );
  const r = await pool.query("select * from sla_levels where id = $1", [slaId]);
  res.status(201).json(slaLevelRow(r.rows[0]));
});

router.post("/sla-levels/reorder", requirePermission("manage_tickets"), async (req: AuthedRequest, res) => {
  const body = api.ReorderSlaLevelsBody.parse(req.body);
  const ids = body.ids;
  if (ids.length === 0) {
    res.json([]);
    return;
  }
  if (new Set(ids).size !== ids.length) {
    res.status(400).json({ message: "ids must be unique" });
    return;
  }
  const existing = await pool.query<{ id: string }>("select id from sla_levels");
  const existingIds = new Set(existing.rows.map((r) => r.id));
  if (existingIds.size !== ids.length || ids.some((i) => !existingIds.has(i))) {
    res.status(400).json({ message: "ids must include every existing SLA level exactly once" });
    return;
  }
  // Single round-trip: unnest the (id, order) pairs and update from the values list.
  const orders = ids.map((_, i) => i + 1);
  await pool.query(
    `update sla_levels s set sort_order = v.ord
     from (select unnest($1::text[]) as id, unnest($2::int[]) as ord) v
     where s.id = v.id`,
    [ids, orders],
  );
  const result = await pool.query(
    "select id, name, response_hours, response_hours_max, resolution_hours, resolution_hours_max, color from sla_levels order by sort_order asc, response_hours asc, name asc",
  );
  res.json(result.rows.map(slaLevelRow));
});

router.patch("/sla-levels/:id", requirePermission("manage_tickets"), async (req: AuthedRequest, res) => {
  const { id: slaId } = api.UpdateSlaLevelParams.parse(req.params);
  const body = api.UpdateSlaLevelBody.parse(req.body);
  // For the *_max columns we must distinguish "field omitted" (keep) from
  // "field set to null" (clear the upper bound). The other fields use
  // coalesce since they are non-null in the schema.
  const hasResponseMax = "responseHoursMax" in body;
  const hasResolutionMax = "resolutionHoursMax" in body;
  // Validate against the *effective* row after the patch: any field the
  // caller omitted falls back to the existing DB value.
  const cur = await pool.query<{
    response_hours: string;
    response_hours_max: string | null;
    resolution_hours: string;
    resolution_hours_max: string | null;
  }>(
    "select response_hours, response_hours_max, resolution_hours, resolution_hours_max from sla_levels where id = $1",
    [slaId],
  );
  if (cur.rowCount === 0) {
    res.status(404).json({ message: "SLA level not found" });
    return;
  }
  const eff = {
    responseHours: body.responseHours ?? Number(cur.rows[0].response_hours),
    responseHoursMax: hasResponseMax
      ? (body.responseHoursMax ?? null)
      : (cur.rows[0].response_hours_max == null ? null : Number(cur.rows[0].response_hours_max)),
    resolutionHours: body.resolutionHours ?? Number(cur.rows[0].resolution_hours),
    resolutionHoursMax: hasResolutionMax
      ? (body.resolutionHoursMax ?? null)
      : (cur.rows[0].resolution_hours_max == null ? null : Number(cur.rows[0].resolution_hours_max)),
  };
  const rangeErr = validateSlaRange(
    eff.responseHours,
    eff.responseHoursMax,
    eff.resolutionHours,
    eff.resolutionHoursMax,
  );
  if (rangeErr) {
    res.status(400).json({ message: rangeErr });
    return;
  }
  await pool.query(
    `update sla_levels set
       name = coalesce($1, name),
       response_hours = coalesce($2, response_hours),
       resolution_hours = coalesce($3, resolution_hours),
       color = coalesce($4, color),
       response_hours_max = case when $5::boolean then $6 else response_hours_max end,
       resolution_hours_max = case when $7::boolean then $8 else resolution_hours_max end
     where id = $9`,
    [
      body.name,
      body.responseHours,
      body.resolutionHours,
      body.color,
      hasResponseMax,
      hasResponseMax ? (body.responseHoursMax ?? null) : null,
      hasResolutionMax,
      hasResolutionMax ? (body.resolutionHoursMax ?? null) : null,
      slaId,
    ],
  );
  const r = await pool.query("select * from sla_levels where id = $1", [slaId]);
  res.json(slaLevelRow(r.rows[0]));
});

router.delete("/sla-levels/:id", requirePermission("manage_tickets"), async (_req, res) => {
  const { id: slaId } = api.DeleteSlaLevelParams.parse(_req.params);
  await pool.query("update tickets set sla_level_id = null where sla_level_id = $1", [slaId]);
  await pool.query("update clients set sla_level_id = null where sla_level_id = $1", [slaId]);
  await pool.query("delete from sla_levels where id = $1", [slaId]);
  res.status(204).send();
});

router.get("/clients", async (_req, res) => {
  const result = await pool.query(`select c.*, sl.name as sla_level_name, (select count(*)::int from tickets t where t.client_id = c.id and t.status not in ('Resolved','Closed')) as open_tickets, jsonb_array_length(c.devices) as device_count from clients c left join sla_levels sl on sl.id = c.sla_level_id order by c.business_name`);
  res.json(api.ListClientsResponse.parse(result.rows.map(clientRow)));
});

// Audit-only endpoints used by the client-side CSV exporters. The actual
// CSV is built in the browser from already-loaded data, so these routes
// just record who exported what (and how many rows) into the audit log.
router.post("/clients/export-log", requirePermission("export"), async (req: AuthedRequest, res) => {
  const user = req.portalUser!;
  const count = Number((req.body as { count?: unknown })?.count ?? 0);
  const safeCount = Number.isFinite(count) && count >= 0 ? Math.floor(count) : 0;
  await audit(user.id, "client_export_csv", "clients", "csv", `${user.name} exported ${safeCount} client${safeCount === 1 ? "" : "s"} to CSV`, { rowCount: safeCount });
  res.status(204).send();
});

router.post("/contacts/export-log", requirePermission("export"), async (req: AuthedRequest, res) => {
  const user = req.portalUser!;
  const count = Number((req.body as { count?: unknown })?.count ?? 0);
  const safeCount = Number.isFinite(count) && count >= 0 ? Math.floor(count) : 0;
  await audit(user.id, "contact_export_csv", "contacts", "csv", `${user.name} exported ${safeCount} contact${safeCount === 1 ? "" : "s"} to CSV`, { rowCount: safeCount });
  res.status(204).send();
});

// Combined contacts listing: every client's primary contact (synthesised
// from the client row itself) plus every entry in `client_contacts`.
// Gated behind `export` so the same roles that can run the Contacts CSV
// export (super_admin, admin, manager) can pull the listing — and no
// other roles can harvest the full contact book.
router.get("/contacts", requirePermission("export"), async (_req, res) => {
  // Spec requires ALL contacts across ALL clients (including archived) — do
  // not filter by client status here.
  const clientsResult = await pool.query(
    "select id, business_name, main_contact, main_contact_first, main_contact_last, phone, email, created_at from clients"
  );
  const contactsResult = await pool.query(
    `select cc.*, c.business_name, c.main_contact_first, c.main_contact_last, c.main_contact
       from client_contacts cc
       join clients c on c.id = cc.client_id`
  );
  const splitName = (name: string): { first: string; last: string } => {
    const trimmed = (name ?? "").trim();
    const sp = trimmed.indexOf(" ");
    if (sp > 0) return { first: trimmed.slice(0, sp), last: trimmed.slice(sp + 1).trim() };
    return { first: trimmed, last: "" };
  };
  const primaries = clientsResult.rows.map((row) => {
    // Backward compat: if split fields are blank but a legacy main_contact
    // exists, derive first/last from it so older records still appear with a
    // sensible name.
    let first = (row.main_contact_first ?? "").trim();
    let last = (row.main_contact_last ?? "").trim();
    if (!first && !last) {
      const split = splitName(row.main_contact ?? "");
      first = split.first;
      last = split.last;
    }
    const fullName = `${first} ${last}`.trim() || (row.main_contact ?? "").trim();
    return {
      id: `${row.id}:primary`,
      clientId: row.id,
      clientBusinessName: row.business_name ?? "",
      clientFirstName: first,
      clientLastName: last,
      firstName: first,
      lastName: last,
      name: fullName,
      title: "Primary Contact",
      phone: row.phone ?? "",
      email: row.email ?? "",
      isPrimary: true,
      notes: "",
      createdAt: iso(row.created_at) ?? today(),
    };
  });
  const extras = contactsResult.rows.map((row) => {
    const split = splitName(row.name);
    return {
      id: row.id,
      clientId: row.client_id,
      clientBusinessName: row.business_name ?? "",
      clientFirstName: (row.main_contact_first ?? "").trim(),
      clientLastName: (row.main_contact_last ?? "").trim(),
      firstName: split.first,
      lastName: split.last,
      name: row.name,
      title: row.title ?? "",
      phone: row.phone ?? "",
      email: row.email ?? "",
      isPrimary: Boolean(row.is_primary),
      notes: row.notes ?? "",
      createdAt: iso(row.created_at) ?? today(),
    };
  });
  res.json(api.ListAllContactsResponse.parse([...primaries, ...extras]));
});

router.post("/clients", requirePermission("manage_clients"), async (req: AuthedRequest, res) => {
  const body = api.CreateClientBody.parse(req.body);
  // Normalise the new first/last fields. Fall back to splitting the
  // legacy `mainContact` field on the first space so older clients of
  // this API (e.g. quick-add from the tickets page) still work.
  const businessName = (body.businessName ?? "").trim();
  let mainContactFirst = (body.mainContactFirst ?? "").trim();
  let mainContactLast = (body.mainContactLast ?? "").trim();
  if (!mainContactFirst && !mainContactLast && body.mainContact) {
    const legacy = body.mainContact.trim();
    const sp = legacy.indexOf(" ");
    if (sp > 0) {
      mainContactFirst = legacy.slice(0, sp);
      mainContactLast = legacy.slice(sp + 1).trim();
    } else {
      mainContactFirst = legacy;
    }
  }
  // At least one identifier (business name OR a complete person name) must
  // be present so the client is never nameless in the UI.
  const hasPerson = mainContactFirst.length > 0 && mainContactLast.length > 0;
  if (!businessName && !hasPerson) {
    res.status(400).json({ message: "Provide a business name or a primary contact's first and last name." });
    return;
  }
  const mainContactFull = `${mainContactFirst} ${mainContactLast}`.trim();
  const clientId = id("c");
  await pool.query(
    "insert into clients (id,business_name,main_contact,main_contact_first,main_contact_last,phone,email,address,website,industry,account_manager,assigned_manager_id,tags,sla_level_id,status,locations,contacts,devices) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,'active','[]','[]','[]')",
    [clientId, businessName, mainContactFull, mainContactFirst, mainContactLast, body.phone, body.email, body.address, body.website ?? "", body.industry ?? "", body.accountManager ?? "", body.assignedManagerId ?? null, JSON.stringify(body.tags ?? []), body.slaLevelId ?? null]
  );
  const displayName = businessName || mainContactFull;
  await audit(req.portalUser!.id, "client_create", "client", clientId, `${req.portalUser!.name} created client ${displayName}`);
  const result = await pool.query("select c.*, sl.name as sla_level_name, 0 as open_tickets, 0 as device_count from clients c left join sla_levels sl on sl.id = c.sla_level_id where c.id = $1", [clientId]);
  res.status(201).json(api.ListClientsResponseItem.parse(clientRow(result.rows[0])));
});

router.get("/clients/:id", async (req: AuthedRequest, res) => {
  const params = api.GetClientParams.parse(req.params);
  const clientResult = await pool.query(`select c.*, sl.name as sla_level_name, (select count(*)::int from tickets t where t.client_id = c.id and t.status not in ('Resolved','Closed')) as open_tickets, jsonb_array_length(c.devices) as device_count from clients c left join sla_levels sl on sl.id = c.sla_level_id where c.id = $1`, [params.id]);
  if (!clientResult.rows[0]) { res.status(404).json({ message: "Client not found" }); return; }
  const notes = await pool.query("select cn.*, u.name as created_by_name from client_notes cn join portal_users u on u.id = cn.created_by_id where cn.client_id = $1 order by cn.updated_at desc", [params.id]);
  const clientTickets = await tickets("where t.client_id = $1", [params.id]);
  const contactsResult = await pool.query("select * from client_contacts where client_id = $1 order by is_primary desc, created_at asc", [params.id]);
  const base = clientRow(clientResult.rows[0]);
  res.json(api.GetClientResponse.parse({
    ...base,
    locations: clientResult.rows[0].locations ?? [],
    devices: clientResult.rows[0].devices ?? [],
    contacts: contactsResult.rows.map(contactRow),
    notes: notes.rows.filter((note) => visibleTo(req.portalUser!.role, note.visibility)).map(noteRow),
    tickets: clientTickets,
  }));
});

router.patch("/clients/:id", requirePermission("manage_clients"), async (req: AuthedRequest, res) => {
  const params = api.UpdateClientParams.parse(req.params);
  const body = api.UpdateClientBody.parse(req.body);
  const fields: string[] = [];
  const vals: unknown[] = [];
  let i = 1;
  if (body.businessName !== undefined) { fields.push(`business_name = $${i++}`); vals.push(body.businessName); }
  // Determine the new first/last values: explicit fields take priority, else
  // split the legacy `mainContact` patch on the first space.
  let newFirst: string | undefined;
  let newLast: string | undefined;
  if (body.mainContactFirst !== undefined) newFirst = body.mainContactFirst.trim();
  if (body.mainContactLast !== undefined) newLast = body.mainContactLast.trim();
  if (newFirst === undefined && newLast === undefined && body.mainContact !== undefined) {
    const legacy = body.mainContact.trim();
    const sp = legacy.indexOf(" ");
    if (sp > 0) { newFirst = legacy.slice(0, sp); newLast = legacy.slice(sp + 1).trim(); }
    else { newFirst = legacy; newLast = ""; }
  }
  if (newFirst !== undefined) { fields.push(`main_contact_first = $${i++}`); vals.push(newFirst); }
  if (newLast !== undefined) { fields.push(`main_contact_last = $${i++}`); vals.push(newLast); }
  // Keep the legacy `main_contact` column in sync with first+last so older
  // queries that still read it stay consistent. Preserve the legacy value
  // when the caller would otherwise blank it out — this protects clients
  // whose split fields haven't been backfilled yet from accidental wipes
  // (e.g. user opens edit form, blank inputs render, hits Save).
  if (newFirst !== undefined || newLast !== undefined) {
    const cur = await pool.query("select main_contact, main_contact_first, main_contact_last from clients where id = $1", [params.id]);
    const curFirst = cur.rows[0]?.main_contact_first ?? "";
    const curLast = cur.rows[0]?.main_contact_last ?? "";
    const curLegacy = (cur.rows[0]?.main_contact ?? "").trim();
    const finalFirst = newFirst ?? curFirst;
    const finalLast = newLast ?? curLast;
    const combined = `${finalFirst} ${finalLast}`.trim();
    if (combined || !curLegacy) {
      fields.push(`main_contact = $${i++}`);
      vals.push(combined);
    }
  } else if (body.mainContact !== undefined) {
    fields.push(`main_contact = $${i++}`); vals.push(body.mainContact);
  }
  if (body.phone !== undefined) { fields.push(`phone = $${i++}`); vals.push(body.phone); }
  if (body.email !== undefined) { fields.push(`email = $${i++}`); vals.push(body.email); }
  if (body.address !== undefined) { fields.push(`address = $${i++}`); vals.push(body.address); }
  if (body.website !== undefined) { fields.push(`website = $${i++}`); vals.push(body.website); }
  if (body.industry !== undefined) { fields.push(`industry = $${i++}`); vals.push(body.industry); }
  if (body.accountManager !== undefined) { fields.push(`account_manager = $${i++}`); vals.push(body.accountManager); }
  if (body.assignedManagerId !== undefined) { fields.push(`assigned_manager_id = $${i++}`); vals.push(body.assignedManagerId); }
  if (body.status !== undefined) { fields.push(`status = $${i++}`); vals.push(body.status); }
  if (body.tags !== undefined) { fields.push(`tags = $${i++}`); vals.push(JSON.stringify(body.tags)); }
  if (body.slaLevelId !== undefined) { fields.push(`sla_level_id = $${i++}`); vals.push(body.slaLevelId); }
  if (body.internalNotes !== undefined) { fields.push(`internal_notes = $${i++}`); vals.push(body.internalNotes); }
  if (fields.length === 0) { res.status(400).json({ message: "No fields to update" }); return; }
  fields.push(`updated_at = now()`);
  vals.push(params.id);
  await pool.query(`update clients set ${fields.join(", ")} where id = $${i}`, vals);
  await audit(req.portalUser!.id, "client_update", "client", params.id, `${req.portalUser!.name} updated client`);
  const result = await pool.query(`select c.*, sl.name as sla_level_name, (select count(*)::int from tickets t where t.client_id = c.id and t.status not in ('Resolved','Closed')) as open_tickets, jsonb_array_length(c.devices) as device_count from clients c left join sla_levels sl on sl.id = c.sla_level_id where c.id = $1`, [params.id]);
  const notes = await pool.query("select cn.*, u.name as created_by_name from client_notes cn join portal_users u on u.id = cn.created_by_id where cn.client_id = $1 order by cn.updated_at desc", [params.id]);
  const clientTickets = await tickets("where t.client_id = $1", [params.id]);
  const contactsResult = await pool.query("select * from client_contacts where client_id = $1 order by is_primary desc, created_at asc", [params.id]);
  const base = clientRow(result.rows[0]);
  res.json(api.UpdateClientResponse.parse({
    ...base,
    locations: result.rows[0].locations ?? [],
    devices: result.rows[0].devices ?? [],
    contacts: contactsResult.rows.map(contactRow),
    notes: notes.rows.filter((n) => visibleTo(req.portalUser!.role, n.visibility)).map(noteRow),
    tickets: clientTickets,
  }));
});

router.delete("/clients/:id", async (req: AuthedRequest, res) => {
  const user = req.portalUser!;
  const canDelete = await canDbWithOverride(user.companyId, user.id, user.role, "clients", "delete");
  if (!canDelete) { res.status(403).json({ message: "You don't have permission to archive clients." }); return; }
  const params = api.ArchiveClientParams.parse(req.params);
  await pool.query("update clients set status = 'archived', updated_at = now() where id = $1", [params.id]);
  await audit(user.id, "client_archive", "client", params.id, `${user.name} archived client`);
  res.status(204).end();
});

router.delete("/clients/:id/permanent", async (req: AuthedRequest, res) => {
  const user = req.portalUser!;
  if (user.role !== "super_admin") {
    res.status(403).json({ message: "Only super admins can permanently delete clients." });
    return;
  }
  const params = api.DeleteClientPermanentlyParams.parse(req.params);
  const existing = await pool.query("select id, business_name, main_contact_first, main_contact_last, main_contact from clients where id = $1", [params.id]);
  if (existing.rows.length === 0) { res.status(404).json({ message: "Client not found" }); return; }
  const businessName = clientDisplayName(existing.rows[0]);
  const client = await pool.connect();
  try {
    await client.query("begin");
    await client.query("delete from ticket_comments where ticket_id in (select id from tickets where client_id = $1)", [params.id]);
    await client.query("delete from ticket_work_sessions where ticket_id in (select id from tickets where client_id = $1)", [params.id]);
    await client.query("delete from tasks where ticket_id in (select id from tickets where client_id = $1)", [params.id]);
    await client.query("delete from tasks where client_id = $1", [params.id]);
    await client.query("delete from tickets where client_id = $1", [params.id]);
    await client.query("delete from vault_items where client_id = $1", [params.id]);
    await client.query("delete from client_notes where client_id = $1", [params.id]);
    await client.query("delete from recurring_rules where client_id = $1", [params.id]);
    await client.query("delete from clients where id = $1", [params.id]);
    await client.query("commit");
  } catch (err) {
    await client.query("rollback");
    throw err;
  } finally {
    client.release();
  }
  await audit(user.id, "client_delete_permanent", "client", params.id, `${user.name} permanently deleted client "${businessName}"`);
  res.status(204).end();
});

router.get("/clients/:id/contacts", async (req: AuthedRequest, res) => {
  const params = api.ListClientContactsParams.parse(req.params);
  const result = await pool.query("select * from client_contacts where client_id = $1 order by is_primary desc, created_at asc", [params.id]);
  res.json(api.ListClientContactsResponse.parse(result.rows.map(contactRow)));
});

router.post("/clients/:id/contacts", requirePermission("manage_clients"), async (req: AuthedRequest, res) => {
  const params = api.CreateClientContactParams.parse(req.params);
  const body = api.CreateClientContactBody.parse(req.body);
  const contactId = id("cc");
  if (body.isPrimary) {
    await pool.query("update client_contacts set is_primary = false where client_id = $1", [params.id]);
  }
  await pool.query(
    "insert into client_contacts (id, client_id, name, title, phone, email, is_primary, notes) values ($1,$2,$3,$4,$5,$6,$7,$8)",
    [contactId, params.id, body.name, body.title ?? "", body.phone ?? "", body.email ?? "", body.isPrimary ?? false, body.notes ?? ""]
  );
  await audit(req.portalUser!.id, "contact_create", "client", params.id, `${req.portalUser!.name} added contact ${body.name}`);
  const row = await pool.query("select * from client_contacts where id = $1", [contactId]);
  res.status(201).json(api.ListClientContactsResponseItem.parse(contactRow(row.rows[0])));
});

router.patch("/clients/:id/contacts/:contactId", requirePermission("manage_clients"), async (req: AuthedRequest, res) => {
  const params = api.UpdateClientContactParams.parse(req.params);
  const body = api.UpdateClientContactBody.parse(req.body);
  const fields: string[] = [];
  const vals: unknown[] = [];
  let i = 1;
  if (body.name !== undefined) { fields.push(`name = $${i++}`); vals.push(body.name); }
  if (body.title !== undefined) { fields.push(`title = $${i++}`); vals.push(body.title); }
  if (body.phone !== undefined) { fields.push(`phone = $${i++}`); vals.push(body.phone); }
  if (body.email !== undefined) { fields.push(`email = $${i++}`); vals.push(body.email); }
  if (body.notes !== undefined) { fields.push(`notes = $${i++}`); vals.push(body.notes); }
  if (body.isPrimary === true) {
    await pool.query("update client_contacts set is_primary = false where client_id = $1", [params.id]);
    fields.push(`is_primary = $${i++}`);
    vals.push(true);
  }
  if (fields.length === 0) { res.status(400).json({ message: "No fields to update" }); return; }
  vals.push(params.contactId);
  await pool.query(`update client_contacts set ${fields.join(", ")} where id = $${i}`, vals);
  const row = await pool.query("select * from client_contacts where id = $1", [params.contactId]);
  res.json(api.UpdateClientContactResponse.parse(contactRow(row.rows[0])));
});

router.delete("/clients/:id/contacts/:contactId", requirePermission("manage_clients"), async (req: AuthedRequest, res) => {
  const params = api.DeleteClientContactParams.parse(req.params);
  await pool.query("delete from client_contacts where id = $1", [params.contactId]);
  res.status(204).end();
});

router.post("/clients/:id/notes", async (req: AuthedRequest, res) => {
  const params = api.CreateClientNoteParams.parse(req.params);
  const body = api.CreateClientNoteBody.parse(req.body);
  if (!visibleTo(req.portalUser!.role, body.visibility) || req.portalUser!.role === "read_only") { res.status(403).json({ message: "Forbidden" }); return; }
  const noteId = id("n");
  await pool.query("insert into client_notes (id,client_id,body,visibility,created_by_id) values ($1,$2,$3,$4,$5)", [noteId, params.id, body.body, body.visibility, req.portalUser!.id]);
  await audit(req.portalUser!.id, "client_note_create", "client", params.id, `${req.portalUser!.name} added a ${body.visibility} client note`);
  // @-mention fan-out — gated to roles that can actually see this note's
  // visibility tier (general_internal / management_only / sales_only). The
  // visibleTo helper is the same one the server uses to authorize reads.
  {
    const allowedRolesSet = new Set(PORTAL_ROLES.filter((r) => visibleTo(r, body.visibility)));
    const clientName = await pool.query<{ name: string }>(
      `select ${clientDisplayNameSql("c")} as name from clients c where c.id = $1`,
      [params.id],
    );
    await notifyMentions({
      body: body.body,
      actorId: req.portalUser!.id,
      actorName: req.portalUser!.name,
      contextLabel: clientName.rows[0]?.name ?? "client",
      entityType: "client",
      entityId: params.id,
      allowedRoles: allowedRolesSet,
    });
  }
  res.status(201).json(noteRow({ id: noteId, client_id: params.id, body: body.body, visibility: body.visibility, created_by_name: req.portalUser!.name, updated_at: new Date() }));
});

// Vault items hold credentials and other sensitive client data. Access is
// gated by both:
//   * the per-action vault permission (view / add / edit / delete) so admins
//     can grant just-enough access per role through the Permissions page, and
//   * the per-item visibility (admin_only / manager_only / all_staff) so that
//     individual entries can be locked down even when a role has vault.view.
//
// Listing returns only metadata + non-secret fields (username, url). The
// actual password and notes are only returned via the dedicated /reveal
// endpoint, which writes a row into document_access_logs and emits a
// vault_view audit event so privileged access is always traceable.

function vaultMetaRow(row: any) {
  let username: string | null = null;
  let url: string | null = null;
  let hasPassword = false;
  let hasNotes = false;
  if (typeof row.encrypted_body === "string" && row.encrypted_body.length > 0) {
    try {
      const body = decryptVaultBody(row.encrypted_body);
      username = body.username?.trim() || null;
      url = body.url?.trim() || null;
      hasPassword = !!body.password && body.password.length > 0;
      hasNotes = !!body.notes && body.notes.trim().length > 0;
    } catch (err) {
      logger.error({ err, vaultItemId: row.id }, "Failed to decrypt vault metadata");
    }
  }
  return {
    id: row.id,
    clientId: row.client_id,
    title: row.title,
    type: row.type,
    visibility: row.visibility,
    username,
    url,
    hasPassword,
    hasNotes,
    lastAccessedBy: row.last_accessed_by ?? null,
    lastAccessedAt: iso(row.last_accessed_at) ?? null,
    updatedAt: iso(row.updated_at) ?? today(),
  };
}

async function loadVaultItem(itemId: string, clientId: string) {
  const result = await pool.query(
    `select vi.*, u.name as last_accessed_by, dal.created_at as last_accessed_at
     from vault_items vi
     left join portal_users u on u.id = vi.last_accessed_by_id
     left join lateral (
       select created_at from document_access_logs
       where vault_item_id = vi.id and action = 'view'
       order by created_at desc limit 1
     ) dal on true
     where vi.id = $1 and vi.client_id = $2`,
    [itemId, clientId],
  );
  return result.rows[0] ?? null;
}

router.get("/clients/:id/vault", async (req: AuthedRequest, res) => {
  const params = api.ListClientVaultItemsParams.parse(req.params);
  const user = req.portalUser!;
  const allowed = await canDbWithOverride(user.companyId, user.id, user.role, "vault", "view");
  if (!allowed) { res.status(403).json({ message: "Forbidden" }); return; }
  const result = await pool.query(
    `select vi.*, u.name as last_accessed_by, dal.created_at as last_accessed_at
     from vault_items vi
     left join portal_users u on u.id = vi.last_accessed_by_id
     left join lateral (
       select created_at from document_access_logs
       where vault_item_id = vi.id and action = 'view'
       order by created_at desc limit 1
     ) dal on true
     where vi.client_id = $1 order by vi.updated_at desc`,
    [params.id],
  );
  const visible = result.rows.filter((item) => visibleTo(user.role, item.visibility));
  res.json(visible.map(vaultMetaRow));
});

router.post("/clients/:id/vault", async (req: AuthedRequest, res) => {
  const params = api.CreateClientVaultItemParams.parse(req.params);
  const body = api.CreateClientVaultItemBody.parse(req.body);
  const user = req.portalUser!;
  const allowed = await canDbWithOverride(user.companyId, user.id, user.role, "vault", "add");
  if (!allowed) { res.status(403).json({ message: "Forbidden" }); return; }
  if (!visibleTo(user.role, body.visibility)) {
    res.status(403).json({ message: "Cannot create an entry with visibility you cannot read" });
    return;
  }
  const clientCheck = await pool.query("select 1 from clients where id = $1", [params.id]);
  if (clientCheck.rowCount === 0) { res.status(404).json({ message: "Client not found" }); return; }
  const title = body.title.trim();
  if (!title) { res.status(400).json({ message: "Title is required" }); return; }
  const payload: VaultBody = {
    password: body.password ?? undefined,
    username: body.username ?? undefined,
    url: body.url ?? undefined,
    notes: body.notes ?? undefined,
  };
  const itemId = id("v");
  const encrypted = encryptVaultBody(payload);
  await pool.query(
    "insert into vault_items (id, client_id, title, type, visibility, encrypted_body) values ($1,$2,$3,$4,$5,$6)",
    [itemId, params.id, title, body.type, body.visibility, encrypted],
  );
  await audit(
    user.id,
    "vault_create",
    "vault",
    itemId,
    `${user.name} added vault entry "${title}"`,
    { clientId: params.id, type: body.type, visibility: body.visibility },
  );
  void evaluateBadgesForUser(user.id, { triggers: ["vault_items_added_total"] });
  const row = await loadVaultItem(itemId, params.id);
  res.status(201).json(vaultMetaRow(row));
});

router.patch("/clients/:id/vault/:itemId", async (req: AuthedRequest, res) => {
  const params = api.UpdateClientVaultItemParams.parse(req.params);
  const clientId = params.id;
  const itemId = params.itemId;
  const user = req.portalUser!;
  const allowed = await canDbWithOverride(user.companyId, user.id, user.role, "vault", "edit");
  if (!allowed) { res.status(403).json({ message: "Forbidden" }); return; }
  const existing = await loadVaultItem(itemId, clientId);
  if (!existing) { res.status(404).json({ message: "Vault item not found" }); return; }
  if (!visibleTo(user.role, existing.visibility)) { res.status(403).json({ message: "Forbidden" }); return; }
  const body = api.UpdateClientVaultItemBody.parse(req.body);
  if (body.visibility && !visibleTo(user.role, body.visibility)) {
    res.status(403).json({ message: "Cannot set visibility you cannot read" });
    return;
  }
  const current = (() => {
    try { return decryptVaultBody(existing.encrypted_body); } catch { return {} as VaultBody; }
  })();
  const merged: VaultBody = {
    password: body.password !== undefined ? (body.password ?? undefined) : current.password,
    username: body.username !== undefined ? (body.username ?? undefined) : current.username,
    url: body.url !== undefined ? (body.url ?? undefined) : current.url,
    notes: body.notes !== undefined ? (body.notes ?? undefined) : current.notes,
  };
  const newTitle = body.title !== undefined ? body.title.trim() : existing.title;
  if (!newTitle) { res.status(400).json({ message: "Title is required" }); return; }
  const newType = body.type ?? existing.type;
  const newVisibility = body.visibility ?? existing.visibility;
  await pool.query(
    "update vault_items set title = $1, type = $2, visibility = $3, encrypted_body = $4, updated_at = now() where id = $5",
    [newTitle, newType, newVisibility, encryptVaultBody(merged), itemId],
  );
  await audit(
    user.id,
    "vault_update",
    "vault",
    itemId,
    `${user.name} updated vault entry "${newTitle}"`,
    { clientId },
  );
  const row = await loadVaultItem(itemId, clientId);
  res.json(vaultMetaRow(row));
});

router.delete("/clients/:id/vault/:itemId", async (req: AuthedRequest, res) => {
  const params = api.DeleteClientVaultItemParams.parse(req.params);
  const clientId = params.id;
  const itemId = params.itemId;
  const user = req.portalUser!;
  const allowed = await canDbWithOverride(user.companyId, user.id, user.role, "vault", "delete");
  if (!allowed) { res.status(403).json({ message: "Forbidden" }); return; }
  const existing = await loadVaultItem(itemId, clientId);
  if (!existing) { res.status(404).end(); return; }
  if (!visibleTo(user.role, existing.visibility)) { res.status(403).json({ message: "Forbidden" }); return; }
  await pool.query("delete from document_access_logs where vault_item_id = $1", [itemId]);
  await pool.query("delete from vault_items where id = $1", [itemId]);
  await audit(
    user.id,
    "vault_delete",
    "vault",
    itemId,
    `${user.name} deleted vault entry "${existing.title}"`,
    { clientId },
  );
  res.status(204).end();
});

router.post("/clients/:id/vault/:itemId/reveal", async (req: AuthedRequest, res) => {
  const params = api.RevealClientVaultItemParams.parse(req.params);
  const clientId = params.id;
  const itemId = params.itemId;
  const user = req.portalUser!;
  const allowed = await canDbWithOverride(user.companyId, user.id, user.role, "vault", "view");
  if (!allowed) { res.status(403).json({ message: "Forbidden" }); return; }
  const existing = await loadVaultItem(itemId, clientId);
  if (!existing) { res.status(404).json({ message: "Vault item not found" }); return; }
  if (!visibleTo(user.role, existing.visibility)) { res.status(403).json({ message: "Forbidden" }); return; }
  const reasonRaw = typeof req.body?.reason === "string" ? req.body.reason.trim() : "";
  const reason = reasonRaw.slice(0, 280);
  let body: VaultBody;
  try {
    body = decryptVaultBody(existing.encrypted_body);
  } catch (err) {
    logger.error({ err, vaultItemId: itemId }, "Vault decrypt failed");
    res.status(500).json({ message: "Could not decrypt vault entry" });
    return;
  }
  await pool.query("update vault_items set last_accessed_by_id = $1 where id = $2", [user.id, itemId]);
  await pool.query(
    "insert into document_access_logs (id, actor_id, vault_item_id, action) values ($1,$2,$3,'view')",
    [id("dal"), user.id, itemId],
  );
  await audit(
    user.id,
    "vault_view",
    "vault",
    itemId,
    `${user.name} revealed vault entry "${existing.title}"${reason ? ` (reason: ${reason})` : ""}`,
    { clientId, reason: reason || null },
  );
  res.json({
    id: itemId,
    password: body.password ?? null,
    username: body.username ?? null,
    url: body.url ?? null,
    notes: body.notes ?? null,
  });
});

router.get("/permissions/me/can", async (req: AuthedRequest, res) => {
  const user = req.portalUser!;
  const feature = req.query.feature as string;
  const action = req.query.action as string;
  if (!feature || !action) { res.status(400).json({ message: "feature and action query params required" }); return; }
  const allowed = await canDbWithOverride(user.companyId, user.id, user.role, feature, action);
  res.json({ allowed });
});

router.get("/permissions/features", async (_req, res) => {
  const result = await pool.query("select id, key, name, description, category from features order by category, name");
  res.json(result.rows.map((r) => ({ id: r.id, key: r.key, name: r.name, description: r.description, category: r.category })));
});

router.get("/permissions/roles/:role", requirePermission("manage_users"), async (req: AuthedRequest, res) => {
  const { role } = req.params;
  // Match the effective tenant tenantClient set the GUC to: a Global Super
  // Admin browsing another company via company-code switch has
  // gsaTargetCompanyId set; everyone else falls back to their home tenant.
  const companyId = req.gsaTargetCompanyId ?? req.portalUser!.companyId;
  // Tenant scoping: role_permissions is per-tenant (RLS enforces this too,
  // but we filter explicitly so a stale request without a GUC fails closed
  // rather than returning another tenant's rows).
  const result = await pool.query(
    `select feature_key as "featureKey", action, allowed from role_permissions where role = $1 and company_id = $2`,
    [role, companyId]
  );
  res.json(result.rows);
});

router.put("/permissions/roles/:role", requirePermission("manage_users"), async (req: AuthedRequest, res) => {
  const role = req.params.role as string;
  // Use the same effective tenant the GUC was set to (see GET handler).
  const companyId = req.gsaTargetCompanyId ?? req.portalUser!.companyId;
  const rawEntries: { featureKey: string; action: string; allowed: boolean }[] = req.body;
  if (!Array.isArray(rawEntries)) { res.status(400).json({ message: "Expected array" }); return; }
  // Task #200: silently drop incoming rows that target N/A cells. The UI
  // already hides them, so this catches replay/forged requests rather
  // than legitimate admin actions.
  const { kept: entries, dropped } = stripNaEntries(rawEntries);
  if (dropped.length > 0) {
    req.log.warn({ role, dropped: dropped.length }, "permissions.role.na_entries_dropped");
  }
  // Upsert per-tenant. The original code only did UPDATE on a global table,
  // which (a) silently no-op'd when the row was missing for this tenant and
  // (b) clobbered other tenants' rows when the row existed globally. Insert
  // missing rows explicitly so admins can toggle a feature their tenant has
  // never customized before, and scope EVERY write to their company_id.
  for (const entry of entries) {
    const rowId = `rp-${companyId}-${role}-${entry.featureKey}-${entry.action}`;
    await pool.query(
      `insert into role_permissions (id, company_id, role, feature_key, action, allowed)
       values ($1, $2, $3, $4, $5, $6)
       on conflict (company_id, role, feature_key, action)
       do update set allowed = excluded.allowed`,
      [rowId, companyId, role, entry.featureKey, entry.action, entry.allowed]
    );
  }
  invalidatePermCache(companyId);
  await audit(req.portalUser!.id, "permission_update", "role", role, `${req.portalUser!.name} updated permissions for role ${role}`);
  const result = await pool.query(
    `select feature_key as "featureKey", action, allowed from role_permissions where role = $1 and company_id = $2`,
    [role, companyId]
  );
  res.json(result.rows);
});

router.get("/permissions/users/:userId", requirePermission("manage_users"), async (req: AuthedRequest, res) => {
  const { userId } = req.params;
  const result = await pool.query(
    `select feature_key as "featureKey", action, allowed from user_permission_overrides where user_id = $1`,
    [userId]
  );
  res.json(result.rows);
});

router.put("/permissions/users/:userId", requirePermission("manage_users"), async (req: AuthedRequest, res) => {
  const userId = req.params.userId as string;
  const rawEntries: { featureKey: string; action: string; allowed: boolean }[] = req.body;
  if (!Array.isArray(rawEntries)) { res.status(400).json({ message: "Expected array" }); return; }
  // Task #200: drop N/A overrides server-side as a defense-in-depth.
  const { kept: entries, dropped } = stripNaEntries(rawEntries);
  if (dropped.length > 0) {
    req.log.warn({ userId, dropped: dropped.length }, "permissions.user.na_entries_dropped");
  }
  await pool.query("delete from user_permission_overrides where user_id = $1", [userId]);
  for (const entry of entries) {
    await pool.query(
      "insert into user_permission_overrides (id, user_id, feature_key, action, allowed) values ($1,$2,$3,$4,$5) on conflict (user_id, feature_key, action) do update set allowed = excluded.allowed",
      [id("upo"), userId, entry.featureKey, entry.action, entry.allowed]
    );
  }
  await audit(req.portalUser!.id, "permission_override", "user", userId, `${req.portalUser!.name} updated permission overrides for user ${userId}`);
  if (userId !== req.portalUser!.id) {
    await createNotification({
      recipients: { userId },
      category: "system",
      title: "Your permissions were updated",
      body: `${req.portalUser!.name} updated your individual permission overrides.`,
      type: "user",
      entityType: "user",
      entityId: userId,
      link: "/profile",
    });
  }
  const result = await pool.query(
    `select feature_key as "featureKey", action, allowed from user_permission_overrides where user_id = $1`,
    [userId]
  );
  res.json(result.rows);
});

// ============================================================
// Public profile system (Task #60)
// ============================================================

const DEFAULT_PROFILE_SETTINGS = {
  enabled: true,
  statVisibility: {
    ticketsClosed: true,
    activeTickets: true,
    completedTickets: true,
    totalTimeWorked: false,
    totalAssignedAssets: true,
    avgResolutionTime: false,
  } as Record<string, boolean>,
};

type ProfileSettings = typeof DEFAULT_PROFILE_SETTINGS;

const EDITABLE_PROFILE_FIELDS = ["jobTitle", "bio", "skills", "contactPhone", "contactLinks"] as const;
const HIDEABLE_PROFILE_FIELDS = ["jobTitle", "bio", "skills", "contactPhone", "contactLinks", "department", "email"] as const;
const STAT_KEYS = ["ticketsClosed", "activeTickets", "completedTickets", "totalTimeWorked", "totalAssignedAssets", "avgResolutionTime"] as const;
type StatKey = typeof STAT_KEYS[number];

async function getProfileSettings(): Promise<ProfileSettings> {
  const r = await pool.query("select value from system_settings where key = 'profile_settings'");
  const stored = (r.rows[0]?.value ?? {}) as Partial<ProfileSettings>;
  return {
    enabled: stored.enabled ?? DEFAULT_PROFILE_SETTINGS.enabled,
    statVisibility: { ...DEFAULT_PROFILE_SETTINGS.statVisibility, ...(stored.statVisibility ?? {}) },
  };
}

type RoleProfilePerms = {
  role: string;
  canEditOwn: boolean;
  canViewHiddenStats: boolean;
  canAppearOnLeaderboard: boolean;
  canExportReport: boolean;
};

async function getRoleProfilePerms(): Promise<Record<string, RoleProfilePerms>> {
  const r = await pool.query<RoleProfilePerms & { can_edit_own: boolean; can_view_hidden_stats: boolean; can_appear_on_leaderboard: boolean; can_export_report: boolean }>(
    `select role,
            can_edit_own as "canEditOwn",
            can_view_hidden_stats as "canViewHiddenStats",
            can_appear_on_leaderboard as "canAppearOnLeaderboard",
            can_export_report as "canExportReport"
     from role_profile_permissions`,
  );
  const out: Record<string, RoleProfilePerms> = {};
  for (const row of r.rows) {
    out[row.role] = {
      role: row.role,
      canEditOwn: !!row.canEditOwn,
      canViewHiddenStats: !!row.canViewHiddenStats,
      canAppearOnLeaderboard: !!row.canAppearOnLeaderboard,
      canExportReport: !!row.canExportReport,
    };
  }
  // Super admin is always implicitly full-access regardless of table state.
  if (!out.super_admin) {
    out.super_admin = { role: "super_admin", canEditOwn: true, canViewHiddenStats: true, canAppearOnLeaderboard: true, canExportReport: true };
  } else {
    out.super_admin = { ...out.super_admin, canEditOwn: true, canViewHiddenStats: true, canAppearOnLeaderboard: true, canExportReport: true };
  }
  return out;
}

async function getUserProfileOverride(userId: string) {
  const r = await pool.query<{ public_enabled: boolean | null; field_overrides: Record<string, "visible" | "hidden">; admin_notes: string }>(
    `select public_enabled, field_overrides, admin_notes from user_profile_overrides where user_id = $1`,
    [userId],
  );
  if (r.rows.length === 0) return null;
  return {
    publicEnabled: r.rows[0].public_enabled,
    fieldOverrides: r.rows[0].field_overrides ?? {},
    adminNotes: r.rows[0].admin_notes ?? "",
  };
}

async function profileAudit(opts: {
  actorId: string;
  actorRole: string;
  targetUserId: string | null;
  scope: string;
  field: string;
  oldValue: unknown;
  newValue: unknown;
  summary: string;
}) {
  await pool.query(
    `insert into profile_audit_log (id, actor_id, actor_role, target_user_id, scope, field, old_value, new_value, summary)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
    [
      id("paud"),
      opts.actorId,
      opts.actorRole,
      opts.targetUserId,
      opts.scope,
      opts.field,
      opts.oldValue == null ? null : (typeof opts.oldValue === "string" ? opts.oldValue : JSON.stringify(opts.oldValue)),
      opts.newValue == null ? null : (typeof opts.newValue === "string" ? opts.newValue : JSON.stringify(opts.newValue)),
      opts.summary,
    ],
  );
}

interface ProfileUserRow {
  id: string;
  clerk_id: string | null;
  name: string;
  email: string;
  role: string;
  department: string | null;
  manager_id: string | null;
  status: string;
  last_login_at: Date | string | null;
  last_seen_at: Date | string | null;
  pto_balance_hours: number | string | null;
  avatar_url: string | null;
  job_title: string | null;
  bio: string | null;
  skills: string[] | null;
  contact_phone: string | null;
  contact_links: { label: string; url: string }[] | null;
  profile_visibility: Record<string, "visible" | "hidden"> | null;
  created_at: Date | string | null;
}

const PROFILE_FIELD_TO_COLUMN = {
  jobTitle: "job_title",
  bio: "bio",
  skills: "skills",
  contactPhone: "contact_phone",
  contactLinks: "contact_links",
} as const satisfies Record<typeof EDITABLE_PROFILE_FIELDS[number], keyof ProfileUserRow>;

async function loadProfileUser(userId: string): Promise<ProfileUserRow | null> {
  const r = await pool.query<ProfileUserRow>(
    `select id, clerk_id, name, email, role, department, manager_id, status,
            last_login_at, last_seen_at, pto_balance_hours, avatar_url,
            job_title, bio, skills, contact_phone, contact_links, profile_visibility, created_at
     from portal_users where id = $1`,
    [userId],
  );
  if (r.rows.length === 0) return null;
  return r.rows[0];
}

interface InternalProfileDetails {
  activeAssignedTickets: Array<{ id: string; title: string; status: string; priority: string; clientName: string | null; updatedAt: string | null }>;
  recentWorkSessions: Array<{ id: string; ticketId: string; ticketTitle: string; startedAt: string; stoppedAt: string | null; durationMinutes: number | null }>;
  assignedTasks: Array<{ id: string; title: string; status: string; priority: string; dueDate: string | null; clientName: string | null; ticketId: string | null }>;
  weeklyHours: number;
  monthlyHours: number;
}

async function computeInternalProfileDetails(userId: string): Promise<InternalProfileDetails> {
  const [activeTix, recentSess, tasks, weekly, monthly] = await Promise.all([
    pool.query<{ id: string; title: string; status: string; priority: string; client_name: string | null; updated_at: Date | string | null }>(
      `select t.id, t.title, t.status, t.priority,
              c.name as client_name,
              t.updated_at
       from tickets t
       left join clients c on c.id = t.client_id
       where t.assigned_to_id = $1 and t.status not in ('Closed','Resolved','Cancelled')
       order by case t.priority when 'Critical' then 0 when 'High' then 1 when 'Medium' then 2 else 3 end,
                t.updated_at desc nulls last
       limit 25`,
      [userId],
    ),
    pool.query<{ id: string; ticket_id: string; ticket_title: string; started_at: Date | string; stopped_at: Date | string | null; duration_minutes: number | null }>(
      `select s.id, s.ticket_id, t.title as ticket_title, s.started_at, s.stopped_at,
              case when s.stopped_at is null then null
                   else floor(extract(epoch from (s.stopped_at - s.started_at)) / 60)::int end as duration_minutes
       from ticket_work_sessions s
       join tickets t on t.id = s.ticket_id
       where s.user_id = $1
       order by s.started_at desc
       limit 10`,
      [userId],
    ),
    pool.query<{ id: string; title: string; status: string; priority: string; due_date: Date | string | null; client_name: string | null; ticket_id: string | null }>(
      `select t.id, t.title, t.status, t.priority, t.due_date, c.name as client_name, t.ticket_id
       from tasks t
       left join clients c on c.id = t.client_id
       where (t.assigned_to_id = $1 or t.assigned_role = (select role from portal_users where id = $1))
         and t.status not in ('Completed','Cancelled')
       order by case t.priority when 'Critical' then 0 when 'High' then 1 when 'Medium' then 2 else 3 end,
                t.due_date asc nulls last
       limit 25`,
      [userId],
    ),
    pool.query<{ minutes: number | string | null }>(
      `select coalesce(sum(extract(epoch from (coalesce(stopped_at, now()) - started_at)) / 60), 0)::int as minutes
       from ticket_work_sessions
       where user_id = $1 and started_at >= now() - interval '7 days'`,
      [userId],
    ),
    pool.query<{ minutes: number | string | null }>(
      `select coalesce(sum(extract(epoch from (coalesce(stopped_at, now()) - started_at)) / 60), 0)::int as minutes
       from ticket_work_sessions
       where user_id = $1 and started_at >= now() - interval '30 days'`,
      [userId],
    ),
  ]);
  return {
    activeAssignedTickets: activeTix.rows.map((r) => ({
      id: r.id,
      title: r.title,
      status: r.status,
      priority: r.priority,
      clientName: r.client_name,
      updatedAt: iso(r.updated_at),
    })),
    recentWorkSessions: recentSess.rows.map((r) => ({
      id: r.id,
      ticketId: r.ticket_id,
      ticketTitle: r.ticket_title,
      startedAt: iso(r.started_at) ?? "",
      stoppedAt: iso(r.stopped_at),
      durationMinutes: r.duration_minutes ?? null,
    })),
    assignedTasks: tasks.rows.map((r) => ({
      id: r.id,
      title: r.title,
      status: r.status,
      priority: r.priority,
      dueDate: iso(r.due_date),
      clientName: r.client_name,
      ticketId: r.ticket_id,
    })),
    weeklyHours: Math.round((Number(weekly.rows[0]?.minutes ?? 0) / 60) * 10) / 10,
    monthlyHours: Math.round((Number(monthly.rows[0]?.minutes ?? 0) / 60) * 10) / 10,
  };
}

async function computeUserStats(userId: string) {
  const [tickets, work, assets] = await Promise.all([
    pool.query(
      `select
         (select count(*)::int from tickets where assigned_to_id = $1 and status in ('Closed','Resolved')) as tickets_closed,
         (select count(*)::int from tickets where assigned_to_id = $1 and status not in ('Closed','Resolved','Cancelled')) as active_tickets,
         (select count(*)::int from tickets where assigned_to_id = $1 and status = 'Closed') as completed_tickets,
         (select avg(extract(epoch from (resolved_at - created_at)) / 3600) from tickets where assigned_to_id = $1 and resolved_at is not null) as avg_resolution_hours`,
      [userId],
    ),
    pool.query<{ total_minutes: number | null }>(
      `select coalesce(sum(extract(epoch from (coalesce(stopped_at, now()) - started_at)) / 60), 0)::int as total_minutes
       from ticket_work_sessions where user_id = $1`,
      [userId],
    ),
    pool.query<{ total_assigned: number }>(
      `select count(*)::int as total_assigned from assets where assigned_user_id = $1`,
      [userId],
    ),
  ]);
  const t = tickets.rows[0] ?? {};
  return {
    ticketsClosed: Number(t.tickets_closed ?? 0),
    activeTickets: Number(t.active_tickets ?? 0),
    completedTickets: Number(t.completed_tickets ?? 0),
    totalTimeWorkedMinutes: Number(work.rows[0]?.total_minutes ?? 0),
    totalAssignedAssets: Number(assets.rows[0]?.total_assigned ?? 0),
    avgResolutionHours: t.avg_resolution_hours == null ? null : Number(t.avg_resolution_hours),
  };
}

function effectiveFieldVisibility(field: string, ownVisibility: Record<string, "hidden" | "visible">, override: Record<string, "visible" | "hidden"> | undefined): "visible" | "hidden" {
  if (override && override[field]) return override[field];
  if (ownVisibility[field] === "hidden") return "hidden";
  return "visible";
}

function isProfileVisibleToViewer(opts: {
  viewerId: string;
  viewerRole: string;
  targetUserId: string;
  globalEnabled: boolean;
  override: Awaited<ReturnType<typeof getUserProfileOverride>>;
}): { visible: boolean; reason?: string } {
  // Always allow viewing your own profile and admin/manager always can.
  if (opts.viewerId === opts.targetUserId) return { visible: true };
  if (opts.viewerRole === "super_admin" || opts.viewerRole === "admin" || opts.viewerRole === "manager") return { visible: true };
  // Per-user override wins over global toggle.
  if (opts.override?.publicEnabled === false) return { visible: false, reason: "disabled_by_admin" };
  if (opts.override?.publicEnabled === true) return { visible: true };
  if (!opts.globalEnabled) return { visible: false, reason: "disabled_globally" };
  return { visible: true };
}

router.get("/profile-settings", async (_req: AuthedRequest, res) => {
  const [settings, rolePerms] = await Promise.all([getProfileSettings(), getRoleProfilePerms()]);
  res.json({ settings, rolePerms: Object.values(rolePerms) });
});

router.patch("/admin/profile-settings", requirePermission("manage_users"), async (req: AuthedRequest, res) => {
  const actor = req.portalUser!;
  const body = req.body as { enabled?: boolean; statVisibility?: Record<string, boolean> };
  const prev = await getProfileSettings();
  const next: ProfileSettings = {
    enabled: typeof body.enabled === "boolean" ? body.enabled : prev.enabled,
    statVisibility: { ...prev.statVisibility, ...(body.statVisibility ?? {}) },
  };
  await pool.query(
    `insert into system_settings (key, value, updated_at) values ('profile_settings', $1::jsonb, now())
     on conflict (company_id, key) do update set value = excluded.value, updated_at = now()`,
    [JSON.stringify(next)],
  );
  if (prev.enabled !== next.enabled) {
    await profileAudit({
      actorId: actor.id, actorRole: actor.role, targetUserId: null, scope: "global",
      field: "enabled", oldValue: prev.enabled, newValue: next.enabled,
      summary: `${actor.name} ${next.enabled ? "enabled" : "disabled"} public profiles globally`,
    });
  }
  for (const k of STAT_KEYS) {
    if (prev.statVisibility[k] !== next.statVisibility[k]) {
      await profileAudit({
        actorId: actor.id, actorRole: actor.role, targetUserId: null, scope: "global",
        field: `statVisibility.${k}`, oldValue: prev.statVisibility[k], newValue: next.statVisibility[k],
        summary: `${actor.name} ${next.statVisibility[k] ? "showed" : "hid"} stat "${k}" on public profiles`,
      });
    }
  }
  res.json(next);
});

router.patch("/admin/profile-permissions/:role", requirePermission("manage_users"), async (req: AuthedRequest, res) => {
  const actor = req.portalUser!;
  const role = String(req.params.role);
  if (role === "super_admin") { res.status(400).json({ message: "super_admin permissions are fixed" }); return; }
  const body = req.body as Partial<RoleProfilePerms>;
  const prevRow = (await getRoleProfilePerms())[role];
  await pool.query(
    `insert into role_profile_permissions (role, can_edit_own, can_view_hidden_stats, can_appear_on_leaderboard, can_export_report, updated_at)
     values ($1,$2,$3,$4,$5, now())
     on conflict (company_id, role) do update set
       can_edit_own = excluded.can_edit_own,
       can_view_hidden_stats = excluded.can_view_hidden_stats,
       can_appear_on_leaderboard = excluded.can_appear_on_leaderboard,
       can_export_report = excluded.can_export_report,
       updated_at = now()`,
    [
      role,
      body.canEditOwn ?? prevRow?.canEditOwn ?? true,
      body.canViewHiddenStats ?? prevRow?.canViewHiddenStats ?? false,
      body.canAppearOnLeaderboard ?? prevRow?.canAppearOnLeaderboard ?? true,
      body.canExportReport ?? prevRow?.canExportReport ?? false,
    ],
  );
  const nextRow = (await getRoleProfilePerms())[role];
  if (prevRow) {
    for (const key of ["canEditOwn", "canViewHiddenStats", "canAppearOnLeaderboard", "canExportReport"] as const) {
      if (prevRow[key] !== nextRow[key]) {
        await profileAudit({
          actorId: actor.id, actorRole: actor.role, targetUserId: null, scope: "role_perm",
          field: `${role}.${key}`, oldValue: prevRow[key], newValue: nextRow[key],
          summary: `${actor.name} changed ${role}.${key} to ${nextRow[key]}`,
        });
      }
    }
  }
  res.json(nextRow);
});

router.get("/admin/profile-overrides/:userId", requirePermission("manage_users"), async (req: AuthedRequest, res) => {
  const userId = String(req.params.userId);
  const override = await getUserProfileOverride(userId);
  res.json(
    override ?? {
      userId,
      publicEnabled: null,
      fieldOverrides: {},
      adminNotes: "",
    },
  );
});

router.patch("/admin/profile-overrides/:userId", requirePermission("manage_users"), async (req: AuthedRequest, res) => {
  const actor = req.portalUser!;
  const targetUserId = String(req.params.userId);
  const body = req.body as { publicEnabled?: boolean | null; fieldOverrides?: Record<string, "visible" | "hidden">; adminNotes?: string };
  const prev = await getUserProfileOverride(targetUserId);
  const nextOverrides = body.fieldOverrides ?? prev?.fieldOverrides ?? {};
  const cleanOverrides: Record<string, "visible" | "hidden"> = {};
  for (const [k, v] of Object.entries(nextOverrides)) {
    if ((v === "visible" || v === "hidden") && (HIDEABLE_PROFILE_FIELDS as readonly string[]).includes(k)) cleanOverrides[k] = v;
  }
  const nextPublicEnabled = body.publicEnabled === undefined ? (prev?.publicEnabled ?? null) : body.publicEnabled;
  const nextNotes = body.adminNotes ?? prev?.adminNotes ?? "";
  await pool.query(
    `insert into user_profile_overrides (user_id, public_enabled, field_overrides, admin_notes, updated_at, updated_by)
     values ($1,$2,$3::jsonb,$4, now(), $5)
     on conflict (user_id) do update set
       public_enabled = excluded.public_enabled,
       field_overrides = excluded.field_overrides,
       admin_notes = excluded.admin_notes,
       updated_at = now(),
       updated_by = excluded.updated_by`,
    [targetUserId, nextPublicEnabled, JSON.stringify(cleanOverrides), nextNotes, actor.id],
  );
  if ((prev?.publicEnabled ?? null) !== nextPublicEnabled) {
    await profileAudit({
      actorId: actor.id, actorRole: actor.role, targetUserId, scope: "user_override",
      field: "publicEnabled", oldValue: prev?.publicEnabled ?? null, newValue: nextPublicEnabled,
      summary: `${actor.name} set publicEnabled override to ${nextPublicEnabled === null ? "default" : String(nextPublicEnabled)}`,
    });
  }
  for (const f of HIDEABLE_PROFILE_FIELDS) {
    const prevV = prev?.fieldOverrides?.[f] ?? null;
    const nextV = cleanOverrides[f] ?? null;
    if (prevV !== nextV) {
      await profileAudit({
        actorId: actor.id, actorRole: actor.role, targetUserId, scope: "user_override",
        field: `fieldOverride.${f}`, oldValue: prevV, newValue: nextV,
        summary: `${actor.name} set field override "${f}" to ${nextV ?? "default"}`,
      });
    }
  }
  if ((prev?.adminNotes ?? "") !== nextNotes) {
    await profileAudit({
      actorId: actor.id, actorRole: actor.role, targetUserId, scope: "user_override",
      field: "adminNotes", oldValue: prev?.adminNotes ?? "", newValue: nextNotes,
      summary: `${actor.name} updated admin notes`,
    });
  }
  res.json(await getUserProfileOverride(targetUserId));
});

router.patch("/profile/me", async (req: AuthedRequest, res) => {
  const actor = req.portalUser!;
  const rolePerms = await getRoleProfilePerms();
  if (!rolePerms[actor.role]?.canEditOwn) {
    res.status(403).json({ message: "Your role cannot edit own profile" });
    return;
  }
  const body = req.body as Partial<{ jobTitle: string; bio: string; skills: string[]; contactPhone: string; contactLinks: { label: string; url: string }[] }>;
  const before = await loadProfileUser(actor.id);
  if (!before) { res.status(404).json({ message: "User not found" }); return; }
  const updates: string[] = [];
  const params: unknown[] = [];
  function add(col: string, value: unknown) { params.push(value); updates.push(`${col} = $${params.length}`); }
  if (body.jobTitle !== undefined) add("job_title", String(body.jobTitle).slice(0, 120));
  if (body.bio !== undefined) add("bio", String(body.bio).slice(0, 2000));
  if (body.skills !== undefined && Array.isArray(body.skills)) add("skills", JSON.stringify(body.skills.filter(Boolean).slice(0, 30).map((s) => String(s).slice(0, 40))));
  if (body.contactPhone !== undefined) add("contact_phone", String(body.contactPhone).slice(0, 40));
  if (body.contactLinks !== undefined && Array.isArray(body.contactLinks)) {
    const cleaned = body.contactLinks
      .filter((l) => l && typeof l === "object" && typeof l.url === "string" && l.url.length > 0)
      .slice(0, 10)
      .map((l) => ({ label: String(l.label ?? "").slice(0, 40), url: String(l.url).slice(0, 500) }));
    add("contact_links", JSON.stringify(cleaned));
  }
  if (updates.length === 0) { res.json(await loadProfileUser(actor.id)); return; }
  params.push(actor.id);
  await pool.query(`update portal_users set ${updates.join(", ")}, updated_at = now() where id = $${params.length}`, params);
  for (const f of EDITABLE_PROFILE_FIELDS) {
    if (body[f] === undefined) continue;
    const prevVal = before[PROFILE_FIELD_TO_COLUMN[f]] as unknown;
    const nextVal = body[f] as unknown;
    const prevStr = typeof prevVal === "string" ? prevVal : JSON.stringify(prevVal);
    const nextStr = typeof nextVal === "string" ? nextVal : JSON.stringify(nextVal);
    if (prevStr !== nextStr) {
      await profileAudit({
        actorId: actor.id, actorRole: actor.role, targetUserId: actor.id, scope: "field_edit",
        field: f, oldValue: prevVal, newValue: nextVal,
        summary: `${actor.name} updated their ${f}`,
      });
    }
  }
  // @-mention fan-out for newly-added mentions in the user's bio. The bio
  // is the only freeform-prose profile field; we don't notify on changes
  // to job_title or contact fields. Diff against the previous value so
  // re-saving doesn't re-ping mentioned teammates.
  if (body.bio !== undefined) {
    const prevTokens = extractMentions(before.bio ?? "");
    const nextTokens = extractMentions(String(body.bio));
    const added = diffMentions(prevTokens, nextTokens);
    if (added.length > 0) {
      await notifyMentions({
        body: added.map(serializeMention).join(" "),
        actorId: actor.id,
        actorName: actor.name,
        contextLabel: actor.name,
        entityType: "user",
        entityId: actor.id,
        allowedRoles: null,
      });
    }
  }
  res.json(await loadProfileUser(actor.id));
});

router.patch("/profile/me/visibility", async (req: AuthedRequest, res) => {
  const actor = req.portalUser!;
  const rolePerms = await getRoleProfilePerms();
  if (!rolePerms[actor.role]?.canEditOwn) {
    res.status(403).json({ message: "Your role cannot edit own profile visibility" });
    return;
  }
  const body = req.body as { visibility?: Record<string, "visible" | "hidden"> };
  const next: Record<string, "visible" | "hidden"> = {};
  for (const [k, v] of Object.entries(body.visibility ?? {})) {
    if ((v === "visible" || v === "hidden") && (HIDEABLE_PROFILE_FIELDS as readonly string[]).includes(k)) next[k] = v;
  }
  const before = await loadProfileUser(actor.id);
  const prev = (before?.profile_visibility ?? {}) as Record<string, "visible" | "hidden">;
  await pool.query(
    `update portal_users set profile_visibility = $1::jsonb, updated_at = now() where id = $2`,
    [JSON.stringify(next), actor.id],
  );
  for (const f of HIDEABLE_PROFILE_FIELDS) {
    const prevV = prev[f] ?? null;
    const nextV = next[f] ?? null;
    if (prevV !== nextV) {
      await profileAudit({
        actorId: actor.id, actorRole: actor.role, targetUserId: actor.id, scope: "visibility",
        field: f, oldValue: prevV, newValue: nextV,
        summary: `${actor.name} set their "${f}" visibility to ${nextV ?? "default"}`,
      });
    }
  }
  res.json({ visibility: next });
});

function buildPublicProfile(opts: {
  row: ProfileUserRow;
  stats: Awaited<ReturnType<typeof computeUserStats>>;
  settings: ProfileSettings;
  rolePerms: Record<string, RoleProfilePerms>;
  override: Awaited<ReturnType<typeof getUserProfileOverride>>;
  viewer: PortalUser;
  isInternal: boolean;
  internalDetails?: InternalProfileDetails;
}) {
  const { row, stats, settings, rolePerms, override, viewer, isInternal } = opts;
  const ownVis = (row.profile_visibility ?? {}) as Record<string, "hidden" | "visible">;
  const fieldOverrides = override?.fieldOverrides ?? undefined;
  const isSelf = viewer.id === row.id;
  const isAdminViewer = viewer.role === "super_admin" || viewer.role === "admin" || viewer.role === "manager";
  const canSeeHiddenStats = isInternal || isAdminViewer || rolePerms[viewer.role]?.canViewHiddenStats === true;

  const fieldVisibility: Record<string, "visible" | "hidden"> = {};
  for (const f of HIDEABLE_PROFILE_FIELDS) fieldVisibility[f] = effectiveFieldVisibility(f, ownVis, fieldOverrides);

  function visible(field: string): boolean {
    if (isSelf || isAdminViewer || isInternal) return true;
    return fieldVisibility[field] !== "hidden";
  }

  const lastSeenAt = iso(row.last_seen_at);
  const isOnline = lastSeenAt ? Date.now() - new Date(lastSeenAt).getTime() < 5 * 60 * 1000 : false;

  const baseStats: Record<StatKey, number | null> = {
    ticketsClosed: stats.ticketsClosed,
    activeTickets: stats.activeTickets,
    completedTickets: stats.completedTickets,
    totalTimeWorked: stats.totalTimeWorkedMinutes,
    totalAssignedAssets: stats.totalAssignedAssets,
    avgResolutionTime: stats.avgResolutionHours,
  };
  const statsOut: Record<string, number | null> = {};
  for (const k of STAT_KEYS) {
    const showInPublic = settings.statVisibility[k] !== false;
    if (showInPublic || canSeeHiddenStats) statsOut[k] = baseStats[k];
  }

  const out: Record<string, unknown> = {
    id: row.id,
    name: row.name,
    role: row.role,
    avatarUrl: row.avatar_url ?? null,
    isOnline,
    lastSeenAt,
    createdAt: iso(row.created_at),
    publicEnabledOverride: override?.publicEnabled ?? null,
    fieldVisibility,
    stats: statsOut,
    statVisibilitySettings: settings.statVisibility,
  };
  if (visible("jobTitle")) out.jobTitle = row.job_title ?? "";
  if (visible("department")) out.department = row.department;
  if (visible("email")) out.email = row.email;
  if (visible("bio")) out.bio = row.bio ?? "";
  if (visible("skills")) out.skills = row.skills ?? [];
  if (visible("contactPhone")) out.contactPhone = row.contact_phone ?? "";
  if (visible("contactLinks")) out.contactLinks = row.contact_links ?? [];
  if (isInternal) {
    // adminNotes is a private admin-facing field; never reveal to the target
    // user themselves, only to actual admin/manager viewers.
    if (isAdminViewer && !isSelf) out.adminNotes = override?.adminNotes ?? "";
    out.managerId = row.manager_id ?? null;
    out.status = row.status;
    out.ptoBalanceHours = Number(row.pto_balance_hours ?? 0);
    if (opts.internalDetails) {
      out.activeAssignedTickets = opts.internalDetails.activeAssignedTickets;
      out.recentWorkSessions = opts.internalDetails.recentWorkSessions;
      out.assignedTasks = opts.internalDetails.assignedTasks;
      out.weeklyHours = opts.internalDetails.weeklyHours;
      out.monthlyHours = opts.internalDetails.monthlyHours;
    }
  }
  return out;
}

router.get("/users/:userId/profile", async (req: AuthedRequest, res) => {
  const viewer = req.portalUser!;
  const userId = String(req.params.userId);
  const [row, settings, rolePerms, override] = await Promise.all([
    loadProfileUser(userId),
    getProfileSettings(),
    getRoleProfilePerms(),
    getUserProfileOverride(userId),
  ]);
  if (!row) { res.status(404).json({ message: "User not found" }); return; }
  const visibility = isProfileVisibleToViewer({
    viewerId: viewer.id, viewerRole: viewer.role, targetUserId: userId,
    globalEnabled: settings.enabled, override,
  });
  if (!visibility.visible) {
    res.status(403).json({ message: "Profile is not publicly visible", reason: visibility.reason });
    return;
  }
  const stats = await computeUserStats(userId);
  res.json(buildPublicProfile({ row, stats, settings, rolePerms, override, viewer, isInternal: false }));
});

router.get("/users/:userId/profile/internal", async (req: AuthedRequest, res) => {
  const viewer = req.portalUser!;
  const userId = String(req.params.userId);
  // Internal view is the admin/manager-only mode that surfaces additional
  // privileged context (manager id, PTO balance, status, admin notes when the
  // viewer is admin). Self does NOT get internal mode — the user's own page
  // already exposes everything they're entitled to via the regular profile.
  const isAdminish = viewer.role === "super_admin" || viewer.role === "admin" || viewer.role === "manager";
  if (!isAdminish) { res.status(403).json({ message: "Internal profile view requires admin or manager role" }); return; }
  const [row, settings, rolePerms, override] = await Promise.all([
    loadProfileUser(userId),
    getProfileSettings(),
    getRoleProfilePerms(),
    getUserProfileOverride(userId),
  ]);
  if (!row) { res.status(404).json({ message: "User not found" }); return; }
  const [stats, internalDetails] = await Promise.all([
    computeUserStats(userId),
    computeInternalProfileDetails(userId),
  ]);
  res.json(buildPublicProfile({ row, stats, settings, rolePerms, override, viewer, isInternal: true, internalDetails }));
});

router.get("/users/:userId/preview", async (req: AuthedRequest, res) => {
  const viewer = req.portalUser!;
  const userId = String(req.params.userId);
  const [row, settings, rolePerms, override] = await Promise.all([
    loadProfileUser(userId),
    getProfileSettings(),
    getRoleProfilePerms(),
    getUserProfileOverride(userId),
  ]);
  if (!row) { res.status(404).json({ message: "User not found" }); return; }
  const visibility = isProfileVisibleToViewer({
    viewerId: viewer.id, viewerRole: viewer.role, targetUserId: userId,
    globalEnabled: settings.enabled, override,
  });
  // Always expose the bare-minimum identity even when the public profile is
  // disabled so chrome (avatars, names) can still render — the hover card UI
  // itself displays a "profile hidden" state in that case.
  const lastSeenAt = iso(row.last_seen_at);
  const isOnline = lastSeenAt ? Date.now() - new Date(lastSeenAt).getTime() < 5 * 60 * 1000 : false;
  // Lightweight stats from a single round-trip.
  const t = await pool.query<{ tickets_closed: number; active_tickets: number; clocked_in: boolean }>(
    `select
       (select count(*)::int from tickets where assigned_to_id = $1 and status in ('Closed','Resolved')) as tickets_closed,
       (select count(*)::int from tickets where assigned_to_id = $1 and status not in ('Closed','Resolved','Cancelled')) as active_tickets,
       exists(select 1 from time_entries where user_id = $1 and clock_out_at is null) as clocked_in`,
    [userId],
  );
  const ownVis = (row.profile_visibility ?? {}) as Record<string, "hidden" | "visible">;
  const fieldOverrides = override?.fieldOverrides ?? undefined;
  const isSelf = viewer.id === row.id;
  const isAdminViewer = viewer.role === "super_admin" || viewer.role === "admin" || viewer.role === "manager";
  // When the public profile is OFF and the viewer is neither self nor admin,
  // only emit the bare-minimum identity (id/name/role/avatar/online flags).
  // Department, job title and stats are profile-level data that a hidden
  // profile must not leak through the hover-card endpoint.
  const allowProfileData = visibility.visible || isSelf || isAdminViewer;
  const canSeeHiddenStats = isAdminViewer || rolePerms[viewer.role]?.canViewHiddenStats === true;
  const showStat = (k: StatKey) => allowProfileData && (settings.statVisibility[k] !== false || canSeeHiddenStats);
  const visibleField = (f: string) =>
    allowProfileData &&
    (isSelf || isAdminViewer || effectiveFieldVisibility(f, ownVis, fieldOverrides) !== "hidden");
  res.json({
    id: row.id,
    name: row.name,
    role: row.role,
    department: visibleField("department") ? row.department : null,
    jobTitle: visibleField("jobTitle") ? (row.job_title ?? "") : null,
    avatarUrl: row.avatar_url ?? null,
    isOnline,
    isClockedIn: allowProfileData ? !!t.rows[0]?.clocked_in : false,
    profileVisible: visibility.visible,
    ticketsClosed: showStat("ticketsClosed") ? Number(t.rows[0]?.tickets_closed ?? 0) : null,
    activeTickets: showStat("activeTickets") ? Number(t.rows[0]?.active_tickets ?? 0) : null,
  });
});

router.get("/profile/audit/global", async (req: AuthedRequest, res) => {
  const viewer = req.portalUser!;
  const isAdminish = viewer.role === "super_admin" || viewer.role === "admin" || viewer.role === "manager";
  if (!isAdminish) { res.status(403).json({ message: "Audit log requires admin or manager role" }); return; }
  const r = await pool.query(
    `select pal.id, pal.actor_id as "actorId", pu.name as "actorName", pal.actor_role as "actorRole",
            pal.target_user_id as "targetUserId", pal.scope, pal.field, pal.old_value as "oldValue",
            pal.new_value as "newValue", pal.summary, pal.created_at as "createdAt"
     from profile_audit_log pal
     left join portal_users pu on pu.id = pal.actor_id
     where pal.scope = 'global'
     order by pal.created_at desc
     limit 200`,
  );
  res.json(r.rows.map((row) => ({ ...row, createdAt: iso(row.createdAt) })));
});

router.post("/users/:userId/report", async (req: AuthedRequest, res) => {
  if (!req.portalUser) { res.status(401).json({ message: "Unauthorized" }); return; }
  const viewer = req.portalUser;
  const userId = String(req.params.userId);

  const user = await loadProfileUser(userId);
  if (!user) { res.status(404).json({ message: "User not found" }); return; }

  const isSelf = viewer.id === userId;
  const isElevated = viewer.role === "super_admin" || viewer.role === "admin";
  const isManagerOfTarget =
    viewer.role === "manager" && user.manager_id === viewer.id;
  // Adminish == privileged-to-see-internal-fields. Managers ONLY count as
  // adminish when they actually manage the target user.
  const isAdminish = isElevated || isManagerOfTarget;

  let canExport = isAdminish;
  if (!canExport && isSelf) {
    const perms = await pool.query<{ can_export_report: boolean }>(
      "SELECT can_export_report FROM role_profile_permissions WHERE role = $1",
      [viewer.role],
    );
    canExport = perms.rows[0]?.can_export_report === true;
  }
  if (!canExport) {
    res.status(403).json({ message: "You do not have permission to export reports" });
    return;
  }

  const body = (req.body ?? {}) as Record<string, unknown>;
  const VALID_TYPES = ["summary", "time_attendance", "tickets", "tasks", "assets", "badges", "full"];
  const reportType = String(body.reportType ?? "summary") as ReportType;
  if (!VALID_TYPES.includes(reportType)) {
    res.status(400).json({ message: "Invalid reportType" });
    return;
  }

  const delivery = body.delivery === "email" ? "email" : "download";
  const emailMessage = typeof body.emailMessage === "string" ? body.emailMessage.trim() : "";

  if (delivery === "email") {
    if (!isAdminish) {
      res.status(403).json({ message: "Only admins or the user's manager can email reports" });
      return;
    }
    if (!user.email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(user.email)) {
      res.status(400).json({ message: "Target user does not have a valid email address on file" });
      return;
    }
  }

  const dateTo = body.dateTo ? new Date(String(body.dateTo)) : new Date();
  const dateFrom = body.dateFrom
    ? new Date(String(body.dateFrom))
    : new Date(dateTo.getTime() - 30 * 24 * 60 * 60 * 1000);

  const isFull = reportType === "full";
  const wantTime = isFull ? body.includeTime !== false : reportType === "time_attendance";
  const wantTickets = isFull ? body.includeTickets !== false : reportType === "tickets";
  const wantTasks = isFull ? body.includeTasks !== false : reportType === "tasks";
  const wantAssets = isFull ? body.includeAssets !== false : reportType === "assets";
  const wantBadges = isFull ? body.includeBadges !== false : reportType === "badges";
  const wantManagerNotes = isAdminish && body.includeManagerNotes !== false;

  const logoRow = await pool.query<{ value: string | null }>(
    "SELECT value FROM app_settings WHERE key = 'logo_data_url'",
  );
  const logoDataUrl = logoRow.rows[0]?.value ?? null;

  const [statsRow, timeRows, ticketRows, taskRows, assetRows, badgeRows, notesRow] =
    await Promise.all([
      // stats always fetched (used in summary + full)
      pool.query<{
        ticketsClosed: string;
        activeTickets: string;
        totalTimeWorked: string;
        totalAssignedAssets: string;
        avgResolutionTime: string | null;
      }>(
        `SELECT
          (SELECT COUNT(*)::text FROM tickets WHERE assigned_to_id = $1 AND status IN ('Closed','Resolved'))            AS "ticketsClosed",
          (SELECT COUNT(*)::text FROM tickets WHERE assigned_to_id = $1 AND status NOT IN ('Closed','Resolved','Cancelled')) AS "activeTickets",
          (SELECT COALESCE(SUM(EXTRACT(EPOCH FROM (COALESCE(clock_out_at, NOW()) - clock_in_at))/60), 0)::int::text
           FROM time_entries WHERE user_id = $1)                                                                         AS "totalTimeWorked",
          (SELECT COUNT(*)::text FROM assets WHERE assigned_user_id = $1 AND status = 'Active')                          AS "totalAssignedAssets",
          (SELECT ROUND(AVG(EXTRACT(EPOCH FROM (resolved_at - created_at))/3600)::numeric, 1)::text
           FROM tickets WHERE assigned_to_id = $1 AND resolved_at IS NOT NULL)                                           AS "avgResolutionTime"`,
        [userId],
      ),

      wantTime
        ? pool.query<{ clockInAt: Date; clockOutAt: Date | null; entryType: string; note: string }>(
            `SELECT clock_in_at AS "clockInAt", clock_out_at AS "clockOutAt",
                    entry_type AS "entryType", note
             FROM time_entries
             WHERE user_id = $1 AND clock_in_at >= $2 AND clock_in_at <= $3
             ORDER BY clock_in_at DESC LIMIT 500`,
            [userId, dateFrom, dateTo],
          )
        : Promise.resolve({ rows: [] as TimeEntryRow[] }),

      wantTickets
        ? pool.query<{
            ticketNumber: number;
            title: string;
            clientName: string | null;
            status: string;
            priority: string;
            createdAt: Date;
            resolvedAt: Date | null;
          }>(
            `SELECT t.ticket_number AS "ticketNumber", t.title, c.business_name AS "clientName",
                    t.status, t.priority, t.created_at AS "createdAt", t.resolved_at AS "resolvedAt"
             FROM tickets t
             LEFT JOIN clients c ON c.id = t.client_id
             WHERE t.assigned_to_id = $1 AND t.created_at >= $2 AND t.created_at <= $3
             ORDER BY t.created_at DESC LIMIT 500`,
            [userId, dateFrom, dateTo],
          )
        : Promise.resolve({ rows: [] as TicketRow[] }),

      wantTasks
        ? pool.query<{ title: string; status: string; priority: string; dueDate: Date | null }>(
            `SELECT title, status, priority, due_date AS "dueDate"
             FROM tasks
             WHERE assigned_to_id = $1 AND created_at >= $2 AND created_at <= $3
             ORDER BY due_date ASC NULLS LAST LIMIT 500`,
            [userId, dateFrom, dateTo],
          )
        : Promise.resolve({ rows: [] as TaskRow[] }),

      wantAssets
        ? pool.query<{
            assetTag: string;
            category: string;
            serialNumber: string;
            location: string;
            status: string;
          }>(
            `SELECT asset_tag AS "assetTag", category, serial_number AS "serialNumber",
                    location, status
             FROM assets
             WHERE assigned_user_id = $1 AND status = 'Active'
             ORDER BY asset_tag`,
            [userId],
          )
        : Promise.resolve({ rows: [] as AssetRow[] }),

      wantBadges
        ? pool.query<{ name: string; description: string | null; earnedAt: Date; reason: string | null }>(
            `SELECT COALESCE(bd.name, ub.badge_key) AS name, bd.description,
                    ub.earned_at AS "earnedAt", ub.reason
             FROM user_badges ub
             LEFT JOIN badge_definitions bd ON bd.key = ub.badge_key
             WHERE ub.user_id = $1 AND ub.hidden = false
             ORDER BY ub.earned_at DESC`,
            [userId],
          )
        : Promise.resolve({ rows: [] as BadgeRow[] }),

      wantManagerNotes
        ? pool.query<{ adminNotes: string | null }>(
            `SELECT admin_notes AS "adminNotes"
             FROM user_profile_overrides WHERE user_id = $1 LIMIT 1`,
            [userId],
          )
        : Promise.resolve({ rows: [] as Array<{ adminNotes: string | null }> }),
    ]);

  const bytes = await renderUserReport({
    name: user.name,
    role: user.role,
    reportType,
    generatedAt: new Date(),
    generatedBy: viewer.name,
    logoDataUrl,
    jobTitle: user.job_title ?? undefined,
    department: user.department ?? undefined,
    bio: user.bio ?? undefined,
    skills: Array.isArray(user.skills) ? user.skills : [],
    email: user.email ?? undefined,
    phone: user.contact_phone ?? undefined,
    dateFrom,
    dateTo,
    stats: statsRow.rows[0] ?? null,
    timeEntries: timeRows.rows,
    tickets: ticketRows.rows,
    tasks: taskRows.rows,
    assets: assetRows.rows,
    badges: badgeRows.rows,
    managerNotes: notesRow.rows[0]?.adminNotes ?? null,
  });

  await pool.query(
    `INSERT INTO profile_audit_log (id, actor_id, actor_role, target_user_id, scope, field, summary)
     VALUES ($1, $2, $3, $4, 'report_export', $5, $6)`,
    [
      id("pal"),
      viewer.id,
      viewer.role,
      userId,
      reportType,
      `${viewer.name} exported a ${reportType} PDF report for ${user.name}`,
    ],
  );

  const safeName = user.name.replace(/[^A-Za-z0-9_-]+/g, "_").slice(0, 60) || "user";
  const stamp = new Date().toISOString().slice(0, 10);
  const filename = `report_${reportType}_${safeName}_${stamp}.pdf`;

  if (delivery === "email") {
    const recipient = user.email!;
    const reportLabel = reportType.replace(/_/g, " ");
    const intro = `Hi ${user.name},\n\n${viewer.name} has shared your ${reportLabel} report. The PDF is attached to this email.`;
    const note = emailMessage ? `\n\nMessage from ${viewer.name}:\n${emailMessage}` : "";
    const text = `${intro}${note}\n\n— My IT Assistance Employee Portal`;

    let sendResult;
    try {
      sendResult = await sendMail({
        to: recipient,
        subject: `Your ${reportLabel} report`,
        text,
        category: "profile_report",
        attachments: [
          {
            filename,
            contentType: "application/pdf",
            content: Buffer.from(bytes),
          },
        ],
      });
    } catch (err) {
      logger.error({ err, userId, reportType }, "report.email.send_failed");
      res.status(502).json({
        message: err instanceof Error ? err.message : "Failed to send email",
      });
      return;
    }

    await pool.query(
      `INSERT INTO profile_audit_log (id, actor_id, actor_role, target_user_id, scope, field, summary)
       VALUES ($1, $2, $3, $4, 'report_email', $5, $6)`,
      [
        id("pal"),
        viewer.id,
        viewer.role,
        userId,
        reportType,
        `${viewer.name} emailed a ${reportType} PDF report to ${user.name} <${recipient}>`,
      ],
    );

    res.setHeader("Cache-Control", "private, no-store");
    res.json({
      delivered: sendResult.delivered,
      recipient,
      reportType,
      messageId: sendResult.messageId,
    });
    return;
  }

  res.setHeader("Content-Type", "application/pdf");
  res.setHeader(
    "Content-Disposition",
    `attachment; filename="${filename}"`,
  );
  res.setHeader("Content-Length", String(bytes.byteLength));
  res.setHeader("Cache-Control", "private, no-store");
  res.end(Buffer.from(bytes));
});

// ────────────────────────────────────────────────────────────────────────
// Scheduled reports (Task #133)
// ────────────────────────────────────────────────────────────────────────

type ReportIncludeFlags = {
  includeTime: boolean;
  includeTickets: boolean;
  includeTasks: boolean;
  includeAssets: boolean;
  includeBadges: boolean;
  includeManagerNotes: boolean;
};

async function generateUserReportPDF(args: {
  user: ProfileUserRow;
  reportType: ReportType;
  dateFrom: Date;
  dateTo: Date;
  generatedBy: string;
  flags: ReportIncludeFlags;
}): Promise<{ bytes: Uint8Array; filename: string }> {
  const { user, reportType, dateFrom, dateTo, generatedBy, flags } = args;
  const isFull = reportType === "full";
  const wantTime = isFull ? flags.includeTime : reportType === "time_attendance";
  const wantTickets = isFull ? flags.includeTickets : reportType === "tickets";
  const wantTasks = isFull ? flags.includeTasks : reportType === "tasks";
  const wantAssets = isFull ? flags.includeAssets : reportType === "assets";
  const wantBadges = isFull ? flags.includeBadges : reportType === "badges";
  const wantManagerNotes = flags.includeManagerNotes;

  const logoRow = await pool.query<{ value: string | null }>(
    "SELECT value FROM app_settings WHERE key = 'logo_data_url'",
  );
  const logoDataUrl = logoRow.rows[0]?.value ?? null;

  const [statsRow, timeRows, ticketRows, taskRows, assetRows, badgeRows, notesRow] =
    await Promise.all([
      pool.query<{
        ticketsClosed: string;
        activeTickets: string;
        totalTimeWorked: string;
        totalAssignedAssets: string;
        avgResolutionTime: string | null;
      }>(
        `SELECT
          (SELECT COUNT(*)::text FROM tickets WHERE assigned_to_id = $1 AND status IN ('Closed','Resolved'))            AS "ticketsClosed",
          (SELECT COUNT(*)::text FROM tickets WHERE assigned_to_id = $1 AND status NOT IN ('Closed','Resolved','Cancelled')) AS "activeTickets",
          (SELECT COALESCE(SUM(EXTRACT(EPOCH FROM (COALESCE(clock_out_at, NOW()) - clock_in_at))/60), 0)::int::text
           FROM time_entries WHERE user_id = $1)                                                                         AS "totalTimeWorked",
          (SELECT COUNT(*)::text FROM assets WHERE assigned_user_id = $1 AND status = 'Active')                          AS "totalAssignedAssets",
          (SELECT ROUND(AVG(EXTRACT(EPOCH FROM (resolved_at - created_at))/3600)::numeric, 1)::text
           FROM tickets WHERE assigned_to_id = $1 AND resolved_at IS NOT NULL)                                           AS "avgResolutionTime"`,
        [user.id],
      ),
      wantTime
        ? pool.query<TimeEntryRow>(
            `SELECT clock_in_at AS "clockInAt", clock_out_at AS "clockOutAt",
                    entry_type AS "entryType", note
             FROM time_entries
             WHERE user_id = $1 AND clock_in_at >= $2 AND clock_in_at <= $3
             ORDER BY clock_in_at DESC LIMIT 500`,
            [user.id, dateFrom, dateTo],
          )
        : Promise.resolve({ rows: [] as TimeEntryRow[] }),
      wantTickets
        ? pool.query<TicketRow>(
            `SELECT t.ticket_number AS "ticketNumber", t.title, c.business_name AS "clientName",
                    t.status, t.priority, t.created_at AS "createdAt", t.resolved_at AS "resolvedAt"
             FROM tickets t
             LEFT JOIN clients c ON c.id = t.client_id
             WHERE t.assigned_to_id = $1 AND t.created_at >= $2 AND t.created_at <= $3
             ORDER BY t.created_at DESC LIMIT 500`,
            [user.id, dateFrom, dateTo],
          )
        : Promise.resolve({ rows: [] as TicketRow[] }),
      wantTasks
        ? pool.query<TaskRow>(
            `SELECT title, status, priority, due_date AS "dueDate"
             FROM tasks
             WHERE assigned_to_id = $1 AND created_at >= $2 AND created_at <= $3
             ORDER BY due_date ASC NULLS LAST LIMIT 500`,
            [user.id, dateFrom, dateTo],
          )
        : Promise.resolve({ rows: [] as TaskRow[] }),
      wantAssets
        ? pool.query<AssetRow>(
            `SELECT asset_tag AS "assetTag", category, serial_number AS "serialNumber",
                    location, status
             FROM assets
             WHERE assigned_user_id = $1 AND status = 'Active'
             ORDER BY asset_tag`,
            [user.id],
          )
        : Promise.resolve({ rows: [] as AssetRow[] }),
      wantBadges
        ? pool.query<BadgeRow>(
            `SELECT COALESCE(bd.name, ub.badge_key) AS name, bd.description,
                    ub.earned_at AS "earnedAt", ub.reason
             FROM user_badges ub
             LEFT JOIN badge_definitions bd ON bd.key = ub.badge_key
             WHERE ub.user_id = $1 AND ub.hidden = false
             ORDER BY ub.earned_at DESC`,
            [user.id],
          )
        : Promise.resolve({ rows: [] as BadgeRow[] }),
      wantManagerNotes
        ? pool.query<{ adminNotes: string | null }>(
            `SELECT admin_notes AS "adminNotes"
             FROM user_profile_overrides WHERE user_id = $1 LIMIT 1`,
            [user.id],
          )
        : Promise.resolve({ rows: [] as Array<{ adminNotes: string | null }> }),
    ]);

  const bytes = await renderUserReport({
    name: user.name,
    role: user.role,
    reportType,
    generatedAt: new Date(),
    generatedBy,
    logoDataUrl,
    jobTitle: user.job_title ?? undefined,
    department: user.department ?? undefined,
    bio: user.bio ?? undefined,
    skills: Array.isArray(user.skills) ? user.skills : [],
    email: user.email ?? undefined,
    phone: user.contact_phone ?? undefined,
    dateFrom,
    dateTo,
    stats: statsRow.rows[0] ?? null,
    timeEntries: timeRows.rows,
    tickets: ticketRows.rows,
    tasks: taskRows.rows,
    assets: assetRows.rows,
    badges: badgeRows.rows,
    managerNotes: notesRow.rows[0]?.adminNotes ?? null,
  });

  const safeName = user.name.replace(/[^A-Za-z0-9_-]+/g, "_").slice(0, 60) || "user";
  const stamp = new Date().toISOString().slice(0, 10);
  const filename = `report_${reportType}_${safeName}_${stamp}.pdf`;
  return { bytes, filename };
}

const VALID_REPORT_TYPES: ReportType[] = [
  "summary", "time_attendance", "tickets", "tasks", "assets", "badges", "full",
];

function reportScheduleRow(row: any) {
  return {
    id: row.id as string,
    ownerId: row.owner_id as string,
    ownerName: (row.owner_name ?? null) as string | null,
    scope: row.scope as "user" | "team",
    targetUserId: (row.target_user_id ?? null) as string | null,
    targetUserName: (row.target_user_name ?? null) as string | null,
    targetRole: (row.target_role ?? null) as string | null,
    reportType: row.report_type as ReportType,
    includeTime: Boolean(row.include_time),
    includeTickets: Boolean(row.include_tickets),
    includeTasks: Boolean(row.include_tasks),
    includeAssets: Boolean(row.include_assets),
    includeBadges: Boolean(row.include_badges),
    includeManagerNotes: Boolean(row.include_manager_notes),
    delivery: row.delivery as "store" | "email",
    recipientEmail: (row.recipient_email ?? null) as string | null,
    cadence: row.cadence as string,
    dayOfMonth: Number(row.day_of_month),
    timeOfDay: row.time_of_day as string,
    active: Boolean(row.active),
    label: (row.label ?? "") as string,
    lastRunAt: iso(row.last_run_at),
    nextRunAt: iso(row.next_run_at),
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
  };
}

const REPORT_SCHEDULE_SELECT = `
  select rs.*,
         ow.name as owner_name,
         tu.name as target_user_name
  from report_schedules rs
  left join portal_users ow on ow.id = rs.owner_id
  left join portal_users tu on tu.id = rs.target_user_id
`;

function canManageSchedules(viewer: PortalUser): boolean {
  return viewer.role === "super_admin" || viewer.role === "admin" || viewer.role === "manager";
}

router.get("/report-schedules", async (req: AuthedRequest, res) => {
  const viewer = req.portalUser;
  if (!viewer) { res.status(401).json({ message: "Unauthorized" }); return; }
  if (!canManageSchedules(viewer)) { res.status(403).json({ message: "Forbidden" }); return; }
  const isAdminish = viewer.role === "super_admin" || viewer.role === "admin";
  const params: unknown[] = [];
  let where = "";
  if (!isAdminish) { where = "where rs.owner_id = $1"; params.push(viewer.id); }
  const r = await pool.query(
    `${REPORT_SCHEDULE_SELECT} ${where} order by rs.created_at desc`,
    params,
  );
  res.json(r.rows.map(reportScheduleRow));
});

router.post("/report-schedules", async (req: AuthedRequest, res) => {
  const viewer = req.portalUser;
  if (!viewer) { res.status(401).json({ message: "Unauthorized" }); return; }
  if (!canManageSchedules(viewer)) { res.status(403).json({ message: "Forbidden" }); return; }
  const body = (req.body ?? {}) as Record<string, unknown>;
  const scope = body.scope === "team" ? "team" : "user";
  const targetUserId = scope === "user" ? (body.targetUserId ? String(body.targetUserId) : null) : null;
  // Only admins/super_admins may target a role; managers' team scope is
  // always restricted to manager_id = viewer.id (enforced in
  // runReportSchedule by passing null target_role).
  const isAdminish = viewer.role === "super_admin" || viewer.role === "admin";
  const targetRole = scope === "team" && isAdminish && body.targetRole ? String(body.targetRole) : null;
  const reportType = (VALID_REPORT_TYPES as string[]).includes(String(body.reportType ?? "full"))
    ? (String(body.reportType ?? "full") as ReportType)
    : "full";
  const delivery = body.delivery === "email" ? "email" : "store";
  const recipientEmail = typeof body.recipientEmail === "string" ? body.recipientEmail.trim() || null : null;
  const dayOfMonth = Math.min(28, Math.max(1, Number(body.dayOfMonth ?? 1) || 1));
  const timeOfDay = typeof body.timeOfDay === "string" && /^\d{1,2}:\d{2}$/.test(body.timeOfDay)
    ? body.timeOfDay
    : "06:00";
  const label = typeof body.label === "string" ? body.label.slice(0, 200) : "";
  const active = body.active === false ? false : true;

  if (scope === "user") {
    if (!targetUserId) { res.status(400).json({ message: "targetUserId required for user scope" }); return; }
    // Authorization: managers can only schedule for users they manage (or themselves).
    if (viewer.role === "manager") {
      const r = await pool.query<{ manager_id: string | null }>("select manager_id from portal_users where id = $1", [targetUserId]);
      const mgrId = r.rows[0]?.manager_id ?? null;
      if (mgrId !== viewer.id && targetUserId !== viewer.id) {
        res.status(403).json({ message: "You can only schedule reports for users you manage" });
        return;
      }
    }
  }
  if (delivery === "email" && !recipientEmail) {
    res.status(400).json({ message: "recipientEmail required when delivery is email" });
    return;
  }

  const flags: ReportIncludeFlags = {
    includeTime: body.includeTime !== false,
    includeTickets: body.includeTickets !== false,
    includeTasks: body.includeTasks !== false,
    includeAssets: body.includeAssets !== false,
    includeBadges: body.includeBadges !== false,
    includeManagerNotes: body.includeManagerNotes === true,
  };

  const scheduleId = id("rsch");
  const nextRun = computeNextRunAt("monthly", null, dayOfMonth, timeOfDay);
  await pool.query(
    `insert into report_schedules
       (id, owner_id, scope, target_user_id, target_role, report_type,
        include_time, include_tickets, include_tasks, include_assets, include_badges, include_manager_notes,
        delivery, recipient_email, cadence, day_of_month, time_of_day, active, label, next_run_at)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,'monthly',$15,$16,$17,$18,$19)`,
    [
      scheduleId, viewer.id, scope, targetUserId, targetRole, reportType,
      flags.includeTime, flags.includeTickets, flags.includeTasks, flags.includeAssets, flags.includeBadges, flags.includeManagerNotes,
      delivery, recipientEmail, dayOfMonth, timeOfDay, active, label, nextRun,
    ],
  );
  await audit(viewer.id, "report_schedule_create", "report_schedule", scheduleId,
    `${viewer.name} scheduled monthly ${reportType} report (${scope}${targetUserId ? `:${targetUserId}` : ""})`);
  if (targetUserId) {
    await pool.query(
      `INSERT INTO profile_audit_log (id, actor_id, actor_role, target_user_id, scope, field, summary)
       VALUES ($1, $2, $3, $4, 'report_schedule_create', $5, $6)`,
      [id("pal"), viewer.id, viewer.role, targetUserId, reportType,
        `${viewer.name} scheduled a monthly ${reportType} report for this user`],
    );
  }
  const r = await pool.query(`${REPORT_SCHEDULE_SELECT} where rs.id = $1`, [scheduleId]);
  res.status(201).json(reportScheduleRow(r.rows[0]));
});

router.patch("/report-schedules/:id", async (req: AuthedRequest, res) => {
  const viewer = req.portalUser;
  if (!viewer) { res.status(401).json({ message: "Unauthorized" }); return; }
  if (!canManageSchedules(viewer)) { res.status(403).json({ message: "Forbidden" }); return; }
  const scheduleId = String(req.params.id);
  const cur = await pool.query<{ owner_id: string; day_of_month: number; time_of_day: string; cadence: string }>(
    "select owner_id, day_of_month, time_of_day, cadence from report_schedules where id = $1", [scheduleId],
  );
  if (cur.rowCount === 0) { res.status(404).json({ message: "Schedule not found" }); return; }
  const isAdminish = viewer.role === "super_admin" || viewer.role === "admin";
  if (!isAdminish && cur.rows[0]!.owner_id !== viewer.id) {
    res.status(403).json({ message: "Forbidden" }); return;
  }
  const body = (req.body ?? {}) as Record<string, unknown>;
  const dayOfMonth = body.dayOfMonth !== undefined
    ? Math.min(28, Math.max(1, Number(body.dayOfMonth) || 1))
    : cur.rows[0]!.day_of_month;
  const timeOfDay = typeof body.timeOfDay === "string" && /^\d{1,2}:\d{2}$/.test(body.timeOfDay)
    ? body.timeOfDay : cur.rows[0]!.time_of_day;
  const recompute = body.dayOfMonth !== undefined || body.timeOfDay !== undefined;
  const nextRun = recompute ? computeNextRunAt("monthly", null, dayOfMonth, timeOfDay) : null;
  await pool.query(
    `update report_schedules set
       active = coalesce($1, active),
       day_of_month = $2,
       time_of_day = $3,
       label = coalesce($4, label),
       recipient_email = case when $5::boolean then $6 else recipient_email end,
       delivery = coalesce($7, delivery),
       report_type = coalesce($8, report_type),
       include_time = coalesce($9, include_time),
       include_tickets = coalesce($10, include_tickets),
       include_tasks = coalesce($11, include_tasks),
       include_assets = coalesce($12, include_assets),
       include_badges = coalesce($13, include_badges),
       include_manager_notes = coalesce($14, include_manager_notes),
       next_run_at = coalesce($15, next_run_at),
       updated_at = now()
     where id = $16`,
    [
      typeof body.active === "boolean" ? body.active : null,
      dayOfMonth, timeOfDay,
      typeof body.label === "string" ? body.label.slice(0, 200) : null,
      Object.prototype.hasOwnProperty.call(body, "recipientEmail"),
      typeof body.recipientEmail === "string" ? body.recipientEmail.trim() || null : null,
      body.delivery === "store" || body.delivery === "email" ? body.delivery : null,
      typeof body.reportType === "string" && (VALID_REPORT_TYPES as string[]).includes(body.reportType) ? body.reportType : null,
      typeof body.includeTime === "boolean" ? body.includeTime : null,
      typeof body.includeTickets === "boolean" ? body.includeTickets : null,
      typeof body.includeTasks === "boolean" ? body.includeTasks : null,
      typeof body.includeAssets === "boolean" ? body.includeAssets : null,
      typeof body.includeBadges === "boolean" ? body.includeBadges : null,
      typeof body.includeManagerNotes === "boolean" ? body.includeManagerNotes : null,
      nextRun, scheduleId,
    ],
  );
  await audit(viewer.id, "report_schedule_update", "report_schedule", scheduleId, `${viewer.name} updated report schedule ${scheduleId}`);
  const r = await pool.query(`${REPORT_SCHEDULE_SELECT} where rs.id = $1`, [scheduleId]);
  res.json(reportScheduleRow(r.rows[0]));
});

router.delete("/report-schedules/:id", async (req: AuthedRequest, res) => {
  const viewer = req.portalUser;
  if (!viewer) { res.status(401).json({ message: "Unauthorized" }); return; }
  if (!canManageSchedules(viewer)) { res.status(403).json({ message: "Forbidden" }); return; }
  const scheduleId = String(req.params.id);
  const cur = await pool.query<{ owner_id: string }>("select owner_id from report_schedules where id = $1", [scheduleId]);
  if (cur.rowCount === 0) { res.status(404).json({ message: "Schedule not found" }); return; }
  const isAdminish = viewer.role === "super_admin" || viewer.role === "admin";
  if (!isAdminish && cur.rows[0]!.owner_id !== viewer.id) {
    res.status(403).json({ message: "Forbidden" }); return;
  }
  await pool.query("delete from report_schedules where id = $1", [scheduleId]);
  await audit(viewer.id, "report_schedule_delete", "report_schedule", scheduleId, `${viewer.name} deleted report schedule ${scheduleId}`);
  res.status(204).send();
});

router.post("/report-schedules/:id/run", async (req: AuthedRequest, res) => {
  const viewer = req.portalUser;
  if (!viewer) { res.status(401).json({ message: "Unauthorized" }); return; }
  if (!canManageSchedules(viewer)) { res.status(403).json({ message: "Forbidden" }); return; }
  const scheduleId = String(req.params.id);
  const cur = await pool.query<{ owner_id: string }>("select owner_id from report_schedules where id = $1", [scheduleId]);
  if (cur.rowCount === 0) { res.status(404).json({ message: "Schedule not found" }); return; }
  const isAdminish = viewer.role === "super_admin" || viewer.role === "admin";
  if (!isAdminish && cur.rows[0]!.owner_id !== viewer.id) {
    res.status(403).json({ message: "Forbidden" }); return;
  }
  const result = await runReportSchedule(scheduleId, { triggeredBy: viewer.name, advanceNextRun: false });
  await audit(viewer.id, "report_schedule_run", "report_schedule", scheduleId,
    `${viewer.name} manually ran report schedule ${scheduleId} (${result.generated} report(s) generated)`);
  res.json(result);
});

router.get("/users/:userId/scheduled-reports", async (req: AuthedRequest, res) => {
  const viewer = req.portalUser;
  if (!viewer) { res.status(401).json({ message: "Unauthorized" }); return; }
  const userId = String(req.params.userId);
  const isSelf = viewer.id === userId;
  const isAdminish = viewer.role === "super_admin" || viewer.role === "admin";
  let allowed = isSelf || isAdminish;
  if (!allowed && viewer.role === "manager") {
    const r = await pool.query<{ manager_id: string | null }>("select manager_id from portal_users where id = $1", [userId]);
    allowed = r.rows[0]?.manager_id === viewer.id;
  }
  if (!allowed) { res.status(403).json({ message: "Forbidden" }); return; }
  const r = await pool.query(
    `select srr.id, srr.schedule_id as "scheduleId", srr.target_user_id as "targetUserId",
            srr.report_type as "reportType", srr.filename, srr.file_size as "fileSize",
            srr.delivery, srr.delivered_to as "deliveredTo", srr.status, srr.error_message as "errorMessage",
            srr.generated_at as "generatedAt", rs.label as "scheduleLabel"
     from scheduled_report_runs srr
     left join report_schedules rs on rs.id = srr.schedule_id
     where srr.target_user_id = $1
     order by srr.generated_at desc
     limit 100`,
    [userId],
  );
  res.json(r.rows.map((row) => ({ ...row, generatedAt: iso(row.generatedAt) })));
});

router.get("/scheduled-reports/:id/download", async (req: AuthedRequest, res) => {
  const viewer = req.portalUser;
  if (!viewer) { res.status(401).json({ message: "Unauthorized" }); return; }
  const runId = String(req.params.id);
  const r = await pool.query<{
    target_user_id: string; filename: string; pdf_bytes: Buffer | null;
  }>(
    "select target_user_id, filename, pdf_bytes from scheduled_report_runs where id = $1",
    [runId],
  );
  if (r.rowCount === 0 || !r.rows[0]!.pdf_bytes) {
    res.status(404).json({ message: "Report not found" }); return;
  }
  const targetUserId = r.rows[0]!.target_user_id;
  const isSelf = viewer.id === targetUserId;
  const isAdminish = viewer.role === "super_admin" || viewer.role === "admin";
  let allowed = isSelf || isAdminish;
  if (!allowed && viewer.role === "manager") {
    const m = await pool.query<{ manager_id: string | null }>("select manager_id from portal_users where id = $1", [targetUserId]);
    allowed = m.rows[0]?.manager_id === viewer.id;
  }
  if (!allowed) { res.status(403).json({ message: "Forbidden" }); return; }
  const bytes = r.rows[0]!.pdf_bytes!;
  res.setHeader("Content-Type", "application/pdf");
  res.setHeader("Content-Disposition", `attachment; filename="${r.rows[0]!.filename || "report.pdf"}"`);
  res.setHeader("Content-Length", String(bytes.length));
  res.setHeader("Cache-Control", "private, no-store");
  res.end(bytes);
});

// Run a single schedule (used by both the cron sweep and the "Run now" route).
// Must be called inside an existing tenant context (or pass companyId so we
// can establish one). The cron sets up withTenantContext per row; the
// in-request "Run now" handler is already inside tenantClient's tx.
async function runReportSchedule(
  scheduleId: string,
  opts: { triggeredBy: string; advanceNextRun: boolean },
): Promise<{ generated: number; failed: number; runIds: string[] }> {
  const sch = await pool.query<{
    id: string; owner_id: string; scope: string; target_user_id: string | null; target_role: string | null;
    report_type: string; include_time: boolean; include_tickets: boolean; include_tasks: boolean;
    include_assets: boolean; include_badges: boolean; include_manager_notes: boolean;
    delivery: string; recipient_email: string | null;
    day_of_month: number; time_of_day: string;
  }>(
    `select id, owner_id, scope, target_user_id, target_role, report_type,
            include_time, include_tickets, include_tasks, include_assets, include_badges, include_manager_notes,
            delivery, recipient_email, day_of_month, time_of_day
       from report_schedules where id = $1`,
    [scheduleId],
  );
  if (sch.rowCount === 0) return { generated: 0, failed: 0, runIds: [] };
  const s = sch.rows[0]!;

  // Resolve target user list
  const targetIds: string[] = [];
  if (s.scope === "user" && s.target_user_id) {
    targetIds.push(s.target_user_id);
  } else if (s.scope === "team") {
    if (s.target_role) {
      const r = await pool.query<{ id: string }>(
        "select id from portal_users where role = $1 and status = 'active'", [s.target_role],
      );
      targetIds.push(...r.rows.map((row) => row.id));
    } else {
      const r = await pool.query<{ id: string }>(
        "select id from portal_users where manager_id = $1 and status = 'active'", [s.owner_id],
      );
      targetIds.push(...r.rows.map((row) => row.id));
    }
  }

  const flags: ReportIncludeFlags = {
    includeTime: s.include_time,
    includeTickets: s.include_tickets,
    includeTasks: s.include_tasks,
    includeAssets: s.include_assets,
    includeBadges: s.include_badges,
    includeManagerNotes: s.include_manager_notes,
  };

  // Align reports to the previous calendar month: from the first day of
  // last month (00:00 UTC) through the last moment of last month. This
  // matches what users intuitively expect from a "monthly report".
  const now = new Date();
  const dateFrom = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1, 0, 0, 0, 0));
  const dateTo = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1, 0, 0, 0, 0) - 1);
  const runIds: string[] = [];
  let generated = 0;
  let failed = 0;

  for (const userId of targetIds) {
    try {
      const user = await loadProfileUser(userId);
      if (!user) {
        failed++;
        continue;
      }
      const { bytes, filename } = await generateUserReportPDF({
        user, reportType: s.report_type as ReportType, dateFrom, dateTo,
        generatedBy: `Scheduled (${opts.triggeredBy})`, flags,
      });
      let deliveredTo: string | null = null;
      let status: "success" | "failed" = "success";
      let errorMessage: string | null = null;
      if (s.delivery === "email") {
        const recipient = s.recipient_email || user.email || null;
        if (!recipient) {
          status = "failed";
          errorMessage = "No recipient email available";
        } else {
          try {
            await sendMail({
              to: recipient,
              subject: `Scheduled monthly ${s.report_type.replace(/_/g, " ")} report — ${user.name}`,
              text: `Hi,\n\nAttached is the monthly ${s.report_type.replace(/_/g, " ")} report for ${user.name}, generated automatically by My IT Assistance Employee Portal.`,
              category: "profile_report",
              attachments: [{ filename, contentType: "application/pdf", content: Buffer.from(bytes) }],
            });
            deliveredTo = recipient;
          } catch (err) {
            status = "failed";
            errorMessage = err instanceof Error ? err.message : "Email delivery failed";
            logger.error({ err, scheduleId, userId }, "scheduled_report.email.failed");
          }
        }
      }
      const runId = id("srrun");
      await pool.query(
        `insert into scheduled_report_runs
           (id, schedule_id, target_user_id, report_type, filename, file_size, pdf_bytes, delivery, delivered_to, status, error_message)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
        [runId, s.id, userId, s.report_type, filename, bytes.byteLength, Buffer.from(bytes), s.delivery, deliveredTo, status, errorMessage],
      );
      runIds.push(runId);
      // Audit log entry per scheduled run (visible in profile audit tab).
      await pool.query(
        `INSERT INTO profile_audit_log (id, actor_id, actor_role, target_user_id, scope, field, summary)
         VALUES ($1, $2, $3, $4, 'scheduled_report', $5, $6)`,
        [id("pal"), s.owner_id, "system", userId, s.report_type,
          `Scheduled ${s.report_type} report generated${deliveredTo ? ` and emailed to ${deliveredTo}` : ""} (status: ${status})`],
      );
      if (status === "success") generated++; else failed++;
    } catch (err) {
      failed++;
      logger.error({ err, scheduleId, userId }, "scheduled_report.generate.failed");
    }
  }

  const updates: string[] = ["last_run_at = now()", "updated_at = now()"];
  const params: unknown[] = [];
  if (opts.advanceNextRun) {
    const nextRun = computeNextRunAt("monthly", null, s.day_of_month, s.time_of_day);
    updates.push(`next_run_at = $${params.length + 1}`);
    params.push(nextRun);
  }
  params.push(s.id);
  await pool.query(`update report_schedules set ${updates.join(", ")} where id = $${params.length}`, params);

  return { generated, failed, runIds };
}

let runReportSchedulesPromise: Promise<{ generated: number }> | null = null;

export async function runDueReportSchedules(): Promise<{ generated: number }> {
  if (runReportSchedulesPromise) return runReportSchedulesPromise;
  runReportSchedulesPromise = (async () => {
    let totalGenerated = 0;
    try {
      // Cold start: cron may fire before any HTTP request has triggered seed().
      // The schedule tables are created in seed() so we ensure it has run.
      await seed();
      const due = await withAdminContext(async () =>
        pool.query<{ id: string; company_id: string }>(
          `select id, company_id from report_schedules
            where active = true and next_run_at <= now()
            order by next_run_at asc
            limit 200`,
        ),
      );
      for (const row of due.rows) {
        try {
          await withTenantContext(row.company_id, async () => {
            const result = await runReportSchedule(row.id, { triggeredBy: "system", advanceNextRun: true });
            totalGenerated += result.generated;
          });
        } catch (err) {
          logger.error({ err, scheduleId: row.id }, "report_schedule.run.failed");
        }
      }
    } finally {
      runReportSchedulesPromise = null;
    }
    return { generated: totalGenerated };
  })();
  return runReportSchedulesPromise;
}

router.get("/users/:userId/profile/audit", async (req: AuthedRequest, res) => {
  const viewer = req.portalUser!;
  const userId = String(req.params.userId);
  const isAdminish = viewer.role === "super_admin" || viewer.role === "admin" || viewer.role === "manager";
  if (!isAdminish) { res.status(403).json({ message: "Audit log requires admin or manager role" }); return; }
  const r = await pool.query(
    `select pal.id, pal.actor_id as "actorId", pu.name as "actorName", pal.actor_role as "actorRole",
            pal.target_user_id as "targetUserId", pal.scope, pal.field, pal.old_value as "oldValue",
            pal.new_value as "newValue", pal.summary, pal.created_at as "createdAt"
     from profile_audit_log pal
     left join portal_users pu on pu.id = pal.actor_id
     where pal.target_user_id = $1 or (pal.target_user_id is null and pal.scope = 'global')
     order by pal.created_at desc
     limit 200`,
    [userId],
  );
  res.json(r.rows.map((row) => ({ ...row, createdAt: iso(row.createdAt) })));
});

// --- profile activity timeline & trends -----------------------------------

const ACTIVITY_TYPES = [
  "ticket_assigned",
  "ticket_closed",
  "clock_in",
  "clock_out",
  "asset_assigned",
  "asset_returned",
  "task_completed",
  "profile_update",
  "manager_note",
] as const;
type ActivityType = typeof ACTIVITY_TYPES[number];

// Map each activity event type to the visibility gate it inherits from. Most
// inherit from one or more profile stat-visibility flags so that a hidden
// stat (per the profile-foundation settings) also hides the corresponding
// timeline events for non-privileged viewers.
const ACTIVITY_TYPE_GATES: Record<
  ActivityType,
  { stats?: StatKey[]; alwaysVisible?: boolean; adminOnly?: boolean }
> = {
  ticket_assigned: { stats: ["activeTickets", "ticketsClosed", "completedTickets"] },
  ticket_closed: { stats: ["ticketsClosed", "completedTickets", "avgResolutionTime"] },
  clock_in: { stats: ["totalTimeWorked"] },
  clock_out: { stats: ["totalTimeWorked"] },
  asset_assigned: { stats: ["totalAssignedAssets"] },
  asset_returned: { stats: ["totalAssignedAssets"] },
  task_completed: { stats: ["completedTickets"] },
  profile_update: { alwaysVisible: true },
  manager_note: { adminOnly: true },
};

function buildProfileVisibilityCtx(opts: {
  viewer: PortalUser;
  targetUserId: string;
  settings: ProfileSettings;
  rolePerms: Record<string, RoleProfilePerms>;
}) {
  const isSelf = opts.viewer.id === opts.targetUserId;
  const isAdminViewer =
    opts.viewer.role === "super_admin" ||
    opts.viewer.role === "admin" ||
    opts.viewer.role === "manager";
  const canSeeHidden =
    isAdminViewer || opts.rolePerms[opts.viewer.role]?.canViewHiddenStats === true;
  const canSeeStat = (k: StatKey) =>
    isSelf || canSeeHidden || opts.settings.statVisibility[k] !== false;
  const allowedActivityTypes = new Set<ActivityType>();
  for (const t of ACTIVITY_TYPES) {
    const gate = ACTIVITY_TYPE_GATES[t];
    if (gate.adminOnly) {
      if (isAdminViewer) allowedActivityTypes.add(t);
    } else if (gate.alwaysVisible) {
      allowedActivityTypes.add(t);
    } else if (gate.stats) {
      if (gate.stats.some((s) => canSeeStat(s))) allowedActivityTypes.add(t);
    }
  }
  return { isSelf, isAdminViewer, canSeeHidden, canSeeStat, allowedActivityTypes };
}

type ActivityEvent = {
  id: string;
  type: ActivityType;
  ts: Date;
  entityType: string;
  entityId: string | null;
  summary: string;
  meta: Record<string, unknown>;
};

async function loadActivityEvents(opts: {
  userId: string;
  from: Date;
  to: Date;
  cursor: { ts: Date; id: string } | null;
  types: Set<ActivityType>;
  perSourceLimit: number;
}): Promise<ActivityEvent[]> {
  const { userId, from, to, cursor, types, perSourceLimit } = opts;
  // Inclusive on the cursor timestamp so we can pick up same-timestamp ties;
  // the route applies the precise (ts,id) keyset filter after the merge.
  const cursorTs = cursor?.ts ?? null;
  const out: ActivityEvent[] = [];

  const tasks: Promise<void>[] = [];

  // helper to push a query result safely without exploding parameter math
  const fire = async (
    sql: string,
    params: unknown[],
    map: (row: any) => ActivityEvent | null,
  ) => {
    const r = await pool.query(sql, params);
    for (const row of r.rows) {
      const ev = map(row);
      if (ev) out.push(ev);
    }
  };

  if (types.has("ticket_assigned")) {
    let sql = `select id, title, status, priority, created_at as ts
               from tickets
               where assigned_to_id = $1 and created_at >= $2 and created_at <= $3`;
    const params: unknown[] = [userId, from, to];
    if (cursorTs) {
      params.push(cursorTs);
      sql += ` and created_at <= $${params.length}`;
    }
    params.push(perSourceLimit);
    sql += ` order by created_at desc limit $${params.length}`;
    tasks.push(fire(sql, params, (row) => ({
      id: `tassign:${row.id}`,
      type: "ticket_assigned",
      ts: new Date(row.ts),
      entityType: "ticket",
      entityId: row.id,
      summary: `Assigned to ticket "${row.title}"`,
      meta: { ticketId: row.id, title: row.title, status: row.status, priority: row.priority },
    })));
  }

  if (types.has("ticket_closed")) {
    let sql = `select id, title, status, resolved_at as ts
               from tickets
               where assigned_to_id = $1 and resolved_at is not null
                 and resolved_at >= $2 and resolved_at <= $3`;
    const params: unknown[] = [userId, from, to];
    if (cursorTs) {
      params.push(cursorTs);
      sql += ` and resolved_at <= $${params.length}`;
    }
    params.push(perSourceLimit);
    sql += ` order by resolved_at desc limit $${params.length}`;
    tasks.push(fire(sql, params, (row) => ({
      id: `tclose:${row.id}`,
      type: "ticket_closed",
      ts: new Date(row.ts),
      entityType: "ticket",
      entityId: row.id,
      summary: `Closed ticket "${row.title}"`,
      meta: { ticketId: row.id, title: row.title, status: row.status },
    })));
  }

  if (types.has("clock_in")) {
    let sql = `select id, clock_in_at as ts, entry_type, note
               from time_entries
               where user_id = $1 and clock_in_at >= $2 and clock_in_at <= $3`;
    const params: unknown[] = [userId, from, to];
    if (cursorTs) {
      params.push(cursorTs);
      sql += ` and clock_in_at <= $${params.length}`;
    }
    params.push(perSourceLimit);
    sql += ` order by clock_in_at desc limit $${params.length}`;
    tasks.push(fire(sql, params, (row) => ({
      id: `cin:${row.id}`,
      type: "clock_in",
      ts: new Date(row.ts),
      entityType: "time_entry",
      entityId: row.id,
      summary: row.entry_type === "auto" ? "Clocked in (auto)" : "Clocked in",
      meta: { entryId: row.id, entryType: row.entry_type ?? "normal", note: row.note ?? "" },
    })));
  }

  if (types.has("clock_out")) {
    let sql = `select id, clock_out_at as ts, clock_in_at, auto_clock_out_reason
               from time_entries
               where user_id = $1 and clock_out_at is not null
                 and clock_out_at >= $2 and clock_out_at <= $3`;
    const params: unknown[] = [userId, from, to];
    if (cursorTs) {
      params.push(cursorTs);
      sql += ` and clock_out_at <= $${params.length}`;
    }
    params.push(perSourceLimit);
    sql += ` order by clock_out_at desc limit $${params.length}`;
    tasks.push(fire(sql, params, (row) => {
      const inAt = new Date(row.clock_in_at);
      const outAt = new Date(row.ts);
      const minutes = Math.max(0, Math.round((outAt.getTime() - inAt.getTime()) / 60_000));
      return {
        id: `cout:${row.id}`,
        type: "clock_out",
        ts: outAt,
        entityType: "time_entry",
        entityId: row.id,
        summary: row.auto_clock_out_reason
          ? `Clocked out (${row.auto_clock_out_reason})`
          : `Clocked out after ${Math.floor(minutes / 60)}h ${minutes % 60}m`,
        meta: { entryId: row.id, durationMinutes: minutes, autoReason: row.auto_clock_out_reason ?? null },
      };
    }));
  }

  if (types.has("asset_assigned")) {
    let sql = `select h.id, h.asset_id, a.asset_tag, h.changed_at as ts
               from asset_assignment_history h
               join assets a on a.id = h.asset_id
               where h.new_user_id = $1 and h.changed_at >= $2 and h.changed_at <= $3`;
    const params: unknown[] = [userId, from, to];
    if (cursorTs) {
      params.push(cursorTs);
      sql += ` and h.changed_at <= $${params.length}`;
    }
    params.push(perSourceLimit);
    sql += ` order by h.changed_at desc limit $${params.length}`;
    tasks.push(fire(sql, params, (row) => ({
      id: `aassign:${row.id}`,
      type: "asset_assigned",
      ts: new Date(row.ts),
      entityType: "asset",
      entityId: row.asset_id,
      summary: `Assigned asset ${row.asset_tag}`,
      meta: { assetId: row.asset_id, assetTag: row.asset_tag },
    })));
  }

  if (types.has("asset_returned")) {
    // A return is recorded as a history row where the user used to hold the
    // asset (prev_user_id) but no longer does (new_user_id is null or someone
    // else). We only count the rows where prev was the target user.
    let sql = `select h.id, h.asset_id, a.asset_tag, h.changed_at as ts
               from asset_assignment_history h
               join assets a on a.id = h.asset_id
               where h.prev_user_id = $1 and (h.new_user_id is null or h.new_user_id <> $1)
                 and h.changed_at >= $2 and h.changed_at <= $3`;
    const params: unknown[] = [userId, from, to];
    if (cursorTs) {
      params.push(cursorTs);
      sql += ` and h.changed_at <= $${params.length}`;
    }
    params.push(perSourceLimit);
    sql += ` order by h.changed_at desc limit $${params.length}`;
    tasks.push(fire(sql, params, (row) => ({
      id: `areturn:${row.id}`,
      type: "asset_returned",
      ts: new Date(row.ts),
      entityType: "asset",
      entityId: row.asset_id,
      summary: `Returned asset ${row.asset_tag}`,
      meta: { assetId: row.asset_id, assetTag: row.asset_tag },
    })));
  }

  if (types.has("task_completed")) {
    let sql = `select t.id, t.title, t.priority, t.recurring, t.updated_at as ts
               from tasks t
               where t.assigned_to_id = $1 and t.status = 'Completed'
                 and t.updated_at >= $2 and t.updated_at <= $3`;
    const params: unknown[] = [userId, from, to];
    if (cursorTs) {
      params.push(cursorTs);
      sql += ` and t.updated_at <= $${params.length}`;
    }
    params.push(perSourceLimit);
    sql += ` order by t.updated_at desc limit $${params.length}`;
    tasks.push(fire(sql, params, (row) => ({
      id: `tdone:${row.id}`,
      type: "task_completed",
      ts: new Date(row.ts),
      entityType: "task",
      entityId: row.id,
      summary: `Completed ${row.recurring ? "recurring " : ""}task "${row.title}"`,
      meta: { taskId: row.id, title: row.title, priority: row.priority, recurring: !!row.recurring },
    })));
  }

  if (types.has("profile_update")) {
    let sql = `select pal.id, pal.summary, pal.field, pal.scope, pal.created_at as ts,
                      pal.actor_id, pu.name as actor_name
               from profile_audit_log pal
               left join portal_users pu on pu.id = pal.actor_id
               where pal.target_user_id = $1
                 and pal.scope in ('field_edit', 'visibility')
                 and pal.created_at >= $2 and pal.created_at <= $3`;
    const params: unknown[] = [userId, from, to];
    if (cursorTs) {
      params.push(cursorTs);
      sql += ` and pal.created_at <= $${params.length}`;
    }
    params.push(perSourceLimit);
    sql += ` order by pal.created_at desc limit $${params.length}`;
    tasks.push(fire(sql, params, (row) => ({
      id: `pupd:${row.id}`,
      type: "profile_update",
      ts: new Date(row.ts),
      entityType: "profile",
      entityId: userId,
      summary: row.summary || `Updated ${row.field}`,
      meta: { field: row.field, scope: row.scope, actorId: row.actor_id, actorName: row.actor_name ?? null },
    })));
  }

  if (types.has("manager_note")) {
    let sql = `select pal.id, pal.summary, pal.created_at as ts,
                      pal.actor_id, pu.name as actor_name
               from profile_audit_log pal
               left join portal_users pu on pu.id = pal.actor_id
               where pal.target_user_id = $1
                 and pal.scope = 'user_override'
                 and pal.field = 'adminNotes'
                 and pal.created_at >= $2 and pal.created_at <= $3`;
    const params: unknown[] = [userId, from, to];
    if (cursorTs) {
      params.push(cursorTs);
      sql += ` and pal.created_at <= $${params.length}`;
    }
    params.push(perSourceLimit);
    sql += ` order by pal.created_at desc limit $${params.length}`;
    tasks.push(fire(sql, params, (row) => ({
      id: `mnote:${row.id}`,
      type: "manager_note",
      ts: new Date(row.ts),
      entityType: "profile",
      entityId: userId,
      summary: row.summary || `${row.actor_name ?? "Admin"} updated admin notes`,
      meta: { actorId: row.actor_id, actorName: row.actor_name ?? null },
    })));
  }

  await Promise.all(tasks);
  return out;
}

router.get("/users/:userId/profile/activity", async (req: AuthedRequest, res) => {
  const viewer = req.portalUser!;
  const userId = String(req.params.userId);
  const [row, settings, rolePerms, override] = await Promise.all([
    loadProfileUser(userId),
    getProfileSettings(),
    getRoleProfilePerms(),
    getUserProfileOverride(userId),
  ]);
  if (!row) { res.status(404).json({ message: "User not found" }); return; }
  const visibility = isProfileVisibleToViewer({
    viewerId: viewer.id, viewerRole: viewer.role, targetUserId: userId,
    globalEnabled: settings.enabled, override,
  });
  if (!visibility.visible) {
    res.status(403).json({ message: "Profile is not publicly visible", reason: visibility.reason });
    return;
  }
  const ctx = buildProfileVisibilityCtx({ viewer, targetUserId: userId, settings, rolePerms });

  const requestedTypesRaw = String(req.query.types ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  const requestedSet: Set<ActivityType> = requestedTypesRaw.length > 0
    ? new Set(requestedTypesRaw.filter((t): t is ActivityType => (ACTIVITY_TYPES as readonly string[]).includes(t)))
    : new Set(ctx.allowedActivityTypes);
  // Server-side intersection so a viewer can never widen beyond what they're
  // permitted to see, even by passing additional `types` in the query string.
  const finalTypes = new Set([...requestedSet].filter((t) => ctx.allowedActivityTypes.has(t)));

  const fromMs = req.query.from ? new Date(String(req.query.from)).getTime() : NaN;
  const toMs = req.query.to ? new Date(String(req.query.to)).getTime() : NaN;
  const from = new Date(isNaN(fromMs) ? 0 : fromMs);
  const to = new Date(isNaN(toMs) ? Date.now() : toMs);
  // Composite cursor "<isoTs>|<eventId>" disambiguates same-timestamp ties so
  // events sharing a millisecond at a page boundary are not silently dropped.
  // Backwards-compatible: a bare ISO timestamp (no `|`) still works.
  let cursor: { ts: Date; id: string } | null = null;
  if (req.query.cursor) {
    const raw = String(req.query.cursor);
    const [isoPart, idPart] = raw.includes("|") ? raw.split("|", 2) : [raw, ""];
    const d = new Date(isoPart);
    if (!isNaN(d.getTime())) cursor = { ts: d, id: idPart };
  }
  const limit = Math.min(50, Math.max(1, Number(req.query.limit ?? 30)));

  const events = await loadActivityEvents({
    userId,
    from,
    to,
    cursor,
    types: finalTypes,
    perSourceLimit: 200,
  });
  // Stable order: ts desc, then id desc as a deterministic tie-breaker.
  events.sort((a, b) => {
    const dt = b.ts.getTime() - a.ts.getTime();
    return dt !== 0 ? dt : b.id.localeCompare(a.id);
  });
  // Apply the precise keyset filter for the composite cursor: keep events
  // strictly older than the cursor, plus same-timestamp events whose id
  // sorts before the cursor id under the same desc order.
  const filtered = cursor
    ? events.filter((e) => {
        const dt = e.ts.getTime() - cursor!.ts.getTime();
        if (dt < 0) return true;
        if (dt > 0) return false;
        return cursor!.id ? e.id.localeCompare(cursor!.id) < 0 : false;
      })
    : events;
  const sliced = filtered.slice(0, limit);
  const last = sliced[sliced.length - 1];
  const nextCursor =
    sliced.length === limit && filtered.length > limit && last
      ? `${last.ts.toISOString()}|${last.id}`
      : null;

  res.json({
    items: sliced.map((e) => ({
      id: e.id,
      type: e.type,
      ts: e.ts.toISOString(),
      entityType: e.entityType,
      entityId: e.entityId,
      summary: e.summary,
      meta: e.meta,
    })),
    nextCursor,
    allowedTypes: [...ctx.allowedActivityTypes],
  });
});

// ---- trends -------------------------------------------------------------

type TrendBucket = "week" | "month" | "quarter" | "year";

const BUCKET_INTERVALS: Record<TrendBucket, { sql: string; defaultPeriods: number }> = {
  week: { sql: "week", defaultPeriods: 12 },
  month: { sql: "month", defaultPeriods: 12 },
  quarter: { sql: "quarter", defaultPeriods: 8 },
  year: { sql: "year", defaultPeriods: 5 },
};

function truncateToBucket(date: Date, bucket: TrendBucket): Date {
  const d = new Date(date);
  d.setUTCHours(0, 0, 0, 0);
  if (bucket === "week") {
    // ISO week: shift to Monday
    const day = d.getUTCDay(); // 0=Sun..6=Sat
    const offset = (day + 6) % 7; // Mon=0
    d.setUTCDate(d.getUTCDate() - offset);
    return d;
  }
  if (bucket === "month") {
    d.setUTCDate(1);
    return d;
  }
  if (bucket === "quarter") {
    const q = Math.floor(d.getUTCMonth() / 3) * 3;
    d.setUTCMonth(q, 1);
    return d;
  }
  // year
  d.setUTCMonth(0, 1);
  return d;
}

function addBucket(date: Date, bucket: TrendBucket): Date {
  const d = new Date(date);
  if (bucket === "week") d.setUTCDate(d.getUTCDate() + 7);
  else if (bucket === "month") d.setUTCMonth(d.getUTCMonth() + 1);
  else if (bucket === "quarter") d.setUTCMonth(d.getUTCMonth() + 3);
  else d.setUTCFullYear(d.getUTCFullYear() + 1);
  return d;
}

function bucketSpine(from: Date, to: Date, bucket: TrendBucket): string[] {
  const out: string[] = [];
  let cur = truncateToBucket(from, bucket);
  const end = truncateToBucket(to, bucket);
  // hard cap to keep series sizes bounded even with goofy custom ranges
  for (let i = 0; i < 200 && cur.getTime() <= end.getTime(); i++) {
    out.push(cur.toISOString());
    cur = addBucket(cur, bucket);
  }
  return out;
}

function defaultRangeForBucket(bucket: TrendBucket): { from: Date; to: Date } {
  const to = new Date();
  const from = new Date(to);
  // Subtract (periods - 1) so the inclusive [from..to] spine emits exactly
  // `defaultPeriods` buckets after truncation (e.g. 12 months, not 13).
  const periods = BUCKET_INTERVALS[bucket].defaultPeriods - 1;
  if (bucket === "week") from.setUTCDate(from.getUTCDate() - periods * 7);
  else if (bucket === "month") from.setUTCMonth(from.getUTCMonth() - periods);
  else if (bucket === "quarter") from.setUTCMonth(from.getUTCMonth() - periods * 3);
  else from.setUTCFullYear(from.getUTCFullYear() - periods);
  return { from, to };
}

type TrendPoint = { period: string; value: number | null };

function fillSpine(spine: string[], rows: { period: Date | string; value: number | string | null }[], opts: { defaultZero: boolean }): TrendPoint[] {
  const map = new Map<string, number | null>();
  for (const r of rows) {
    const key = new Date(r.period).toISOString();
    const v = r.value == null ? null : Number(r.value);
    map.set(key, v);
  }
  return spine.map((p) => {
    if (map.has(p)) return { period: p, value: map.get(p)! };
    return { period: p, value: opts.defaultZero ? 0 : null };
  });
}

router.get("/users/:userId/profile/trends", async (req: AuthedRequest, res) => {
  const viewer = req.portalUser!;
  const userId = String(req.params.userId);
  const [row, settings, rolePerms, override] = await Promise.all([
    loadProfileUser(userId),
    getProfileSettings(),
    getRoleProfilePerms(),
    getUserProfileOverride(userId),
  ]);
  if (!row) { res.status(404).json({ message: "User not found" }); return; }
  const visibility = isProfileVisibleToViewer({
    viewerId: viewer.id, viewerRole: viewer.role, targetUserId: userId,
    globalEnabled: settings.enabled, override,
  });
  if (!visibility.visible) {
    res.status(403).json({ message: "Profile is not publicly visible", reason: visibility.reason });
    return;
  }
  const ctx = buildProfileVisibilityCtx({ viewer, targetUserId: userId, settings, rolePerms });

  const bucketRaw = String(req.query.bucket ?? "month");
  const bucket: TrendBucket = (["week", "month", "quarter", "year"] as TrendBucket[]).includes(bucketRaw as TrendBucket)
    ? (bucketRaw as TrendBucket)
    : "month";

  const fromQ = req.query.from ? new Date(String(req.query.from)) : null;
  const toQ = req.query.to ? new Date(String(req.query.to)) : null;
  let from: Date, to: Date;
  if (fromQ && toQ && !isNaN(fromQ.getTime()) && !isNaN(toQ.getTime()) && fromQ <= toQ) {
    from = fromQ; to = toQ;
  } else {
    const def = defaultRangeForBucket(bucket);
    from = def.from; to = def.to;
  }
  const spine = bucketSpine(from, to, bucket);
  const truncSql = BUCKET_INTERVALS[bucket].sql;

  // Pull each metric in parallel. We don't gate the query itself by viewer
  // permission — we always compute the data, then strip it from the response
  // for viewers who aren't permitted to see the corresponding stat. This
  // keeps the SQL simple and the visibility logic in one place.
  const sched = await pool.query<{ days_of_week: number[] | null }>(
    "select days_of_week from user_schedules where user_id = $1",
    [userId],
  );
  const daysOfWeek = sched.rows[0]?.days_of_week ?? [1, 2, 3, 4, 5];

  const [
    ticketsClosedRows,
    hoursWorkedRows,
    avgResolutionRows,
    tasksCompletedRows,
    attendanceRows,
    firstResponseRows,
  ] = await Promise.all([
    pool.query<{ period: Date; value: string }>(
      `select date_trunc('${truncSql}', resolved_at) as period, count(*)::int as value
       from tickets
       where assigned_to_id = $1 and resolved_at is not null
         and resolved_at >= $2 and resolved_at <= $3
       group by 1`,
      [userId, from, to],
    ),
    pool.query<{ period: Date; value: string }>(
      `select date_trunc('${truncSql}', clock_in_at) as period,
              round(sum(extract(epoch from (coalesce(clock_out_at, clock_in_at) - clock_in_at)) / 3600.0)::numeric, 2) as value
       from time_entries
       where user_id = $1 and clock_in_at >= $2 and clock_in_at <= $3
       group by 1`,
      [userId, from, to],
    ),
    pool.query<{ period: Date; value: string }>(
      `select date_trunc('${truncSql}', resolved_at) as period,
              round(avg(extract(epoch from (resolved_at - created_at)) / 3600.0)::numeric, 2) as value
       from tickets
       where assigned_to_id = $1 and resolved_at is not null
         and resolved_at >= $2 and resolved_at <= $3
       group by 1`,
      [userId, from, to],
    ),
    pool.query<{ period: Date; value: string }>(
      `select date_trunc('${truncSql}', updated_at) as period, count(*)::int as value
       from tasks
       where assigned_to_id = $1 and status = 'Completed'
         and updated_at >= $2 and updated_at <= $3
       group by 1`,
      [userId, from, to],
    ),
    // attendance_consistency: actual distinct work-days clocked in / scheduled
    // work-days in the bucket, expressed as percent (0-100). Capped at 100 so
    // weekend overtime doesn't push someone over.
    pool.query<{ period: Date; value: string }>(
      `with days as (
         select generate_series($2::date, $3::date, '1 day'::interval) as day
       ),
       expected as (
         select date_trunc('${truncSql}', day) as period, count(*)::int as expected_days
         from days
         where extract(dow from day)::int = any($4::int[])
         group by 1
       ),
       actual as (
         select date_trunc('${truncSql}', clock_in_at) as period,
                count(distinct (clock_in_at at time zone 'UTC')::date)::int as actual_days
         from time_entries
         where user_id = $1 and clock_in_at >= $2 and clock_in_at <= $3
         group by 1
       )
       select e.period,
              least(100, round(coalesce(a.actual_days, 0)::numeric / nullif(e.expected_days, 0) * 100, 1)) as value
       from expected e left join actual a on a.period = e.period`,
      [userId, from, to, daysOfWeek],
    ),
    pool.query<{ period: Date; value: string }>(
      `select date_trunc('${truncSql}', t.created_at) as period,
              round(avg(extract(epoch from (fc.first_at - t.created_at)) / 3600.0)::numeric, 2) as value
       from tickets t
       join lateral (
         select min(created_at) as first_at
         from ticket_comments
         where ticket_id = t.id and author_id = $1 and created_at >= t.created_at
       ) fc on fc.first_at is not null
       where t.assigned_to_id = $1 and t.created_at >= $2 and t.created_at <= $3
       group by 1`,
      [userId, from, to],
    ),
  ]);

  // Per-metric -> stat key mapping for visibility filtering.
  const metricStat: Record<string, StatKey> = {
    ticketsClosed: "ticketsClosed",
    hoursWorked: "totalTimeWorked",
    avgResolutionHours: "avgResolutionTime",
    tasksCompleted: "completedTickets",
    attendanceConsistency: "totalTimeWorked",
    firstResponseHours: "avgResolutionTime",
  };

  function metric(key: string, rows: { period: Date | string; value: string | number | null }[], defaultZero: boolean) {
    const stat = metricStat[key];
    const visible = ctx.canSeeStat(stat);
    const hiddenInPublic = settings.statVisibility[stat] === false;
    return {
      key,
      stat,
      visible,
      hiddenInPublic,
      series: visible ? fillSpine(spine, rows, { defaultZero }) : null,
    };
  }

  res.json({
    bucket,
    from: from.toISOString(),
    to: to.toISOString(),
    spine,
    metrics: {
      ticketsClosed: metric("ticketsClosed", ticketsClosedRows.rows, true),
      hoursWorked: metric("hoursWorked", hoursWorkedRows.rows, true),
      avgResolutionHours: metric("avgResolutionHours", avgResolutionRows.rows, false),
      tasksCompleted: metric("tasksCompleted", tasksCompletedRows.rows, true),
      attendanceConsistency: metric("attendanceConsistency", attendanceRows.rows, false),
      firstResponseHours: metric("firstResponseHours", firstResponseRows.rows, false),
    },
  });
});

// ============================================================
// end public profile system
// ============================================================

router.get("/tasks", async (req: AuthedRequest, res) => {
  await runDueRecurringRules();
  const parsed = api.ListTasksQueryParams.parse(req.query);
  const conditions: string[] = [];
  const params: unknown[] = [];
  if (parsed.view === "mineToday") {
    params.push(req.portalUser!.id, req.portalUser!.role);
    conditions.push(`(tasks.assigned_to_id = $${params.length - 1} or tasks.assigned_role = $${params.length}) and tasks.due_date::date <= current_date`);
  }
  if (parsed.view === "overdue") conditions.push("tasks.due_date < now() and tasks.status not in ('Completed','Cancelled')");
  if (parsed.view === "recurring") conditions.push("tasks.recurring = true");
  if (parsed.sourceRuleId) {
    params.push(parsed.sourceRuleId);
    conditions.push(`tasks.source_rule_id = $${params.length}`);
  }
  const where = conditions.length ? `where ${conditions.join(" and ")}` : "";
  res.json(api.ListTasksResponse.parse(await tasks(where, params)));
});

router.post("/tasks", requirePermission("manage_tasks"), async (req: AuthedRequest, res) => {
  const body = api.CreateTaskBody.parse(req.body);
  const taskId = id("task");
  // Tasks created already-closed (rare, but possible — e.g. logging a finished
  // ad-hoc item) get the closer columns stamped up front so the recurring
  // rule's expanded list still surfaces who closed it.
  const createdTerminal = body.status === "Completed" || body.status === "Cancelled";
  await pool.query(
    "insert into tasks (id,title,assigned_to_id,assigned_role,client_id,ticket_id,due_date,priority,status,notes,created_by_id,completed_by_id,completed_at) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)",
    [
      taskId, body.title, body.assignedToId ?? null, body.assignedRole ?? null,
      body.clientId ?? null, body.ticketId ?? null, body.dueDate, body.priority,
      body.status, body.notes ?? "", req.portalUser!.id,
      createdTerminal ? req.portalUser!.id : null,
      createdTerminal ? new Date().toISOString() : null,
    ],
  );
  await audit(req.portalUser!.id, "task_create", "task", taskId, `${req.portalUser!.name} created task ${body.title}`);
  // Optional convenience: drop the task into the assignee's daily checklist
  // for today so it shows up alongside their templated items. Only meaningful
  // when the task is assigned to a specific user.
  if (body.addToDailyChecklist && body.assignedToId) {
    const added = await addTaskToTodayChecklist(body.assignedToId, taskId, body.title);
    if (added?.created) {
      await audit(req.portalUser!.id, "checklist_task_add", "checklist", added.checklistId, `${req.portalUser!.name} added task "${body.title}" to today's checklist`);
    }
  }
  // @-mention fan-out for the task notes (visible to all staff — tasks
  // don't have per-task role visibility, so allowedRoles is null). We
  // capture the recipient set so the generic "task assigned" notify below
  // can skip anyone who was already pinged by name and avoid double
  // notifications — same dedupe pattern used by ticket comments.
  const taskMentioned = await notifyMentions({
    body: body.notes ?? "",
    actorId: req.portalUser!.id,
    actorName: req.portalUser!.name,
    contextLabel: body.title,
    entityType: "task",
    entityId: taskId,
    allowedRoles: null,
  });
  if (body.assignedToId && !taskMentioned.has(body.assignedToId)) {
    await notify({
      userId: body.assignedToId,
      title: `Task assigned: ${body.title}`,
      body: `${req.portalUser!.name} assigned a ${body.priority.toLowerCase()}-priority task to you, due ${new Date(body.dueDate).toLocaleString()}.`,
      type: "task",
      category: "task.assigned",
      entityType: "task",
      entityId: taskId,
    });
  } else if (body.assignedRole && !body.assignedToId) {
    const roleUserIds = (await getActiveUserIdsByRole(body.assignedRole))
      .filter((uid) => !taskMentioned.has(uid));
    await notifyUsers({
      userIds: roleUserIds,
      excludeUserId: req.portalUser!.id,
      category: "task.assigned",
      title: `Task assigned to ${body.assignedRole}: ${body.title}`,
      body: `${req.portalUser!.name} assigned a ${body.priority.toLowerCase()}-priority task to your role.`,
      type: "task",
      entityType: "task",
      entityId: taskId,
    });
  }
  const [created] = await tasks("where tasks.id = $1", [taskId]);
  res.status(201).json(api.ListTasksResponseItem.parse(created));
});

router.patch("/tasks/:id", async (req: AuthedRequest, res) => {
  const params = api.UpdateTaskParams.parse(req.params);
  const body = api.UpdateTaskBody.parse(req.body);
  const current = await pool.query("select * from tasks where id = $1", [params.id]);
  if (!current.rows[0]) { res.status(404).json({ message: "Task not found" }); return; }
  const owns = current.rows[0].assigned_to_id === req.portalUser!.id || current.rows[0].assigned_role === req.portalUser!.role;
  if (!owns && !can(req.portalUser!.role, "manage_tasks") && !can(req.portalUser!.role, "manage_team")) { res.status(403).json({ message: "Forbidden" }); return; }
  const setAssignedTo = Object.prototype.hasOwnProperty.call(body, "assignedToId");
  const setAssignedRole = Object.prototype.hasOwnProperty.call(body, "assignedRole");
  // Stamp / clear who closed the task so the recurring rule's expanded task
  // list can render "by Alex 2h ago" next to the status pill without making
  // an extra round-trip per task. We only touch the columns when the status
  // is actually changing — re-issuing PATCH with the same status preserves
  // whoever closed it the first time.
  const TERMINAL_STATUSES = new Set(["Completed", "Cancelled"]);
  const oldStatus: string = current.rows[0].status;
  const newStatus: string | undefined = body.status;
  let setCompleted: "stamp" | "clear" | "noop" = "noop";
  if (newStatus && newStatus !== oldStatus) {
    if (TERMINAL_STATUSES.has(newStatus)) setCompleted = "stamp";
    else if (TERMINAL_STATUSES.has(oldStatus)) setCompleted = "clear";
  }
  await pool.query(
    `update tasks set
       title = coalesce($1, title),
       assigned_to_id = case when $2::boolean then $3 else assigned_to_id end,
       assigned_role = case when $4::boolean then $5 else assigned_role end,
       due_date = coalesce($6, due_date),
       priority = coalesce($7, priority),
       status = coalesce($8, status),
       notes = coalesce($9, notes),
       completed_by_id = case
         when $11 = 'stamp' then $12
         when $11 = 'clear' then null
         else completed_by_id
       end,
       completed_at = case
         when $11 = 'stamp' then now()
         when $11 = 'clear' then null
         else completed_at
       end,
       updated_at = now()
     where id = $10`,
    [
      body.title ?? null,
      setAssignedTo, body.assignedToId ?? null,
      setAssignedRole, body.assignedRole ?? null,
      body.dueDate ?? null,
      body.priority ?? null,
      body.status ?? null,
      body.notes ?? null,
      params.id,
      setCompleted,
      req.portalUser!.id,
    ]
  );
  await audit(req.portalUser!.id, "task_update", "task", params.id, `${req.portalUser!.name} updated task ${params.id}`);
  const cur = current.rows[0];
  const taskTitle: string = body.title ?? cur.title;
  const oldAssignee: string | null = cur.assigned_to_id ?? null;
  // @-mention fan-out for newly-added mentions in task notes.
  if (body.notes !== undefined) {
    const prevTokens = extractMentions(cur.notes ?? "");
    const nextTokens = extractMentions(body.notes ?? "");
    const added = diffMentions(prevTokens, nextTokens);
    if (added.length > 0) {
      await notifyMentions({
        body: added.map(serializeMention).join(" "),
        actorId: req.portalUser!.id,
        actorName: req.portalUser!.name,
        contextLabel: taskTitle,
        entityType: "task",
        entityId: params.id,
        allowedRoles: null,
      });
    }
  }
  if (setAssignedTo && body.assignedToId && body.assignedToId !== oldAssignee) {
    await notify({
      userId: body.assignedToId,
      title: `Task assigned: ${taskTitle}`,
      body: `${req.portalUser!.name} assigned this task to you.`,
      type: "task",
      category: "task.assigned",
      entityType: "task",
      entityId: params.id,
    });
  }
  if (body.status && body.status !== cur.status && body.status === "Completed") {
    const creatorId: string | null = cur.created_by_id ?? null;
    if (creatorId && creatorId !== req.portalUser!.id && creatorId !== "system") {
      await notify({
        userId: creatorId,
        title: `Task completed: ${taskTitle}`,
        body: `${req.portalUser!.name} completed a task you created.`,
        type: "task",
        category: "task.completed",
        entityType: "task",
        entityId: params.id,
      });
    }
    // Re-evaluate recurring-tasks-completed on Completed transition.
    const completerId: string | null = cur.assigned_to_id ?? null;
    if (completerId) {
      void evaluateBadgesForUser(completerId, { triggers: ["recurring_tasks_completed_total"] });
    }
  }
  const [updated] = await tasks("where tasks.id = $1", [params.id]);
  res.json(api.UpdateTaskResponse.parse(updated));
});

// Push an already-created task onto someone's daily checklist for today.
// Useful when the manager forgot to tick "add to daily checklist" at create
// time, or when a task is reassigned and the new owner needs a reminder.
router.post("/tasks/:id/checklist", async (req: AuthedRequest, res) => {
  const params = api.AddTaskToChecklistParams.parse(req.params);
  const current = await pool.query("select * from tasks where id = $1", [params.id]);
  if (!current.rows[0]) { res.status(404).json({ message: "Task not found" }); return; }
  const cur = current.rows[0];
  // Same authorization rules as PATCH /tasks/:id: managers, the task owner,
  // or anyone in the assigned role can drop the task onto a checklist.
  const owns = cur.assigned_to_id === req.portalUser!.id || cur.assigned_role === req.portalUser!.role;
  if (!owns && !can(req.portalUser!.role, "manage_tasks") && !can(req.portalUser!.role, "manage_team")) {
    res.status(403).json({ message: "Forbidden" });
    return;
  }
  const assigneeId: string | null = cur.assigned_to_id ?? null;
  if (!assigneeId) {
    res.status(400).json({ message: "Task must be assigned to a specific user before adding to a daily checklist" });
    return;
  }
  const added = await addTaskToTodayChecklist(assigneeId, params.id, cur.title as string);
  if (!added) {
    res.status(404).json({ message: "Assignee not found or inactive" });
    return;
  }
  if (added.created) {
    await audit(req.portalUser!.id, "checklist_task_add", "checklist", added.checklistId, `${req.portalUser!.name} added task "${cur.title}" to today's checklist`);
  }
  res.status(204).end();
});

type RecurringRuleRow = {
  id: string;
  title: string;
  cadence: string;
  assignment_type: string;
  assignee: string;
  assignee_name: string | null;
  client_id: string | null;
  client_name: string | null;
  ticket_id: string | null;
  ticket_number: string | null;
  ticket_title: string | null;
  day_of_week: number | null;
  day_of_month: number | null;
  time_of_day: string | null;
  priority: string | null;
  next_run_at: Date | string | null;
  active: boolean;
  last_run_at: Date | string | null;
  last_run_created_by_id: string | null;
  last_run_by_name: string | null;
  generated_count: number | string | null;
  open_count: number | string | null;
  completed_count: number | string | null;
  overdue_count: number | string | null;
};

function recurringRunSource(createdById: string | null | undefined): "manual" | "scheduled" | null {
  if (!createdById) return null;
  return createdById === "system" ? "scheduled" : "manual";
}

function mapRecurringRule(row: RecurringRuleRow) {
  const lastSource = recurringRunSource(row.last_run_created_by_id);
  const lastRunByName = lastSource === "manual" ? row.last_run_by_name ?? null : null;
  const lastRunById = lastSource === "manual" ? row.last_run_created_by_id ?? null : null;
  return {
    id: row.id,
    title: row.title,
    cadence: row.cadence,
    assignmentType: row.assignment_type,
    assignee: row.assignee,
    assigneeName: row.assignee_name ?? null,
    clientId: row.client_id ?? null,
    clientName: row.client_name ?? null,
    ticketId: row.ticket_id ?? null,
    ticketNumber: row.ticket_number ?? null,
    ticketTitle: row.ticket_title ?? null,
    dayOfWeek: row.day_of_week ?? null,
    dayOfMonth: row.day_of_month ?? null,
    timeOfDay: row.time_of_day ?? null,
    priority: row.priority ?? "Medium",
    nextRunAt: iso(row.next_run_at) ?? today(),
    active: Boolean(row.active),
    lastRunAt: iso(row.last_run_at),
    lastRunSource: lastSource,
    lastRunById,
    lastRunByName,
    generatedCount: Number(row.generated_count ?? 0),
    openCount: Number(row.open_count ?? 0),
    completedCount: Number(row.completed_count ?? 0),
    overdueCount: Number(row.overdue_count ?? 0),
  };
}

// `last` finds the most recently generated task for the rule and exposes its
// creator id (and the creator's display name when they are a real portal
// user). The `created_by_id` column distinguishes scheduler runs ("system")
// from manual "Run now" clicks (the actor's user id), so the UI can surface
// who triggered the most recent run rather than blending both sources into a
// single "Last run" timestamp.
const RECURRING_RULE_SELECT = `
  select rr.*,
    case when rr.assignment_type = 'employee' then u.name else null end as assignee_name,
    ${clientDisplayNameSql("c")} as client_name,
    t.ticket_number as ticket_number,
    t.title as ticket_title,
    gen.last_run_at as last_run_at,
    last.created_by_id as last_run_created_by_id,
    last_actor.name as last_run_by_name,
    coalesce(gen.generated_count, 0) as generated_count,
    coalesce(gen.open_count, 0) as open_count,
    coalesce(gen.completed_count, 0) as completed_count,
    coalesce(gen.overdue_count, 0) as overdue_count
  from recurring_rules rr
  left join portal_users u on rr.assignment_type = 'employee' and u.id = rr.assignee
  left join clients c on c.id = rr.client_id
  left join tickets t on t.id = rr.ticket_id
  left join (
    select source_rule_id,
      max(created_at) as last_run_at,
      count(*)::int as generated_count,
      count(*) filter (where status not in ('Completed', 'Cancelled'))::int as open_count,
      count(*) filter (where status in ('Completed', 'Cancelled'))::int as completed_count,
      count(*) filter (where status not in ('Completed', 'Cancelled') and due_date < now())::int as overdue_count
    from tasks
    where source_rule_id is not null
    group by source_rule_id
  ) gen on gen.source_rule_id = rr.id
  left join lateral (
    select created_by_id
      from tasks
     where source_rule_id = rr.id
     order by created_at desc
     limit 1
  ) last on true
  left join portal_users last_actor on last_actor.id = last.created_by_id
`;

/**
 * Compute the next scheduled occurrence of a recurring rule strictly after the
 * given `after` timestamp. Used both to advance `next_run_at` to its next
 * future slot (anchor = now) and to enumerate missed occurrences during
 * catch-up after server downtime (anchor = previous occurrence).
 */
function computeNextOccurrenceAfter(
  cadence: string,
  dayOfWeek: number | null | undefined,
  dayOfMonth: number | null | undefined,
  timeOfDay: string | null | undefined,
  after: Date,
): Date {
  let hours = 9, minutes = 0;
  if (timeOfDay && /^\d{1,2}:\d{2}$/.test(timeOfDay)) {
    const [h, m] = timeOfDay.split(":").map(Number);
    hours = h; minutes = m;
  }
  const next = new Date(after);
  next.setHours(hours, minutes, 0, 0);
  if (cadence === "daily") {
    if (next <= after) next.setDate(next.getDate() + 1);
  } else if (cadence === "weekly") {
    const target = typeof dayOfWeek === "number" ? dayOfWeek : next.getDay();
    let diff = (target - next.getDay() + 7) % 7;
    if (diff === 0 && next <= after) diff = 7;
    next.setDate(next.getDate() + diff);
  } else if (cadence === "monthly" || cadence === "quarterly") {
    const target = typeof dayOfMonth === "number" ? dayOfMonth : next.getDate();
    const setToTargetDay = (d: Date) => {
      const monthStart = new Date(d.getFullYear(), d.getMonth(), 1, hours, minutes, 0, 0);
      const lastDay = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
      monthStart.setDate(Math.min(Math.max(target, 1), lastDay));
      return monthStart;
    };
    let candidate = setToTargetDay(next);
    if (candidate <= after) {
      const bumped = new Date(next.getFullYear(), next.getMonth() + (cadence === "quarterly" ? 3 : 1), 1);
      candidate = setToTargetDay(bumped);
    }
    return candidate;
  }
  return next;
}

function computeNextRunAt(cadence: string, dayOfWeek: number | null | undefined, dayOfMonth: number | null | undefined, timeOfDay: string | null | undefined): Date {
  return computeNextOccurrenceAfter(cadence, dayOfWeek, dayOfMonth, timeOfDay, new Date());
}

/**
 * Maximum number of catch-up tasks generated for a single recurring rule in
 * one sweep. If the server has been down long enough that more occurrences
 * were missed than this cap, the remaining ones are skipped and `next_run_at`
 * is fast-forwarded to the next future slot. This keeps a long outage from
 * generating thousands of tasks at once. Configurable via env so different
 * deployments can pick a value that matches their workflow.
 */
const RECURRING_TASK_CATCH_UP_CAP = (() => {
  const raw = Number(process.env["RECURRING_TASK_MAX_CATCH_UP"]);
  if (Number.isFinite(raw) && raw >= 1) return Math.floor(raw);
  return 14;
})();

type RecurringGenerationRow = {
  id: string;
  title: string;
  cadence: string;
  assignment_type: string;
  assignee: string;
  client_id: string | null;
  ticket_id: string | null;
  day_of_week: number | null;
  day_of_month: number | null;
  time_of_day: string | null;
  priority: string | null;
  next_run_at: Date;
  company_id: string;
};

let runRecurringRulesPromise: Promise<{ generated: number }> | null = null;

export async function runDueRecurringRules(): Promise<{ generated: number }> {
  if (runRecurringRulesPromise) return runRecurringRulesPromise;
  runRecurringRulesPromise = (async () => {
    let generated = 0;
    try {
      // admin_mode lets us scan all companies' recurring rules in one query.
      // We then re-enter a per-tenant transaction for each rule below so the
      // BEFORE INSERT trigger stamps the right company_id.
      const due = await withAdminContext(async () =>
        pool.query<RecurringGenerationRow>(
          `select id, title, cadence, assignment_type, assignee, client_id, ticket_id,
                  day_of_week, day_of_month, time_of_day, priority, next_run_at, company_id
             from recurring_rules
            where active = true and next_run_at <= now()
            order by next_run_at asc
            limit 200`,
        ),
      );
      const now = new Date();
      for (const rule of due.rows) {
        // Process this rule entirely inside the rule's own tenant context
        // so the trigger stamps tasks/notifications with the right
        // company_id (and RLS keeps reads scoped to the same tenant).
        // Per-rule try/catch: a single rule's failure must not abort the
        // rest of the sweep (or other tenants' rules).
        try {
        await withTenantContext(rule.company_id, async () => {
        const assignedToId = rule.assignment_type === "employee" ? rule.assignee : null;
        const assignedRole = rule.assignment_type === "role" ? rule.assignee : null;
        const priority = rule.priority ?? "Medium";
        const title = rule.title;
        const createdById = "system";

        // Enumerate every occurrence at or before `now` starting from the
        // rule's stored `next_run_at`. If the server has been down (or the
        // rule's `next_run_at` was set far in the past), this collects the
        // entire missed backlog so we can decide which slots to actually
        // create tasks for.
        //
        // A hard ceiling guards against a misconfigured cadence producing an
        // infinite loop; in practice the catch-up cap below is what bounds
        // the user-visible behavior.
        const ENUMERATION_HARD_LIMIT = 10_000;
        let cursor = rule.next_run_at instanceof Date ? rule.next_run_at : new Date(rule.next_run_at);
        const missed: Date[] = [];
        while (cursor <= now && missed.length < ENUMERATION_HARD_LIMIT) {
          missed.push(new Date(cursor));
          cursor = computeNextOccurrenceAfter(rule.cadence, rule.day_of_week, rule.day_of_month, rule.time_of_day, cursor);
        }

        // When more occurrences were missed than the per-rule cap allows,
        // keep the *most recent* N — recent missed work is almost always more
        // actionable than work from weeks or months ago. Older missed slots
        // are dropped (and counted in the warning log) so a long outage can
        // never create thousands of tasks at once.
        let toCreate = missed;
        let skipped = 0;
        if (missed.length > RECURRING_TASK_CATCH_UP_CAP) {
          skipped = missed.length - RECURRING_TASK_CATCH_UP_CAP;
          toCreate = missed.slice(-RECURRING_TASK_CATCH_UP_CAP);
          logger.warn(
            { ruleId: rule.id, cap: RECURRING_TASK_CATCH_UP_CAP, skipped, totalMissed: missed.length },
            "Recurring rule catch-up cap reached; dropping oldest missed occurrences",
          );
        }

        const createdTasks: { taskId: string; dueDate: Date }[] = [];
        for (const dueDate of toCreate) {
          const taskId = id("task");
          const notes = `Auto-generated from recurring rule "${rule.title}".`;
          await pool.query(
            `insert into tasks (id, title, assigned_to_id, assigned_role, client_id, ticket_id, due_date, priority, status, recurring, source_rule_id, notes, created_by_id)
             values ($1,$2,$3,$4,$5,$6,$7,$8,'Pending', true, $9, $10, $11)`,
            [taskId, title, assignedToId, assignedRole, rule.client_id, rule.ticket_id, dueDate, priority, rule.id, notes, createdById],
          );
          createdTasks.push({ taskId, dueDate });
          generated++;
        }

        // Notify the assignee(s). When the catch-up sweep created multiple
        // tasks for the same rule (typically after server downtime), roll them
        // into a single summary so users don't wake up to a flood of nearly
        // identical alerts. A single task keeps the existing per-task
        // notification with its deep link to the task.
        if (createdTasks.length > 0 && (assignedToId || assignedRole)) {
          try {
            if (createdTasks.length === 1) {
              const only = createdTasks[0]!;
              if (assignedToId) {
                await createNotification({
                  recipients: { userId: assignedToId },
                  category: "task.assigned",
                  title: `Recurring task generated: ${title}`,
                  body: `A new task from "${rule.title}" was generated for you, due ${only.dueDate.toLocaleString()}.`,
                  type: "task",
                  entityType: "task",
                  entityId: only.taskId,
                });
              } else if (assignedRole) {
                await createNotification({
                  recipients: { role: assignedRole as Role },
                  category: "task.assigned",
                  title: `Recurring task generated: ${title}`,
                  body: `A new task from "${rule.title}" was generated for the ${assignedRole} role, due ${only.dueDate.toLocaleString()}.`,
                  type: "task",
                  entityType: "task",
                  entityId: only.taskId,
                });
              }
            } else {
              const count = createdTasks.length;
              const earliest = createdTasks[0]!.dueDate;
              const latest = createdTasks[createdTasks.length - 1]!.dueDate;
              const summaryTitle = `${count} missed tasks from "${rule.title}" were generated`;
              const rangeText = `Due dates ${earliest.toLocaleString()} – ${latest.toLocaleString()}.`;
              if (assignedToId) {
                await createNotification({
                  recipients: { userId: assignedToId },
                  category: "task.assigned",
                  title: summaryTitle,
                  body: `${count} catch-up tasks were generated for you. ${rangeText}`,
                  type: "task",
                  entityType: "task",
                  link: "/tasks",
                });
              } else if (assignedRole) {
                await createNotification({
                  recipients: { role: assignedRole as Role },
                  category: "task.assigned",
                  title: summaryTitle,
                  body: `${count} catch-up tasks were generated for the ${assignedRole} role. ${rangeText}`,
                  type: "task",
                  entityType: "task",
                  link: "/tasks",
                });
              }
            }
          } catch (notifyErr) {
            logger.error(
              { err: notifyErr, ruleId: rule.id, count: createdTasks.length },
              "Failed to send recurring-task notification",
            );
          }
        }

        // `cursor` is the first occurrence strictly after `now` once the loop
        // above exits, so it's the correct value for `next_run_at` going
        // forward. If nothing was missed (rule wasn't actually due), `cursor`
        // still points at the original `next_run_at`, which is fine.
        await pool.query(`update recurring_rules set next_run_at = $1 where id = $2`, [cursor, rule.id]);
        }); // end withTenantContext for this rule
        } catch (ruleErr) {
          logger.error({ err: ruleErr, ruleId: rule.id, companyId: rule.company_id }, "recurring_rule_processing_failed");
        }
      }
    } catch (err) {
      logger.error({ err }, "Failed to generate recurring tasks");
    } finally {
      runRecurringRulesPromise = null;
    }
    if (generated > 0) {
      logger.info({ generated }, "Generated recurring tasks");
    }
    return { generated };
  })();
  return runRecurringRulesPromise;
}

let runSweepsPromise: Promise<void> | null = null;

/**
 * Periodic sweep that emits time-based notifications:
 *   - task.due_soon: tasks assigned to a user, not done, due within 24h
 *   - task.overdue:  tasks past due_date, daily reminder
 *   - system:        clocked-in for >12h with no clock_out (forgot-clock-out)
 *
 * Each emission uses {@link notifyOnce} keyed by entity_id (with date suffix
 * where appropriate) so the same notification is not sent twice.
 */
export const NOTIFICATION_SWEEP_INTERVAL_MS = 5 * 60 * 1000;

export async function runNotificationSweeps(): Promise<void> {
  if (runSweepsPromise) return runSweepsPromise;
  runSweepsPromise = (async () => {
    const startedAt = Date.now();
    let dueSoonCount = 0;
    let overdueCount = 0;
    let forgotClockOutCount = 0;
    try {
      // The sweep depends on the `category` / `entity_type` / `entity_id`
      // columns that `seed()` adds during the boot migration. On a cold start
      // the sweep runs before any HTTP request triggers `seed()`, so call it
      // here too — it's idempotent and short-circuits after the first run.
      await seed();
      // The SELECTs below run without tenant context so RLS lets us see
      // every company's rows in one shot. Each downstream `notifyOnce`
      // (which inserts into `notifications`) is then wrapped in the
      // source row's own tenant context so the trigger stamps the right
      // company_id — without this, all sweep notifications would silently
      // be misrouted into co-demo via the trigger's legacy fallback.

      // Tasks due within the next 24 hours — admin_mode so we can scan all tenants.
      const dueSoon = await withAdminContext(async () =>
        pool.query<{ id: string; title: string; assigned_to_id: string; due_date: Date; company_id: string }>(
          `select id, title, assigned_to_id, due_date, company_id
             from tasks
            where assigned_to_id is not null
              and status not in ('Completed','Cancelled')
              and due_date > now()
              and due_date <= now() + interval '24 hours'`,
        ),
      );
      for (const t of dueSoon.rows) {
        try {
          const sent = await withTenantContext(t.company_id, () =>
            notifyOnce({
              userId: t.assigned_to_id,
              category: "task.due_soon",
              title: `Task due soon: ${t.title}`,
              body: `Due ${new Date(t.due_date).toLocaleString()}.`,
              type: "task",
              entityType: "task",
              entityId: t.id,
            }),
          );
          if (sent) dueSoonCount++;
        } catch (err) {
          logger.warn({ err, taskId: t.id, companyId: t.company_id }, "task_due_soon_notify_failed");
        }
      }

      // Overdue tasks — daily reminder per (user, task, day) — admin_mode to scan all tenants.
      const overdue = await withAdminContext(async () =>
        pool.query<{ id: string; title: string; assigned_to_id: string; due_date: Date; company_id: string }>(
          `select id, title, assigned_to_id, due_date, company_id
             from tasks
            where assigned_to_id is not null
              and status not in ('Completed','Cancelled')
              and due_date < now()`,
        ),
      );
      const dayKey = new Date().toISOString().slice(0, 10);
      for (const t of overdue.rows) {
        try {
          const sent = await withTenantContext(t.company_id, () =>
            notifyOnce({
              userId: t.assigned_to_id,
              category: "task.overdue",
              title: `Task overdue: ${t.title}`,
              body: `Was due ${new Date(t.due_date).toLocaleString()}.`,
              type: "task",
              entityType: "task",
              entityId: `${t.id}:${dayKey}`,
              link: "/tasks",
            }),
          );
          if (sent) overdueCount++;
        } catch (err) {
          logger.warn({ err, taskId: t.id, companyId: t.company_id }, "task_overdue_notify_failed");
        }
      }

      // Forgot to clock out — clocked in for over 12 hours — admin_mode to scan all tenants.
      const stale = await withAdminContext(async () =>
        pool.query<{ id: string; user_id: string; clock_in_at: Date; company_id: string }>(
          `select id, user_id, clock_in_at, company_id
             from time_entries
            where clock_out_at is null
              and clock_in_at < now() - interval '12 hours'`,
        ),
      );
      for (const e of stale.rows) {
        try {
          const sent = await withTenantContext(e.company_id, () =>
            notifyOnce({
              userId: e.user_id,
              category: "system",
              title: "Did you forget to clock out?",
              body: `You've been clocked in since ${new Date(e.clock_in_at).toLocaleString()}.`,
              type: "time_clock",
              entityType: "time_entry",
              entityId: `${e.id}:${dayKey}`,
              link: "/time-clock",
            }),
          );
          if (sent) forgotClockOutCount++;
        } catch (err) {
          logger.warn({ err, entryId: e.id, companyId: e.company_id }, "forgot_clock_out_notify_failed");
        }
      }

      // Re-evaluate window-based badges on every sweep tick so they fire even
      // when no triggering event happened in the past interval.
      await runBadgeSweeps();

      const durationMs = Date.now() - startedAt;
      await pool
        .query(
          `update notification_sweep_status
              set last_run_at = now(),
                  last_success_at = now(),
                  last_duration_ms = $1::integer,
                  last_due_soon_count = $2::integer,
                  last_overdue_count = $3::integer,
                  last_forgot_clock_out_count = $4::integer,
                  total_runs = total_runs + 1,
                  lifetime_due_soon_count = lifetime_due_soon_count + $2::integer,
                  lifetime_overdue_count = lifetime_overdue_count + $3::integer,
                  lifetime_forgot_clock_out_count = lifetime_forgot_clock_out_count + $4::integer,
                  updated_at = now()
            where id = 'singleton'`,
          [durationMs, dueSoonCount, overdueCount, forgotClockOutCount],
        )
        .catch((err) => {
          logger.warn({ err }, "Failed to record notification sweep status");
        });
    } catch (err) {
      logger.error({ err }, "Notification sweep failed");
      const message = err instanceof Error ? err.message : String(err);
      await pool
        .query(
          `update notification_sweep_status
              set last_run_at = now(),
                  last_error_at = now(),
                  last_error_message = $1::text,
                  total_runs = total_runs + 1,
                  total_failures = total_failures + 1,
                  updated_at = now()
            where id = 'singleton'`,
          [message.slice(0, 1000)],
        )
        .catch((logErr) => {
          logger.warn({ err: logErr }, "Failed to record notification sweep failure");
        });
    } finally {
      runSweepsPromise = null;
    }
  })();
  return runSweepsPromise;
}

router.get("/recurring-rules", async (_req, res) => {
  const result = await pool.query(`${RECURRING_RULE_SELECT} order by rr.next_run_at`);
  res.json(api.ListRecurringRulesResponse.parse(result.rows.map(mapRecurringRule)));
});

router.post("/recurring-rules", requireAnyPermission("manage_tasks", "manage_team"), async (req: AuthedRequest, res) => {
  const body = api.CreateRecurringRuleBody.parse(req.body);
  const ruleId = id("rr");
  const nextRun = computeNextRunAt(body.cadence, body.dayOfWeek, body.dayOfMonth, body.timeOfDay);
  await pool.query(
    `insert into recurring_rules (id, title, cadence, assignment_type, assignee, client_id, ticket_id, day_of_week, day_of_month, time_of_day, priority, next_run_at, active)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
    [ruleId, body.title, body.cadence, body.assignmentType, body.assignee, body.clientId ?? null, body.ticketId ?? null, body.dayOfWeek ?? null, body.dayOfMonth ?? null, body.timeOfDay ?? null, body.priority, nextRun, body.active ?? true]
  );
  await audit(req.portalUser!.id, "recurring_rule_create", "recurring_rule", ruleId, `${req.portalUser!.name} created recurring rule ${body.title}`);
  const result = await pool.query(`${RECURRING_RULE_SELECT} where rr.id = $1`, [ruleId]);
  res.status(201).json(api.ListRecurringRulesResponseItem.parse(mapRecurringRule(result.rows[0])));
});

router.patch("/recurring-rules/:id", requireAnyPermission("manage_tasks", "manage_team"), async (req: AuthedRequest, res) => {
  const params = api.UpdateRecurringRuleParams.parse(req.params);
  const body = api.UpdateRecurringRuleBody.parse(req.body);
  const current = await pool.query("select * from recurring_rules where id = $1", [params.id]);
  if (!current.rows[0]) { res.status(404).json({ message: "Recurring rule not found" }); return; }
  const cur = current.rows[0];
  const cadence = body.cadence ?? cur.cadence;
  const dayOfWeek = Object.prototype.hasOwnProperty.call(body, "dayOfWeek") ? body.dayOfWeek ?? null : cur.day_of_week;
  const dayOfMonth = Object.prototype.hasOwnProperty.call(body, "dayOfMonth") ? body.dayOfMonth ?? null : cur.day_of_month;
  const timeOfDay = Object.prototype.hasOwnProperty.call(body, "timeOfDay") ? body.timeOfDay ?? null : cur.time_of_day;
  const recomputeSchedule = body.cadence !== undefined || Object.prototype.hasOwnProperty.call(body, "dayOfWeek") || Object.prototype.hasOwnProperty.call(body, "dayOfMonth") || Object.prototype.hasOwnProperty.call(body, "timeOfDay");
  const nextRun = recomputeSchedule ? computeNextRunAt(cadence, dayOfWeek, dayOfMonth, timeOfDay) : cur.next_run_at;
  const setClient = Object.prototype.hasOwnProperty.call(body, "clientId");
  const setTicket = Object.prototype.hasOwnProperty.call(body, "ticketId");
  await pool.query(
    `update recurring_rules set
       title = coalesce($1, title),
       cadence = coalesce($2, cadence),
       assignment_type = coalesce($3, assignment_type),
       assignee = coalesce($4, assignee),
       client_id = case when $5::boolean then $6 else client_id end,
       ticket_id = case when $7::boolean then $8 else ticket_id end,
       day_of_week = $9,
       day_of_month = $10,
       time_of_day = $11,
       priority = coalesce($12, priority),
       active = coalesce($13, active),
       next_run_at = $14
     where id = $15`,
    [body.title ?? null, body.cadence ?? null, body.assignmentType ?? null, body.assignee ?? null,
      setClient, body.clientId ?? null, setTicket, body.ticketId ?? null,
      dayOfWeek, dayOfMonth, timeOfDay,
      body.priority ?? null, body.active ?? null, nextRun, params.id]
  );
  await audit(req.portalUser!.id, "recurring_rule_update", "recurring_rule", params.id, `${req.portalUser!.name} updated recurring rule ${params.id}`);
  const result = await pool.query(`${RECURRING_RULE_SELECT} where rr.id = $1`, [params.id]);
  res.json(api.UpdateRecurringRuleResponse.parse(mapRecurringRule(result.rows[0])));
});

router.delete("/recurring-rules/:id", requireAnyPermission("manage_tasks", "manage_team"), async (req: AuthedRequest, res) => {
  const params = api.DeleteRecurringRuleParams.parse(req.params);
  const result = await pool.query("delete from recurring_rules where id = $1", [params.id]);
  if (result.rowCount === 0) { res.status(404).json({ message: "Recurring rule not found" }); return; }
  await audit(req.portalUser!.id, "recurring_rule_delete", "recurring_rule", params.id, `${req.portalUser!.name} deleted recurring rule ${params.id}`);
  res.status(204).send();
});

// Manually run a single recurring rule. Generates one task immediately for
// the rule (independent of the scheduler), audits the action, and notifies
// the assignee. Does NOT advance `next_run_at` — the manual run is purely
// additive, and the scheduler still fires per the rule's existing schedule.
router.post("/recurring-rules/:id/run", requireAnyPermission("manage_tasks", "manage_team"), async (req: AuthedRequest, res) => {
  const params = api.RunRecurringRuleParams.parse(req.params);
  const ruleResult = await pool.query<RecurringGenerationRow>(
    `select id, title, cadence, assignment_type, assignee, client_id, ticket_id,
            day_of_week, day_of_month, time_of_day, priority, next_run_at
       from recurring_rules where id = $1`,
    [params.id],
  );
  const rule = ruleResult.rows[0];
  if (!rule) { res.status(404).json({ message: "Recurring rule not found" }); return; }

  const assignedToId = rule.assignment_type === "employee" ? rule.assignee : null;
  const assignedRole = rule.assignment_type === "role" ? rule.assignee : null;
  const priority = rule.priority ?? "Medium";
  const dueDate = new Date();
  const taskId = id("task");
  const notes = `Manually generated from recurring rule "${rule.title}" by ${req.portalUser!.name}.`;
  await pool.query(
    `insert into tasks (id, title, assigned_to_id, assigned_role, client_id, ticket_id, due_date, priority, status, recurring, source_rule_id, notes, created_by_id)
     values ($1,$2,$3,$4,$5,$6,$7,$8,'Pending', true, $9, $10, $11)`,
    [taskId, rule.title, assignedToId, assignedRole, rule.client_id, rule.ticket_id, dueDate, priority, rule.id, notes, req.portalUser!.id],
  );

  await audit(
    req.portalUser!.id,
    "recurring_rule_run_now",
    "recurring_rule",
    rule.id,
    `${req.portalUser!.name} ran recurring rule "${rule.title}" on demand`,
    { taskId },
  );

  if (assignedToId || assignedRole) {
    try {
      if (assignedToId) {
        await createNotification({
          recipients: { userId: assignedToId },
          category: "task.assigned",
          title: `Recurring task generated: ${rule.title}`,
          body: `${req.portalUser!.name} ran "${rule.title}" on demand. A new task was generated for you, due ${dueDate.toLocaleString()}.`,
          type: "task",
          entityType: "task",
          entityId: taskId,
        });
      } else if (assignedRole) {
        await createNotification({
          recipients: { role: assignedRole as Role },
          category: "task.assigned",
          title: `Recurring task generated: ${rule.title}`,
          body: `${req.portalUser!.name} ran "${rule.title}" on demand. A new task was generated for the ${assignedRole} role, due ${dueDate.toLocaleString()}.`,
          type: "task",
          entityType: "task",
          entityId: taskId,
        });
      }
    } catch (notifyErr) {
      logger.error(
        { err: notifyErr, ruleId: rule.id, taskId },
        "Failed to send manual recurring-task notification",
      );
    }
  }

  const [created] = await tasks("where tasks.id = $1", [taskId]);
  res.status(201).json(api.ListTasksResponseItem.parse(created));
});

// Recent run history for a single rule. Each generated task is one "run":
// scheduler runs use the literal "system" creator id, manual "Run now" clicks
// use the triggering portal user's id. Surfaced in the Recurring tab so a
// teammate can tell at a glance whether the most recent task came from the
// scheduler or from a coworker, without leaving the page for the global
// activity feed.
router.get("/recurring-rules/:id/runs", async (req, res) => {
  const params = api.ListRecurringRuleRunsParams.parse(req.params);
  const exists = await pool.query("select 1 from recurring_rules where id = $1", [params.id]);
  if (exists.rowCount === 0) { res.status(404).json({ message: "Recurring rule not found" }); return; }
  const result = await pool.query<{
    task_id: string;
    task_title: string;
    created_at: Date | string;
    created_by_id: string | null;
    actor_name: string | null;
  }>(
    `select t.id as task_id, t.title as task_title, t.created_at, t.created_by_id,
            u.name as actor_name
       from tasks t
       left join portal_users u on u.id = t.created_by_id
      where t.source_rule_id = $1
      order by t.created_at desc
      limit 20`,
    [params.id],
  );
  const runs = result.rows.map(row => {
    const source = recurringRunSource(row.created_by_id) ?? "scheduled";
    return {
      at: iso(row.created_at)!,
      source,
      actorId: source === "manual" ? row.created_by_id : null,
      actorName: source === "manual" ? row.actor_name ?? null : null,
      taskId: row.task_id,
      taskTitle: row.task_title,
    };
  });
  res.json(api.ListRecurringRuleRunsResponse.parse(runs));
});

function isAnnouncementAdmin(user: PortalUser) {
  return user.role === "super_admin" || user.role === "admin";
}

function canManageAnnouncement(user: PortalUser, row: { published_by_id: string }) {
  return isAnnouncementAdmin(user) || row.published_by_id === user.id;
}

function formatAnnouncementFieldValue(field: string, value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (field === "targetRoles") {
    const arr = Array.isArray(value) ? value : [];
    return JSON.stringify(arr);
  }
  if (field === "pinned" || field === "archived") {
    return value ? "true" : "false";
  }
  if (field === "autoArchiveAt") {
    return iso(value) ?? null;
  }
  return String(value);
}

async function recordAnnouncementEdit(opts: {
  announcementId: string;
  editorId: string;
  field: string;
  oldValue: unknown;
  newValue: unknown;
}) {
  await pool.query(
    "insert into announcement_edits (id, announcement_id, editor_id, field, old_value, new_value) values ($1,$2,$3,$4,$5,$6)",
    [
      id("aedit"),
      opts.announcementId,
      opts.editorId,
      opts.field,
      formatAnnouncementFieldValue(opts.field, opts.oldValue),
      formatAnnouncementFieldValue(opts.field, opts.newValue),
    ],
  );
}

function announcementToDto(row: any, user: PortalUser) {
  return {
    id: row.id,
    title: row.title,
    body: row.body,
    pinned: Boolean(row.pinned),
    targetRoles: row.target_roles ?? [],
    publishedById: row.published_by_id,
    publishedByName: row.published_by_name,
    publishedAt: iso(row.published_at) ?? today(),
    read: Boolean(row.read),
    archived: Boolean(row.archived),
    autoArchiveAt: iso(row.auto_archive_at),
    updatedAt: iso(row.updated_at),
    canManage: canManageAnnouncement(user, row),
  };
}

async function autoArchiveExpired() {
  await pool.query(
    `update announcements set archived = true
     where archived = false and auto_archive_at is not null and auto_archive_at <= now()`,
  );
}

async function listAnnouncements(user: PortalUser) {
  await autoArchiveExpired();
  const isAdmin = isAnnouncementAdmin(user);
  const result = await pool.query(
    `select a.*, u.name as published_by_name,
       exists(select 1 from announcement_reads r where r.announcement_id = a.id and r.user_id = $1) as read
     from announcements a join portal_users u on u.id = a.published_by_id
     where (a.archived = false) or ($2::boolean) or (a.published_by_id = $1)
     order by a.pinned desc, a.published_at desc`,
    [user.id, isAdmin],
  );
  return result.rows
    .filter((row) => !row.target_roles?.length || row.target_roles.includes(user.role))
    .map((row) => announcementToDto(row, user));
}

function parseOptionalDate(value: string | null | undefined): Date | null | undefined {
  if (value === undefined) return undefined;
  if (value === null || value === "") return null;
  const d = new Date(value);
  if (isNaN(d.getTime())) {
    const err: any = new Error("Invalid date");
    err.status = 400;
    throw err;
  }
  return d;
}

router.get("/announcements", async (req: AuthedRequest, res) => {
  res.json(api.ListAnnouncementsResponse.parse(await listAnnouncements(req.portalUser!)));
});

router.post("/announcements", requirePermission("publish"), async (req: AuthedRequest, res) => {
  const body = api.CreateAnnouncementBody.parse(req.body);
  const announcementId = id("a");
  let autoArchiveAt: Date | null;
  try { autoArchiveAt = (parseOptionalDate(body.autoArchiveAt ?? null) as Date | null) ?? null; }
  catch (e: any) { res.status(400).json({ message: "Invalid autoArchiveAt" }); return; }
  // Validate the opt-in push selection BEFORE any DB writes so that an
  // invalid `pushRoles` returns 400 with zero side effects (no announcement,
  // no notifications, no audit row). Resolve the actual roles to push to —
  // empty pushRoles means "match the audience".
  let resolvedPushRoles: Role[] | null = null;
  if (body.sendPush) {
    const r = resolveAnnouncementPushRoles(body.targetRoles as Role[], (body.pushRoles ?? []) as Role[]);
    if (!r.ok) { res.status(400).json({ message: r.error }); return; }
    resolvedPushRoles = r.roles;
  }
  await pool.query(
    "insert into announcements (id,title,body,pinned,target_roles,published_by_id,auto_archive_at) values ($1,$2,$3,$4,$5,$6,$7)",
    [announcementId, body.title, body.body, body.pinned, JSON.stringify(body.targetRoles), req.portalUser!.id, autoArchiveAt],
  );
  await pool.query("insert into announcement_reads (announcement_id, user_id) values ($1,$2) on conflict do nothing", [announcementId, req.portalUser!.id]);
  // Write the audit row immediately after the insert so the publish event is
  // durable even if the downstream notification / push fan-out throws. The
  // metadata captures the author's intent (sendPush + which roles) — exact
  // delivery counts are emitted via the structured logger after the fan-out
  // so they can be searched without bloating activity_logs.
  await audit(
    req.portalUser!.id,
    "announcement_publish",
    "announcement",
    announcementId,
    `${req.portalUser!.name} published announcement ${body.title}`,
    body.sendPush
      ? { sendPush: true, pushRoles: resolvedPushRoles ?? [] }
      : { sendPush: false },
  );
  // Mention fan-out — parse from title + body so a mention anywhere in the
  // post triggers a direct notification. The actor is dropped, recipients
  // are deduped, and the cap (25) lives in the shared parser. Mentioned
  // users are then excluded from the broader "new announcement" fan-out
  // below so they don't receive two notifications for the same post.
  //
  // Note: mentions intentionally bypass `targetRoles` audience filtering.
  // The product expectation is that being @mentioned by name is itself
  // explicit consent from the author to loop that teammate in, even if
  // their role isn't in the announcement's target audience. We pass `null`
  // (no role filter) to honor that.
  const mentionedIds = await notifyMentions({
    body: `${body.title}\n${body.body}`,
    actorId: req.portalUser!.id,
    actorName: req.portalUser!.name,
    contextLabel: body.title,
    entityType: "announcement",
    entityId: announcementId,
    allowedRoles: null,
  });
  const recipientQuery = body.targetRoles.length
    ? await pool.query("select id from portal_users where role = any($1::portal_role[]) and id <> $2", [body.targetRoles, req.portalUser!.id])
    : await pool.query("select id from portal_users where id <> $1", [req.portalUser!.id]);
  const notifTitle = body.pinned ? `Pinned announcement: ${body.title}` : `New announcement: ${body.title}`;
  const notifBody = `${req.portalUser!.name} posted an announcement.`;
  // When the author explicitly opts into push, suppress the push channel in
  // the standard fan-out so a user with announcement push enabled doesn't
  // receive two pushes (one from prefs + one from the explicit fan-out).
  // The in-app + email channels still fire here as usual.
  const fanoutSuppress: NotificationChannel[] | undefined = body.sendPush ? ["push"] : undefined;
  for (const recipient of recipientQuery.rows) {
    if (mentionedIds.has(recipient.id)) continue;
    await notify({
      userId: recipient.id,
      title: notifTitle,
      body: notifBody,
      type: "announcement",
      category: "announcement.new",
      entityType: "announcement",
      entityId: announcementId,
      suppressChannels: fanoutSuppress,
    });
  }

  // ── Opt-in "buzz everyone" Web Push fan-out ─────────────────────────────
  // Independent of the per-user announcement push preference: when the author
  // explicitly toggles "Send a push notification" on, we deliver Web Push to
  // every active subscription for the selected roles. Quiet hours still
  // suppresses the buzz (the in-app row above is already in their inbox so
  // nothing is lost). The author and any @mentioned users are excluded so
  // they don't get a double notification for their own post.
  if (resolvedPushRoles !== null) {
    const pushRoles = resolvedPushRoles;
    const pushRecipients = pushRoles.length === 0
      // pushRoles=[] only happens when audience is "everyone" AND the author
      // didn't narrow it — push to everyone except themselves.
      ? await pool.query<{ id: string }>(
          "select id from portal_users where status = 'active' and id <> $1",
          [req.portalUser!.id],
        )
      : await pool.query<{ id: string }>(
          "select id from portal_users where status = 'active' and role = any($1::portal_role[]) and id <> $2",
          [pushRoles, req.portalUser!.id],
        );
    const candidateIds = pushRecipients.rows.map((r) => r.id);
    const quietByUser = await loadPreferencesFor(candidateIds);
    const now = new Date();
    const routing = filterAnnouncementPushRecipients({
      candidateIds,
      authorId: req.portalUser!.id,
      mentionedIds,
      quietByUser: new Map(
        Array.from(quietByUser.entries()).map(([uid, v]) => [uid, v.quiet]),
      ),
      now,
    });
    const sent = routing.sendIds.length;
    const suppressed = routing.suppressedIds.length;
    const wp: WebPushPayload = {
      title: notifTitle,
      body: notifBody,
      url: defaultLinkFor("announcement", announcementId),
      tag: `announcement:${announcementId}`,
      icon: "favicon.svg",
      badge: "favicon.svg",
      data: {
        category: "announcement.new",
        type: "announcement",
        entityType: "announcement",
        entityId: announcementId,
      },
    };
    for (const uid of routing.sendIds) {
      // Same rationale as deliverChannel(): escape the request's tenant
      // AsyncLocalStorage so a push delivery error can't poison this
      // transaction's COMMIT.
      tenantCtx.exit(() => {
        void sendWebPush(uid, wp).catch((err) => {
          logger.warn({ err, recipientId: uid, announcementId }, "announcement.push.error");
        });
      });
    }
    logger.info(
      { announcementId, pushRoles, pushSent: sent, pushSuppressedQuietHours: suppressed },
      "announcement.push.delivered",
    );
  }

  res.status(201).json(api.ListAnnouncementsResponseItem.parse(announcementToDto({
    id: announcementId,
    title: body.title,
    body: body.body,
    pinned: body.pinned,
    target_roles: body.targetRoles,
    published_by_id: req.portalUser!.id,
    published_by_name: req.portalUser!.name,
    published_at: new Date(),
    read: true,
    archived: false,
    auto_archive_at: autoArchiveAt,
  }, req.portalUser!)));
});

router.post("/announcements/:id/read", async (req: AuthedRequest, res) => {
  const params = api.MarkAnnouncementReadParams.parse(req.params);
  const user = req.portalUser!;
  const found = await pool.query(
    "select a.*, u.name as published_by_name from announcements a join portal_users u on u.id = a.published_by_id where a.id = $1",
    [params.id],
  );
  const row = found.rows[0];
  if (!row) { res.status(404).json({ message: "Announcement not found" }); return; }
  const targetRoles: string[] = row.target_roles ?? [];
  if (targetRoles.length && !targetRoles.includes(user.role)) {
    res.status(404).json({ message: "Announcement not found" });
    return;
  }
  await pool.query(
    "insert into announcement_reads (announcement_id, user_id) values ($1,$2) on conflict do nothing",
    [params.id, user.id],
  );
  res.json(api.MarkAnnouncementReadResponse.parse(announcementToDto({ ...row, read: true }, user)));
});

router.patch("/announcements/:id", async (req: AuthedRequest, res) => {
  const params = api.UpdateAnnouncementParams.parse(req.params);
  const body = api.UpdateAnnouncementBody.parse(req.body);
  const user = req.portalUser!;
  const found = await pool.query(
    "select a.*, u.name as published_by_name from announcements a join portal_users u on u.id = a.published_by_id where a.id = $1",
    [params.id],
  );
  const row = found.rows[0];
  if (!row) { res.status(404).json({ message: "Announcement not found" }); return; }
  if (!canManageAnnouncement(user, row)) {
    res.status(403).json({ message: "Forbidden" }); return;
  }
  const sets: string[] = [];
  const vals: unknown[] = [];
  let contentEdited = false;
  // Track per-field changes so we can persist a history entry per change
  // after the row update succeeds. Each entry captures the previous and new
  // value so leaders can see exactly what changed and revert if needed.
  const changes: { field: string; oldValue: unknown; newValue: unknown }[] = [];
  if (body.title !== undefined) {
    const t = body.title.trim();
    if (!t) { res.status(400).json({ message: "Title cannot be empty" }); return; }
    if (t !== row.title) changes.push({ field: "title", oldValue: row.title, newValue: t });
    sets.push(`title = $${sets.length + 1}`); vals.push(t); contentEdited = true;
  }
  if (body.body !== undefined) {
    const b = body.body.trim();
    if (!b) { res.status(400).json({ message: "Body cannot be empty" }); return; }
    if (b !== row.body) changes.push({ field: "body", oldValue: row.body, newValue: b });
    sets.push(`body = $${sets.length + 1}`); vals.push(b); contentEdited = true;
  }
  if (body.targetRoles !== undefined) {
    const prevRoles: string[] = Array.isArray(row.target_roles) ? row.target_roles : [];
    const nextRoles = body.targetRoles;
    const prevKey = JSON.stringify([...prevRoles].sort());
    const nextKey = JSON.stringify([...nextRoles].sort());
    if (prevKey !== nextKey) {
      changes.push({ field: "targetRoles", oldValue: prevRoles, newValue: nextRoles });
    }
    sets.push(`target_roles = $${sets.length + 1}`); vals.push(JSON.stringify(body.targetRoles)); contentEdited = true;
  }
  if (body.archived !== undefined) {
    if (Boolean(row.archived) !== body.archived) {
      changes.push({ field: "archived", oldValue: Boolean(row.archived), newValue: body.archived });
    }
    sets.push(`archived = $${sets.length + 1}`); vals.push(body.archived);
  }
  if (body.pinned !== undefined) {
    if (Boolean(row.pinned) !== body.pinned) {
      changes.push({ field: "pinned", oldValue: Boolean(row.pinned), newValue: body.pinned });
    }
    sets.push(`pinned = $${sets.length + 1}`); vals.push(body.pinned);
  }
  if (body.autoArchiveAt !== undefined) {
    let parsed: Date | null;
    try { parsed = (parseOptionalDate(body.autoArchiveAt) as Date | null) ?? null; }
    catch { res.status(400).json({ message: "Invalid autoArchiveAt" }); return; }
    const prevIso = iso(row.auto_archive_at);
    const nextIso = parsed ? iso(parsed) : null;
    if (prevIso !== nextIso) {
      changes.push({ field: "autoArchiveAt", oldValue: row.auto_archive_at ?? null, newValue: parsed });
    }
    sets.push(`auto_archive_at = $${sets.length + 1}`);
    vals.push(parsed);
  }
  if (contentEdited) {
    sets.push(`updated_at = now()`);
  }
  if (sets.length > 0) {
    vals.push(params.id);
    await pool.query(`update announcements set ${sets.join(", ")} where id = $${vals.length}`, vals);
  }
  for (const change of changes) {
    await recordAnnouncementEdit({
      announcementId: params.id,
      editorId: user.id,
      field: change.field,
      oldValue: change.oldValue,
      newValue: change.newValue,
    });
  }
  await audit(user.id, "announcement_update", "announcement", params.id, `${user.name} updated announcement ${row.title}`);
  // Mention fan-out for *newly added* @mentions only.
  //
  // If the title or body changed, diff the previous mention set against the
  // post-edit set and notify just the recipients who weren't already
  // mentioned in the prior version. This matches author intent — if I edit
  // a post and add "@[Ada](u_1)", Ada gets pinged the same way she would
  // have on create — without re-pinging everyone already mentioned every
  // time the post is touched.
  //
  // Mentions intentionally bypass `targetRoles` audience filtering, the
  // same way the create handler does (see POST /announcements above): an
  // explicit @mention is the author looping that teammate in, so we pass
  // `allowedRoles: null`. We re-serialize just the new tokens into a
  // synthetic body so notifyMentions only sees the added recipients.
  if (body.title !== undefined || body.body !== undefined) {
    const newTitle = body.title !== undefined ? body.title.trim() : (row.title as string);
    const newBody = body.body !== undefined ? body.body.trim() : (row.body as string);
    const prevTokens = extractMentions(`${row.title}\n${row.body}`);
    const nextTokens = extractMentions(`${newTitle}\n${newBody}`);
    const addedTokens = diffMentions(prevTokens, nextTokens);
    if (addedTokens.length > 0) {
      const syntheticBody = addedTokens.map(serializeMention).join(" ");
      await notifyMentions({
        body: syntheticBody,
        actorId: user.id,
        actorName: user.name,
        contextLabel: newTitle,
        entityType: "announcement",
        entityId: params.id,
        allowedRoles: null,
      });
    }
  }
  // Notify the original author when someone else edits or unpins their announcement.
  const originalAuthorId: string | null = row.published_by_id ?? null;
  const wasUnpinned = body.pinned === false && row.pinned === true;
  if (originalAuthorId && originalAuthorId !== user.id && (contentEdited || wasUnpinned)) {
    const action = contentEdited ? "edited" : "unpinned";
    await createNotification({
      recipients: { userId: originalAuthorId },
      category: "announcement.updated",
      title: `Your announcement was ${action}: ${row.title}`,
      body: `${user.name} ${action} your announcement.`,
      type: "announcement",
      entityType: "announcement",
      entityId: params.id,
    });
  }
  const updated = await pool.query(
    `select a.*, u.name as published_by_name,
       exists(select 1 from announcement_reads r where r.announcement_id = a.id and r.user_id = $1) as read
     from announcements a join portal_users u on u.id = a.published_by_id where a.id = $2`,
    [user.id, params.id],
  );
  res.json(api.UpdateAnnouncementResponse.parse(announcementToDto(updated.rows[0], user)));
});

router.get("/announcements/:id/history", async (req: AuthedRequest, res) => {
  const params = api.ListAnnouncementHistoryParams.parse(req.params);
  const user = req.portalUser!;
  const found = await pool.query(
    "select * from announcements where id = $1",
    [params.id],
  );
  const row = found.rows[0];
  if (!row) { res.status(404).json({ message: "Announcement not found" }); return; }
  // History is a management/audit surface: only the original author and
  // announcement admins can see who changed what. Other teammates in the
  // audience can read the post but not its edit log.
  if (!canManageAnnouncement(user, row)) {
    res.status(403).json({ message: "Forbidden" });
    return;
  }
  const result = await pool.query(
    `select e.*, u.name as editor_name
       from announcement_edits e
       left join portal_users u on u.id = e.editor_id
      where e.announcement_id = $1
      order by e.created_at desc`,
    [params.id],
  );
  res.json(api.ListAnnouncementHistoryResponse.parse(result.rows.map((r) => ({
    id: r.id,
    announcementId: r.announcement_id,
    editorId: r.editor_id,
    editorName: r.editor_name ?? "Unknown",
    field: r.field,
    oldValue: r.old_value,
    newValue: r.new_value,
    editedAt: iso(r.created_at) ?? today(),
  }))));
});

router.delete("/announcements/:id", async (req: AuthedRequest, res) => {
  const params = api.DeleteAnnouncementParams.parse(req.params);
  const user = req.portalUser!;
  const found = await pool.query("select * from announcements where id = $1", [params.id]);
  const row = found.rows[0];
  if (!row) { res.status(404).json({ message: "Announcement not found" }); return; }
  if (!canManageAnnouncement(user, row)) {
    res.status(403).json({ message: "Forbidden" }); return;
  }
  await pool.query("delete from announcement_reads where announcement_id = $1", [params.id]);
  await pool.query("delete from announcement_edits where announcement_id = $1", [params.id]);
  await pool.query("delete from announcements where id = $1", [params.id]);
  await audit(user.id, "announcement_delete", "announcement", params.id, `${user.name} deleted announcement ${row.title}`);
  res.status(204).end();
});

function isSopAdmin(user: PortalUser) {
  return user.role === "super_admin" || user.role === "admin";
}

function canManageSop(user: PortalUser, row: { owner_id: string }) {
  return isSopAdmin(user) || row.owner_id === user.id;
}

function canViewSop(user: PortalUser, row: { allowed_roles: string[] }) {
  // Empty allowedRoles means visible to everyone (matches UI "Everyone" copy).
  if (!row.allowed_roles || row.allowed_roles.length === 0) return true;
  return row.allowed_roles.includes(user.role) || can(user.role, "view_sensitive");
}

function sopToDto(row: any, user: PortalUser) {
  return {
    id: row.id,
    title: row.title,
    description: row.description,
    content: row.content ?? "",
    category: row.category,
    version: row.version,
    ownerId: row.owner_id,
    ownerName: row.owner_name,
    createdAt: iso(row.created_at) ?? today(),
    lastUpdatedAt: iso(row.last_updated_at) ?? today(),
    canManage: canManageSop(user, row),
    allowedRoles: row.allowed_roles,
  };
}

router.get("/sops", async (req: AuthedRequest, res) => {
  const user = req.portalUser!;
  const result = await pool.query(
    "select s.*, u.name as owner_name from sops s join portal_users u on u.id = s.owner_id order by s.category, s.title",
  );
  res.json(
    api.ListSopsResponse.parse(
      result.rows.filter((row) => canViewSop(user, row)).map((row) => sopToDto(row, user)),
    ),
  );
});

async function fetchSopWithOwner(id: string) {
  const r = await pool.query(
    "select s.*, u.name as owner_name from sops s join portal_users u on u.id = s.owner_id where s.id = $1",
    [id],
  );
  return r.rows[0];
}

async function insertSopRevision(opts: {
  sopId: string;
  body: { title: string; description: string; content: string; category: string; version: string; allowedRoles: string[] };
  changedFields: string[];
  editorId: string;
}) {
  await pool.query(
    "insert into sop_revisions (id, sop_id, version, title, description, content, category, allowed_roles, changed_fields, edited_by_id) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)",
    [
      id("sopr"),
      opts.sopId,
      opts.body.version,
      opts.body.title,
      opts.body.description,
      opts.body.content,
      opts.body.category,
      JSON.stringify(opts.body.allowedRoles),
      JSON.stringify(opts.changedFields),
      opts.editorId,
    ],
  );
}

function diffSopFields(prev: any, next: { title: string; description: string; content: string; category: string; version: string; allowedRoles: string[] }) {
  const changed: string[] = [];
  if (prev.title !== next.title) changed.push("title");
  if (prev.description !== next.description) changed.push("description");
  if ((prev.content ?? "") !== next.content) changed.push("content");
  if (prev.category !== next.category) changed.push("category");
  if (prev.version !== next.version) changed.push("version");
  const prevRoles = JSON.stringify([...(prev.allowed_roles ?? [])].sort());
  const nextRoles = JSON.stringify([...next.allowedRoles].sort());
  if (prevRoles !== nextRoles) changed.push("allowedRoles");
  return changed;
}

router.post("/sops", requirePermission("publish"), async (req: AuthedRequest, res) => {
  const body = api.CreateSopBody.parse(req.body);
  const user = req.portalUser!;
  const sopId = id("sop");
  await pool.query(
    "insert into sops (id, title, description, content, category, version, owner_id, allowed_roles) values ($1,$2,$3,$4,$5,$6,$7,$8)",
    [sopId, body.title, body.description, body.content, body.category, body.version, user.id, JSON.stringify(body.allowedRoles)],
  );
  await insertSopRevision({ sopId, body, changedFields: ["created"], editorId: user.id });
  await audit(user.id, "sop_create", "sop", sopId, `${user.name} created SOP ${body.title}`);
  // Fan out to all active users (minus author) — no follow concept yet.
  // If allowedRoles is non-empty, scope to those roles; otherwise everyone.
  if (body.allowedRoles && body.allowedRoles.length > 0) {
    const roleUserIds = new Set<string>();
    for (const r of body.allowedRoles) {
      for (const uid of await getActiveUserIdsByRole(r)) roleUserIds.add(uid);
    }
    await notifyUsers({
      userIds: roleUserIds,
      excludeUserId: user.id,
      category: "sop.updated",
      title: `New SOP published: ${body.title}`,
      body: `${user.name} published a new SOP in ${body.category}.`,
      type: "sop",
      entityType: "sop",
      entityId: sopId,
    });
  } else {
    const all = await pool.query<{ id: string }>("select id from portal_users where status = 'active' and id <> $1", [user.id]);
    await notifyUsers({
      userIds: all.rows.map((r) => r.id),
      category: "sop.updated",
      title: `New SOP published: ${body.title}`,
      body: `${user.name} published a new SOP in ${body.category}.`,
      type: "sop",
      entityType: "sop",
      entityId: sopId,
    });
  }
  const row = await fetchSopWithOwner(sopId);
  res.status(201).json(api.ListSopsResponseItem.parse(sopToDto(row, user)));
});

router.patch("/sops/:id", async (req: AuthedRequest, res) => {
  const params = api.UpdateSopParams.parse(req.params);
  const body = api.UpdateSopBody.parse(req.body);
  const user = req.portalUser!;
  const existing = await fetchSopWithOwner(params.id);
  if (!existing) { res.status(404).json({ message: "SOP not found" }); return; }
  // Owners and SOP admins may manage even if their role is not in allowedRoles.
  if (!canManageSop(user, existing)) {
    res.status(canViewSop(user, existing) ? 403 : 404).json({ message: canViewSop(user, existing) ? "Forbidden" : "SOP not found" });
    return;
  }
  await pool.query(
    "update sops set title = $1, description = $2, content = $3, category = $4, version = $5, allowed_roles = $6, last_updated_at = now() where id = $7",
    [body.title, body.description, body.content, body.category, body.version, JSON.stringify(body.allowedRoles), params.id],
  );
  const changed = diffSopFields(existing, body);
  if (changed.length > 0) {
    await insertSopRevision({ sopId: params.id, body, changedFields: changed, editorId: user.id });
  }
  await audit(user.id, "sop_update", "sop", params.id, `${user.name} updated SOP ${body.title}`);
  // Notify the SOP owner if someone else made meaningful edits.
  if (changed.length > 0 && existing.owner_id && existing.owner_id !== user.id) {
    await createNotification({
      recipients: { userId: existing.owner_id },
      category: "sop.updated",
      title: `Your SOP was edited: ${body.title}`,
      body: `${user.name} updated ${changed.join(", ")}.`,
      type: "sop",
      entityType: "sop",
      entityId: params.id,
    });
  }
  if (changed.length > 0) {
    void evaluateBadgesForUser(user.id, { triggers: ["sop_edits_total"] });
  }
  const row = await fetchSopWithOwner(params.id);
  res.json(api.ListSopsResponseItem.parse(sopToDto(row, user)));
});

router.get("/sops/:id/revisions", async (req: AuthedRequest, res) => {
  const params = api.ListSopRevisionsParams.parse(req.params);
  const user = req.portalUser!;
  const existing = await fetchSopWithOwner(params.id);
  if (!existing) { res.status(404).json({ message: "SOP not found" }); return; }
  if (!canViewSop(user, existing)) {
    res.status(404).json({ message: "SOP not found" });
    return;
  }
  const result = await pool.query(
    `select r.*, u.name as edited_by_name
       from sop_revisions r
       left join portal_users u on u.id = r.edited_by_id
      where r.sop_id = $1
      order by r.edited_at desc`,
    [params.id],
  );
  res.json(api.ListSopRevisionsResponse.parse(result.rows.map((row) => ({
    id: row.id,
    sopId: row.sop_id,
    version: row.version,
    title: row.title,
    description: row.description,
    content: row.content ?? "",
    category: row.category,
    allowedRoles: row.allowed_roles ?? [],
    editedById: row.edited_by_id,
    editedByName: row.edited_by_name ?? "Unknown",
    editedAt: iso(row.edited_at) ?? today(),
    changedFields: row.changed_fields ?? [],
  }))));
});

router.delete("/sops/:id", async (req: AuthedRequest, res) => {
  const params = api.DeleteSopParams.parse(req.params);
  const user = req.portalUser!;
  const existing = await fetchSopWithOwner(params.id);
  if (!existing) { res.status(404).json({ message: "SOP not found" }); return; }
  if (!canManageSop(user, existing)) {
    res.status(canViewSop(user, existing) ? 403 : 404).json({ message: canViewSop(user, existing) ? "Forbidden" : "SOP not found" });
    return;
  }
  await pool.query("delete from sops where id = $1", [params.id]);
  await audit(user.id, "sop_delete", "sop", params.id, `${user.name} deleted SOP ${existing.title}`);
  res.status(204).end();
});

router.post("/sops/:id/revisions/:revId/restore", async (req: AuthedRequest, res) => {
  const params = api.RestoreSopRevisionParams.parse(req.params);
  const user = req.portalUser!;
  const existing = await fetchSopWithOwner(params.id);
  if (!existing) { res.status(404).json({ message: "SOP not found" }); return; }
  if (!canManageSop(user, existing)) {
    res.status(canViewSop(user, existing) ? 403 : 404).json({ message: canViewSop(user, existing) ? "Forbidden" : "SOP not found" });
    return;
  }
  const revResult = await pool.query(
    "select * from sop_revisions where id = $1 and sop_id = $2",
    [params.revId, params.id],
  );
  const rev = revResult.rows[0];
  if (!rev) { res.status(404).json({ message: "Revision not found" }); return; }
  // Reuse the same diff helper so a restore that produces no actual changes
  // (e.g. restoring the current revision) is a no-op and doesn't pollute
  // history with empty entries.
  const restoredBody = {
    title: rev.title as string,
    description: rev.description as string,
    content: (rev.content ?? "") as string,
    category: rev.category as string,
    version: rev.version as string,
    allowedRoles: (rev.allowed_roles ?? []) as string[],
  };
  const changed = diffSopFields(existing, restoredBody);
  if (changed.length > 0) {
    await pool.query(
      "update sops set title = $1, description = $2, content = $3, category = $4, version = $5, allowed_roles = $6, last_updated_at = now() where id = $7",
      [restoredBody.title, restoredBody.description, restoredBody.content, restoredBody.category, restoredBody.version, JSON.stringify(restoredBody.allowedRoles), params.id],
    );
    await insertSopRevision({ sopId: params.id, body: restoredBody, changedFields: changed, editorId: user.id });
    await audit(
      user.id,
      "sop_restore",
      "sop",
      params.id,
      `${user.name} restored SOP ${restoredBody.title} to v${restoredBody.version}`,
      { revisionId: params.revId, restoredVersion: restoredBody.version, changedFields: changed },
    );
    if (existing.owner_id && existing.owner_id !== user.id) {
      await createNotification({
        recipients: { userId: existing.owner_id },
        category: "sop.updated",
        title: `Your SOP was restored: ${restoredBody.title}`,
        body: `${user.name} rolled back to v${restoredBody.version} (${changed.join(", ")}).`,
        type: "sop",
        entityType: "sop",
        entityId: params.id,
      });
    }
    void evaluateBadgesForUser(user.id, { triggers: ["sop_edits_total"] });
  }
  const row = await fetchSopWithOwner(params.id);
  res.json(api.ListSopsResponseItem.parse(sopToDto(row, user)));
});

function assetRow(row: Record<string, unknown>): Record<string, unknown> {
  return {
    id: row.id,
    assetTag: row.asset_tag,
    category: row.category,
    assignedUserId: (row.assigned_user_id as string | null) ?? null,
    assignedClientId: (row.assigned_client_id as string | null) ?? null,
    assignedUserName: (row.assigned_user_name as string | null) ?? null,
    assignedClientName: (row.assigned_client_name as string | null) ?? null,
    serialNumber: row.serial_number ?? "",
    purchaseDate: iso(row.purchase_date as Date | string | null | undefined),
    warrantyDate: iso(row.warranty_date as Date | string | null | undefined),
    status: row.status,
    location: row.location ?? "",
    notes: row.notes ?? "",
  };
}

function assetAssignmentHistoryRow(row: Record<string, unknown>): Record<string, unknown> {
  return {
    id: row.id,
    assetId: row.asset_id,
    prevUserId: (row.prev_user_id as string | null) ?? null,
    prevUserName: (row.prev_user_name as string | null) ?? null,
    prevClientId: (row.prev_client_id as string | null) ?? null,
    prevClientName: (row.prev_client_name as string | null) ?? null,
    newUserId: (row.new_user_id as string | null) ?? null,
    newUserName: (row.new_user_name as string | null) ?? null,
    newClientId: (row.new_client_id as string | null) ?? null,
    newClientName: (row.new_client_name as string | null) ?? null,
    changedById: row.changed_by,
    changedByName: (row.changed_by_name as string | null) ?? null,
    changedAt: iso(row.changed_at as Date | string | null | undefined),
  };
}

// Build a row in the unified asset history shape used by GET /assets/:id/history.
// `kind` discriminates between an assignment change (fields populated from
// asset_assignment_history) and a field edit (fields populated from
// asset_field_history). The two source tables intentionally share `assetId`,
// `changedById`/`changedByName`, and `changedAt` so the timeline merges
// cleanly when ordered by changedAt desc.
function assetHistoryAssignmentRow(row: Record<string, unknown>): Record<string, unknown> {
  return {
    id: row.id,
    kind: "assignment",
    assetId: row.asset_id,
    prevUserId: (row.prev_user_id as string | null) ?? null,
    prevUserName: (row.prev_user_name as string | null) ?? null,
    prevClientId: (row.prev_client_id as string | null) ?? null,
    prevClientName: (row.prev_client_name as string | null) ?? null,
    newUserId: (row.new_user_id as string | null) ?? null,
    newUserName: (row.new_user_name as string | null) ?? null,
    newClientId: (row.new_client_id as string | null) ?? null,
    newClientName: (row.new_client_name as string | null) ?? null,
    field: null,
    prevValue: null,
    newValue: null,
    changedById: row.changed_by,
    changedByName: (row.changed_by_name as string | null) ?? null,
    changedAt: iso(row.changed_at as Date | string | null | undefined),
  };
}

function assetHistoryFieldRow(row: Record<string, unknown>): Record<string, unknown> {
  return {
    id: row.id,
    kind: "field",
    assetId: row.asset_id,
    prevUserId: null,
    prevUserName: null,
    prevClientId: null,
    prevClientName: null,
    newUserId: null,
    newUserName: null,
    newClientId: null,
    newClientName: null,
    field: row.field,
    prevValue: (row.prev_value as string | null) ?? null,
    newValue: (row.new_value as string | null) ?? null,
    changedById: row.changed_by,
    changedByName: (row.changed_by_name as string | null) ?? null,
    changedAt: iso(row.changed_at as Date | string | null | undefined),
  };
}

const ASSET_SELECT = `select a.*, u.name as assigned_user_name, ${clientDisplayNameSql("c")} as assigned_client_name from assets a left join portal_users u on u.id = a.assigned_user_id left join clients c on c.id = a.assigned_client_id`;

/**
 * Notify a teammate that an asset was just assigned to them. Skips when the
 * actor assigned an asset to themselves (no value in pinging your own action)
 * and when there's no new assignee. Reuses the existing notifications
 * pipeline so per-user `asset.assigned` preferences and quiet hours are
 * respected automatically.
 */
async function notifyAssetAssignment(opts: {
  assetId: string;
  assetTag: string;
  newUserId: string | null;
  actorId: string;
  actorName: string;
}): Promise<void> {
  if (!opts.newUserId || opts.newUserId === opts.actorId) return;
  await createNotification({
    recipients: { userId: opts.newUserId },
    category: "asset.assigned",
    title: `${opts.actorName} assigned ${opts.assetTag} to you`,
    body: `Asset ${opts.assetTag} is now assigned to you.`,
    type: "asset",
    entityType: "asset",
    entityId: opts.assetId,
  });
}

router.get("/assets", async (_req, res) => {
  const result = await pool.query(`${ASSET_SELECT} order by a.asset_tag`);
  res.json(api.ListAssetsResponse.parse(result.rows.map(assetRow)));
});

router.post("/assets", requirePermissionDb("assets", "add"), async (req: AuthedRequest, res) => {
  const body = api.CreateAssetBody.parse(req.body);
  const assetId = id("asset");
  const actor = req.portalUser!;
  const newUserId = body.assignedUserId ?? null;
  const newClientId = body.assignedClientId ?? null;
  const client = await pool.connect();
  try {
    await client.query("begin");
    await client.query(
      "insert into assets (id,asset_tag,category,assigned_user_id,assigned_client_id,serial_number,purchase_date,warranty_date,status,location,notes) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)",
      [assetId, body.assetTag, body.category, newUserId, newClientId, body.serialNumber, body.purchaseDate ?? null, body.warrantyDate ?? null, body.status, body.location, body.notes ?? ""],
    );
    if (newUserId !== null || newClientId !== null) {
      await client.query(
        "insert into asset_assignment_history (id, asset_id, prev_user_id, prev_client_id, new_user_id, new_client_id, changed_by) values ($1,$2,null,null,$3,$4,$5)",
        [id("aah"), assetId, newUserId, newClientId, actor.id],
      );
    }
    await client.query("commit");
  } catch (err) {
    await client.query("rollback");
    throw err;
  } finally {
    client.release();
  }
  await audit(actor.id, "asset_create", "asset", assetId, `${actor.name} created asset ${body.assetTag}`);
  await notifyAssetAssignment({ assetId, assetTag: body.assetTag, newUserId, actorId: actor.id, actorName: actor.name });
  // @-mention fan-out for asset notes.
  await notifyMentions({
    body: body.notes ?? "",
    actorId: actor.id,
    actorName: actor.name,
    contextLabel: body.assetTag,
    entityType: "asset",
    entityId: assetId,
    allowedRoles: null,
  });
  // Either user/client assignment counts toward Asset Manager badge.
  if (newUserId || newClientId) {
    void evaluateBadgesForUser(actor.id, { triggers: ["assets_assigned_total"] });
  }
  const fresh = await pool.query(`${ASSET_SELECT} where a.id = $1`, [assetId]);
  res.status(201).json(api.ListAssetsResponseItem.parse(assetRow(fresh.rows[0])));
});

router.post("/assets/bulk-import", requirePermissionDb("assets", "add"), async (req: AuthedRequest, res) => {
  const body = api.BulkImportAssetsBody.parse(req.body);
  const actor = req.portalUser!;
  // Pre-load lookup tables so we can resolve email -> userId and client name
  // -> clientId without a query per row. Both are case-insensitive: emails
  // because that's the convention everywhere else in the portal, and client
  // display names because admins typing them by hand will not always match
  // the casing in the clients table exactly.
  const usersRes = await pool.query<{ id: string; email: string; status: string }>(
    "select id, email, status from portal_users",
  );
  const userByEmail = new Map<string, { id: string; status: string }>();
  for (const u of usersRes.rows) userByEmail.set(u.email.toLowerCase(), { id: u.id, status: u.status });
  const clientsRes = await pool.query(
    "select id, business_name, main_contact_first, main_contact_last, main_contact, status from clients",
  );
  const clientByName = new Map<string, { id: string; status: string }>();
  for (const c of clientsRes.rows) {
    const display = clientDisplayName({
      business_name: c.business_name,
      main_contact_first: c.main_contact_first,
      main_contact_last: c.main_contact_last,
      main_contact: c.main_contact,
    });
    clientByName.set(display.toLowerCase(), { id: c.id, status: c.status });
  }

  const results: { rowNumber: number; assetTag: string; ok: boolean; assetId: string | null; errors: string[] }[] = [];
  const valid: {
    rowNumber: number;
    assetTag: string;
    category: string;
    serialNumber: string;
    status: string;
    location: string;
    notes: string;
    purchaseDate: string | null;
    warrantyDate: string | null;
    assignedUserId: string | null;
    assignedClientId: string | null;
  }[] = [];

  for (const row of body.rows) {
    const errors: string[] = [];
    const assetTag = (row.assetTag ?? "").trim();
    const category = (row.category ?? "").trim();
    const serialNumber = (row.serialNumber ?? "").trim();
    const status = (row.status ?? "").trim();
    const location = (row.location ?? "").trim();
    const notes = (row.notes ?? "").toString();
    if (!assetTag) errors.push("assetTag is required");
    if (!category) errors.push("category is required");
    if (!serialNumber) errors.push("serialNumber is required");
    if (!status) errors.push("status is required");
    else if (!ALLOWED_ASSET_STATUSES.has(status)) {
      errors.push(`status "${status}" is not one of ${[...ALLOWED_ASSET_STATUSES].join(", ")}`);
    }
    if (!location) errors.push("location is required");

    const purchase = parseImportDate(row.purchaseDate);
    if (purchase.error) errors.push(`purchaseDate: ${purchase.error}`);
    const warranty = parseImportDate(row.warrantyDate);
    if (warranty.error) errors.push(`warrantyDate: ${warranty.error}`);

    let assignedUserId: string | null = null;
    const emailRaw = (row.assignedUserEmail ?? "").toString().trim();
    if (emailRaw) {
      const lookup = userByEmail.get(emailRaw.toLowerCase());
      if (!lookup) errors.push(`unknown user email "${emailRaw}"`);
      else if (lookup.status === "inactive") errors.push(`user "${emailRaw}" is inactive`);
      else assignedUserId = lookup.id;
    }

    let assignedClientId: string | null = null;
    const clientRaw = (row.assignedClientName ?? "").toString().trim();
    if (clientRaw) {
      const lookup = clientByName.get(clientRaw.toLowerCase());
      if (!lookup) errors.push(`unknown client "${clientRaw}"`);
      else if (lookup.status === "archived") errors.push(`client "${clientRaw}" is archived`);
      else assignedClientId = lookup.id;
    }

    if (errors.length > 0) {
      results.push({ rowNumber: row.rowNumber, assetTag, ok: false, assetId: null, errors });
      continue;
    }

    valid.push({
      rowNumber: row.rowNumber,
      assetTag,
      category,
      serialNumber,
      status,
      location,
      notes,
      purchaseDate: purchase.value,
      warrantyDate: warranty.value,
      assignedUserId,
      assignedClientId,
    });
  }

  // Pre-flight uniqueness check on assetTag against the DB. We do this before
  // opening the transaction so admins get clean per-row errors ("already
  // exists in inventory") instead of a cryptic unique-violation rollback.
  // Case-insensitive to match the way admins type tags in the asset form.
  const tagToRows = new Map<string, typeof valid[number][]>();
  for (const row of valid) {
    const k = row.assetTag.toLowerCase();
    const list = tagToRows.get(k) ?? [];
    list.push(row);
    tagToRows.set(k, list);
  }
  const tagsToCheck = [...tagToRows.keys()];
  const existingTags = new Set<string>();
  if (tagsToCheck.length > 0) {
    const existing = await pool.query<{ asset_tag: string }>(
      "select asset_tag from assets where lower(asset_tag) = any($1::text[])",
      [tagsToCheck],
    );
    for (const r of existing.rows) existingTags.add(r.asset_tag.toLowerCase());
  }

  // Mark in-CSV duplicates and DB conflicts as failures up front so the
  // transaction below only sees rows we expect to succeed. We still attempt
  // the insert in a savepoint so a race with a concurrent insert doesn't
  // bring down the whole batch.
  const insertable: typeof valid = [];
  for (const row of valid) {
    const k = row.assetTag.toLowerCase();
    const dupes = tagToRows.get(k) ?? [];
    if (dupes.length > 1) {
      results.push({
        rowNumber: row.rowNumber,
        assetTag: row.assetTag,
        ok: false,
        assetId: null,
        errors: [`assetTag "${row.assetTag}" appears on multiple rows in this import (rows ${dupes.map((d) => d.rowNumber).join(", ")})`],
      });
      continue;
    }
    if (existingTags.has(k)) {
      results.push({
        rowNumber: row.rowNumber,
        assetTag: row.assetTag,
        ok: false,
        assetId: null,
        errors: [`assetTag "${row.assetTag}" already exists in inventory`],
      });
      continue;
    }
    insertable.push(row);
  }

  // We wrap the whole batch in a transaction (so a fatal connection error
  // won't half-import) but use a savepoint per row so an unexpected DB
  // failure on one row (e.g. a concurrent insert sneaking in between our
  // pre-check and our insert) only skips that row instead of rolling
  // everything back. The outer commit only writes rows whose savepoint
  // released cleanly.
  const inserted: { row: typeof valid[number]; assetId: string }[] = [];
  if (insertable.length > 0) {
    const client = await pool.connect();
    try {
      await client.query("begin");
      for (const row of insertable) {
        const assetId = id("asset");
        const savepoint = `sp_${assetId.replace(/[^a-z0-9]/gi, "_")}`;
        await client.query(`savepoint ${savepoint}`);
        try {
          await client.query(
            "insert into assets (id,asset_tag,category,assigned_user_id,assigned_client_id,serial_number,purchase_date,warranty_date,status,location,notes) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)",
            [
              assetId,
              row.assetTag,
              row.category,
              row.assignedUserId,
              row.assignedClientId,
              row.serialNumber,
              row.purchaseDate,
              row.warrantyDate,
              row.status,
              row.location,
              row.notes,
            ],
          );
          if (row.assignedUserId !== null || row.assignedClientId !== null) {
            await client.query(
              "insert into asset_assignment_history (id, asset_id, prev_user_id, prev_client_id, new_user_id, new_client_id, changed_by) values ($1,$2,null,null,$3,$4,$5)",
              [id("aah"), assetId, row.assignedUserId, row.assignedClientId, actor.id],
            );
          }
          await client.query(`release savepoint ${savepoint}`);
          inserted.push({ row, assetId });
        } catch (err) {
          await client.query(`rollback to savepoint ${savepoint}`);
          const msg = err instanceof Error ? err.message : String(err);
          // Postgres unique-violation code is 23505. Surface a friendly
          // message; let everything else bubble up as a generic insert error.
          const pgCode = (err as { code?: string }).code;
          const friendly = pgCode === "23505"
            ? `assetTag "${row.assetTag}" already exists in inventory`
            : `database insert failed: ${msg}`;
          results.push({
            rowNumber: row.rowNumber,
            assetTag: row.assetTag,
            ok: false,
            assetId: null,
            errors: [friendly],
          });
        }
      }
      await client.query("commit");
    } catch (err) {
      // Only reaches here on a non-savepointed failure (e.g. begin/commit).
      await client.query("rollback").catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  }

  // We only record a parent batch row when at least one asset was actually
  // committed. A run that produced zero assets (every row failed validation)
  // would just be noise on the import-history view and would have nothing
  // for "undo this import" to act on.
  // NOTE: `results` only contains failure rows at this point; success rows
  // are appended further down. So compute skipped from the original input
  // total minus what actually committed — that captures both validation
  // failures and insert-time failures correctly.
  const skippedCount = body.rows.length - inserted.length;
  const filename = (body.filename ?? "").trim() || null;
  let batchId: string | null = null;
  if (inserted.length > 0) {
    batchId = id("aib");
    const assetIds = inserted.map((i) => i.assetId);
    await pool.query(
      "insert into asset_import_batches (id, actor_id, filename, imported_count, skipped_count, asset_ids) values ($1,$2,$3,$4,$5,$6::jsonb)",
      [batchId, actor.id, filename, inserted.length, skippedCount, JSON.stringify(assetIds)],
    );
    const sourceLabel = filename ? ` from ${filename}` : "";
    await audit(
      actor.id,
      "asset_bulk_import",
      "asset_import_batch",
      batchId,
      `${actor.name} imported ${inserted.length} asset${inserted.length === 1 ? "" : "s"}${sourceLabel}`,
      {
        batchId,
        filename,
        importedCount: inserted.length,
        skippedCount,
        assetIds,
      },
    );
  }

  // Audit + assignee notifications happen after commit so we don't write
  // those side-effects for a transaction that ended up rolling back.
  for (const { row, assetId } of inserted) {
    await audit(
      actor.id,
      "asset_create",
      "asset",
      assetId,
      `${actor.name} created asset ${row.assetTag} via bulk import`,
      // batchId/filename let the activity log link a single asset's create
      // entry back to the parent import row, and let "undo" filter for
      // assets that came from a specific batch.
      { source: "bulk_import", batchId, filename },
    );
    await notifyAssetAssignment({
      assetId,
      assetTag: row.assetTag,
      newUserId: row.assignedUserId,
      actorId: actor.id,
      actorName: actor.name,
    });
    results.push({ rowNumber: row.rowNumber, assetTag: row.assetTag, ok: true, assetId, errors: [] });
  }

  results.sort((a, b) => a.rowNumber - b.rowNumber);
  res.json(api.BulkImportAssetsResponse.parse({
    imported: inserted.length,
    skipped: skippedCount,
    batchId,
    results,
  }));
});

// ─── Asset import batches (audit + undo) ────────────────────────────────────

type ImportBatchRow = {
  id: string;
  actor_id: string;
  actor_name: string | null;
  filename: string | null;
  imported_count: number;
  skipped_count: number;
  asset_ids: string[] | null;
  undone_at: Date | string | null;
  undone_by_id: string | null;
  undone_by_name: string | null;
  undone_count: number;
  created_at: Date | string;
};

function importBatchRow(row: ImportBatchRow) {
  const assetIds = Array.isArray(row.asset_ids) ? row.asset_ids : [];
  return {
    id: row.id,
    actorId: row.actor_id,
    actorName: row.actor_name,
    filename: row.filename,
    importedCount: row.imported_count,
    skippedCount: row.skipped_count,
    assetCount: assetIds.length,
    undoneAt: row.undone_at ? new Date(row.undone_at as string).toISOString() : null,
    undoneById: row.undone_by_id,
    undoneByName: row.undone_by_name,
    undoneCount: row.undone_count,
    createdAt: new Date(row.created_at as string).toISOString(),
  };
}

const IMPORT_BATCH_SELECT = `
  select b.id, b.actor_id, ua.name as actor_name, b.filename, b.imported_count,
         b.skipped_count, b.asset_ids, b.undone_at, b.undone_by_id,
         uu.name as undone_by_name, b.undone_count, b.created_at
  from asset_import_batches b
  left join portal_users ua on ua.id = b.actor_id
  left join portal_users uu on uu.id = b.undone_by_id
`;

router.get(
  "/assets/import-batches",
  requirePermissionDb("assets", "add"),
  async (_req: AuthedRequest, res) => {
    const result = await pool.query<ImportBatchRow>(
      `${IMPORT_BATCH_SELECT} order by b.created_at desc, b.id desc limit 200`,
    );
    res.json(api.ListAssetImportBatchesResponse.parse(result.rows.map(importBatchRow)));
  },
);

router.get(
  "/assets/import-batches/:id",
  requirePermissionDb("assets", "add"),
  async (req: AuthedRequest, res) => {
    const params = api.GetAssetImportBatchParams.parse(req.params);
    const batchRes = await pool.query<ImportBatchRow>(
      `${IMPORT_BATCH_SELECT} where b.id = $1`,
      [params.id],
    );
    const batch = batchRes.rows[0];
    if (!batch) {
      res.status(404).json({ message: "Import batch not found" });
      return;
    }
    const assetIds = Array.isArray(batch.asset_ids) ? batch.asset_ids : [];
    // Pull the current state of every asset the batch produced. We left-join
    // so that assets the admin has since deleted still surface as a row
    // (with `deleted: true`) instead of vanishing from the audit trail.
    const assets: {
      id: string;
      assetTag: string | null;
      category: string | null;
      status: string | null;
      location: string | null;
      deleted: boolean;
    }[] = [];
    if (assetIds.length > 0) {
      const existing = await pool.query<{
        id: string;
        asset_tag: string;
        category: string | null;
        status: string | null;
        location: string | null;
      }>(
        "select id, asset_tag, category, status, location from assets where id = any($1::text[])",
        [assetIds],
      );
      const byId = new Map(existing.rows.map((r) => [r.id, r]));
      for (const id of assetIds) {
        const found = byId.get(id);
        if (found) {
          assets.push({
            id: found.id,
            assetTag: found.asset_tag,
            category: found.category,
            status: found.status,
            location: found.location,
            deleted: false,
          });
        } else {
          assets.push({ id, assetTag: null, category: null, status: null, location: null, deleted: true });
        }
      }
    }
    res.json(
      api.GetAssetImportBatchResponse.parse({
        batch: importBatchRow(batch),
        assets,
      }),
    );
  },
);

router.post(
  "/assets/import-batches/:id/undo",
  requirePermissionDb("assets", "delete"),
  async (req: AuthedRequest, res) => {
    const params = api.UndoAssetImportBatchParams.parse(req.params);
    const actor = req.portalUser!;
    const batchRes = await pool.query<ImportBatchRow>(
      `${IMPORT_BATCH_SELECT} where b.id = $1`,
      [params.id],
    );
    const batch = batchRes.rows[0];
    if (!batch) {
      res.status(404).json({ message: "Import batch not found" });
      return;
    }
    if (batch.undone_at) {
      res.status(409).json({ message: "This import has already been undone." });
      return;
    }
    const assetIds = Array.isArray(batch.asset_ids) ? batch.asset_ids : [];
    let retired = 0;
    let skipped = 0;
    const undoneIds: string[] = [];
    const undoTag = `[undo-import:${batch.id}@${new Date().toISOString().slice(0, 10)}]`;
    // Soft-undo: we transition each batch asset to Retired and tag the
    // notes field. We deliberately skip assets that are already Retired or
    // missing so re-running undo is idempotent and can't quietly clobber
    // a status admins changed by hand after the import.
    for (const assetId of assetIds) {
      const existing = await pool.query<{ id: string; asset_tag: string; status: string; notes: string | null }>(
        "select id, asset_tag, status, notes from assets where id = $1",
        [assetId],
      );
      const row = existing.rows[0];
      if (!row) { skipped++; continue; }
      if (row.status === "Retired") { skipped++; continue; }
      const newNotes = ((row.notes ?? "").trim() ? `${row.notes}\n${undoTag}` : undoTag);
      await pool.query("update assets set status = 'Retired', notes = $2 where id = $1", [assetId, newNotes]);
      retired++;
      undoneIds.push(assetId);
      await audit(
        actor.id,
        "asset_update",
        "asset",
        assetId,
        `${actor.name} retired asset ${row.asset_tag} (undo of import ${batch.id})`,
        { source: "bulk_import_undo", batchId: batch.id, previousStatus: row.status },
      );
    }
    await pool.query(
      "update asset_import_batches set undone_at = now(), undone_by_id = $2, undone_count = $3 where id = $1",
      [batch.id, actor.id, retired],
    );
    const sourceLabel = batch.filename ? ` from ${batch.filename}` : "";
    await audit(
      actor.id,
      "asset_bulk_import_undo",
      "asset_import_batch",
      batch.id,
      `${actor.name} undid import of ${retired} asset${retired === 1 ? "" : "s"}${sourceLabel} (${skipped} already retired or missing)`,
      { batchId: batch.id, retired, skipped, undoneAssetIds: undoneIds },
    );
    const updated = await pool.query<ImportBatchRow>(
      `${IMPORT_BATCH_SELECT} where b.id = $1`,
      [batch.id],
    );
    res.json(
      api.UndoAssetImportBatchResponse.parse({
        retired,
        skipped,
        batch: importBatchRow(updated.rows[0]!),
      }),
    );
  },
);

// Streams the asset list as CSV for warranty / audit reviews. Optional
// `?ids=` query lets the UI export just the currently filtered subset; if
// omitted, the whole inventory is exported. We resolve user emails and
// client display names so the file round-trips through the bulk-import
// endpoint above.
router.get("/assets/export.csv", requirePermissionDb("assets", "export"), async (req: AuthedRequest, res) => {
  const idsParam = typeof req.query.ids === "string" ? req.query.ids.trim() : "";
  // We can't reuse ASSET_SELECT here because it already contains the FROM /
  // JOIN clauses, so appending another column would land it inside the FROM
  // list. The export needs the user email (round-trippable through bulk
  // import) which the standard select doesn't expose, so we build a custom
  // select with the same joins.
  const EXPORT_SELECT = `select a.*, u.email as assigned_user_email, ${clientDisplayNameSql("c")} as assigned_client_name from assets a left join portal_users u on u.id = a.assigned_user_id left join clients c on c.id = a.assigned_client_id`;
  type ExportRow = {
    id: string;
    asset_tag: string;
    category: string | null;
    serial_number: string | null;
    status: string;
    location: string | null;
    notes: string | null;
    purchase_date: Date | string | null;
    warranty_date: Date | string | null;
    assigned_user_email: string | null;
    assigned_client_name: string | null;
  };
  let exportRows: ExportRow[];
  if (idsParam) {
    const ids = idsParam.split(",").map((s) => s.trim()).filter(Boolean);
    if (ids.length === 0) {
      exportRows = [];
    } else {
      const rowsResult = await pool.query<ExportRow>(
        `${EXPORT_SELECT} where a.id = any($1::text[]) order by a.asset_tag`,
        [ids],
      );
      exportRows = rowsResult.rows;
    }
  } else {
    const rowsResult = await pool.query<ExportRow>(`${EXPORT_SELECT} order by a.asset_tag`);
    exportRows = rowsResult.rows;
  }

  const header = [
    "id",
    "assetTag",
    "category",
    "assignedUserEmail",
    "assignedClientName",
    "serialNumber",
    "purchaseDate",
    "warrantyDate",
    "status",
    "location",
    "notes",
    "warrantyHealth",
  ];
  const lines: string[] = [header.join(",")];
  for (const row of exportRows) {
    const purchase = row.purchase_date ? new Date(row.purchase_date).toISOString().slice(0, 10) : "";
    const warranty = row.warranty_date ? new Date(row.warranty_date).toISOString().slice(0, 10) : "";
    lines.push([
      csvEscape(row.id),
      csvEscape(row.asset_tag),
      csvEscape(row.category ?? ""),
      csvEscape(row.assigned_user_email ?? ""),
      csvEscape(row.assigned_client_name ?? ""),
      csvEscape(row.serial_number ?? ""),
      csvEscape(purchase),
      csvEscape(warranty),
      csvEscape(row.status),
      csvEscape(row.location ?? ""),
      csvEscape(row.notes ?? ""),
      csvEscape(exportWarrantyHealth(warranty || null)),
    ].join(","));
  }
  const filename = `assets-${new Date().toISOString().slice(0, 10)}.csv`;
  res.setHeader("Content-Type", "text/csv; charset=utf-8");
  res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
  res.send(lines.join("\n") + "\n");
});

router.get("/assets/:id", async (req: AuthedRequest, res) => {
  const params = api.GetAssetParams.parse(req.params);
  const result = await pool.query(`${ASSET_SELECT} where a.id = $1`, [params.id]);
  if (!result.rows[0]) { res.status(404).json({ message: "Asset not found" }); return; }
  res.json(api.GetAssetResponse.parse(assetRow(result.rows[0])));
});

router.get("/assets/:id/assignment-history", async (req: AuthedRequest, res) => {
  const params = api.ListAssetAssignmentHistoryParams.parse(req.params);
  const exists = await pool.query("select 1 from assets where id = $1", [params.id]);
  if (!exists.rows[0]) { res.status(404).json({ message: "Asset not found" }); return; }
  const result = await pool.query(
    `select h.*,
       pu.name as prev_user_name,
       nu.name as new_user_name,
       ${clientDisplayNameSql("pc")} as prev_client_name,
       ${clientDisplayNameSql("nc")} as new_client_name,
       cb.name as changed_by_name
     from asset_assignment_history h
     left join portal_users pu on pu.id = h.prev_user_id
     left join portal_users nu on nu.id = h.new_user_id
     left join clients pc on pc.id = h.prev_client_id
     left join clients nc on nc.id = h.new_client_id
     left join portal_users cb on cb.id = h.changed_by
     where h.asset_id = $1
     order by h.changed_at desc, h.id desc`,
    [params.id],
  );
  res.json(api.ListAssetAssignmentHistoryResponse.parse(result.rows.map(assetAssignmentHistoryRow)));
});

// Unified asset history: assignment changes intermixed with edits to other
// asset fields (status, location). Each row carries a `kind` discriminator
// so the client can render assignment-style ("Reassigned from … to …") and
// field-style ("Status changed from In Service to In Repair") entries on
// the same reverse-chronological timeline. Returning a merged stream from
// the server keeps ordering consistent with how rows were written inside
// the PATCH transaction (see /assets/:id PATCH).
router.get("/assets/:id/history", async (req: AuthedRequest, res) => {
  const params = api.ListAssetHistoryParams.parse(req.params);
  const exists = await pool.query("select 1 from assets where id = $1", [params.id]);
  if (!exists.rows[0]) { res.status(404).json({ message: "Asset not found" }); return; }
  const [assignmentResult, fieldResult] = await Promise.all([
    pool.query(
      `select h.*,
         pu.name as prev_user_name,
         nu.name as new_user_name,
         ${clientDisplayNameSql("pc")} as prev_client_name,
         ${clientDisplayNameSql("nc")} as new_client_name,
         cb.name as changed_by_name
       from asset_assignment_history h
       left join portal_users pu on pu.id = h.prev_user_id
       left join portal_users nu on nu.id = h.new_user_id
       left join clients pc on pc.id = h.prev_client_id
       left join clients nc on nc.id = h.new_client_id
       left join portal_users cb on cb.id = h.changed_by
       where h.asset_id = $1`,
      [params.id],
    ),
    pool.query(
      `select h.*, cb.name as changed_by_name
       from asset_field_history h
       left join portal_users cb on cb.id = h.changed_by
       where h.asset_id = $1`,
      [params.id],
    ),
  ]);
  const merged = [
    ...assignmentResult.rows.map(assetHistoryAssignmentRow),
    ...fieldResult.rows.map(assetHistoryFieldRow),
  ];
  // Sort newest first; tiebreak on id desc so two rows with the same
  // changed_at (same transaction — e.g. status + location edited together)
  // still order deterministically across requests.
  merged.sort((a, b) => {
    const ats = (a.changedAt as string | null) ?? "";
    const bts = (b.changedAt as string | null) ?? "";
    if (ats !== bts) return ats < bts ? 1 : -1;
    const aid = (a.id as string | null) ?? "";
    const bid = (b.id as string | null) ?? "";
    if (aid === bid) return 0;
    return aid < bid ? 1 : -1;
  });
  res.json(api.ListAssetHistoryResponse.parse(merged));
});

router.patch("/assets/:id", requirePermissionDb("assets", "edit"), async (req: AuthedRequest, res) => {
  const params = api.UpdateAssetParams.parse(req.params);
  const body = api.UpdateAssetBody.parse(req.body);
  const actor = req.portalUser!;
  const newUserId = body.assignedUserId ?? null;
  const newClientId = body.assignedClientId ?? null;
  const newStatus = body.status;
  const newLocation = body.location;
  let prevUserId: string | null = null;
  let prevClientId: string | null = null;
  let assignmentChanged = false;
  let notFound = false;
  const client = await pool.connect();
  try {
    await client.query("begin");
    // Read the current assignment inside the transaction with `FOR UPDATE`
    // so a concurrent PATCH can't slip in between the read and our update,
    // which would otherwise let us record a stale `prev_*` in the history.
    // We also read status/location here so asset_field_history rows record
    // the same point-in-time previous values that asset_assignment_history
    // does, keeping the two timelines internally consistent.
    const existing = await client.query(
      "select assigned_user_id, assigned_client_id, status, location, notes from assets where id = $1 for update",
      [params.id],
    );
    if (!existing.rows[0]) {
      notFound = true;
    } else {
      prevUserId = existing.rows[0].assigned_user_id ?? null;
      prevClientId = existing.rows[0].assigned_client_id ?? null;
      const prevStatus = (existing.rows[0].status as string | null) ?? "";
      const prevLocation = (existing.rows[0].location as string | null) ?? "";
      assignmentChanged = prevUserId !== newUserId || prevClientId !== newClientId;
      const statusChanged = prevStatus !== newStatus;
      const locationChanged = prevLocation !== newLocation;
      const prevNotesForMention = (existing.rows[0].notes as string | null) ?? "";
      await client.query(
        "update assets set asset_tag=$1, category=$2, assigned_user_id=$3, assigned_client_id=$4, serial_number=$5, purchase_date=$6, warranty_date=$7, status=$8, location=$9, notes=$10 where id = $11",
        [body.assetTag, body.category, newUserId, newClientId, body.serialNumber, body.purchaseDate ?? null, body.warrantyDate ?? null, newStatus, newLocation, body.notes ?? "", params.id],
      );
      // @-mention fan-out for newly-added mentions in asset notes. Done
      // inside the transaction's lifecycle but the notify call itself
      // happens after commit (see below) so a rollback never leaves
      // ghost notifications for an update that didn't persist.
      (req as AuthedRequest & { _assetMentionDiff?: { prev: string; next: string; tag: string } })
        ._assetMentionDiff = {
          prev: prevNotesForMention,
          next: body.notes ?? "",
          tag: body.assetTag,
        };
      if (assignmentChanged) {
        await client.query(
          "insert into asset_assignment_history (id, asset_id, prev_user_id, prev_client_id, new_user_id, new_client_id, changed_by) values ($1,$2,$3,$4,$5,$6,$7)",
          [id("aah"), params.id, prevUserId, prevClientId, newUserId, newClientId, actor.id],
        );
      }
      // One row per changed non-assignment field. Doing the inserts inside
      // the same transaction as the asset UPDATE means an aborted PATCH
      // (e.g. unique-violation, RLS denial) leaves no orphan history rows
      // that don't match the asset's actual state.
      if (statusChanged) {
        await client.query(
          "insert into asset_field_history (id, asset_id, field, prev_value, new_value, changed_by) values ($1,$2,$3,$4,$5,$6)",
          [id("afh"), params.id, "status", prevStatus, newStatus, actor.id],
        );
      }
      if (locationChanged) {
        await client.query(
          "insert into asset_field_history (id, asset_id, field, prev_value, new_value, changed_by) values ($1,$2,$3,$4,$5,$6)",
          [id("afh"), params.id, "location", prevLocation, newLocation, actor.id],
        );
      }
    }
    await client.query("commit");
  } catch (err) {
    await client.query("rollback");
    throw err;
  } finally {
    client.release();
  }
  if (notFound) { res.status(404).json({ message: "Asset not found" }); return; }
  await audit(actor.id, "asset_update", "asset", params.id, `${actor.name} updated asset ${body.assetTag}`);
  // @-mention fan-out for newly-added mentions in asset notes (post-commit
  // so a rolled-back PATCH never produces ghost notifications).
  {
    const diff = (req as AuthedRequest & { _assetMentionDiff?: { prev: string; next: string; tag: string } })._assetMentionDiff;
    if (diff) {
      const prevTokens = extractMentions(diff.prev);
      const nextTokens = extractMentions(diff.next);
      const added = diffMentions(prevTokens, nextTokens);
      if (added.length > 0) {
        await notifyMentions({
          body: added.map(serializeMention).join(" "),
          actorId: actor.id,
          actorName: actor.name,
          contextLabel: diff.tag,
          entityType: "asset",
          entityId: params.id,
          allowedRoles: null,
        });
      }
    }
  }
  // Only ping the assignee when the user actually changed to a non-null id —
  // a no-op patch (same user) shouldn't re-spam them, and reassignments
  // away from a user shouldn't ping anyone.
  if (assignmentChanged && newUserId !== null && newUserId !== prevUserId) {
    await notifyAssetAssignment({ assetId: params.id, assetTag: body.assetTag, newUserId, actorId: actor.id, actorName: actor.name });
  }
  // Either user/client assignment counts toward Asset Manager badge.
  if (assignmentChanged && (newUserId !== null || newClientId !== null)) {
    void evaluateBadgesForUser(actor.id, { triggers: ["assets_assigned_total"] });
  }
  const fresh = await pool.query(`${ASSET_SELECT} where a.id = $1`, [params.id]);
  res.json(api.UpdateAssetResponse.parse(assetRow(fresh.rows[0])));
});

router.delete("/assets/:id", requirePermissionDb("assets", "delete"), async (req: AuthedRequest, res) => {
  const params = api.DeleteAssetParams.parse(req.params);
  const existing = await pool.query("select id, asset_tag from assets where id = $1", [params.id]);
  if (!existing.rows[0]) { res.status(404).json({ message: "Asset not found" }); return; }
  await pool.query("delete from assets where id = $1", [params.id]);
  await audit(req.portalUser!.id, "asset_delete", "asset", params.id, `${req.portalUser!.name} deleted asset ${existing.rows[0].asset_tag}`);
  res.status(204).end();
});

const ALLOWED_ASSET_STATUSES = new Set<string>([
  "Available",
  "Assigned",
  "In Service",
  "In Repair",
  "Retired",
]);

// Accepts the date strings that papaparse / Excel commonly emit. Anything we
// can't recognize as YYYY-MM-DD (or a parseable Date) is rejected so we never
// silently store garbage in the date columns.
function parseImportDate(raw: string | null | undefined): { value: string | null; error: string | null } {
  if (raw === null || raw === undefined) return { value: null, error: null };
  const s = String(raw).trim();
  if (!s) return { value: null, error: null };
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) {
    const d = new Date(`${s}T00:00:00Z`);
    if (Number.isNaN(d.getTime())) return { value: null, error: `Invalid date "${raw}"` };
    return { value: s, error: null };
  }
  const d = new Date(s);
  if (Number.isNaN(d.getTime())) return { value: null, error: `Invalid date "${raw}"` };
  return { value: d.toISOString().slice(0, 10), error: null };
}

function csvEscape(value: unknown): string {
  if (value === null || value === undefined) return "";
  const s = String(value);
  // Neutralize spreadsheet formula injection (Task #260): prefix values that
  // start with a formula trigger character with a single quote so Excel /
  // LibreOffice treat the cell as plain text rather than a formula.
  const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
  if (/[",\n\r]/.test(safe)) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}

// Same warranty-state copy the Asset Inventory UI shows in the Warranty
// column. Mirrored here so the export matches what admins see on screen.
function exportWarrantyHealth(value: string | null | undefined): string {
  if (!value) return "No warranty";
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return "";
  const days = Math.round((d.getTime() - Date.now()) / (1000 * 60 * 60 * 24));
  if (days < 0) return "Expired";
  if (days < 30) return `Expires in ${days}d`;
  if (days <= 90) return `Expires in ${Math.round(days / 30)}mo`;
  if (days < 365) return `Expires in ${Math.round(days / 30)}mo`;
  const years = Math.floor(days / 365);
  const months = Math.round((days % 365) / 30);
  return `Expires in ${years}y${months ? ` ${months}mo` : ""}`;
}

async function listNotifications(user: PortalUser) {
  const result = await pool.query("select * from notifications where user_id = $1 or role = $2 or (user_id is null and role is null) order by read asc, created_at desc", [user.id, user.role]);
  return result.rows.map(notificationFromRow);
}

router.get("/notifications", async (req: AuthedRequest, res) => {
  res.json(api.ListNotificationsResponse.parse(await listNotifications(req.portalUser!)));
});

router.get("/notifications/unread-count", async (req: AuthedRequest, res) => {
  const user = req.portalUser!;
  const result = await pool.query<{ count: number }>(
    "select count(*)::int as count from notifications where read = false and (user_id = $1 or role = $2 or (user_id is null and role is null))",
    [user.id, user.role],
  );
  res.json(api.GetUnreadNotificationCountResponse.parse({ count: Number(result.rows[0]?.count ?? 0) }));
});

// Real-time notification stream (Server-Sent Events). Authenticated via the
// existing portal session cookie. Browsers can connect with EventSource.
//
// Optional `?since=<iso timestamp>` replays any notifications created after
// that timestamp before the live stream starts, so reconnecting clients catch
// up missed events.
//
// Lifecycle hardening (see notificationsBus for the registry side):
//   * Per-user cap is enforced inside registerSseClient — the oldest tab is
//     evicted when a user opens an Nth connection (default N=5).
//   * Heartbeats every 25s keep proxies from idling the connection AND act
//     as a reaper: a failed write means the socket is dead, so we tear down
//     immediately rather than waiting for TCP to time out.
//   * Hard max lifetime (default 30 minutes) forces clients to reconnect
//     periodically. EventSource transparently reconnects with the same
//     `?since=<lastTimestamp>`, so this is invisible to users but guarantees
//     no stuck-open connection lingers indefinitely.
const SSE_HEARTBEAT_MS = (() => {
  const v = Number(process.env.SSE_HEARTBEAT_MS ?? 25_000);
  return Number.isFinite(v) && v >= 1_000 ? Math.trunc(v) : 25_000;
})();
const SSE_MAX_LIFETIME_MS = (() => {
  const v = Number(process.env.SSE_MAX_LIFETIME_MS ?? 30 * 60_000);
  return Number.isFinite(v) && v >= 60_000 ? Math.trunc(v) : 30 * 60_000;
})();

router.get("/notifications/stream", async (req: AuthedRequest, res) => {
  const user = req.portalUser!;
  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache, no-transform");
  res.setHeader("Connection", "keep-alive");
  res.setHeader("X-Accel-Buffering", "no");
  res.flushHeaders?.();

  let cleanedUp = false;
  let heartbeat: NodeJS.Timeout | null = null;
  let lifetimeTimer: NodeJS.Timeout | null = null;
  let unsubscribe: () => void = () => {};

  const cleanup = (reason: string) => {
    if (cleanedUp) return;
    cleanedUp = true;
    if (heartbeat) clearInterval(heartbeat);
    if (lifetimeTimer) clearTimeout(lifetimeTimer);
    try { unsubscribe(); } catch { /* ignore */ }
    try { res.end(); } catch { /* ignore */ }
    logger.debug(
      { userId: user.id, reason, total: sseClientCount(), perUser: sseClientCount(user.id) },
      "sse.disconnect",
    );
  };

  // Make sure cleanup runs as soon as the client goes away, even mid-replay.
  req.on("close", () => cleanup("client_closed"));
  req.on("aborted", () => cleanup("client_aborted"));

  // Register the connection FIRST so the per-user cap covers this socket
  // throughout the (potentially long) replay query — otherwise a user could
  // open many tabs that all sit in `await pool.query(...)` and exceed the cap.
  const reg = registerSseClient(user.id, res, () => cleanup("evicted_by_newer_tab"));
  unsubscribe = reg.unsubscribe;
  const markDelivered = reg.markDelivered;

  logger.info(
    {
      userId: user.id,
      perUser: reg.totalForUser,
      total: reg.totalClients,
      evicted: reg.evictedOldestForUser,
    },
    reg.evictedOldestForUser ? "sse.connect.evicted_oldest" : "sse.connect",
  );

  // Replay missed notifications (best-effort). Bail out at every step if the
  // socket has already been cleaned up — by client close, eviction, or the
  // lifetime timer — so we don't write to a torn-down response.
  const sinceRaw = typeof req.query.since === "string" ? req.query.since : null;
  const since = sinceRaw ? new Date(sinceRaw) : null;
  if (since && !Number.isNaN(since.getTime()) && !cleanedUp) {
    try {
      const missed = await pool.query(
        "select * from notifications where created_at > $1 and (user_id = $2 or role = $3 or (user_id is null and role is null)) order by created_at asc",
        [since, user.id, user.role],
      );
      for (const row of missed.rows) {
        if (cleanedUp) break;
        const payload = notificationFromRow(row);
        try {
          res.write(`event: notification.created\n`);
          res.write(`data: ${JSON.stringify(payload)}\n\n`);
          // Tell the bus this id has been delivered so the live fan-out
          // doesn't re-send the same notification if a publish event
          // happened to fire during this replay.
          markDelivered(payload.id);
        } catch {
          cleanup("replay_write_failed");
          break;
        }
      }
    } catch (err) {
      logger.warn({ err, userId: user.id }, "Failed to replay missed notifications");
    }
  }

  if (cleanedUp) return;

  // Initial hello so the client knows the connection is established.
  try {
    res.write(`event: hello\n`);
    res.write(`data: ${JSON.stringify({ at: new Date().toISOString() })}\n\n`);
  } catch {
    cleanup("hello_write_failed");
    return;
  }

  heartbeat = setInterval(() => {
    if (cleanedUp) return;
    try {
      res.write(`: ping\n\n`);
    } catch {
      // Socket is dead; reap immediately instead of waiting for TCP to notice.
      cleanup("heartbeat_failed");
    }
  }, SSE_HEARTBEAT_MS);
  heartbeat.unref();

  // Force a graceful disconnect after the max lifetime so even a perfectly
  // idle browser eventually rotates and we never accumulate ancient sockets.
  // The client will reconnect automatically.
  lifetimeTimer = setTimeout(() => cleanup("max_lifetime"), SSE_MAX_LIFETIME_MS);
  lifetimeTimer.unref();
});

router.patch("/notifications/:id/read", async (req: AuthedRequest, res) => {
  const params = api.MarkNotificationReadParams.parse(req.params);
  const user = req.portalUser!;
  const result = await pool.query("update notifications set read = true where id = $1 and (user_id = $2 or (user_id is null and role = $3) or (user_id is null and role is null)) returning *", [params.id, user.id, user.role]);
  if (!result.rows[0]) { res.status(404).json({ message: "Notification not found" }); return; }
  const payload = notificationFromRow(result.rows[0]);
  publishNotificationRead(user.id, payload.id);
  res.json(api.MarkNotificationReadResponse.parse(payload));
});

async function buildPreferencesResponse(userId: string) {
  const map = await loadPreferencesFor([userId]);
  const entry = map.get(userId)!;
  const categories = CATEGORY_META.map((meta) => ({
    key: meta.key,
    group: meta.group,
    label: meta.label,
    description: meta.description,
    critical: meta.critical,
    channels: { ...entry.prefs[meta.key] } satisfies ChannelPrefs,
  }));
  return { categories, quietHours: entry.quiet };
}

router.get("/notifications/preferences", async (req: AuthedRequest, res) => {
  const user = req.portalUser!;
  const payload = await buildPreferencesResponse(user.id);
  res.json(api.GetNotificationPreferencesResponse.parse(payload));
});

router.put("/notifications/preferences", async (req: AuthedRequest, res) => {
  const user = req.portalUser!;
  const body = api.UpdateNotificationPreferencesBody.parse(req.body);

  // Validate quiet hours times.
  if (parseHHMM(body.quietHours.start) === null || parseHHMM(body.quietHours.end) === null) {
    res.status(400).json({ message: "Quiet hours must be HH:MM 24-hour values" });
    return;
  }

  const incoming: { category: string; channel: string; enabled: boolean }[] = [];
  for (const entry of body.categories) {
    if (!isKnownCategory(entry.key)) continue;
    const meta = CATEGORY_META_BY_KEY[entry.key];
    for (const channel of NOTIFICATION_CHANNELS) {
      // Critical categories ignore user toggles and are always stored as on.
      const enabled = meta.critical ? true : !!entry.channels[channel];
      incoming.push({ category: entry.key, channel, enabled });
    }
  }

  const client = await pool.connect();
  try {
    await client.query("begin");
    await client.query(
      "update portal_users set quiet_hours_enabled = $1, quiet_hours_start = $2, quiet_hours_end = $3, quiet_hours_timezone = $4, updated_at = now() where id = $5",
      [
        !!body.quietHours.enabled,
        body.quietHours.start,
        body.quietHours.end,
        body.quietHours.timezone || "UTC",
        user.id,
      ],
    );
    await client.query("delete from notification_preferences where user_id = $1", [user.id]);
    for (const row of incoming) {
      await client.query(
        "insert into notification_preferences (user_id, category, channel, enabled) values ($1,$2,$3,$4)",
        [user.id, row.category, row.channel, row.enabled],
      );
    }
    await client.query("commit");
  } catch (err) {
    await client.query("rollback");
    throw err;
  } finally {
    client.release();
  }

  await audit(user.id, "notification_preferences_update", "portal_user", user.id, `${user.name} updated notification preferences`);
  const payload = await buildPreferencesResponse(user.id);
  res.json(api.UpdateNotificationPreferencesResponse.parse(payload));
});

// ---------------------------------------------------------------------------
// Web Push subscriptions
// ---------------------------------------------------------------------------

function pushSubscriptionRow(row: any) {
  return {
    id: row.id,
    endpoint: row.endpoint,
    userAgent: row.user_agent ?? null,
    label: row.label ?? null,
    createdAt: iso(row.created_at) ?? today(),
    lastSeenAt: iso(row.last_seen_at),
    lastSuccessAt: iso(row.last_success_at),
    lastErrorAt: iso(row.last_error_at),
    lastErrorMessage: row.last_error_message ?? null,
  };
}

// The browser needs the VAPID public key to call PushManager.subscribe(). We
// expose `configured: false` (rather than a 500) when the server hasn't been
// able to bootstrap a key pair yet so the UI can show a friendly message.
router.get("/push/vapid-public-key", async (_req: AuthedRequest, res) => {
  await loadVapid();
  const publicKey = getCachedVapidPublicKey();
  res.json(api.GetPushVapidPublicKeyResponse.parse({
    publicKey: publicKey ?? null,
    configured: isPushConfigured(),
  }));
});

router.get("/push/subscriptions", async (req: AuthedRequest, res) => {
  const user = req.portalUser!;
  const result = await pool.query(
    "select * from push_subscriptions where user_id = $1 order by created_at desc",
    [user.id],
  );
  res.json(api.ListPushSubscriptionsResponse.parse(result.rows.map((r) => pushSubscriptionRow(r))));
});

// Idempotent on (user_id, endpoint): if the same browser re-subscribes (e.g.
// the SW was reinstalled with the same keys) we update the existing row in
// place so we don't accumulate duplicates per device. We also reuse the
// existing id so subsequent DELETEs from any tab work as expected.
router.post("/push/subscriptions", async (req: AuthedRequest, res) => {
  const user = req.portalUser!;
  const body = api.CreatePushSubscriptionBody.parse(req.body);

  // Reject endpoints that aren't real Web Push backends. This is the SSRF
  // boundary — without it, an authenticated user could register an arbitrary
  // URL and have the server send signed POSTs to it on every notification.
  try {
    validatePushEndpoint(body.endpoint);
  } catch (err) {
    res.status(400).json({ message: err instanceof Error ? err.message : "Invalid push endpoint." });
    return;
  }

  const cfg = await loadVapid();
  if (!cfg) {
    res.status(503).json({ message: "Push is not configured on this server." });
    return;
  }

  const existing = await pool.query(
    "select id from push_subscriptions where endpoint = $1",
    [body.endpoint],
  );

  let row;
  if (existing.rows[0]) {
    const result = await pool.query(
      `update push_subscriptions
          set user_id = $1, p256dh = $2, auth = $3, user_agent = $4, label = $5,
              last_seen_at = now(), failure_count = 0, last_error_at = null, last_error_message = null
        where id = $6
        returning *`,
      [
        user.id,
        body.keys.p256dh,
        body.keys.auth,
        body.userAgent ?? null,
        body.label ?? null,
        existing.rows[0].id,
      ],
    );
    row = result.rows[0];
  } else {
    const subId = id("push");
    const result = await pool.query(
      `insert into push_subscriptions
          (id, user_id, endpoint, p256dh, auth, user_agent, label)
        values ($1,$2,$3,$4,$5,$6,$7)
        returning *`,
      [
        subId,
        user.id,
        body.endpoint,
        body.keys.p256dh,
        body.keys.auth,
        body.userAgent ?? null,
        body.label ?? null,
      ],
    );
    row = result.rows[0];
    await audit(
      user.id,
      "push_subscription_create",
      "portal_user",
      user.id,
      `${user.name} enabled browser push${body.userAgent ? ` (${body.userAgent})` : ""}`,
    );
  }

  res.json(api.CreatePushSubscriptionResponse.parse(pushSubscriptionRow(row)));
});

router.delete("/push/subscriptions/:id", async (req: AuthedRequest, res) => {
  const params = api.DeletePushSubscriptionParams.parse(req.params);
  const user = req.portalUser!;
  const result = await pool.query(
    "delete from push_subscriptions where id = $1 and user_id = $2 returning id",
    [params.id, user.id],
  );
  if (result.rowCount === 0) {
    res.status(404).json({ message: "Subscription not found" });
    return;
  }
  await audit(
    user.id,
    "push_subscription_delete",
    "portal_user",
    user.id,
    `${user.name} removed a browser push subscription`,
  );
  res.status(204).end();
});

router.post("/push/test", async (req: AuthedRequest, res) => {
  const user = req.portalUser!;
  // Run push delivery outside the request's tenant AsyncLocalStorage so the
  // global-table queries inside webPush don't piggy-back on the per-request
  // transaction. See deliverChannel for the full rationale.
  const result = await tenantCtx.exit(() => sendWebPush(user.id, {
    title: "Test notification",
    body: "If you can read this, browser push is working on this device.",
    url: "/notifications",
    tag: `test-${user.id}`,
    icon: "favicon.svg",
    badge: "favicon.svg",
    data: { test: true },
  }));
  res.json(api.SendPushTestResponse.parse({
    sent: result.sent,
    failed: result.failed,
    removed: result.removed,
  }));
});

router.get("/pto-requests", async (req: AuthedRequest, res) => {
  const user = req.portalUser!;
  const where = can(user.role, "approve_pto") ? "" : "where p.user_id = $1";
  const params = can(user.role, "approve_pto") ? [] : [user.id];
  const result = await pool.query(`select p.*, u.name as user_name, approver.name as approver_name from pto_requests p join portal_users u on u.id = p.user_id left join portal_users approver on approver.id = p.approver_id ${where} order by p.created_at desc`, params);
  res.json(api.ListPtoRequestsResponse.parse(result.rows.map((row) => ({ id: row.id, userId: row.user_id, userName: row.user_name, type: row.type, startDate: iso(row.start_date) ?? today(), endDate: iso(row.end_date) ?? today(), status: row.status, notes: row.notes, approverName: row.approver_name ?? null }))));
});

const DEFAULT_PTO_POLICY = {
  minNoticeDays: 7,
  maxConsecutiveDays: 15,
  maxBalanceHours: 160,
  maxOverlapPerDay: 2,
  blackoutRanges: [] as { start: string; end: string; reason: string }[],
  updatedAt: null as string | null,
  updatedByName: null as string | null,
};

async function loadPtoPolicy() {
  const result = await pool.query(
    "select p.*, u.name as updated_by_name from pto_policies p left join portal_users u on u.id = p.updated_by where p.id = 'global'",
  );
  if (!result.rows[0]) return DEFAULT_PTO_POLICY;
  const r = result.rows[0];
  return {
    minNoticeDays: Number(r.min_notice_days),
    maxConsecutiveDays: Number(r.max_consecutive_days),
    maxBalanceHours: Number(r.max_balance_hours),
    maxOverlapPerDay: Number(r.max_overlap_per_day),
    blackoutRanges: (r.blackout_ranges ?? []) as { start: string; end: string; reason: string }[],
    updatedAt: iso(r.updated_at),
    updatedByName: r.updated_by_name ?? null,
  };
}

function toDateString(value: string): string {
  // Accept "YYYY-MM-DD" or full ISO; always return "YYYY-MM-DD".
  return value.length >= 10 ? value.slice(0, 10) : value;
}

// Strictly validate a "YYYY-MM-DD" calendar date. Used to defend the API
// against malformed values that would otherwise blow up at the Postgres
// `$1::date` cast as a 500. Accepts only canonical YYYY-MM-DD (no time
// component, no offset) and verifies it round-trips to the same date —
// which rejects impossible days like 2025-02-30.
function isIsoDate(value: unknown): value is string {
  if (typeof value !== "string") return false;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [y, m, d] = value.split("-").map(Number);
  if (m < 1 || m > 12 || d < 1 || d > 31) return false;
  const dt = new Date(Date.UTC(y, m - 1, d));
  return (
    dt.getUTCFullYear() === y &&
    dt.getUTCMonth() === m - 1 &&
    dt.getUTCDate() === d
  );
}

function daysBetween(startDate: string, endDate: string): number {
  const s = new Date(`${toDateString(startDate)}T00:00:00Z`);
  const e = new Date(`${toDateString(endDate)}T00:00:00Z`);
  return Math.floor((e.getTime() - s.getTime()) / 86400000) + 1;
}

function rangesOverlap(aStart: string, aEnd: string, bStart: string, bEnd: string): boolean {
  return toDateString(aStart) <= toDateString(bEnd) && toDateString(bStart) <= toDateString(aEnd);
}

// Namespace constant for the per-department PTO advisory lock. Combined with
// `hashtext(department)` it gives us a stable, collision-resistant bigint key
// that doesn't clash with any other advisory lock the app might take.
const PTO_DEPT_LOCK_NAMESPACE = 8421;

// Re-runs the "max teammates off per day" check inside a caller-managed
// transaction. The caller MUST first acquire pg_advisory_xact_lock on the
// department so two concurrent submissions/approvals can't slip past this
// read-then-write pair simultaneously.
//
// `addSelf` is true for new submissions (the row isn't in the DB yet, so we
// need to add 1 to the distinct user count) and false for approvals where the
// Pending row is already present and counted by the query.
// Structural shape of the bits of `pg.PoolClient` we need. We type the
// query result via a generic so callers — and the pure logic below — get
// real row types instead of `any`. We avoid importing from `@types/pg`
// because this package doesn't directly depend on it; the `@workspace/db`
// package owns that boundary.
type PtoQueryResult<R> = { rows: R[]; rowCount?: number | null };
type PtoTxClient = {
  query<R = unknown>(text: string, values?: ReadonlyArray<unknown>): Promise<PtoQueryResult<R>>;
};

// Row shape returned by the overlap query. `start_date` / `end_date` arrive
// as `Date` values from the `pg` driver because the columns are
// `timestamp with time zone`.
type OverlapRow = {
  id: string;
  user_id: string;
  start_date: Date;
  end_date: Date;
};

async function findPtoOverlapViolation(
  txClient: PtoTxClient,
  opts: {
    department: string | null;
    start: string;
    end: string;
    excludeUserId?: string | null;
    excludeRequestId?: string | null;
    addSelf: boolean;
    maxOverlapPerDay: number;
  },
): Promise<{ worstDay: string } | null> {
  const params: unknown[] = [opts.department, opts.start, opts.end];
  let userClause = "";
  if (opts.excludeUserId) {
    params.push(opts.excludeUserId);
    userClause = `and p.user_id <> $${params.length}`;
  }
  let idClause = "";
  if (opts.excludeRequestId) {
    params.push(opts.excludeRequestId);
    idClause = `and p.id <> $${params.length}`;
  }
  const overlapResult = await txClient.query<OverlapRow>(
    `select p.id, p.user_id, p.start_date, p.end_date from pto_requests p
       join portal_users u on u.id = p.user_id
      where u.department = $1
        and p.status in ('Pending', 'Approved')
        and p.start_date <= $3::date
        and p.end_date >= $2::date
        ${userClause}
        ${idClause}`,
    params,
  );
  if (overlapResult.rows.length === 0 && !opts.addSelf) return null;
  let worstDay = "";
  let worstCount = 0;
  for (
    let cursor = new Date(`${opts.start}T00:00:00Z`);
    cursor.getTime() <= new Date(`${opts.end}T00:00:00Z`).getTime();
    cursor = new Date(cursor.getTime() + 86400000)
  ) {
    const day = cursor.toISOString().slice(0, 10);
    const distinctUsers = new Set<string>();
    for (const r of overlapResult.rows) {
      if (toDateString(iso(r.start_date) ?? "") <= day && toDateString(iso(r.end_date) ?? "") >= day) {
        distinctUsers.add(r.user_id);
      }
    }
    const count = distinctUsers.size + (opts.addSelf ? 1 : 0);
    if (count > worstCount) {
      worstCount = count;
      worstDay = day;
    }
  }
  if (worstCount > opts.maxOverlapPerDay) return { worstDay };
  return null;
}

function overlapErrorMessage(department: string | null, max: number, worstDay: string): string {
  return `Would exceed max ${max} ${department ?? "department"} teammate${max === 1 ? "" : "s"} off on ${worstDay}`;
}

router.get("/pto/policy", async (_req: AuthedRequest, res) => {
  res.json(api.GetPtoPolicyResponse.parse(await loadPtoPolicy()));
});

router.put("/pto/policy", requirePermission("manage_users"), async (req: AuthedRequest, res) => {
  const body = api.UpdatePtoPolicyBody.parse(req.body);
  // Validate each blackout range: well-formed dates first, then chronological order.
  for (let i = 0; i < body.blackoutRanges.length; i++) {
    const range = body.blackoutRanges[i];
    if (!isIsoDate(range.start)) {
      res.status(400).json({
        message: `Blackout range #${i + 1} has an invalid start date — expected YYYY-MM-DD`,
        field: `blackoutRanges.${i}.start`,
        code: "invalid_date",
      });
      return;
    }
    if (!isIsoDate(range.end)) {
      res.status(400).json({
        message: `Blackout range #${i + 1} has an invalid end date — expected YYYY-MM-DD`,
        field: `blackoutRanges.${i}.end`,
        code: "invalid_date",
      });
      return;
    }
    if (toDateString(range.start) > toDateString(range.end)) {
      res.status(400).json({ message: "Blackout end date must be on or after start date", field: "blackoutRanges", code: "invalid" });
      return;
    }
  }
  // The BEFORE INSERT trigger fills company_id from the GUC before the
  // conflict check, so the composite PK (company_id, id) applies here.
  await pool.query(
    `insert into pto_policies (id, min_notice_days, max_consecutive_days, max_balance_hours, max_overlap_per_day, blackout_ranges, updated_at, updated_by)
       values ('global', $1, $2, $3, $4, $5::jsonb, now(), $6)
     on conflict (company_id, id) do update set
       min_notice_days = excluded.min_notice_days,
       max_consecutive_days = excluded.max_consecutive_days,
       max_balance_hours = excluded.max_balance_hours,
       max_overlap_per_day = excluded.max_overlap_per_day,
       blackout_ranges = excluded.blackout_ranges,
       updated_at = now(),
       updated_by = excluded.updated_by`,
    [
      body.minNoticeDays,
      body.maxConsecutiveDays,
      body.maxBalanceHours,
      body.maxOverlapPerDay,
      JSON.stringify(body.blackoutRanges),
      req.portalUser!.id,
    ],
  );
  await audit(req.portalUser!.id, "pto_policy_update", "settings", "pto_policy", `${req.portalUser!.name} updated the time off policy`);
  res.json(api.UpdatePtoPolicyResponse.parse(await loadPtoPolicy()));
});

router.post("/pto-requests", async (req: AuthedRequest, res) => {
  const body = api.CreatePtoRequestBody.parse(req.body);
  const me = req.portalUser!;

  // Defend against malformed dates before any Postgres `::date` cast or
  // date math runs — the generated schema accepts arbitrary strings.
  if (!isIsoDate(body.startDate)) {
    res.status(400).json({
      message: "Start date must be a valid YYYY-MM-DD calendar date",
      field: "startDate",
      code: "invalid_date",
    });
    return;
  }
  if (!isIsoDate(body.endDate)) {
    res.status(400).json({
      message: "End date must be a valid YYYY-MM-DD calendar date",
      field: "endDate",
      code: "invalid_date",
    });
    return;
  }

  const start = toDateString(body.startDate);
  const end = toDateString(body.endDate);

  if (start > end) {
    res.status(400).json({ message: "End date must be on or after start date", field: "endDate", code: "invalid" });
    return;
  }

  const policy = await loadPtoPolicy();
  const lengthDays = daysBetween(start, end);
  // Prefer the viewer's local "today" so the advance-notice check matches the
  // day the user sees in the schedule. We trust `clientToday` only when it's
  // within ±1 day of UTC today — the largest difference any real timezone
  // offset can produce — so a malicious client can't backdate `clientToday`
  // to bypass `minNoticeDays`. Fall back to UTC otherwise.
  const utcTodayStr = new Date().toISOString().slice(0, 10);
  let todayStr = utcTodayStr;
  if (body.clientToday && isIsoDate(body.clientToday)) {
    const diffDays = Math.round(
      (new Date(`${body.clientToday}T00:00:00Z`).getTime() -
        new Date(`${utcTodayStr}T00:00:00Z`).getTime()) / 86400000,
    );
    if (Math.abs(diffDays) <= 1) {
      todayStr = body.clientToday;
    }
  }
  const noticeDays = Math.floor(
    (new Date(`${start}T00:00:00Z`).getTime() - new Date(`${todayStr}T00:00:00Z`).getTime()) / 86400000,
  );

  // 1. Notice period
  if (noticeDays < policy.minNoticeDays) {
    res.status(400).json({
      message: `Requires at least ${policy.minNoticeDays} day${policy.minNoticeDays === 1 ? "" : "s"} of advance notice`,
      field: "startDate",
      code: "notice",
    });
    return;
  }

  // 2. Maximum consecutive days
  if (lengthDays > policy.maxConsecutiveDays) {
    res.status(400).json({
      message: `Cannot exceed ${policy.maxConsecutiveDays} consecutive day${policy.maxConsecutiveDays === 1 ? "" : "s"} (request is ${lengthDays})`,
      field: "endDate",
      code: "consecutive",
    });
    return;
  }

  // 3. Blackout ranges
  for (const blackout of policy.blackoutRanges) {
    if (rangesOverlap(start, end, blackout.start, blackout.end)) {
      res.status(400).json({
        message: `Overlaps blackout ${blackout.start}–${blackout.end}: ${blackout.reason}`,
        field: "startDate",
        code: "blackout",
      });
      return;
    }
  }

  // 5. PTO balance (only enforced for type === 'PTO')
  if (body.type === "PTO") {
    const userResult = await pool.query("select pto_balance_hours from portal_users where id = $1", [me.id]);
    const balanceHours = Number(userResult.rows[0]?.pto_balance_hours ?? 0);
    const requestedHours = lengthDays * 8;
    if (requestedHours > balanceHours) {
      res.status(400).json({
        message: `Only ${balanceHours}h PTO available — request is ${requestedHours}h`,
        field: "type",
        code: "balance",
      });
      return;
    }
  }

  // 4. Team coverage overlap (same department, Pending or Approved) + insert
  //
  // The check + insert run inside a single transaction guarded by a
  // per-department advisory lock. Two concurrent submissions in the same
  // department serialize on this lock, so they cannot both pass the
  // "max teammates off per day" check before either row is recorded.
  const ptoId = id("pto");
  const overlapClient = await pool.connect();
  let overlapViolation: { worstDay: string } | null = null;
  let inserted = false;
  try {
    await overlapClient.query("begin");
    await overlapClient.query(
      "select pg_advisory_xact_lock($1::int, hashtext($2)::int)",
      [PTO_DEPT_LOCK_NAMESPACE, me.department ?? ""],
    );
    overlapViolation = await findPtoOverlapViolation(overlapClient, {
      department: me.department,
      start,
      end,
      excludeUserId: me.id,
      addSelf: true,
      maxOverlapPerDay: policy.maxOverlapPerDay,
    });
    if (!overlapViolation) {
      await overlapClient.query(
        "insert into pto_requests (id,user_id,type,start_date,end_date,status,notes) values ($1,$2,$3,$4,$5,'Pending',$6)",
        [ptoId, me.id, body.type, body.startDate, body.endDate, body.notes ?? ""],
      );
      inserted = true;
    }
    await overlapClient.query("commit");
  } catch (err) {
    await overlapClient.query("rollback");
    throw err;
  } finally {
    overlapClient.release();
  }
  if (overlapViolation) {
    const overlapMsg = overlapErrorMessage(me.department, policy.maxOverlapPerDay, overlapViolation.worstDay);
    try {
      await createNotification({
        recipients: { userId: me.id },
        category: "pto.updated",
        title: "PTO request could not be submitted",
        body: `${overlapMsg}. Please choose a different date.`,
        type: "pto.rejected",
        entityType: "pto",
        link: "/pto",
      });
    } catch (notifyErr) {
      logger.warn({ err: notifyErr, userId: me.id }, "pto.overlap.notify_requester_failed");
    }
    res.status(400).json({
      message: overlapMsg,
      field: "startDate",
      code: "overlap",
    });
    return;
  }
  if (!inserted) {
    // Defensive: every code path above either inserts or sets a violation.
    res.status(500).json({ message: "Failed to record PTO request" });
    return;
  }
  await audit(me.id, "pto_request", "pto", ptoId, `${me.name} requested ${body.type} ${start}–${end}`);

  // Notify all users who can approve PTO so they know a request is waiting.
  // If the requester is the only approver in the company, warn them instead
  // so they know their request will remain Pending indefinitely. Fire-and-forget.
  void (async () => {
    try {
      const approvers = await pool.query<{ id: string }>(
        "select id from portal_users where role in ('super_admin','admin','manager') and status = 'active' and id <> $1",
        [me.id],
      );
      if (approvers.rows.length > 0) {
        await createNotification({
          recipients: { userIds: approvers.rows.map((r) => r.id) },
          category: "pto.updated",
          title: `New PTO request from ${me.name}`,
          body: `${body.type} · ${start} – ${end} (${lengthDays} day${lengthDays === 1 ? "" : "s"})`,
          type: "pto.request",
          entityType: "pto",
          entityId: ptoId,
          link: "/pto",
        });
      } else {
        // The submitter is the only person who can approve PTO in this company.
        await createNotification({
          recipients: { userId: me.id },
          category: "pto.updated",
          title: "No one else can approve your PTO request",
          body: "Your request is pending, but you are the only approver in this company. Promote another team member to Admin or Manager so your request can be reviewed.",
          type: "warning",
          entityType: "pto",
          entityId: ptoId,
          link: "/pto",
        });
      }
    } catch (err) {
      logger.warn({ err, ptoId }, "pto.submit.notify_approvers_failed");
    }
  })();

  res.status(201).json(api.ListPtoRequestsResponseItem.parse({ id: ptoId, userId: me.id, userName: me.name, type: body.type, startDate: body.startDate, endDate: body.endDate, status: "Pending", notes: body.notes ?? "", approverName: null }));
});

router.patch("/pto-requests/:id", requirePermission("approve_pto"), async (req: AuthedRequest, res) => {
  const params = api.UpdatePtoRequestParams.parse(req.params);
  const body = api.UpdatePtoRequestBody.parse(req.body);

  // For approvals we need to re-validate the per-day overlap rule under the
  // same per-department advisory lock used by POST. Otherwise an admin could
  // approve a Pending request that — combined with everything else already
  // on the books — pushes a day over the limit (e.g. policy was lowered, or
  // the request was created before the locking fix landed).
  type ExistingPtoRow = {
    id: string;
    user_id: string;
    start_date: Date;
    end_date: Date;
    department: string | null;
  };
  type PtoRow = {
    id: string;
    user_id: string;
    type: "PTO" | "Sick" | "Unpaid" | "Other";
    start_date: Date;
    end_date: Date;
    status: "Pending" | "Approved" | "Denied";
    notes: string;
  };
  const policy = await loadPtoPolicy();
  const updateClient = await pool.connect();
  let updateRow: PtoRow | null = null;
  let notFound = false;
  let selfApproval = false;
  let overlapViolation: { worstDay: string; department: string | null } | null = null;
  let requesterId: string | null = null;
  try {
    await updateClient.query("begin");
    const existing = await updateClient.query<ExistingPtoRow>(
      `select p.id, p.user_id, p.start_date, p.end_date, u.department as department
         from pto_requests p
         join portal_users u on u.id = p.user_id
        where p.id = $1
        for update of p`,
      [params.id],
    );
    if (!existing.rows[0]) {
      notFound = true;
    } else {
      const existingRow = existing.rows[0];
      requesterId = existingRow.user_id;
      selfApproval = requesterId === req.portalUser!.id;
      if (!selfApproval && body.status === "Approved") {
        const department: string | null = existingRow.department ?? null;
        const startStr = toDateString(iso(existingRow.start_date) ?? "");
        const endStr = toDateString(iso(existingRow.end_date) ?? "");
        await updateClient.query(
          "select pg_advisory_xact_lock($1::int, hashtext($2::text)::int)",
          [PTO_DEPT_LOCK_NAMESPACE, department ?? ""],
        );
        const violation = await findPtoOverlapViolation(updateClient, {
          department,
          start: startStr,
          end: endStr,
          excludeRequestId: existingRow.id,
          addSelf: true,
          maxOverlapPerDay: policy.maxOverlapPerDay,
        });
        if (violation) {
          overlapViolation = { worstDay: violation.worstDay, department };
        }
      }
      if (!selfApproval && !overlapViolation) {
        const updated = await updateClient.query<PtoRow>(
          "update pto_requests set status = $1, notes = concat(notes, $2::text), approver_id = $3, updated_at = now() where id = $4 returning *",
          [body.status, body.notes ? ` ${body.notes}` : "", req.portalUser!.id, params.id],
        );
        updateRow = updated.rows[0] ?? null;
      }
    }
    await updateClient.query("commit");
  } catch (err) {
    await updateClient.query("rollback");
    throw err;
  } finally {
    updateClient.release();
  }
  if (notFound) { res.status(404).json({ message: "PTO request not found" }); return; }
  if (selfApproval) { res.status(403).json({ message: "You cannot approve your own PTO request" }); return; }
  if (overlapViolation) {
    const overlapMsg = overlapErrorMessage(overlapViolation.department, policy.maxOverlapPerDay, overlapViolation.worstDay);
    if (requesterId) {
      try {
        await createNotification({
          recipients: { userId: requesterId },
          category: "pto.updated",
          title: "PTO request could not be approved",
          body: `${overlapMsg}. Please contact your manager to choose a different date.`,
          type: "pto.rejected",
          entityType: "pto",
          link: "/pto",
        });
      } catch (notifyErr) {
        logger.warn({ err: notifyErr, requesterId }, "pto.overlap.approve.notify_requester_failed");
      }
    }
    res.status(400).json({
      message: overlapMsg,
      field: "status",
      code: "overlap",
    });
    return;
  }
  if (!updateRow) { res.status(404).json({ message: "PTO request not found" }); return; }
  await audit(req.portalUser!.id, "pto_update", "pto", params.id, `${req.portalUser!.name} ${body.status.toLowerCase()} PTO request ${params.id}`);
  const user = await pool.query("select name from portal_users where id = $1", [updateRow.user_id]);
  res.json(api.UpdatePtoRequestResponse.parse({ id: updateRow.id, userId: updateRow.user_id, userName: user.rows[0]?.name ?? "Employee", type: updateRow.type, startDate: iso(updateRow.start_date) ?? today(), endDate: iso(updateRow.end_date) ?? today(), status: updateRow.status, notes: updateRow.notes, approverName: req.portalUser!.name }));
});

router.get("/checklists/today", async (req: AuthedRequest, res) => {
  res.json(api.GetTodayChecklistResponse.parse(await todayChecklist(req.portalUser!)));
});

router.get("/checklists/current", async (req: AuthedRequest, res) => {
  const raw = req.query.cadence;
  const cadence: Cadence = isCadence(raw) ? raw : "daily";
  res.json(api.GetCurrentChecklistResponse.parse(await currentChecklist(req.portalUser!, cadence)));
});

router.patch("/checklists/:id/items/:itemId", async (req: AuthedRequest, res) => {
  const params = api.UpdateChecklistItemParams.parse(req.params);
  const body = api.UpdateChecklistItemBody.parse(req.body);
  const owner = await pool.query("select user_id, cadence from daily_checklists where id = $1", [params.id]);
  if (!owner.rows[0] || owner.rows[0].user_id !== req.portalUser!.id) {
    res.status(404).json({ message: "Checklist not found" });
    return;
  }
  const updated = await pool.query(
    "update checklist_items set completed = $1, notes = coalesce($2, notes) where id = $3 and checklist_id = $4 returning id",
    [body.completed, body.notes ?? null, params.itemId, params.id]
  );
  if (updated.rowCount === 0) {
    res.status(404).json({ message: "Checklist item not found" });
    return;
  }
  await audit(req.portalUser!.id, "checklist_update", "checklist", params.id, `${req.portalUser!.name} updated checklist item`);
  const cadence = (owner.rows[0].cadence as Cadence) ?? "daily";
  res.json(api.UpdateChecklistItemResponse.parse(await currentChecklist(req.portalUser!, cadence)));
});

router.post("/checklists/:id/items", async (req: AuthedRequest, res) => {
  const params = api.AddChecklistItemParams.parse(req.params);
  const body = api.AddChecklistItemBody.parse(req.body);
  const owner = await pool.query("select user_id, cadence from daily_checklists where id = $1", [params.id]);
  if (!owner.rows[0]) {
    res.status(404).json({ message: "Checklist not found" });
    return;
  }
  const isOwner = owner.rows[0].user_id === req.portalUser!.id;
  const isManager = can(req.portalUser!.role, "manage_users") || can(req.portalUser!.role, "manage_team");
  if (!isOwner && !isManager) {
    res.status(403).json({ message: "Not allowed" });
    return;
  }
  const label = body.label.trim();
  if (!label) {
    res.status(400).json({ message: "Label cannot be empty" });
    return;
  }
  const nextSort = await pool.query(
    "select coalesce(max(sort_order), -1) + 1 as next from checklist_items where checklist_id = $1",
    [params.id],
  );
  const itemId = id("cli");
  await pool.query(
    "insert into checklist_items (id, checklist_id, label, completed, notes, sort_order) values ($1,$2,$3,false,'',$4)",
    [itemId, params.id, label, nextSort.rows[0].next as number],
  );
  await audit(req.portalUser!.id, "checklist_item_add", "checklist", params.id, `${req.portalUser!.name} added "${label}" to a checklist`);
  res.status(204).end();
});

router.delete("/checklists/:id/items/:itemId", async (req: AuthedRequest, res) => {
  const params = api.DeleteChecklistItemParams.parse(req.params);
  const owner = await pool.query("select user_id from daily_checklists where id = $1", [params.id]);
  if (!owner.rows[0]) {
    res.status(404).json({ message: "Checklist not found" });
    return;
  }
  const isOwner = owner.rows[0].user_id === req.portalUser!.id;
  const isManager = can(req.portalUser!.role, "manage_users") || can(req.portalUser!.role, "manage_team");
  if (!isOwner && !isManager) {
    res.status(403).json({ message: "Not allowed" });
    return;
  }
  const result = await pool.query(
    "delete from checklist_items where id = $1 and checklist_id = $2 returning id",
    [params.itemId, params.id],
  );
  if (result.rowCount === 0) {
    res.status(404).json({ message: "Checklist item not found" });
    return;
  }
  await audit(req.portalUser!.id, "checklist_item_remove", "checklist", params.id, `${req.portalUser!.name} removed a checklist item`);
  res.status(204).end();
});

router.get("/checklists/history", async (req: AuthedRequest, res) => {
  const limit = Math.min(Math.max(parseInt((req.query.limit as string) ?? "30", 10) || 30, 1), 90);
  const rawCadence = req.query.cadence;
  const cadence: Cadence | null = isCadence(rawCadence) ? rawCadence : null;
  res.json(api.ListChecklistHistoryResponse.parse(await checklistHistory(req.portalUser!, limit, cadence)));
});

// Admin/manager: view another user's current checklist
router.get("/checklists/users/:userId/current", async (req: AuthedRequest, res) => {
  const caller = req.portalUser!;
  const isAdminOrManager = can(caller.role, "manage_users") || can(caller.role, "manage_team");
  if (!isAdminOrManager) {
    res.status(403).json({ message: "Forbidden" });
    return;
  }
  const { userId } = req.params;
  const userResult = await pool.query(
    "select id, role, name, status from portal_users where id = $1",
    [userId],
  );
  if (!userResult.rows[0] || userResult.rows[0].status !== "active") {
    res.status(404).json({ message: "User not found" });
    return;
  }
  const targetUser = userResult.rows[0] as { id: string; role: string; name: string; status: string };
  const raw = req.query.cadence;
  const cadence: Cadence = isCadence(raw) ? raw : "daily";
  const checklist = await currentChecklist(
    { id: targetUser.id, role: targetUser.role } as PortalUser,
    cadence,
  );
  res.json(api.GetUserChecklistResponse.parse(checklist));
});

// Admin/manager: add an item to another user's current checklist
router.post("/checklists/users/:userId/items", async (req: AuthedRequest, res) => {
  const caller = req.portalUser!;
  const isAdminOrManager = can(caller.role, "manage_users") || can(caller.role, "manage_team");
  if (!isAdminOrManager) {
    res.status(403).json({ message: "Forbidden" });
    return;
  }
  const { userId } = req.params;
  const userResult = await pool.query(
    "select id, role, name, status from portal_users where id = $1",
    [userId],
  );
  if (!userResult.rows[0] || userResult.rows[0].status !== "active") {
    res.status(404).json({ message: "User not found" });
    return;
  }
  const body = api.AddUserChecklistItemBody.parse(req.body);
  const label = body.label.trim();
  if (!label) {
    res.status(400).json({ message: "Label cannot be empty" });
    return;
  }
  const targetUser = userResult.rows[0] as { id: string; role: string; name: string; status: string };
  const cadence: Cadence = isCadence(body.cadence) ? body.cadence : "daily";
  const checklist = await currentChecklist(
    { id: targetUser.id, role: targetUser.role } as PortalUser,
    cadence,
  );
  const nextSort = await pool.query(
    "select coalesce(max(sort_order), -1) + 1 as next from checklist_items where checklist_id = $1",
    [checklist.id],
  );
  const itemId = id("cli");
  await pool.query(
    "insert into checklist_items (id, checklist_id, label, completed, notes, sort_order) values ($1,$2,$3,false,'',$4)",
    [itemId, checklist.id, label, nextSort.rows[0].next as number],
  );
  await audit(
    caller.id,
    "checklist_item_add",
    "checklist",
    checklist.id,
    `${caller.name} added "${label}" to ${targetUser.name}'s ${cadence} checklist`,
  );
  res.status(204).end();
});

router.get("/checklist-templates", requirePermission("manage_users"), async (_req: AuthedRequest, res) => {
  const result = await pool.query("select * from checklist_templates order by role, cadence, sort_order, id");
  const grouped: Record<string, Array<{ id: string; label: string; sortOrder: number }>> = {};
  for (const row of result.rows) {
    const cadence = (row.cadence as Cadence) ?? "daily";
    const key = `${row.role}::${cadence}`;
    if (!grouped[key]) grouped[key] = [];
    grouped[key].push({ id: row.id, label: row.label, sortOrder: row.sort_order });
  }
  const settingsResult = await pool.query("select role, cadence from checklist_template_settings");
  const configuredKeys = new Set<string>(
    settingsResult.rows.map((r) => `${r.role as string}::${(r.cadence as string) ?? "daily"}`),
  );
  // Surface every (role, cadence) that has either rows or a settings marker,
  // so the UI can show roles whose checklist for a cadence is explicitly
  // disabled (configured + empty) too.
  const allKeys = new Set<string>([...Object.keys(grouped), ...configuredKeys]);
  const templates = Array.from(allKeys).map((key) => {
    const [role, cadence] = key.split("::");
    const items = grouped[key] ?? [];
    return {
      role,
      cadence: cadence as Cadence,
      items,
      configured: configuredKeys.has(key) || items.length > 0,
    };
  });
  res.json(api.ListChecklistTemplatesResponse.parse(templates));
});

router.put("/checklist-templates/:role/:cadence", requirePermission("manage_users"), async (req: AuthedRequest, res) => {
  const params = api.UpdateChecklistTemplateParams.parse(req.params);
  const body = api.UpdateChecklistTemplateBody.parse(req.body);
  // Replace the role/cadence's items atomically so a mid-flight failure
  // (dropped connection, failing insert) can't leave the role with an empty
  // or partial checklist — the previous template is preserved on rollback.
  const client = await pool.connect();
  try {
    await client.query("begin");
    await client.query("delete from checklist_templates where role = $1 and cadence = $2", [params.role, params.cadence]);
    for (let i = 0; i < body.items.length; i++) {
      const label = body.items[i].trim();
      if (!label) continue;
      await client.query("insert into checklist_templates (id, role, label, sort_order, cadence) values ($1,$2,$3,$4,$5)", [id("clt"), params.role, label, i, params.cadence]);
    }
    // Record that an admin has explicitly configured this (role, cadence)
    // template. Even when the saved list is empty, the marker tells
    // currentChecklist not to fall back to placeholder defaults — the admin
    // truly wants no checklist for this role at this cadence.
    // The BEFORE INSERT trigger fills in company_id from the GUC before the
    // conflict check, so the composite PK (company_id, role, cadence) applies.
    await client.query(
      `insert into checklist_template_settings (role, cadence, configured_at, configured_by)
       values ($1, $2, now(), $3)
       on conflict (company_id, role, cadence) do update set configured_at = excluded.configured_at, configured_by = excluded.configured_by`,
      [params.role, params.cadence, req.portalUser!.id],
    );
    await client.query("commit");
  } catch (err) {
    await client.query("rollback");
    throw err;
  } finally {
    client.release();
  }
  await audit(req.portalUser!.id, "checklist_template_update", "checklist_template", `${params.role}:${params.cadence}`, `${req.portalUser!.name} updated ${params.cadence} checklist template for ${params.role}`);
  const result = await pool.query("select * from checklist_templates where role = $1 and cadence = $2 order by sort_order, id", [params.role, params.cadence]);
  res.json(api.UpdateChecklistTemplateResponse.parse({
    role: params.role,
    cadence: params.cadence,
    items: result.rows.map((r) => ({ id: r.id, label: r.label, sortOrder: r.sort_order })),
    configured: true,
  }));
});

router.delete("/checklist-templates/:role/:cadence", requirePermission("manage_users"), async (req: AuthedRequest, res) => {
  const params = api.ResetChecklistTemplateParams.parse(req.params);
  // Reset = drop the admin's saved items and the "configured" marker so the
  // next checklist generation falls back to admin-set system defaults (or
  // built-in placeholders for daily as a last resort). Done in a transaction
  // so a partial failure can't leave the items deleted but the marker set.
  const client = await pool.connect();
  try {
    await client.query("begin");
    await client.query("delete from checklist_templates where role = $1 and cadence = $2", [params.role, params.cadence]);
    await client.query("delete from checklist_template_settings where role = $1 and cadence = $2", [params.role, params.cadence]);
    await client.query("commit");
  } catch (err) {
    await client.query("rollback");
    throw err;
  } finally {
    client.release();
  }
  await audit(
    req.portalUser!.id,
    "checklist_template_reset",
    "checklist_template",
    `${params.role}:${params.cadence}`,
    `${req.portalUser!.name} reset ${params.cadence} checklist template for ${params.role} to defaults`,
  );
  // Return the post-reset state so the frontend cache can refresh in place.
  // After reset there is no settings marker and no rows, so configured=false
  // and items are empty — matching what a never-configured role looks like.
  res.json(api.ResetChecklistTemplateResponse.parse({
    role: params.role,
    cadence: params.cadence,
    items: [],
    configured: false,
  }));
});

// ─── Per-role default checklists (admin-editable) ─────────────────────────
//
// One row per (role, cadence). When a role's own active template is empty
// AND has not been explicitly configured, currentChecklist falls back to
// this role's own default. Admins customize each role's default placeholder
// individually, so unconfigured roles aren't forced into a shared template.

const ALL_CADENCES: Cadence[] = ["daily", "weekly", "monthly"];
// Mirrors the role list rendered in the admin UI's role grid. Used to seed
// the GET /checklist-defaults response with one row per (role, cadence) so
// the UI gets a stable shape even when no admin has saved anything yet.
const ALL_DEFAULT_ROLES = [
  "super_admin",
  "admin",
  "manager",
  "technician",
  "dispatcher",
  "sales",
  "billing",
  "read_only",
] as const;

router.get("/checklist-defaults", requirePermission("manage_users"), async (_req: AuthedRequest, res) => {
  const itemsResult = await pool.query(
    "select id, role, cadence, label, sort_order from checklist_default_templates order by role, cadence, sort_order, id",
  );
  const grouped: Record<string, Array<{ id: string; label: string; sortOrder: number }>> = {};
  for (const row of itemsResult.rows) {
    const key = `${row.role}::${row.cadence}`;
    if (!grouped[key]) grouped[key] = [];
    grouped[key].push({ id: row.id, label: row.label, sortOrder: row.sort_order });
  }
  const settingsResult = await pool.query("select role, cadence from checklist_default_settings");
  const configuredKeys = new Set<string>(
    settingsResult.rows.map((r) => `${r.role}::${r.cadence}`),
  );
  // Always return one row per (role, cadence) combo so the UI has a stable
  // grid even before any admin saves anything. configured=true means an admin
  // has explicitly saved a default (including an empty one, which overrides
  // the built-in placeholders with nothing for that role+cadence).
  const defaults: Array<{
    role: string;
    cadence: Cadence;
    items: Array<{ id: string; label: string; sortOrder: number }>;
    configured: boolean;
  }> = [];
  for (const role of ALL_DEFAULT_ROLES) {
    for (const cadence of ALL_CADENCES) {
      const key = `${role}::${cadence}`;
      defaults.push({
        role,
        cadence,
        items: grouped[key] ?? [],
        configured: configuredKeys.has(key) || (grouped[key]?.length ?? 0) > 0,
      });
    }
  }
  res.json(api.ListChecklistDefaultsResponse.parse(defaults));
});

router.put(
  "/checklist-defaults/:role/:cadence",
  requirePermission("manage_users"),
  async (req: AuthedRequest, res) => {
    const params = api.UpdateChecklistDefaultParams.parse(req.params);
    const body = api.UpdateChecklistDefaultBody.parse(req.body);
    // Atomic replace, same pattern as the per-role active-template PUT — we
    // avoid leaving the default in a partial state if anything mid-flight
    // fails.
    const client = await pool.connect();
    try {
      await client.query("begin");
      await client.query(
        "delete from checklist_default_templates where role = $1 and cadence = $2",
        [params.role, params.cadence],
      );
      for (let i = 0; i < body.items.length; i++) {
        const label = body.items[i].trim();
        if (!label) continue;
        await client.query(
          "insert into checklist_default_templates (id, role, cadence, label, sort_order) values ($1,$2,$3,$4,$5)",
          [id("cldt"), params.role, params.cadence, label, i],
        );
      }
      // Marker means "admin explicitly configured this role+cadence default"
      // — including an empty list, which means "no default for this role+
      // cadence" (overrides built-in DEFAULT_CHECKLIST_LABELS for daily).
      await client.query(
        `insert into checklist_default_settings (role, cadence, configured_at, configured_by)
         values ($1, $2, now(), $3)
         on conflict (role, cadence) do update set configured_at = excluded.configured_at, configured_by = excluded.configured_by`,
        [params.role, params.cadence, req.portalUser!.id],
      );
      await client.query("commit");
    } catch (err) {
      await client.query("rollback");
      throw err;
    } finally {
      client.release();
    }
    await audit(
      req.portalUser!.id,
      "checklist_default_update",
      "checklist_default",
      `${params.role}/${params.cadence}`,
      `${req.portalUser!.name} updated ${params.role} ${params.cadence} default checklist`,
    );
    const result = await pool.query(
      "select id, label, sort_order from checklist_default_templates where role = $1 and cadence = $2 order by sort_order, id",
      [params.role, params.cadence],
    );
    res.json(
      api.UpdateChecklistDefaultResponse.parse({
        role: params.role,
        cadence: params.cadence,
        items: result.rows.map((r) => ({ id: r.id, label: r.label, sortOrder: r.sort_order })),
        configured: true,
      }),
    );
  },
);

router.delete(
  "/checklist-defaults/:role/:cadence",
  requirePermission("manage_users"),
  async (req: AuthedRequest, res) => {
    const params = api.ResetChecklistDefaultParams.parse(req.params);
    // Reset = drop the admin's items and the marker so this role+cadence
    // default falls back to the built-in DEFAULT_CHECKLIST_LABELS (daily) or
    // empty (weekly/monthly).
    const client = await pool.connect();
    try {
      await client.query("begin");
      await client.query(
        "delete from checklist_default_templates where role = $1 and cadence = $2",
        [params.role, params.cadence],
      );
      await client.query(
        "delete from checklist_default_settings where role = $1 and cadence = $2",
        [params.role, params.cadence],
      );
      await client.query("commit");
    } catch (err) {
      await client.query("rollback");
      throw err;
    } finally {
      client.release();
    }
    await audit(
      req.portalUser!.id,
      "checklist_default_reset",
      "checklist_default",
      `${params.role}/${params.cadence}`,
      `${req.portalUser!.name} reset ${params.role} ${params.cadence} default checklist to built-in defaults`,
    );
    res.json(
      api.ResetChecklistDefaultResponse.parse({
        role: params.role,
        cadence: params.cadence,
        items: [],
        configured: false,
      }),
    );
  },
);

const ACTIVITY_DEFAULT_LIMIT = 120;
const ACTIVITY_MAX_LIMIT = 500;

async function listActivityItems(
  user: PortalUser,
  opts: { before?: string | null; beforeId?: string | null; limit?: number | null } = {},
) {
  const allowed = can(user.role, "reporting") || can(user.role, "manage_team");
  const conditions: string[] = [];
  const params: unknown[] = [];
  if (!allowed) {
    params.push(user.id);
    conditions.push(`al.actor_id = $${params.length}`);
  }
  // Composite keyset cursor: order is `created_at desc, id desc`, so the next
  // page contains rows where (created_at, id) is strictly less than the cursor.
  // Using only the timestamp would silently drop any rows that share the
  // cursor's millisecond — pagination has to include the id tiebreaker.
  if (opts.before) {
    const cursor = new Date(opts.before);
    if (!Number.isNaN(cursor.getTime())) {
      const beforeIso = cursor.toISOString();
      if (opts.beforeId) {
        params.push(beforeIso);
        const beforeIdx = params.length;
        params.push(opts.beforeId);
        const idIdx = params.length;
        conditions.push(
          `(al.created_at < $${beforeIdx} or (al.created_at = $${beforeIdx} and al.id < $${idIdx}))`,
        );
      } else {
        params.push(beforeIso);
        conditions.push(`al.created_at < $${params.length}`);
      }
    }
  }
  const where = conditions.length ? `where ${conditions.join(" and ")}` : "";
  const requested = Number.isFinite(opts.limit ?? NaN) ? Number(opts.limit) : ACTIVITY_DEFAULT_LIMIT;
  const limit = Math.min(Math.max(Math.trunc(requested) || ACTIVITY_DEFAULT_LIMIT, 1), ACTIVITY_MAX_LIMIT);
  const result = await pool.query(
    `select al.*, u.name as actor_name from activity_logs al join portal_users u on u.id = al.actor_id ${where} order by al.created_at desc, al.id desc limit ${limit}`,
    params,
  );
  return result.rows.map(activityRow);
}

router.get("/activity", async (req: AuthedRequest, res) => {
  const params = api.ListActivityQueryParams.parse(req.query);
  const items = await listActivityItems(req.portalUser!, {
    before: typeof params.before === "string" ? params.before : null,
    beforeId: typeof params.beforeId === "string" ? params.beforeId : null,
    limit: params.limit != null ? Number(params.limit) : null,
  });
  res.json(api.ListActivityResponse.parse(items));
});

// DELETE /activity — wipe the activity log for the caller's company.
// Restricted to super_admin. Tenant RLS confines the DELETE to the current
// company's rows, so a super_admin in company A cannot affect company B.
// We re-record the clear action immediately afterwards so the audit trail
// is never empty and the wipe itself is preserved + attributable.
router.delete("/activity", async (req: AuthedRequest, res) => {
  const user = req.portalUser!;
  if (user.role !== "super_admin") {
    res.status(403).json({ message: "Only super admins can clear the activity log." });
    return;
  }
  // RLS-scoped delete; counts the rows that were actually removed.
  const result = await pool.query<{ id: string }>("delete from activity_logs returning id");
  const deleted = result.rowCount ?? result.rows.length;
  // Re-seed the audit trail with the wipe itself. Use audit() so the
  // impersonation-aware actor is recorded.
  await audit(
    user.id,
    "activity_log_clear",
    "activity_log",
    user.companyId,
    `Cleared activity log (${deleted} event${deleted === 1 ? "" : "s"})`,
    { deleted },
  );
  req.log.info({ deleted, companyId: user.companyId, actorId: user.id }, "activity.cleared");
  res.json(api.ClearActivityLogResponse.parse({ deleted }));
});

router.get("/reports/overview", requirePermission("reporting"), async (_req, res) => {
  const time = await pool.query("select u.name as label, coalesce(sum(extract(epoch from (coalesce(te.clock_out_at, now()) - te.clock_in_at))/3600),0)::float as value from portal_users u left join time_entries te on te.user_id = u.id group by u.name order by value desc limit 8");
  const status = await pool.query("select status as label, count(*)::int as value from tickets group by status order by value desc");
  const tasksResult = await pool.query("select status as label, count(*)::int as value from tasks group by status order by value desc");
  const pto = await pool.query("select type as label, count(*)::int as value from pto_requests group by type order by value desc");
  res.json(api.GetReportsOverviewResponse.parse({
    timeByEmployee: time.rows.map((row) => ({ label: row.label, value: Number(row.value), tone: "blue" })),
    ticketStatus: status.rows.map((row) => ({ label: row.label, value: Number(row.value), tone: "green" })),
    taskCompletion: tasksResult.rows.map((row) => ({ label: row.label, value: Number(row.value), tone: "violet" })),
    ptoUsage: pto.rows.map((row) => ({ label: row.label, value: Number(row.value), tone: "amber" })),
  }));
});

// ─── Report helpers ─────────────────────────────────────────────────────────

type ReportScope = "company" | "team" | "personal";

function getReportScope(role: string): ReportScope {
  if (role === "super_admin" || role === "admin") return "company";
  if (role === "manager") return "team";
  return "personal";
}

async function getTeamIds(userId: string): Promise<string[]> {
  const r = await pool.query("select id from portal_users where manager_id = $1", [userId]);
  return [userId, ...r.rows.map((row: any) => row.id)];
}

function reportDateRange(from: unknown, to: unknown): { from: Date; to: Date } {
  const now = new Date();
  const dflt = new Date(now.getTime() - 30 * 24 * 3600 * 1000);
  return { from: from ? new Date(from as string) : dflt, to: to ? new Date(to as string) : now };
}

function mc(label: string, value: number, tone = "blue") { return { label, value: Number(value) || 0, tone }; }

// ─── Report routes ───────────────────────────────────────────────────────────

router.get("/reports/tickets", async (req: AuthedRequest, res) => {
  const user = req.portalUser!;
  const role = user.role;
  if (!["super_admin","admin","manager","technician","dispatcher"].includes(role)) { res.status(403).json({ message: "Forbidden" }); return; }

  const { from, to } = reportDateRange(req.query.from, req.query.to);
  const scope = getReportScope(role);
  const userIds = scope === "team" ? await getTeamIds(user.id) : scope === "personal" ? [user.id] : null;
  const p: unknown[] = [from, to];
  const uf = userIds ? `and t.assigned_to_id = any($${p.push(userIds)}::text[])` : "";

  const [statusR, priorityR, assigneeR, clientR, resR] = await Promise.all([
    pool.query(`select status as label, count(*)::int as value from tickets t where t.created_at >= $1 and t.created_at <= $2 ${uf} group by status order by value desc`, p),
    pool.query(`select priority as label, count(*)::int as value from tickets t where t.created_at >= $1 and t.created_at <= $2 ${uf} group by priority order by value desc`, p),
    pool.query(`select coalesce(u.name,'Unassigned') as label, count(*)::int as value from tickets t left join portal_users u on u.id = t.assigned_to_id where t.created_at >= $1 and t.created_at <= $2 ${uf} group by u.name order by value desc limit 10`, p),
    pool.query(`select ${clientDisplayNameSql("c")} as label, count(*)::int as value from tickets t join clients c on c.id = t.client_id where t.created_at >= $1 and t.created_at <= $2 ${uf} group by ${clientDisplayNameSql("c")} order by value desc limit 10`, p),
    pool.query(`select avg(extract(epoch from (t.updated_at - t.created_at))/3600)::float as avg from tickets t where (t.status='Closed' or t.status='Resolved') and t.created_at >= $1 and t.created_at <= $2 ${uf}`, p),
  ]);

  const byStatus = statusR.rows.map((r: any) => mc(r.label, r.value, "green"));
  const total = byStatus.reduce((s: number, r: any) => s + r.value, 0);
  const open = statusR.rows.filter((r: any) => r.label !== "Closed" && r.label !== "Resolved").reduce((s: number, r: any) => s + r.value, 0);
  const closed = statusR.rows.filter((r: any) => r.label === "Closed" || r.label === "Resolved").reduce((s: number, r: any) => s + r.value, 0);

  res.json(api.GetReportTicketsResponse.parse({
    scope, total, open, closed,
    avgResolutionHours: Number(resR.rows[0]?.avg ?? 0),
    byStatus,
    byPriority: priorityR.rows.map((r: any) => mc(r.label, r.value, "amber")),
    byAssignee: assigneeR.rows.map((r: any) => mc(r.label, r.value, "blue")),
    byClient: clientR.rows.map((r: any) => mc(r.label, r.value, "violet")),
  }));
});

router.get("/reports/time", async (req: AuthedRequest, res) => {
  const user = req.portalUser!;
  const role = user.role;
  if (!["super_admin","admin","manager","technician","billing"].includes(role)) { res.status(403).json({ message: "Forbidden" }); return; }

  const { from, to } = reportDateRange(req.query.from, req.query.to);
  const scope = getReportScope(role);
  const userIds = scope === "team" ? await getTeamIds(user.id) : scope === "personal" ? [user.id] : null;
  const p: unknown[] = [from, to];
  const uf = userIds ? `and te.user_id = any($${p.push(userIds)}::text[])` : "";

  const [empR, weekdayR] = await Promise.all([
    pool.query(`select u.name as label, coalesce(sum(extract(epoch from (coalesce(te.clock_out_at,now()) - te.clock_in_at))/3600),0)::float as value from portal_users u left join time_entries te on te.user_id = u.id and te.clock_in_at >= $1 and te.clock_in_at <= $2 ${uf} group by u.name having sum(extract(epoch from (coalesce(te.clock_out_at,now()) - te.clock_in_at))) > 0 order by value desc limit 12`, p),
    pool.query(`select to_char(te.clock_in_at,'Day') as label, count(*)::int as value from time_entries te where te.clock_in_at >= $1 and te.clock_in_at <= $2 ${uf} group by extract(dow from te.clock_in_at), to_char(te.clock_in_at,'Day') order by extract(dow from te.clock_in_at)`, p),
  ]);

  const totalHours = empR.rows.reduce((s: number, r: any) => s + Number(r.value), 0);
  const employeeCount = empR.rows.length;

  res.json(api.GetReportTimeResponse.parse({
    scope,
    totalHours: Math.round(totalHours * 10) / 10,
    employeeCount,
    avgHoursPerEmployee: employeeCount ? Math.round((totalHours / employeeCount) * 10) / 10 : 0,
    byEmployee: empR.rows.map((r: any) => mc(r.label, Math.round(Number(r.value) * 10) / 10, "blue")),
    byWeekday: weekdayR.rows.map((r: any) => mc(r.label.trim(), r.value, "indigo")),
  }));
});

router.get("/reports/tasks", async (req: AuthedRequest, res) => {
  const user = req.portalUser!;
  const role = user.role;
  if (!["super_admin","admin","manager","technician"].includes(role)) { res.status(403).json({ message: "Forbidden" }); return; }

  const { from, to } = reportDateRange(req.query.from, req.query.to);
  const scope = getReportScope(role);
  const userIds = scope === "team" ? await getTeamIds(user.id) : scope === "personal" ? [user.id] : null;
  const p: unknown[] = [from, to];
  const uf = userIds ? `and t.assigned_to_id = any($${p.push(userIds)}::text[])` : "";

  const [statusR, assigneeR] = await Promise.all([
    pool.query(`select status as label, count(*)::int as value from tasks t where t.created_at >= $1 and t.created_at <= $2 ${uf} group by status order by value desc`, p),
    pool.query(`select coalesce(u.name,'Unassigned') as label, count(*)::int as value from tasks t left join portal_users u on u.id = t.assigned_to_id where t.created_at >= $1 and t.created_at <= $2 ${uf} group by u.name order by value desc limit 10`, p),
  ]);

  const byStatus = statusR.rows.map((r: any) => mc(r.label, r.value, "violet"));
  const total = byStatus.reduce((s: number, r: any) => s + r.value, 0);
  const completed = statusR.rows.filter((r: any) => r.label === "completed").reduce((s: number, r: any) => s + r.value, 0);

  const overdueR = await pool.query(`select count(*)::int as count from tasks t where t.due_date < now() and t.status != 'completed' and t.created_at >= $1 and t.created_at <= $2 ${uf}`, p);

  res.json(api.GetReportTasksResponse.parse({
    scope, total, completed,
    overdue: overdueR.rows[0]?.count ?? 0,
    completionRate: total > 0 ? Math.round((completed / total) * 100) : 0,
    byStatus,
    byAssignee: assigneeR.rows.map((r: any) => mc(r.label, r.value, "blue")),
  }));
});

router.get("/reports/pto", async (req: AuthedRequest, res) => {
  const user = req.portalUser!;
  const role = user.role;
  if (!["super_admin","admin","manager","technician"].includes(role)) { res.status(403).json({ message: "Forbidden" }); return; }

  const { from, to } = reportDateRange(req.query.from, req.query.to);
  const scope = getReportScope(role);
  const userIds = scope === "team" ? await getTeamIds(user.id) : scope === "personal" ? [user.id] : null;
  const p: unknown[] = [from, to];
  const uf = userIds ? `and pr.user_id = any($${p.push(userIds)}::text[])` : "";

  const [typeR, statusR, empR] = await Promise.all([
    pool.query(`select type as label, count(*)::int as value from pto_requests pr where pr.created_at >= $1 and pr.created_at <= $2 ${uf} group by type order by value desc`, p),
    pool.query(`select status as label, count(*)::int as value from pto_requests pr where pr.created_at >= $1 and pr.created_at <= $2 ${uf} group by status order by value desc`, p),
    pool.query(`select u.name as label, count(*)::int as value from pto_requests pr join portal_users u on u.id = pr.user_id where pr.created_at >= $1 and pr.created_at <= $2 ${uf} group by u.name order by value desc limit 10`, p),
  ]);

  const total = statusR.rows.reduce((s: number, r: any) => s + r.value, 0);
  const pending = statusR.rows.find((r: any) => r.label === "pending")?.value ?? 0;
  const approved = statusR.rows.find((r: any) => r.label === "approved")?.value ?? 0;

  res.json(api.GetReportPtoResponse.parse({
    scope, totalRequests: total, pendingRequests: pending, approvedRequests: approved,
    byType: typeR.rows.map((r: any) => mc(r.label, r.value, "amber")),
    byStatus: statusR.rows.map((r: any) => mc(r.label, r.value, "green")),
    byEmployee: empR.rows.map((r: any) => mc(r.label, r.value, "blue")),
  }));
});

router.get("/reports/clients", async (req: AuthedRequest, res) => {
  const user = req.portalUser!;
  const role = user.role;
  if (!["super_admin","admin","sales","billing"].includes(role)) { res.status(403).json({ message: "Forbidden" }); return; }

  const { from, to } = reportDateRange(req.query.from, req.query.to);
  const p: unknown[] = [from, to];

  const [totalR, volR, openR] = await Promise.all([
    pool.query("select count(*)::int as total, count(*) filter (where exists (select 1 from tickets t where t.client_id = c.id and t.created_at >= $1 and t.created_at <= $2))::int as active from clients c", p),
    pool.query(`select ${clientDisplayNameSql("c")} as label, count(t.id)::int as value from clients c left join tickets t on t.client_id = c.id and t.created_at >= $1 and t.created_at <= $2 group by ${clientDisplayNameSql("c")} order by value desc limit 12`, p),
    pool.query(`select ${clientDisplayNameSql("c")} as label, count(t.id)::int as value from clients c left join tickets t on t.client_id = c.id and t.status not in ('Closed','Resolved') group by ${clientDisplayNameSql("c")} order by value desc limit 12`),
  ]);

  res.json(api.GetReportClientsResponse.parse({
    scope: "company",
    totalClients: totalR.rows[0]?.total ?? 0,
    activeClients: totalR.rows[0]?.active ?? 0,
    byTicketVolume: volR.rows.map((r: any) => mc(r.label, r.value, "blue")),
    byOpenTickets: openR.rows.map((r: any) => mc(r.label, r.value, "amber")),
  }));
});

router.get("/reports/audit", async (req: AuthedRequest, res) => {
  if (req.portalUser!.role !== "super_admin") { res.status(403).json({ message: "Forbidden" }); return; }

  const { from, to } = reportDateRange(req.query.from, req.query.to);
  const p: unknown[] = [from, to];

  const [totalR, actionR, userR] = await Promise.all([
    pool.query("select count(*)::int as total from activity_logs where created_at >= $1 and created_at <= $2", p),
    pool.query("select action as label, count(*)::int as value from activity_logs where created_at >= $1 and created_at <= $2 group by action order by value desc limit 12", p),
    pool.query("select u.name as label, count(*)::int as value from activity_logs al join portal_users u on u.id = al.actor_id where al.created_at >= $1 and al.created_at <= $2 group by u.name order by value desc limit 10", p),
  ]);

  res.json(api.GetReportAuditResponse.parse({
    scope: "company",
    totalActions: totalR.rows[0]?.total ?? 0,
    byAction: actionR.rows.map((r: any) => mc(r.label, r.value, "violet")),
    byUser: userR.rows.map((r: any) => mc(r.label, r.value, "blue")),
  }));
});

router.get("/employees", async (_req, res) => {
  const result = await pool.query("select id, name, role, department, avatar_url from portal_users where status = 'active' order by name");
  res.json(result.rows.map((r: any) => ({ id: r.id, name: r.name, role: r.role, department: r.department, avatarUrl: r.avatar_url ?? null })));
});

router.get("/presence", async (req: AuthedRequest, res) => {
  const settings = await getCachedSettings();
  const ONLINE_WINDOW_MS = (settings.sessionTimeoutMinutes ?? 30) * 60 * 1000;
  // Support presence window: 5 minutes of inactivity means Kyle has left.
  const SUPPORT_WINDOW_MS = 5 * 60 * 1000;

  const result = await pool.query(
    `select pu.id, pu.name, pu.role, pu.department, pu.last_seen_at, pu.last_activity_at, pu.last_login_at, pu.avatar_url,
            te.clock_in_at as clocked_in_at
     from portal_users pu
     left join lateral (
       select clock_in_at from time_entries
       where user_id = pu.id and clock_out_at is null
       order by clock_in_at desc limit 1
     ) te on true
     where pu.status = 'active'
     order by pu.name`
  );

  const companyId = req.gsaTargetCompanyId ?? req.portalUser!.companyId;
  const gsaRows = await withAdminContext(async () =>
    pool.query(
      `select pu.id, pu.name, pu.role, pu.department, pu.last_seen_at, pu.last_activity_at, pu.last_login_at, pu.avatar_url,
              sp.last_seen_at as support_seen_at
       from support_presences sp
       join portal_users pu on pu.id = sp.gsa_user_id
       where sp.company_id = $1
         and sp.last_seen_at > now() - interval '5 minutes'
         and pu.status = 'active'
       order by pu.name`,
      [companyId],
    ),
  );

  const now = Date.now();

  const toPresenceRow = (r: any, overrides: Record<string, unknown> = {}) => ({
    id: r.id,
    name: r.name,
    role: r.role,
    department: r.department ?? null,
    avatarUrl: r.avatar_url ?? null,
    lastSeenAt: r.last_seen_at ? new Date(r.last_seen_at).toISOString() : null,
    lastActivityAt: r.last_activity_at ? new Date(r.last_activity_at).toISOString() : null,
    lastLoginAt: r.last_login_at ? new Date(r.last_login_at).toISOString() : null,
    isClockedIn: false,
    clockedInAt: null,
    isOnline: (() => {
      const seen = r.last_seen_at ? new Date(r.last_seen_at).getTime() : 0;
      const login = r.last_login_at ? new Date(r.last_login_at).getTime() : 0;
      const lastSeen = Math.max(seen, login);
      if (lastSeen === 0 || now - lastSeen >= ONLINE_WINDOW_MS) return false;
      const activity = r.last_activity_at ? new Date(r.last_activity_at).getTime() : 0;
      if (activity > 0 && now - activity >= ONLINE_WINDOW_MS) return false;
      return true;
    })(),
    isPlatformSupport: false,
    ...overrides,
  });

  const teamRows = result.rows.map((r: any) =>
    toPresenceRow(r, {
      isClockedIn: Boolean(r.clocked_in_at),
      clockedInAt: r.clocked_in_at ? new Date(r.clocked_in_at).toISOString() : null,
    }),
  );

  const supportEntries = gsaRows.rows.map((r: any) => {
    const supportSeen = r.support_seen_at ? new Date(r.support_seen_at).getTime() : 0;
    const isOnline = supportSeen > 0 && now - supportSeen < SUPPORT_WINDOW_MS;
    return toPresenceRow(r, {
      lastSeenAt: r.support_seen_at ? new Date(r.support_seen_at).toISOString() : null,
      isOnline,
      isPlatformSupport: true,
    });
  });

  res.json([...teamRows, ...supportEntries]);
});

router.post("/presence/ping", async (req: AuthedRequest, res) => {
  const user = req.portalUser;
  if (!user) { res.status(401).json({ message: "Unauthorized" }); return; }
  // Use withAdminContext so presence pings update the real user's row even
  // when a GSA is cross-company viewing and their row is hidden by target RLS.
  await withAdminContext(async () =>
    pool.query("update portal_users set last_activity_at = now() where id = $1", [user.id]),
  );
  res.json({ ok: true });
});

router.get("/admin/users", requirePermission("manage_users"), async (req: AuthedRequest, res) => {
  const result = await withAdminContext(() =>
    pool.query(
      "select * from portal_users where company_id = $1 order by department, name",
      [req.portalUser!.companyId],
    ),
  );
  const settings = await getCachedSettings();
  const timeoutMinutes = settings.sessionTimeoutMinutes ?? 30;
  res.json(api.ListUsersResponse.parse(result.rows.map((row) => userRow(row, timeoutMinutes))));
});

router.post("/admin/users", requirePermission("manage_users"), async (req: AuthedRequest, res) => {
  if (req.portalUser!.role !== "super_admin") { res.status(403).json({ message: "Only super admins can create users" }); return; }
  const body = api.CreateUserBody.parse(req.body);
  const userId = id("u");
  try {
    await pool.query("insert into portal_users (id,name,email,role,department,status,pto_balance_hours) values ($1,$2,$3,$4,$5,'active',80)", [userId, body.name, body.email, body.role, body.department]);
  } catch (err: any) {
    if (err?.message?.includes("unique constraint")) {
      res.status(409).json({ message: `A user with the email "${body.email}" already exists.` });
      return;
    }
    throw err;
  }
  await audit(req.portalUser!.id, "user_create", "user", userId, `${req.portalUser!.name} created user ${body.name}`);
  const created = await pool.query("select * from portal_users where id = $1", [userId]);
  res.status(201).json(api.ListUsersResponseItem.parse(userRow(created.rows[0])));
});

router.patch("/admin/users/:id", requirePermission("manage_users"), async (req: AuthedRequest, res) => {
  if (req.portalUser!.role !== "super_admin") { res.status(403).json({ message: "Only super admins can edit users" }); return; }
  const params = api.UpdateUserParams.parse(req.params);
  const body = api.UpdateUserBody.parse(req.body);
  // Refuse to disable a global super admin via the tenant-scoped admin route.
  // Disabling here triggers Clerk account deletion, which would lock the GSA
  // out of every tenant. GSAs must be managed through the global admin path.
  if (body.status === "disabled") {
    const targetGsa = await pool.query<{ global_super_admin: boolean | null }>(
      "select global_super_admin from portal_users where id = $1",
      [params.id],
    );
    if (!targetGsa.rows[0]) { res.status(404).json({ message: "User not found" }); return; }
    if (targetGsa.rows[0].global_super_admin) {
      res.status(403).json({ message: "Global super admins cannot be disabled from the tenant admin page." });
      return;
    }
  }
  let result;
  try {
    result = await pool.query<{ clerk_id: string | null }>(
      "update portal_users set name = coalesce($1,name), email = coalesce($2,email), role = coalesce($3,role), department = coalesce($4,department), status = coalesce($5,status), updated_at = now() where id = $6 returning *",
      [body.name ?? null, body.email ?? null, body.role ?? null, body.department ?? null, body.status ?? null, params.id],
    );
  } catch (err: any) {
    if (err?.message?.includes("unique constraint")) {
      res.status(409).json({ message: `A user with the email "${body.email}" already exists.` });
      return;
    }
    throw err;
  }
  if (!result.rows[0]) { res.status(404).json({ message: "User not found" }); return; }
  await audit(req.portalUser!.id, "user_update", "user", params.id, `${req.portalUser!.name} updated user ${params.id}`, body);
  // When deactivating a user, remove their Clerk account so the email address
  // can be reused. Best-effort: failures are logged but do not roll back the DB change.
  if (body.status === "disabled") {
    const clerkId = result.rows[0].clerk_id;
    if (clerkId) {
      try {
        await getClerkApiClient().users.deleteUser(clerkId);
      } catch (err) {
        logger.warn({ clerkId, userId: params.id, err }, "Failed to delete Clerk account after user deactivation");
      }
    }
  }
  // Notify the affected user when their role/status/department changes, unless they edited themselves.
  if (params.id !== req.portalUser!.id) {
    const changes: string[] = [];
    if (body.role) changes.push(`role to ${body.role}`);
    if (body.status) changes.push(`status to ${body.status}`);
    if (body.department) changes.push(`department to ${body.department}`);
    if (changes.length > 0) {
      await createNotification({
        recipients: { userId: params.id },
        category: "system",
        title: "Your account was updated",
        body: `${req.portalUser!.name} changed your ${changes.join(", ")}.`,
        type: "user",
        entityType: "user",
        entityId: params.id,
        link: "/profile",
      });
    }
  }
  res.json(api.UpdateUserResponse.parse(userRow(result.rows[0])));
});

router.delete("/admin/users/:id", requirePermission("manage_users"), async (req: AuthedRequest, res) => {
  if (req.portalUser!.role !== "super_admin") { res.status(403).json({ message: "Only super admins can delete users" }); return; }
  const params = api.UpdateUserParams.parse(req.params);
  if (params.id === req.portalUser!.id) { res.status(400).json({ message: "Cannot delete your own account" }); return; }
  const existing = await pool.query<{ id: string; name: string; clerk_id: string | null; global_super_admin: boolean | null }>(
    "select id, name, clerk_id, global_super_admin from portal_users where id = $1",
    [params.id],
  );
  if (!existing.rows[0]) { res.status(404).json({ message: "User not found" }); return; }
  // Refuse to delete a global super admin via the tenant-scoped admin route.
  // Deleting here also deletes their Clerk account, locking them out of every
  // tenant. GSAs must be managed through the global admin path.
  if (existing.rows[0].global_super_admin) {
    res.status(403).json({ message: "Global super admins cannot be deleted from the tenant admin page." });
    return;
  }
  const { name: deletedName, clerk_id: clerkId } = existing.rows[0];
  await pool.query("delete from portal_users where id = $1", [params.id]);
  await audit(req.portalUser!.id, "user_delete", "user", params.id, `${req.portalUser!.name} deleted user ${deletedName}`);
  if (clerkId) {
    try {
      await getClerkApiClient().users.deleteUser(clerkId);
    } catch (err) {
      logger.warn({ clerkId, userId: params.id, err }, "Failed to delete Clerk account after user delete");
    }
  }
  res.status(204).end();
});

router.post("/admin/users/:id/set-password", requirePermission("manage_users"), async (req: AuthedRequest, res) => {
  if (req.portalUser!.role !== "super_admin") { res.status(403).json({ message: "Only super admins can set user passwords" }); return; }
  const params = api.SetUserPasswordParams.parse(req.params);
  if (params.id === req.portalUser!.id) { res.status(403).json({ message: "Use the Clerk profile flow to change your own password" }); return; }
  const { password } = api.SetUserPasswordBody.parse(req.body);
  if (!password || password.length < 8) { res.status(400).json({ message: "Password must be at least 8 characters" }); return; }

  const target = await pool.query<{ id: string; name: string; email: string; clerk_id: string | null }>(
    "select id, name, email, clerk_id from portal_users where id = $1",
    [params.id],
  );
  if (!target.rows[0]) { res.status(404).json({ message: "User not found" }); return; }

  const { name: targetName, email: targetEmail, clerk_id: existingClerkId } = target.rows[0];
  const clerk = getClerkApiClient();

  try {
    if (existingClerkId) {
      // User has already signed in and has a Clerk account — just update the password.
      await clerk.users.updateUser(existingClerkId, { password, skipPasswordChecks: false });
    } else {
      // User has never signed in — create their Clerk account now and link it.
      // Split name best-effort: everything before the first space is the first name.
      const spaceIdx = targetName.indexOf(" ");
      const firstName = spaceIdx > -1 ? targetName.slice(0, spaceIdx) : targetName;
      const lastName = spaceIdx > -1 ? targetName.slice(spaceIdx + 1) : "";

      // Check whether a Clerk account already exists for this email (e.g. from a previous portal).
      const existing = await clerk.users.getUserList({ emailAddress: [targetEmail] });
      let newClerkId: string;
      if (existing.data.length > 0) {
        newClerkId = existing.data[0].id;
        await clerk.users.updateUser(newClerkId, { password, skipPasswordChecks: false });
      } else {
        const created = await clerk.users.createUser({
          emailAddress: [targetEmail],
          password,
          firstName,
          lastName: lastName || undefined,
          skipPasswordChecks: false,
        });
        newClerkId = created.id;
      }
      await pool.query("update portal_users set clerk_id = $1 where id = $2", [newClerkId, params.id]);
    }
  } catch (err: any) {
    // Distinguish Clerk validation errors (policy violations, weak passwords) from
    // operational/infrastructure failures (network timeout, Clerk 5xx).
    // Clerk validation errors always populate err.errors[] with structured items.
    const hasClerkValidationErrors = Array.isArray(err?.errors) && err.errors.length > 0;
    if (hasClerkValidationErrors) {
      const clerkMsg: string = err.errors[0].longMessage ?? err.errors[0].message ?? "Clerk rejected the password. It may be too weak or otherwise invalid.";
      logger.warn({ err, targetUserId: params.id }, "set-password: Clerk rejected password (policy violation)");
      res.status(422).json({ message: clerkMsg });
    } else {
      logger.error({ err, targetUserId: params.id }, "set-password: Clerk service error");
      res.status(502).json({ message: "Could not reach the authentication service. Please try again." });
    }
    return;
  }

  await audit(req.portalUser!.id, "admin_set_password", "user", params.id, `${req.portalUser!.name} set password for ${targetName}`);
  res.status(204).end();
});

// Allowed values for the logo size preset. Kept in lock-step with the
// `LogoSize` enum in the OpenAPI spec.
const LOGO_SIZE_VALUES = ["small", "medium", "large"] as const;
type LogoSizeValue = (typeof LOGO_SIZE_VALUES)[number];
function normalizeLogoSize(raw: unknown): LogoSizeValue | null {
  if (raw == null) return null;
  return (LOGO_SIZE_VALUES as readonly string[]).includes(String(raw))
    ? (raw as LogoSizeValue)
    : null;
}

router.get("/branding", async (_req, res) => {
  const result = await pool.query(
    "select key, value, updated_at from app_settings where key in ('logo_data_url', 'portal_title', 'logo_size')",
  );
  const byKey = new Map(result.rows.map((r) => [r.key as string, r]));
  const logoRow = byKey.get("logo_data_url");
  const titleRow = byKey.get("portal_title");
  const sizeRow = byKey.get("logo_size");
  const updatedAt = [logoRow?.updated_at, titleRow?.updated_at, sizeRow?.updated_at]
    .filter((d): d is Date => d != null)
    .sort((a, b) => b.getTime() - a.getTime())[0];
  res.json(api.GetBrandingResponse.parse({
    logoDataUrl: logoRow?.value ?? null,
    logoSize: normalizeLogoSize(sizeRow?.value),
    portalTitle: titleRow?.value ?? null,
    updatedAt: updatedAt ? updatedAt.toISOString() : null,
  }));
});

router.put("/branding", requirePermission("manage_users"), async (req: AuthedRequest, res) => {
  if (req.portalUser!.role !== "super_admin" && req.portalUser!.role !== "admin") {
    res.status(403).json({ message: "Only admins or super admins can update branding" });
    return;
  }
  const body = api.UpdateBrandingBody.parse(req.body);
  // The OpenAPI schema marks all fields optional. We treat undefined as
  // "leave unchanged" and explicit null as "clear back to default".
  const logoProvided = Object.prototype.hasOwnProperty.call(body, "logoDataUrl");
  const titleProvided = Object.prototype.hasOwnProperty.call(body, "portalTitle");
  const sizeProvided = Object.prototype.hasOwnProperty.call(body, "logoSize");
  if (!logoProvided && !titleProvided && !sizeProvided) {
    res.status(400).json({ message: "Provide at least one of logoDataUrl, logoSize, or portalTitle" });
    return;
  }
  if (sizeProvided && body.logoSize != null && !(LOGO_SIZE_VALUES as readonly string[]).includes(body.logoSize)) {
    res.status(400).json({ message: `logoSize must be one of: ${LOGO_SIZE_VALUES.join(", ")}` });
    return;
  }
  if (logoProvided && body.logoDataUrl && !body.logoDataUrl.startsWith("data:image/")) {
    res.status(400).json({ message: "logoDataUrl must be a data:image/* URL" });
    return;
  }
  if (logoProvided && body.logoDataUrl && body.logoDataUrl.length > 21_000_000) {
    res.status(413).json({ message: "Logo image is too large (max 15 MB)" });
    return;
  }
  // Normalize portal title: trim, treat empty/whitespace as null, enforce length.
  let normalizedTitle: string | null | undefined = undefined;
  if (titleProvided) {
    if (body.portalTitle == null) {
      normalizedTitle = null;
    } else {
      const trimmed = body.portalTitle.trim();
      if (trimmed.length === 0) {
        normalizedTitle = null;
      } else if (trimmed.length > 60) {
        res.status(400).json({ message: "Portal title must be 60 characters or less" });
        return;
      } else {
        normalizedTitle = trimmed;
      }
    }
  }
  if (logoProvided) {
    await pool.query(
      "insert into app_settings (key, value, updated_at) values ('logo_data_url', $1, now()) on conflict (company_id, key) do update set value = excluded.value, updated_at = now()",
      [body.logoDataUrl],
    );
    await audit(req.portalUser!.id, "branding_update", "settings", "logo_data_url", `${req.portalUser!.name} updated portal logo`, { cleared: !body.logoDataUrl });
  }
  if (titleProvided) {
    await pool.query(
      "insert into app_settings (key, value, updated_at) values ('portal_title', $1, now()) on conflict (company_id, key) do update set value = excluded.value, updated_at = now()",
      [normalizedTitle],
    );
    await audit(req.portalUser!.id, "branding_update", "settings", "portal_title", `${req.portalUser!.name} ${normalizedTitle ? `set the portal title to "${normalizedTitle}"` : "cleared the portal title"}`, { portalTitle: normalizedTitle });
  }
  if (sizeProvided) {
    const newSize = body.logoSize ?? null;
    await pool.query(
      "insert into app_settings (key, value, updated_at) values ('logo_size', $1, now()) on conflict (company_id, key) do update set value = excluded.value, updated_at = now()",
      [newSize],
    );
    await audit(
      req.portalUser!.id,
      "branding_update",
      "settings",
      "logo_size",
      `${req.portalUser!.name} ${newSize ? `set the logo size to ${newSize}` : "reset the logo size to default"}`,
      { logoSize: newSize },
    );
  }
  // Re-read all rows so the response always reflects current state.
  const result = await pool.query(
    "select key, value, updated_at from app_settings where key in ('logo_data_url', 'portal_title', 'logo_size')",
  );
  const byKey = new Map(result.rows.map((r) => [r.key as string, r]));
  const logoRow = byKey.get("logo_data_url");
  const titleRow = byKey.get("portal_title");
  const sizeRow = byKey.get("logo_size");
  const updatedAt = [logoRow?.updated_at, titleRow?.updated_at, sizeRow?.updated_at]
    .filter((d): d is Date => d != null)
    .sort((a, b) => b.getTime() - a.getTime())[0];
  res.json(api.UpdateBrandingResponse.parse({
    logoDataUrl: logoRow?.value ?? null,
    logoSize: normalizeLogoSize(sizeRow?.value),
    portalTitle: titleRow?.value ?? null,
    updatedAt: updatedAt ? updatedAt.toISOString() : null,
  }));
});

async function readNotificationSweepStatusPayload() {
  const result = await pool.query(
    `select last_run_at, last_success_at, last_duration_ms,
            last_due_soon_count, last_overdue_count, last_forgot_clock_out_count,
            last_error_at, last_error_message,
            total_runs, total_failures,
            lifetime_due_soon_count, lifetime_overdue_count, lifetime_forgot_clock_out_count,
            updated_at
       from notification_sweep_status
      where id = 'singleton'`,
  );
  const row = result.rows[0];
  return {
    intervalMs: NOTIFICATION_SWEEP_INTERVAL_MS,
    lastRunAt: row?.last_run_at ? new Date(row.last_run_at).toISOString() : null,
    lastSuccessAt: row?.last_success_at ? new Date(row.last_success_at).toISOString() : null,
    lastDurationMs: row?.last_duration_ms ?? null,
    lastDueSoonCount: Number(row?.last_due_soon_count ?? 0),
    lastOverdueCount: Number(row?.last_overdue_count ?? 0),
    lastForgotClockOutCount: Number(row?.last_forgot_clock_out_count ?? 0),
    lastErrorAt: row?.last_error_at ? new Date(row.last_error_at).toISOString() : null,
    lastErrorMessage: row?.last_error_message ?? null,
    totalRuns: Number(row?.total_runs ?? 0),
    totalFailures: Number(row?.total_failures ?? 0),
    lifetimeDueSoonCount: Number(row?.lifetime_due_soon_count ?? 0),
    lifetimeOverdueCount: Number(row?.lifetime_overdue_count ?? 0),
    lifetimeForgotClockOutCount: Number(row?.lifetime_forgot_clock_out_count ?? 0),
  };
}

router.get("/admin/notification-sweep-status", requireAnyPermission("manage_users", "manage_team"), async (req: AuthedRequest, res) => {
  const role = req.portalUser?.role;
  if (role !== "super_admin" && role !== "admin") {
    res.status(403).json({ message: "Forbidden" });
    return;
  }
  const payload = await readNotificationSweepStatusPayload();
  res.json(api.GetNotificationSweepStatusResponse.parse(payload));
});

// On-demand trigger for the notification sweep. Reuses the same singleton
// promise as the periodic scheduler — concurrent callers (e.g. an admin
// double-clicking the button) attach to the in-flight run instead of starting
// a second sweep, so the dedupe behaviour is identical to the boot/timer path.
router.post("/admin/notification-sweep-status/run", async (req: AuthedRequest, res) => {
  if (req.portalUser?.role !== "super_admin") {
    res.status(403).json({ message: "Super admin only" });
    return;
  }
  await runNotificationSweeps();
  const payload = await readNotificationSweepStatusPayload();
  await audit(
    req.portalUser.id,
    "notification_sweep_run",
    "settings",
    "notification_sweep",
    `${req.portalUser.name} triggered an on-demand notification sweep`,
  );
  res.json(api.RunNotificationSweepNowResponse.parse(payload));
});

router.post("/profile/avatar", async (req: AuthedRequest, res) => {
  const user = req.portalUser;
  if (!user) { res.status(401).json({ error: "Unauthorized" }); return; }
  const { objectPath } = req.body;
  if (!objectPath || typeof objectPath !== "string") {
    res.status(400).json({ error: "objectPath is required" });
    return;
  }
  await pool.query("UPDATE portal_users SET avatar_url = $1 WHERE id = $2", [objectPath, user.id]);
  res.json({ avatarUrl: objectPath });
});

router.delete("/profile/avatar", async (req: AuthedRequest, res) => {
  const user = req.portalUser;
  if (!user) { res.status(401).json({ error: "Unauthorized" }); return; }
  await pool.query("UPDATE portal_users SET avatar_url = NULL WHERE id = $1", [user.id]);
  res.json({ ok: true });
});

// ---- Global search (Task #215) ----
//
// Returns up to 5 hits per entity type, grouped, with a `total` per group so
// the dropdown can show "+N more". Ranking inside each group:
//   1. Prefix matches on the primary title field beat substring matches.
//   2. Within the same rank, more recently updated rows come first.
// RBAC mirrors each entity's list endpoint:
//   - SOPs filter by allowed_roles (or `view_sensitive`).
//   - Announcements filter by target_roles (or announcement admin).
//   - Admin Settings only surface to roles that can `manage_users` /
//     `manage_team`.
// Tenant scoping comes from the tenantClient middleware (RLS via
// app.current_company_id), so plain pool.query is sufficient here.
type AdminSettingEntry = {
  id: string;
  label: string;
  subtitle: string;
  url: string;
  /** When true, only roles that can `manage_users` see this entry. */
  requiresManageUsers?: boolean;
};
// Static catalog of every top-level navigation destination in the sidebar
// (artifacts/it-employee-portal/src/components/layout.tsx). Each entry is
// surfaced as a "Pages" search result so users can jump to any section by
// typing its name — even when no record matches.
//
// `roles` gates visibility to the same set as the sidebar. `null` means
// visible to every authenticated user. `requiresGlobalSuperAdmin` mirrors
// the Global Admin section gate.
type NavPageEntry = {
  id: string;
  label: string;
  subtitle: string;
  url: string;
  roles?: ReadonlyArray<string> | null;
  requiresGlobalSuperAdmin?: boolean;
  keywords?: string;
};
const NAV_PAGES_CATALOG: ReadonlyArray<NavPageEntry> = [
  // Workspace
  { id: "page-dashboard", label: "Dashboard", subtitle: "Workspace overview", url: "/portal", keywords: "home portal start" },
  { id: "page-activity", label: "Activity", subtitle: "Recent activity feed", url: "/activity", keywords: "feed events" },
  { id: "page-notifications", label: "Notifications", subtitle: "Your notifications inbox", url: "/notifications", keywords: "alerts inbox" },
  { id: "page-notification-prefs", label: "Notification preferences", subtitle: "Tune alerts & delivery", url: "/notifications/preferences", keywords: "notification settings email" },
  // People
  { id: "page-team", label: "Team", subtitle: "Browse teammates", url: "/team", keywords: "people coworkers" },
  { id: "page-clients", label: "Clients", subtitle: "Customer accounts", url: "/clients", keywords: "customers accounts businesses" },
  { id: "page-profile", label: "My profile", subtitle: "View and edit your profile", url: "/profile", keywords: "me account avatar" },
  // Work
  { id: "page-tickets", label: "Tickets", subtitle: "Ticket queue", url: "/tickets", keywords: "support requests issues" },
  { id: "page-tasks", label: "Tasks", subtitle: "Task list & board", url: "/tasks", keywords: "todo work" },
  { id: "page-checklists", label: "Checklists", subtitle: "Onboarding & daily checklists", url: "/checklists" },
  { id: "page-schedule", label: "Schedule", subtitle: "Shift & calendar schedule", url: "/schedule", keywords: "calendar shifts" },
  { id: "page-pto", label: "PTO", subtitle: "Paid time off requests", url: "/pto", keywords: "vacation time off leave" },
  // Knowledge
  { id: "page-sops", label: "SOPs", subtitle: "Standard operating procedures", url: "/sops", keywords: "knowledge base docs" },
  { id: "page-announcements", label: "Announcements", subtitle: "Company announcements", url: "/announcements", keywords: "news posts" },
  // Operations
  { id: "page-assets", label: "Assets", subtitle: "Devices & inventory", url: "/assets", keywords: "devices laptops inventory hardware" },
  { id: "page-reports", label: "Reports", subtitle: "Analytics & exports", url: "/reports", keywords: "analytics charts metrics" },
  {
    id: "page-leaderboards",
    label: "Leaderboards",
    subtitle: "Performance leaderboards",
    url: "/leaderboards",
    keywords: "rankings standings scores",
  },
  // Search results page itself
  { id: "page-search", label: "Search", subtitle: "Full search results page", url: "/search" },
  // Global Admin (super-admins of Replit only)
  {
    id: "page-global-companies",
    label: "Companies",
    subtitle: "All companies (global admin)",
    url: "/global/companies",
    requiresGlobalSuperAdmin: true,
    keywords: "tenants orgs",
  },
  {
    id: "page-global-audit",
    label: "Audit log",
    subtitle: "Global audit log",
    url: "/global/audit",
    requiresGlobalSuperAdmin: true,
    keywords: "audit history events",
  },
];

const ADMIN_SETTINGS_CATALOG: AdminSettingEntry[] = [
  { id: "people", label: "People", subtitle: "Manage portal users", url: "/admin/people", requiresManageUsers: true },
  { id: "permissions", label: "Permissions", subtitle: "Role-based access control", url: "/admin/permissions", requiresManageUsers: true },
  { id: "profiles", label: "Profile settings", subtitle: "Public profile visibility", url: "/admin/profiles", requiresManageUsers: true },
  { id: "checklists", label: "Checklists", subtitle: "Onboarding & daily checklists", url: "/admin/checklists", requiresManageUsers: true },
  { id: "badges", label: "Badges", subtitle: "Achievement rules & awards", url: "/admin/badges", requiresManageUsers: true },
  { id: "leaderboards", label: "Leaderboards", subtitle: "Categories & exclusions", url: "/admin/leaderboards", requiresManageUsers: true },
  { id: "impersonation", label: "Impersonation log", subtitle: "Audit who acted as whom", url: "/admin/impersonation", requiresManageUsers: true },
  { id: "system", label: "System", subtitle: "Branding, integrations, security", url: "/admin/system", requiresManageUsers: true },
  { id: "tickets", label: "Ticket settings", subtitle: "Visibility & SLA levels", url: "/admin/tickets" },
  { id: "time", label: "Time & attendance", subtitle: "Time clock + timesheets", url: "/admin/time" },
  { id: "screenshots", label: "Activity screenshots", subtitle: "Browse captured screenshots", url: "/admin/screenshots" },
];

function matchesQuery(haystack: string | null | undefined, q: string): "prefix" | "substring" | null {
  if (!haystack) return null;
  const lower = haystack.toLowerCase();
  const needle = q.toLowerCase();
  if (lower.startsWith(needle)) return "prefix";
  if (lower.includes(needle)) return "substring";
  return null;
}

router.get("/search", async (req: AuthedRequest, res) => {
  const parsed = api.GlobalSearchQueryParams.parse(req.query);
  const user = req.portalUser!;
  const raw = parsed.q.trim();
  const PER_GROUP_LIMIT = 5;

  type GroupBuilder = {
    type: "user" | "ticket" | "client" | "device" | "sop" | "announcement" | "task" | "admin_setting" | "page";
    label: string;
    iconKey: string;
    total: number;
    results: Array<{ id: string; type: GroupBuilder["type"]; title: string; subtitle: string; url: string }>;
  };
  const groups: GroupBuilder[] = [];

  if (raw.length === 0) {
    res.json(api.GlobalSearchResponse.parse({ groups: [] }));
    return;
  }

  const like = `%${raw}%`;
  const prefixLike = `${raw}%`;
  const me = user.id;

  // Shared ranking idea: rank=0 prefix on title, rank=1 substring; within each
  // tier, items the current user owns/is-assigned-to get a small boost via
  // `own_rank` (0 = mine, 1 = others). Tiebreak by updated_at desc.
  // Where RBAC can be expressed in SQL we use it directly so `count(*) over ()`
  // is an accurate per-group total. Where RBAC must run in JS (tickets) we
  // pull a wider window and recompute the total post-filter.
  // ---- Users (portal_users) ----
  // Mirrors the same profile-visibility rule used by `/users/:userId/profile`:
  // admin/manager/super_admin always see everyone; other viewers only see
  // users whose public profile is visible to them (per global setting and
  // per-user override). Pull a wider window then filter in JS so the visible
  // top 5 + accurate total still reflect what this user can open.
  type UserSearchRow = {
    id: string;
    name: string;
    email: string;
    role: string;
    last_seen_at: Date | null;
  };
  const viewerIsAdminish =
    user.role === "super_admin" || user.role === "admin" || user.role === "manager";
  const usersRaw = await pool.query<UserSearchRow & { rank: number }>(
    `select id, name, email, role, last_seen_at,
            case when name ilike $2 or email ilike $2 then 0 else 1 end as rank
       from portal_users
      where status = 'active' and (name ilike $1 or email ilike $1)
      order by rank asc, last_seen_at desc nulls last, name asc
      limit ${viewerIsAdminish ? PER_GROUP_LIMIT : 50}`,
    [like, prefixLike],
  );
  let usersVisible: UserSearchRow[];
  if (viewerIsAdminish) {
    usersVisible = usersRaw.rows;
  } else {
    const settings = await getProfileSettings();
    // Avoid N round-trips by loading overrides for matched ids in one query.
    const ids = usersRaw.rows.map((r) => r.id);
    type OverrideShape = NonNullable<Awaited<ReturnType<typeof getUserProfileOverride>>>;
    const overridesById = new Map<string, OverrideShape>();
    if (ids.length) {
      const ovr = await pool.query<{
        user_id: string;
        public_enabled: boolean | null;
        field_overrides: Record<string, "visible" | "hidden"> | null;
        admin_notes: string | null;
      }>(
        `select user_id, public_enabled, field_overrides, admin_notes
           from user_profile_overrides where user_id = any($1::text[])`,
        [ids],
      );
      for (const r of ovr.rows) {
        overridesById.set(r.user_id, {
          publicEnabled: r.public_enabled,
          fieldOverrides: r.field_overrides ?? {},
          adminNotes: r.admin_notes ?? "",
        });
      }
    }
    usersVisible = usersRaw.rows.filter((row) =>
      isProfileVisibleToViewer({
        viewerId: user.id,
        viewerRole: user.role,
        targetUserId: row.id,
        globalEnabled: settings.enabled,
        override: overridesById.get(row.id) ?? null,
      }).visible,
    );
  }
  if (usersVisible.length) {
    groups.push({
      type: "user",
      label: "Users",
      iconKey: "user",
      total: usersVisible.length,
      results: usersVisible.slice(0, PER_GROUP_LIMIT).map((row) => ({
        id: row.id,
        type: "user" as const,
        title: row.name,
        subtitle: row.email ?? String(row.role ?? "").replace("_", " "),
        url: `/users/${row.id}`,
      })),
    });
  }

  // ---- Tickets (RBAC: same canSeeTicket rule as /tickets list/detail) ----
  // Pull a wider window then filter in JS using the shared visibility helper.
  // Total reflects only tickets this user is permitted to see.
  // Match against title, description, ticket_code AND ticket_number so users
  // can search by "#42", "TKT-251103-A1B2C", or any phrase from the body.
  const ticketVis = await getTicketVisibilitySettings();
  // Strip a leading '#' so people searching "#42" still match ticket_number=42.
  const numericPart = raw.replace(/^#/, "").trim();
  const numericMatch = /^\d+$/.test(numericPart) ? Number(numericPart) : null;
  const ticketsRaw = await pool.query(
    `select id, title, status, allowed_roles, assigned_to_id, ticket_number, ticket_code,
            case
              when title ilike $2 or coalesce(ticket_code,'') ilike $2 then 0
              when ($4::int is not null and ticket_number = $4::int) then 0
              else 1
            end as rank,
            case when assigned_to_id = $3 then 0 else 1 end as own_rank
       from tickets
      where title ilike $1
         or description ilike $1
         or coalesce(ticket_code,'') ilike $1
         or ($4::int is not null and ticket_number = $4::int)
      order by rank asc, own_rank asc, updated_at desc nulls last
      limit 200`,
    [like, prefixLike, me, numericMatch],
  );
  const ticketsVisible = ticketsRaw.rows.filter((row) =>
    canSeeTicket(user.role, Array.isArray(row.allowed_roles) ? row.allowed_roles : [], ticketVis),
  );
  if (ticketsVisible.length) {
    groups.push({
      type: "ticket",
      label: "Tickets",
      iconKey: "ticket",
      total: ticketsVisible.length,
      results: ticketsVisible.slice(0, PER_GROUP_LIMIT).map((row) => {
        const num = row.ticket_number ? `#${row.ticket_number}` : "";
        const sub = [num, String(row.status ?? "")].filter(Boolean).join(" · ");
        return {
          id: row.id,
          type: "ticket" as const,
          title: row.title,
          subtitle: sub,
          url: `/tickets/${row.id}`,
        };
      }),
    });
  }

  // ---- Clients ----
  const clientsRes = await pool.query(
    `select id, main_contact,
            ${clientDisplayNameSql("clients")} as display_name,
            case
              when business_name ilike $2 or main_contact ilike $2
                or main_contact_first ilike $2 or main_contact_last ilike $2
              then 0 else 1 end as rank,
            count(*) over () as total
       from clients
      where business_name ilike $1
         or main_contact ilike $1
         or main_contact_first ilike $1
         or main_contact_last ilike $1
      order by rank asc, updated_at desc nulls last
      limit ${PER_GROUP_LIMIT}`,
    [like, prefixLike],
  );
  if (clientsRes.rows.length) {
    groups.push({
      type: "client",
      label: "Clients",
      iconKey: "building",
      total: Number(clientsRes.rows[0]?.total ?? 0),
      results: clientsRes.rows.map((row) => ({
        id: row.id,
        type: "client" as const,
        title: row.display_name ?? "(unnamed client)",
        subtitle: row.main_contact ?? "",
        url: `/clients/${row.id}`,
      })),
    });
  }

  // ---- Devices / Assets ----
  // Note: the `assets` table has no `updated_at` column, so we tiebreak by
  // asset_tag for a deterministic order instead.
  const assetsRes = await pool.query(
    `select id, asset_tag, category, serial_number, status,
            case when asset_tag ilike $2 then 0 else 1 end as rank,
            case when assigned_user_id = $3 then 0 else 1 end as own_rank,
            count(*) over () as total
       from assets
      where asset_tag ilike $1
         or coalesce(serial_number,'') ilike $1
         or coalesce(category,'') ilike $1
      order by rank asc, own_rank asc, asset_tag asc
      limit ${PER_GROUP_LIMIT}`,
    [like, prefixLike, me],
  );
  if (assetsRes.rows.length) {
    groups.push({
      type: "device",
      label: "Devices",
      iconKey: "laptop",
      total: Number(assetsRes.rows[0]?.total ?? 0),
      results: assetsRes.rows.map((row) => ({
        id: row.id,
        type: "device" as const,
        title: row.asset_tag,
        subtitle: [row.category, row.serial_number].filter(Boolean).join(" · "),
        url: `/assets?id=${encodeURIComponent(row.id)}`,
      })),
    });
  }

  // ---- SOPs (RBAC: allowed_roles, or `view_sensitive`) ----
  // RBAC pushed into SQL so `count(*) over ()` is the accurate total of
  // SOPs this user can see, even when matches exceed the page window.
  // `allowed_roles` is jsonb array of strings — `?` checks element presence.
  const canSensitive = can(user.role, "view_sensitive");
  const sopsRes = await pool.query(
    `select id, title, category,
            case when title ilike $2 then 0 else 1 end as rank,
            case when owner_id = $3 then 0 else 1 end as own_rank,
            count(*) over () as total
       from sops
      where (title ilike $1 or description ilike $1)
        and ($4::boolean
             or jsonb_array_length(allowed_roles) = 0
             or allowed_roles ? $5)
      order by rank asc, own_rank asc, last_updated_at desc nulls last
      limit ${PER_GROUP_LIMIT}`,
    [like, prefixLike, me, canSensitive, user.role],
  );
  if (sopsRes.rows.length) {
    groups.push({
      type: "sop",
      label: "SOPs",
      iconKey: "book",
      total: Number(sopsRes.rows[0]?.total ?? 0),
      results: sopsRes.rows.map((row) => ({
        id: row.id,
        type: "sop" as const,
        title: row.title,
        subtitle: row.category ?? "",
        url: `/sops/${encodeURIComponent(row.id)}`,
      })),
    });
  }

  // ---- Announcements (RBAC: target_roles or announcement admin) ----
  // RBAC pushed into SQL: admins/authors see archived too, everyone else
  // only sees non-archived. target_roles=[] means "everyone". Total reflects
  // only what this user can see.
  const isAnnAdmin = isAnnouncementAdmin(user);
  const annRes = await pool.query(
    `select id, title, body,
            case when title ilike $2 then 0 else 1 end as rank,
            case when published_by_id = $3 then 0 else 1 end as own_rank,
            count(*) over () as total
       from announcements
      where (title ilike $1 or body ilike $1)
        and ($4::boolean or not archived or published_by_id = $3)
        and (jsonb_array_length(target_roles) = 0 or target_roles ? $5)
      order by rank asc, own_rank asc, updated_at desc nulls last
      limit ${PER_GROUP_LIMIT}`,
    [like, prefixLike, me, isAnnAdmin, user.role],
  );
  if (annRes.rows.length) {
    groups.push({
      type: "announcement",
      label: "Announcements",
      iconKey: "megaphone",
      total: Number(annRes.rows[0]?.total ?? 0),
      results: annRes.rows.map((row) => ({
        id: row.id,
        type: "announcement" as const,
        title: row.title,
        subtitle: String(row.body ?? "").replace(/\s+/g, " ").slice(0, 80),
        url: `/announcements/${encodeURIComponent(row.id)}`,
      })),
    });
  }

  // ---- Tasks ----
  const tasksRes = await pool.query(
    `select id, title, status,
            case when title ilike $2 then 0 else 1 end as rank,
            case when assigned_to_id = $3 then 0 else 1 end as own_rank,
            count(*) over () as total
       from tasks
      where title ilike $1
      order by rank asc, own_rank asc, updated_at desc nulls last
      limit ${PER_GROUP_LIMIT}`,
    [like, prefixLike, me],
  );
  if (tasksRes.rows.length) {
    groups.push({
      type: "task",
      label: "Tasks",
      iconKey: "check",
      total: Number(tasksRes.rows[0]?.total ?? 0),
      results: tasksRes.rows.map((row) => ({
        id: row.id,
        type: "task" as const,
        title: row.title,
        subtitle: String(row.status ?? ""),
        url: `/tasks?id=${encodeURIComponent(row.id)}`,
      })),
    });
  }

  // ---- Pages / nav shortcuts (static catalog, role-gated to mirror sidebar) ----
  // Lets users jump to any sidebar destination by typing its name even when
  // there are no underlying records that match. Leaderboards uses the same
  // DB-backed permission (`leaderboards:view`) the sidebar consults via
  // useCanPermission, so the search result tracks tenant overrides.
  const canViewLeaderboards = await canDbWithOverride(
    user.companyId,
    user.id,
    user.role,
    "leaderboards",
    "view",
  );
  const navMatches = NAV_PAGES_CATALOG
    .filter((entry) => {
      if (entry.requiresGlobalSuperAdmin && !user.globalSuperAdmin) return false;
      if (entry.id === "page-leaderboards" && !canViewLeaderboards) return false;
      return true;
    })
    .map((entry) => {
      const m =
        matchesQuery(entry.label, raw) ??
        matchesQuery(entry.subtitle, raw) ??
        (entry.keywords ? matchesQuery(entry.keywords, raw) : null);
      return { entry, match: m };
    })
    .filter((row) => row.match !== null)
    .sort((a, b) => {
      const ar = a.match === "prefix" ? 0 : 1;
      const br = b.match === "prefix" ? 0 : 1;
      if (ar !== br) return ar - br;
      return a.entry.label.localeCompare(b.entry.label);
    });
  if (navMatches.length) {
    groups.push({
      type: "page",
      label: "Pages",
      iconKey: "compass",
      total: navMatches.length,
      results: navMatches.slice(0, PER_GROUP_LIMIT).map((row) => ({
        id: row.entry.id,
        type: "page" as const,
        title: row.entry.label,
        subtitle: row.entry.subtitle,
        url: row.entry.url,
      })),
    });
  }

  // ---- Admin settings (static catalog, role-gated) ----
  const isAdminish = can(user.role, "manage_users") || can(user.role, "manage_team");
  if (isAdminish) {
    const canManageUsers = can(user.role, "manage_users");
    const adminMatches = ADMIN_SETTINGS_CATALOG
      .filter((entry) => !entry.requiresManageUsers || canManageUsers)
      .map((entry) => ({ entry, match: matchesQuery(entry.label, raw) ?? matchesQuery(entry.subtitle, raw) }))
      .filter((row) => row.match !== null)
      .sort((a, b) => {
        const ar = a.match === "prefix" ? 0 : 1;
        const br = b.match === "prefix" ? 0 : 1;
        if (ar !== br) return ar - br;
        return a.entry.label.localeCompare(b.entry.label);
      });
    if (adminMatches.length) {
      groups.push({
        type: "admin_setting",
        label: "Admin Settings",
        iconKey: "settings",
        total: adminMatches.length,
        results: adminMatches.slice(0, PER_GROUP_LIMIT).map((row) => ({
          id: row.entry.id,
          type: "admin_setting" as const,
          title: row.entry.label,
          subtitle: row.entry.subtitle,
          url: row.entry.url,
        })),
      });
    }
  }

  res.json(api.GlobalSearchResponse.parse({ groups }));
});

// ---- Badges & achievements (Task #62) ----

type BadgeRuleType =
  | "manual"
  | "tickets_closed_total"
  | "tickets_closed_in_window"
  | "tickets_opened_total"
  | "fast_response"
  | "perfect_week"
  | "no_missed_clockouts_streak"
  | "assets_assigned_total"
  | "sop_edits_total"
  | "recurring_tasks_completed_total"
  | "vault_items_added_total"
  | "comments_total";

const BADGE_RULE_TYPES: readonly BadgeRuleType[] = [
  "manual",
  "tickets_closed_total",
  "tickets_closed_in_window",
  "tickets_opened_total",
  "fast_response",
  "perfect_week",
  "no_missed_clockouts_streak",
  "assets_assigned_total",
  "sop_edits_total",
  "recurring_tasks_completed_total",
  "vault_items_added_total",
  "comments_total",
];

const SWEEP_RULE_TYPES: ReadonlySet<BadgeRuleType> = new Set([
  "perfect_week",
  "no_missed_clockouts_streak",
  "tickets_closed_in_window",
]);

type BadgeDefinitionRow = {
  key: string;
  name: string;
  description: string;
  icon: string;
  category: string;
  rule_type: string;
  rule_config: Record<string, unknown>;
  enabled: boolean;
  default_public: boolean;
  built_in: boolean;
  created_at: Date;
  updated_at: Date;
};

function badgeDefDto(row: BadgeDefinitionRow) {
  return {
    key: row.key,
    name: row.name,
    description: row.description ?? "",
    icon: row.icon ?? "award",
    category: row.category ?? "general",
    ruleType: (row.rule_type ?? "manual") as BadgeRuleType,
    ruleConfig: (row.rule_config ?? {}) as Record<string, unknown>,
    enabled: !!row.enabled,
    defaultPublic: row.default_public !== false,
    builtIn: !!row.built_in,
    createdAt: iso(row.created_at) ?? today(),
    updatedAt: iso(row.updated_at) ?? today(),
  };
}

type UserBadgeRow = {
  id: string;
  user_id: string;
  badge_key: string;
  earned_at: Date;
  source: string;
  awarded_by_id: string | null;
  reason: string;
  hidden: boolean;
  // joined from badge_definitions
  name: string | null;
  description: string | null;
  icon: string | null;
  category: string | null;
  // joined from portal_users on awarded_by_id
  awarded_by_name: string | null;
};

function userBadgeDto(row: UserBadgeRow) {
  return {
    id: row.id,
    userId: row.user_id,
    badgeKey: row.badge_key,
    name: row.name ?? row.badge_key,
    description: row.description ?? "",
    icon: row.icon ?? "award",
    category: row.category ?? "general",
    earnedAt: iso(row.earned_at) ?? today(),
    source: row.source as "auto" | "manual",
    awardedById: row.awarded_by_id,
    awardedByName: row.awarded_by_name,
    reason: row.reason ?? "",
    hidden: !!row.hidden,
  };
}

const USER_BADGE_SELECT = `
  select ub.id, ub.user_id, ub.badge_key, ub.earned_at, ub.source,
         ub.awarded_by_id, ub.reason, ub.hidden,
         bd.name, bd.description, bd.icon, bd.category,
         awarder.name as awarded_by_name
    from user_badges ub
    left join badge_definitions bd on bd.key = ub.badge_key
    left join portal_users awarder on awarder.id = ub.awarded_by_id
`;

function isBadgeRuleType(value: unknown): value is BadgeRuleType {
  return typeof value === "string" && (BADGE_RULE_TYPES as readonly string[]).includes(value);
}

function readNumber(cfg: Record<string, unknown>, key: string, fallback: number): number {
  const v = cfg[key];
  if (typeof v === "number" && Number.isFinite(v) && v >= 0) return v;
  if (typeof v === "string") {
    const n = Number(v);
    if (Number.isFinite(n) && n >= 0) return n;
  }
  return fallback;
}

/**
 * Detailed result returned by `evaluateBadgeRuleDetails`. Used by the
 * admin test panel; the live award path goes through the thin
 * `evaluateBadgeRule` boolean wrapper below to keep behaviour identical.
 */
type BadgeRuleEvalDetails = {
  pass: boolean;
  current: number;
  target: number;
  label: string;
  manual?: boolean;
};

/**
 * Run a single rule against the database for one user and return both
 * the boolean outcome and the underlying counts the rule used. The
 * boolean wrapper `evaluateBadgeRule` below is what the live award
 * path calls — keeping a single source of truth so the admin "Run
 * test" panel can never disagree with what production actually grants.
 */
async function evaluateBadgeRuleDetails(
  userId: string,
  ruleType: BadgeRuleType,
  cfg: Record<string, unknown>,
): Promise<BadgeRuleEvalDetails> {
  switch (ruleType) {
    case "tickets_closed_total": {
      const target = readNumber(cfg, "count", 1);
      const r = await pool.query<{ n: string }>(
        "select count(*)::text as n from tickets where assigned_to_id = $1 and status in ('Resolved','Closed')",
        [userId],
      );
      const current = Number(r.rows[0]?.n ?? "0");
      return { pass: target > 0 && current >= target, current, target, label: "Tickets resolved" };
    }
    case "tickets_opened_total": {
      const target = readNumber(cfg, "count", 1);
      const r = await pool.query<{ n: string }>(
        "select count(*)::text as n from tickets where created_by_id = $1",
        [userId],
      );
      const current = Number(r.rows[0]?.n ?? "0");
      return { pass: target > 0 && current >= target, current, target, label: "Tickets opened" };
    }
    case "tickets_closed_in_window": {
      const target = readNumber(cfg, "count", 1);
      const days = readNumber(cfg, "windowDays", 7);
      if (days <= 0) {
        return { pass: false, current: 0, target, label: "windowDays must be > 0" };
      }
      const r = await pool.query<{ n: string }>(
        `select count(*)::text as n from tickets
          where assigned_to_id = $1
            and status in ('Resolved','Closed')
            and resolved_at is not null
            and resolved_at >= now() - ($2 || ' days')::interval`,
        [userId, String(days)],
      );
      const current = Number(r.rows[0]?.n ?? "0");
      return {
        pass: target > 0 && current >= target,
        current,
        target,
        label: `Tickets resolved in last ${days}d`,
      };
    }
    case "fast_response": {
      const target = readNumber(cfg, "count", 1);
      const minutes = readNumber(cfg, "thresholdMinutes", 15);
      if (minutes <= 0) {
        return { pass: false, current: 0, target, label: "thresholdMinutes must be > 0" };
      }
      const r = await pool.query<{ n: string }>(
        `select count(*)::text as n
           from (
             select distinct on (tc.ticket_id) tc.ticket_id, tc.author_id, tc.created_at, t.created_at as ticket_created_at
               from ticket_comments tc
               join tickets t on t.id = tc.ticket_id
              order by tc.ticket_id, tc.created_at asc
           ) firsts
          where firsts.author_id = $1
            and firsts.created_at <= firsts.ticket_created_at + ($2 || ' minutes')::interval`,
        [userId, String(minutes)],
      );
      const current = Number(r.rows[0]?.n ?? "0");
      return {
        pass: target > 0 && current >= target,
        current,
        target,
        label: `First responses within ${minutes} min`,
      };
    }
    case "perfect_week": {
      const target = readNumber(cfg, "daysWorked", 5);
      const r = await pool.query<{ n: string }>(
        `select count(distinct (clock_in_at::date))::text as n
           from time_entries
          where user_id = $1
            and clock_in_at >= now() - interval '7 days'`,
        [userId],
      );
      const current = Number(r.rows[0]?.n ?? "0");
      return {
        pass: target > 0 && current >= target,
        current,
        target,
        label: "Days worked in last 7d",
      };
    }
    case "no_missed_clockouts_streak": {
      const days = readNumber(cfg, "days", 30);
      if (days <= 0) {
        return { pass: false, current: 0, target: 0, label: "days must be > 0" };
      }
      const sinceParam = `${days} days`;
      const activity = await pool.query<{ n: string }>(
        `select count(*)::text as n from time_entries
          where user_id = $1 and clock_in_at >= now() - ($2)::interval`,
        [userId, sinceParam],
      );
      const activityCount = Number(activity.rows[0]?.n ?? "0");
      const violations = await pool.query<{ n: string }>(
        `select count(*)::text as n from time_entries
          where user_id = $1
            and clock_in_at >= now() - ($2)::interval
            and (entry_type = 'auto_clock_out' or auto_clock_out_reason is not null)`,
        [userId, sinceParam],
      );
      const violationCount = Number(violations.rows[0]?.n ?? "0");
      return {
        pass: activityCount > 0 && violationCount === 0,
        current: violationCount,
        target: 0,
        label:
          activityCount === 0
            ? `No clock-ins in last ${days}d`
            : `Auto clock-outs in last ${days}d (lower is better)`,
      };
    }
    case "assets_assigned_total": {
      const target = readNumber(cfg, "count", 1);
      const r = await pool.query<{ n: string }>(
        `select count(*)::text as n from asset_assignment_history
          where changed_by = $1
            and (new_user_id is not null or new_client_id is not null)`,
        [userId],
      );
      const current = Number(r.rows[0]?.n ?? "0");
      return { pass: target > 0 && current >= target, current, target, label: "Asset assignments made" };
    }
    case "sop_edits_total": {
      const target = readNumber(cfg, "count", 1);
      const r = await pool.query<{ n: string }>(
        "select count(*)::text as n from sop_revisions where edited_by_id = $1",
        [userId],
      );
      const current = Number(r.rows[0]?.n ?? "0");
      return { pass: target > 0 && current >= target, current, target, label: "SOP edits" };
    }
    case "recurring_tasks_completed_total": {
      const target = readNumber(cfg, "count", 1);
      const r = await pool.query<{ n: string }>(
        `select count(*)::text as n from tasks
          where assigned_to_id = $1 and status = 'Completed' and source_rule_id is not null`,
        [userId],
      );
      const current = Number(r.rows[0]?.n ?? "0");
      return { pass: target > 0 && current >= target, current, target, label: "Recurring tasks completed" };
    }
    case "vault_items_added_total": {
      const target = readNumber(cfg, "count", 1);
      const r = await pool.query<{ n: string }>(
        `select count(*)::text as n from activity_logs
          where actor_id = $1 and action = 'vault_create'`,
        [userId],
      );
      const current = Number(r.rows[0]?.n ?? "0");
      return { pass: target > 0 && current >= target, current, target, label: "Vault items added" };
    }
    case "comments_total": {
      const target = readNumber(cfg, "count", 1);
      const r = await pool.query<{ n: string }>(
        "select count(*)::text as n from ticket_comments where author_id = $1",
        [userId],
      );
      const current = Number(r.rows[0]?.n ?? "0");
      return { pass: target > 0 && current >= target, current, target, label: "Comments authored" };
    }
    case "manual":
    default:
      return { pass: false, current: 0, target: 0, label: "Manual badge — granted by admins only", manual: true };
  }
}

/**
 * Boolean wrapper used by the live award path. Keep in lockstep with
 * `evaluateBadgeRuleDetails` so the admin test panel and production
 * grants can never disagree.
 */
async function evaluateBadgeRule(
  userId: string,
  ruleType: BadgeRuleType,
  cfg: Record<string, unknown>,
): Promise<boolean> {
  const details = await evaluateBadgeRuleDetails(userId, ruleType, cfg);
  return details.pass;
}

/**
 * Evaluate all enabled, non-manual badge definitions for a single user
 * and grant any that are newly satisfied. `triggers` filters which rule
 * types are checked — pass it from hot paths to avoid a full sweep on
 * every event. Always swallows errors: callers fire-and-forget with
 * `void evaluateBadgesForUser(...)`.
 */
async function evaluateBadgesForUser(
  userId: string,
  opts: { triggers?: readonly BadgeRuleType[] } = {},
): Promise<void> {
  if (!userId) return;
  try {
    await seed();
    const triggerSet = opts.triggers ? new Set(opts.triggers) : null;
    const defs = await pool.query<BadgeDefinitionRow>(
      `select * from badge_definitions where enabled = true and rule_type <> 'manual'`,
    );
    if (defs.rows.length === 0) return;
    const earned = await pool.query<{ badge_key: string }>(
      "select badge_key from user_badges where user_id = $1",
      [userId],
    );
    const earnedKeys = new Set(earned.rows.map((r) => r.badge_key));
    for (const def of defs.rows) {
      if (earnedKeys.has(def.key)) continue;
      const ruleType = def.rule_type as BadgeRuleType;
      if (!isBadgeRuleType(ruleType)) continue;
      if (triggerSet && !triggerSet.has(ruleType)) continue;
      const cfg = (def.rule_config ?? {}) as Record<string, unknown>;
      let passes = false;
      try {
        passes = await evaluateBadgeRule(userId, ruleType, cfg);
      } catch (err) {
        logger.warn({ err, badgeKey: def.key, userId }, "badge_rule_evaluation_failed");
        continue;
      }
      if (!passes) continue;
      await grantBadge({ userId, badgeKey: def.key, source: "auto", actorId: null });
    }
  } catch (err) {
    logger.warn({ err, userId }, "badge_evaluation_failed");
  }
}

/**
 * Insert a (user, badge) row idempotently and emit the audit + in-app
 * notification on first insert. Returns true if the badge was actually
 * granted (false if the user already had it). The unique index on
 * (user_id, badge_key) protects against races between hot-path triggers
 * and the periodic sweep.
 */
async function grantBadge(opts: {
  userId: string;
  badgeKey: string;
  source: "auto" | "manual";
  actorId: string | null;
  reason?: string;
}): Promise<boolean> {
  // Honor `enabled` (no grants for disabled defs) and `default_public` (hidden by default if false).
  const def = await pool.query<{ name: string; description: string; default_public: boolean; enabled: boolean }>(
    "select name, description, default_public, enabled from badge_definitions where key = $1",
    [opts.badgeKey],
  );
  if (!def.rows[0] || def.rows[0].enabled === false) return false;
  const defaultPublic = def.rows[0].default_public !== false;
  const grantId = id("ub");
  const ins = await pool.query<{ id: string }>(
    `insert into user_badges (id, user_id, badge_key, source, awarded_by_id, reason, hidden)
     values ($1, $2, $3, $4, $5, $6, $7)
     on conflict (user_id, badge_key) do nothing
     returning id`,
    [grantId, opts.userId, opts.badgeKey, opts.source, opts.actorId, opts.reason ?? "", !defaultPublic],
  );
  if (ins.rowCount === 0) return false;
  const badgeName = def.rows[0].name ?? opts.badgeKey;
  const badgeDesc = def.rows[0].description ?? "";
  await pool.query(
    `insert into badge_audit_log (id, badge_key, user_id, actor_id, action, reason, metadata)
     values ($1, $2, $3, $4, $5, $6, $7::jsonb)`,
    [
      id("bal"),
      opts.badgeKey,
      opts.userId,
      opts.actorId,
      opts.source === "auto" ? "earned" : "awarded",
      opts.reason ?? "",
      JSON.stringify({ source: opts.source }),
    ],
  );
  try {
    await createNotification({
      recipients: { userId: opts.userId },
      category: "badge.earned",
      title: `Badge earned: ${badgeName}`,
      body: badgeDesc || "Nice work!",
      type: "badge",
      entityType: "badge",
      entityId: opts.badgeKey,
      link: `/users/${opts.userId}`,
    });
  } catch (err) {
    logger.warn({ err, badgeKey: opts.badgeKey, userId: opts.userId }, "badge_notification_failed");
  }
  return true;
}

/**
 * Periodic sweep over window-based rules — call from runNotificationSweeps.
 * Iterates only users who have had a clock-in or ticket activity in the
 * past 30 days so we don't waste queries on inactive accounts.
 */
export async function runBadgeSweeps(): Promise<void> {
  try {
    await seed();
    // Pull each candidate user with their company_id so we can re-enter the
    // owning tenant's context per-user. Without the wrapper, badge inserts
    // (`user_badges`, `badge_audit_log`, `notifications`) would fall back to
    // the trigger's legacy `'co-demo'` and silently mis-stamp.
    // admin_mode so we can scan all companies' active users in one query.
    const recent = await withAdminContext(async () =>
      pool.query<{ id: string; company_id: string }>(
        `select distinct u.id, u.company_id from portal_users u
          where u.status = 'active'
            and (
              exists (select 1 from time_entries te where te.user_id = u.id and te.clock_in_at >= now() - interval '30 days')
              or exists (select 1 from tickets t where t.assigned_to_id = u.id and t.resolved_at >= now() - interval '30 days')
            )`,
      ),
    );
    const triggers = Array.from(SWEEP_RULE_TYPES);
    for (const r of recent.rows) {
      // Per-user try/catch: a single user's evaluation failure must not
      // abort the rest of the sweep.
      try {
        await withTenantContext(r.company_id, () =>
          evaluateBadgesForUser(r.id, { triggers }),
        );
      } catch (err) {
        logger.warn({ err, userId: r.id, companyId: r.company_id }, "badge_sweep_user_failed");
      }
    }
  } catch (err) {
    logger.warn({ err }, "badge_sweep_failed");
  }
}

// ---- Endpoints ----

// Badge management is super_admin/admin only (explicit, not via manage_users).
function requireBadgeAdmin(req: AuthedRequest, res: Response, next: NextFunction): void {
  const role = req.portalUser?.role;
  if (role !== "super_admin" && role !== "admin") {
    res.status(403).json({ message: "Forbidden" });
    return;
  }
  next();
}

router.get("/badges/definitions", async (req: AuthedRequest, res) => {
  await seed();
  const includeDisabled = req.query.includeDisabled === "true";
  const isAdminLike =
    req.portalUser?.role === "super_admin" ||
    req.portalUser?.role === "admin" ||
    req.portalUser?.role === "manager";
  const rows = await pool.query<BadgeDefinitionRow>(
    includeDisabled && isAdminLike
      ? "select * from badge_definitions order by built_in desc, name asc"
      : "select * from badge_definitions where enabled = true order by built_in desc, name asc",
  );
  res.json(rows.rows.map(badgeDefDto));
});

router.post("/badges/definitions", requireBadgeAdmin, async (req: AuthedRequest, res) => {
  await seed();
  const actor = req.portalUser!;
  const body = req.body ?? {};
  const key = String(body.key ?? "").trim().toLowerCase();
  const name = String(body.name ?? "").trim();
  if (!/^[a-z0-9-]{3,64}$/.test(key)) { res.status(400).json({ message: "key must be 3-64 chars [a-z0-9-]" }); return; }
  if (!name) { res.status(400).json({ message: "name is required" }); return; }
  const ruleType = isBadgeRuleType(body.ruleType) ? body.ruleType : "manual";
  const ruleConfig = (body.ruleConfig && typeof body.ruleConfig === "object") ? body.ruleConfig : {};
  const description = String(body.description ?? "");
  const icon = String(body.icon ?? "award");
  const category = String(body.category ?? "general");
  const enabled = body.enabled !== false;
  const defaultPublic = body.defaultPublic !== false;
  try {
    await pool.query(
      `insert into badge_definitions (key, name, description, icon, category, rule_type, rule_config, enabled, default_public, built_in)
       values ($1,$2,$3,$4,$5,$6,$7::jsonb,$8,$9,false)`,
      [key, name, description, icon, category, ruleType, JSON.stringify(ruleConfig), enabled, defaultPublic],
    );
  } catch (err: unknown) {
    const pgCode = (err as { code?: string } | null)?.code;
    if (pgCode === "23505") { res.status(409).json({ message: "Badge key already exists" }); return; }
    throw err;
  }
  await pool.query(
    `insert into badge_audit_log (id, badge_key, user_id, actor_id, action, reason, metadata)
     values ($1, $2, null, $3, 'created', '', $4::jsonb)`,
    [id("bal"), key, actor.id, JSON.stringify({ name, ruleType, ruleConfig })],
  );
  await audit(actor.id, "badge_definition_create", "badge", key, `${actor.name} created badge "${name}"`);
  const fresh = await pool.query<BadgeDefinitionRow>("select * from badge_definitions where key = $1", [key]);
  res.status(201).json(badgeDefDto(fresh.rows[0]));
});

router.patch("/badges/definitions/:key", requireBadgeAdmin, async (req: AuthedRequest, res) => {
  await seed();
  const actor = req.portalUser!;
  const key = String(req.params.key);
  const existing = await pool.query<BadgeDefinitionRow>("select * from badge_definitions where key = $1", [key]);
  if (!existing.rows[0]) { res.status(404).json({ message: "Badge not found" }); return; }
  const before = existing.rows[0];
  const body = req.body ?? {};
  const name = body.name !== undefined ? String(body.name).trim() : before.name;
  if (!name) { res.status(400).json({ message: "name is required" }); return; }
  const description = body.description !== undefined ? String(body.description) : before.description;
  const icon = body.icon !== undefined ? String(body.icon) : before.icon;
  const category = body.category !== undefined ? String(body.category) : before.category;
  // Built-ins are editable (rule_type / rule_config included), only deletion is blocked.
  let ruleType = before.rule_type as BadgeRuleType;
  let ruleConfig = before.rule_config ?? {};
  if (body.ruleType !== undefined) {
    if (!isBadgeRuleType(body.ruleType)) { res.status(400).json({ message: "Invalid ruleType" }); return; }
    ruleType = body.ruleType;
  }
  if (body.ruleConfig !== undefined) {
    if (!body.ruleConfig || typeof body.ruleConfig !== "object") { res.status(400).json({ message: "ruleConfig must be an object" }); return; }
    ruleConfig = body.ruleConfig as Record<string, unknown>;
  }
  const enabled = body.enabled !== undefined ? !!body.enabled : before.enabled;
  const defaultPublic = body.defaultPublic !== undefined ? !!body.defaultPublic : before.default_public;
  await pool.query(
    `update badge_definitions
        set name = $1, description = $2, icon = $3, category = $4,
            rule_type = $5, rule_config = $6::jsonb, enabled = $7,
            default_public = $8, updated_at = now()
      where key = $9`,
    [name, description, icon, category, ruleType, JSON.stringify(ruleConfig), enabled, defaultPublic, key],
  );
  const enableChanged = enabled !== before.enabled;
  await pool.query(
    `insert into badge_audit_log (id, badge_key, user_id, actor_id, action, reason, metadata)
     values ($1, $2, null, $3, $4, '', $5::jsonb)`,
    [
      id("bal"),
      key,
      actor.id,
      enableChanged ? (enabled ? "enabled" : "disabled") : "updated",
      JSON.stringify({ before: { name: before.name, ruleType: before.rule_type, ruleConfig: before.rule_config, enabled: before.enabled }, after: { name, ruleType, ruleConfig, enabled } }),
    ],
  );
  await audit(actor.id, "badge_definition_update", "badge", key, `${actor.name} updated badge "${name}"`);
  const fresh = await pool.query<BadgeDefinitionRow>("select * from badge_definitions where key = $1", [key]);
  res.json(badgeDefDto(fresh.rows[0]));
});

router.delete("/badges/definitions/:key", requireBadgeAdmin, async (req: AuthedRequest, res) => {
  await seed();
  const actor = req.portalUser!;
  const key = String(req.params.key);
  const existing = await pool.query<BadgeDefinitionRow>("select * from badge_definitions where key = $1", [key]);
  if (!existing.rows[0]) { res.status(404).json({ message: "Badge not found" }); return; }
  if (existing.rows[0].built_in) {
    res.status(400).json({ message: "Built-in badges cannot be deleted; disable them instead." });
    return;
  }
  // Audit per-grant revokes before deleting so users keep a trail.
  const grants = await pool.query<{ user_id: string }>(
    "select user_id from user_badges where badge_key = $1",
    [key],
  );
  for (const g of grants.rows) {
    await pool.query(
      `insert into badge_audit_log (id, badge_key, user_id, actor_id, action, reason, metadata)
       values ($1, $2, $3, $4, 'revoked', $5, '{"cause":"definition_deleted"}'::jsonb)`,
      [id("bal"), key, g.user_id, actor.id, "Badge definition deleted"],
    );
  }
  await pool.query("delete from user_badges where badge_key = $1", [key]);
  await pool.query("delete from badge_definitions where key = $1", [key]);
  await pool.query(
    `insert into badge_audit_log (id, badge_key, user_id, actor_id, action, reason, metadata)
     values ($1, $2, null, $3, 'deleted', '', $4::jsonb)`,
    [id("bal"), key, actor.id, JSON.stringify({ revokedGrants: grants.rowCount ?? 0 })],
  );
  await audit(actor.id, "badge_definition_delete", "badge", key, `${actor.name} deleted badge "${existing.rows[0].name}"`);
  res.status(204).end();
});

// ---- Badge test panel + AI assist (Task #217) ----

/**
 * Lookup the small set of users we'll evaluate a rule against. If the
 * caller passes explicit `userIds`, honour them; otherwise pick up to
 * 10 active users (most-recently active first by clock-in) so the test
 * panel always returns something useful even on a fresh tenant.
 */
async function pickTestUsers(userIds: unknown): Promise<{ id: string; name: string; email: string }[]> {
  if (Array.isArray(userIds) && userIds.length > 0) {
    const ids = userIds.filter((u): u is string => typeof u === "string" && u.length > 0).slice(0, 25);
    if (ids.length === 0) return [];
    const r = await pool.query<{ id: string; name: string; email: string }>(
      `select id, name, email from portal_users where id = any($1::text[]) order by name asc`,
      [ids],
    );
    return r.rows;
  }
  const r = await pool.query<{ id: string; name: string; email: string }>(
    `select u.id, u.name, u.email
       from portal_users u
       left join (
         select user_id, max(clock_in_at) as last_seen
           from time_entries group by user_id
       ) te on te.user_id = u.id
      where u.status = 'active'
      order by te.last_seen desc nulls last, u.name asc
      limit 10`,
  );
  return r.rows;
}

type BadgeTestResult = {
  userId: string;
  userName: string;
  userEmail: string;
  pass: boolean;
  current: number;
  target: number;
  label: string;
  error?: string;
};

async function runBadgeTest(
  ruleType: BadgeRuleType,
  cfg: Record<string, unknown>,
  users: { id: string; name: string; email: string }[],
): Promise<{ manual: boolean; results: BadgeTestResult[]; passCount: number; totalCount: number }> {
  if (ruleType === "manual") {
    return {
      manual: true,
      results: [],
      passCount: 0,
      totalCount: 0,
    };
  }
  const results: BadgeTestResult[] = [];
  let passCount = 0;
  for (const u of users) {
    try {
      const d = await evaluateBadgeRuleDetails(u.id, ruleType, cfg);
      if (d.pass) passCount += 1;
      results.push({
        userId: u.id,
        userName: u.name,
        userEmail: u.email,
        pass: d.pass,
        current: d.current,
        target: d.target,
        label: d.label,
      });
    } catch (err) {
      results.push({
        userId: u.id,
        userName: u.name,
        userEmail: u.email,
        pass: false,
        current: 0,
        target: 0,
        label: "",
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }
  return { manual: false, results, passCount, totalCount: users.length };
}

router.post("/badges/test", requireBadgeAdmin, async (req: AuthedRequest, res) => {
  await seed();
  const body = req.body ?? {};
  if (!isBadgeRuleType(body.ruleType)) {
    res.status(400).json({ message: "Invalid ruleType" });
    return;
  }
  const ruleType = body.ruleType as BadgeRuleType;
  const ruleConfig =
    body.ruleConfig && typeof body.ruleConfig === "object"
      ? (body.ruleConfig as Record<string, unknown>)
      : {};
  const users = await pickTestUsers(body.userIds);
  const out = await runBadgeTest(ruleType, ruleConfig, users);
  res.json(out);
});

router.post("/badges/definitions/:key/test", requireBadgeAdmin, async (req: AuthedRequest, res) => {
  await seed();
  const key = String(req.params.key);
  const def = await pool.query<BadgeDefinitionRow>(
    "select * from badge_definitions where key = $1",
    [key],
  );
  if (!def.rows[0]) {
    res.status(404).json({ message: "Badge not found" });
    return;
  }
  const ruleType = def.rows[0].rule_type as BadgeRuleType;
  const cfg = (def.rows[0].rule_config ?? {}) as Record<string, unknown>;
  const users = await pickTestUsers(req.body?.userIds);
  const out = await runBadgeTest(ruleType, cfg, users);
  res.json(out);
});

const RULE_TYPE_DOCS = `Available rule types and their config schemas (use ONLY these — never invent new ones):

- manual { } — admin-granted only, never auto-evaluated.
- tickets_closed_total { count: number } — user has resolved/closed at least \`count\` tickets ever.
- tickets_closed_in_window { count: number, windowDays: number } — \`count\` tickets resolved in the last \`windowDays\` days.
- tickets_opened_total { count: number } — user has created/opened at least \`count\` tickets ever.
- fast_response { count: number, thresholdMinutes: number } — at least \`count\` tickets where this user posted the first comment within \`thresholdMinutes\` of ticket creation.
- perfect_week { daysWorked: number } — clocked in on at least \`daysWorked\` distinct dates in the last 7 days.
- no_missed_clockouts_streak { days: number } — at least one clock-in and zero auto-clock-outs in the last \`days\` days.
- assets_assigned_total { count: number } — has performed at least \`count\` asset (re)assignments to a user or client.
- sop_edits_total { count: number } — has authored at least \`count\` SOP revisions.
- recurring_tasks_completed_total { count: number } — has completed at least \`count\` tasks generated from a recurring rule.
- vault_items_added_total { count: number } — has created at least \`count\` vault items.
- comments_total { count: number } — has authored at least \`count\` ticket comments.`;

// Anthropic "tool use" forces the model to return arguments matching this
// JSON Schema — no free-form prose to parse, no chance of inventing
// fields. Either it picks `submit_badge` with a valid ruleType from the
// enum, or it picks `cannot_express` with a reason.
const SUGGEST_TOOLS = [
  {
    name: "submit_badge",
    description:
      "Return a single badge definition that fully captures the admin's request using exactly one supported rule type.",
    input_schema: {
      type: "object",
      properties: {
        key: {
          type: "string",
          description: "3-64 chars, lowercase letters / digits / hyphens.",
          pattern: "^[a-z0-9-]{3,64}$",
        },
        name: { type: "string", maxLength: 80 },
        description: { type: "string", maxLength: 500 },
        icon: {
          type: "string",
          description:
            "Lucide icon slug (one of: award, medal, crown, zap, flame, star, shield-check, shield, boxes, file-text, wrench, key-round, users). Default 'award'.",
        },
        category: {
          type: "string",
          description: "Short lowercase tag (e.g. tickets, time, tasks).",
          maxLength: 32,
        },
        ruleType: {
          type: "string",
          enum: BADGE_RULE_TYPES as readonly string[],
        },
        ruleConfig: {
          type: "object",
          description:
            "Only include the exact keys named for the chosen ruleType. Omit for ruleType='manual'.",
          additionalProperties: true,
        },
      },
      required: ["key", "name", "description", "icon", "category", "ruleType", "ruleConfig"],
    },
  },
  {
    name: "cannot_express",
    description:
      "Use when the admin's request cannot be captured by any of the supported rule types.",
    input_schema: {
      type: "object",
      properties: {
        reason: { type: "string", maxLength: 300 },
      },
      required: ["reason"],
    },
  },
] as const;

router.post("/badges/suggest", requireBadgeAdmin, async (req: AuthedRequest, res) => {
  await seed();
  const prompt = typeof req.body?.prompt === "string" ? req.body.prompt.trim() : "";
  if (!prompt) {
    res.status(400).json({ message: "prompt is required" });
    return;
  }
  if (prompt.length > 1000) {
    res.status(400).json({ message: "prompt is too long (max 1000 chars)" });
    return;
  }
  if (!isAnthropicConfigured()) {
    res.status(503).json({
      message: "AI assistant isn't configured on this server. Ask your admin to provision the Anthropic integration.",
    });
    return;
  }
  // Optional partial fields the admin has already typed — passed back to
  // the model so suggestions extend (not overwrite) what they're building.
  const partial = (req.body?.partial && typeof req.body.partial === "object")
    ? (req.body.partial as Record<string, unknown>)
    : {};
  const partialSummary = Object.entries(partial)
    .filter(([, v]) => v !== undefined && v !== null && v !== "")
    .map(([k, v]) => `  - ${k}: ${typeof v === "string" ? v : JSON.stringify(v)}`)
    .join("\n");

  const system = `You help an IT-services admin design auto-granted achievement badges for their employee portal.

${RULE_TYPE_DOCS}

Respond by calling exactly one tool: \`submit_badge\` if you can express the request with one of the supported rule types, or \`cannot_express\` otherwise. Never invent rule types or extra ruleConfig keys. Numeric thresholds should be reasonable integers (1-1000).${partialSummary ? `

The admin has already filled in some fields — keep these values unless they obviously contradict the prompt:
${partialSummary}` : ""}`;

  let toolName: string | null = null;
  let toolInput: Record<string, unknown> = {};
  try {
    const resp = await getAnthropic().messages.create({
      model: "claude-sonnet-4-5",
      max_tokens: 1024,
      system,
      tools: SUGGEST_TOOLS as unknown as Parameters<
        ReturnType<typeof getAnthropic>["messages"]["create"]
      >[0]["tools"],
      tool_choice: { type: "any" },
      messages: [{ role: "user", content: prompt }],
    });
    for (const block of resp.content) {
      if (block.type === "tool_use") {
        toolName = block.name;
        toolInput = (block.input ?? {}) as Record<string, unknown>;
        break;
      }
    }
  } catch (err) {
    req.log.warn({ err }, "badge_suggest_anthropic_failed");
    res.status(502).json({ message: "AI assistant is unavailable. Please try again." });
    return;
  }

  if (toolName === "cannot_express" || !toolName) {
    const reason = typeof toolInput.reason === "string" ? toolInput.reason : "";
    res.json({
      ok: false,
      explanation: reason || "That doesn't fit any of the supported rule types — try a different angle (tickets, clock-ins, SOP edits, etc.).",
    });
    return;
  }

  const ruleType = isBadgeRuleType(toolInput.ruleType)
    ? (toolInput.ruleType as BadgeRuleType)
    : null;
  if (!ruleType) {
    res.json({
      ok: false,
      explanation: "AI returned an unsupported rule type — try rephrasing.",
    });
    return;
  }
  const suggestion = {
    key:
      typeof toolInput.key === "string"
        ? toolInput.key.toLowerCase().replace(/[^a-z0-9-]/g, "-").slice(0, 64)
        : "",
    name: typeof toolInput.name === "string" ? toolInput.name.slice(0, 80) : "",
    description:
      typeof toolInput.description === "string" ? toolInput.description.slice(0, 500) : "",
    icon: typeof toolInput.icon === "string" && toolInput.icon ? toolInput.icon : "award",
    category:
      typeof toolInput.category === "string" && toolInput.category
        ? toolInput.category.toLowerCase()
        : "general",
    ruleType,
    ruleConfig:
      toolInput.ruleConfig && typeof toolInput.ruleConfig === "object"
        ? (toolInput.ruleConfig as Record<string, unknown>)
        : {},
  };
  res.json({
    ok: true,
    explanation: `Filled in a ${ruleType} rule. Review the form and tweak before saving.`,
    suggestion,
  });
});

router.get("/badges/audit", requireBadgeAdmin, async (req: AuthedRequest, res) => {
  await seed();
  const limit = Math.min(Math.max(Number(req.query.limit ?? 100), 1), 500);
  const r = await pool.query(
    `select bal.*, bd.name as badge_name,
            target.name as target_user_name,
            actor.name as actor_name
       from badge_audit_log bal
       left join badge_definitions bd on bd.key = bal.badge_key
       left join portal_users target on target.id = bal.user_id
       left join portal_users actor on actor.id = bal.actor_id
      order by bal.created_at desc
      limit $1`,
    [limit],
  );
  res.json(r.rows.map((row) => ({
    id: row.id,
    badgeKey: row.badge_key,
    badgeName: row.badge_name ?? row.badge_key,
    userId: row.user_id,
    userName: row.target_user_name,
    actorId: row.actor_id,
    actorName: row.actor_name,
    action: row.action,
    reason: row.reason ?? "",
    metadata: row.metadata ?? {},
    createdAt: iso(row.created_at) ?? today(),
  })));
});

router.get("/users/:userId/badges", async (req: AuthedRequest, res) => {
  await seed();
  const viewer = req.portalUser!;
  const targetUserId = String(req.params.userId);
  const isSelf = viewer.id === targetUserId;
  // Mirror profile visibility so private profiles don't leak badges.
  const [settings, override] = await Promise.all([
    getProfileSettings(),
    getUserProfileOverride(targetUserId),
  ]);
  const visibility = isProfileVisibleToViewer({
    viewerId: viewer.id, viewerRole: viewer.role, targetUserId,
    globalEnabled: settings.enabled, override,
  });
  if (!visibility.visible) {
    res.status(403).json({ message: "Profile is not publicly visible", reason: visibility.reason });
    return;
  }
  // Hidden badges only visible to self + super_admin/admin (privacy, not perm).
  const canSeeHidden = isSelf || viewer.role === "super_admin" || viewer.role === "admin";
  const r = await pool.query<UserBadgeRow>(
    `${USER_BADGE_SELECT} where ub.user_id = $1 order by ub.earned_at desc`,
    [targetUserId],
  );
  const items = r.rows
    .filter((row) => canSeeHidden || !row.hidden)
    .map(userBadgeDto);
  res.json(items);
});

router.post("/users/:userId/badges/:badgeKey/award", requireBadgeAdmin, async (req: AuthedRequest, res) => {
  await seed();
  const actor = req.portalUser!;
  const targetUserId = String(req.params.userId);
  const badgeKey = String(req.params.badgeKey);
  const reason = typeof req.body?.reason === "string" ? req.body.reason.slice(0, 500) : "";
  const def = await pool.query<BadgeDefinitionRow>("select * from badge_definitions where key = $1", [badgeKey]);
  if (!def.rows[0]) { res.status(404).json({ message: "Badge not found" }); return; }
  const userCheck = await pool.query("select 1 from portal_users where id = $1", [targetUserId]);
  if (userCheck.rowCount === 0) { res.status(404).json({ message: "User not found" }); return; }
  const granted = await grantBadge({ userId: targetUserId, badgeKey, source: "manual", actorId: actor.id, reason });
  if (!granted) { res.status(409).json({ message: "User already has this badge" }); return; }
  await audit(actor.id, "badge_award", "badge", badgeKey, `${actor.name} awarded badge "${def.rows[0].name}" to user ${targetUserId}`, { reason });
  const fresh = await pool.query<UserBadgeRow>(
    `${USER_BADGE_SELECT} where ub.user_id = $1 and ub.badge_key = $2`,
    [targetUserId, badgeKey],
  );
  res.status(201).json(userBadgeDto(fresh.rows[0]));
});

router.post("/users/:userId/badges/:badgeKey/revoke", requireBadgeAdmin, async (req: AuthedRequest, res) => {
  await seed();
  const actor = req.portalUser!;
  const targetUserId = String(req.params.userId);
  const badgeKey = String(req.params.badgeKey);
  const reason = typeof req.body?.reason === "string" ? req.body.reason.slice(0, 500) : "";
  const removed = await pool.query("delete from user_badges where user_id = $1 and badge_key = $2 returning id", [targetUserId, badgeKey]);
  if (removed.rowCount === 0) { res.status(404).json({ message: "User does not have this badge" }); return; }
  await pool.query(
    `insert into badge_audit_log (id, badge_key, user_id, actor_id, action, reason, metadata)
     values ($1, $2, $3, $4, 'revoked', $5, '{}'::jsonb)`,
    [id("bal"), badgeKey, targetUserId, actor.id, reason],
  );
  await audit(actor.id, "badge_revoke", "badge", badgeKey, `${actor.name} revoked badge "${badgeKey}" from user ${targetUserId}`, { reason });
  res.status(204).end();
});

router.patch("/users/:userId/badges/:badgeKey", async (req: AuthedRequest, res) => {
  await seed();
  const viewer = req.portalUser!;
  const targetUserId = String(req.params.userId);
  const badgeKey = String(req.params.badgeKey);
  const isSelf = viewer.id === targetUserId;
  const isAdminLike = viewer.role === "super_admin" || viewer.role === "admin";
  if (!isSelf && !isAdminLike) { res.status(403).json({ message: "Forbidden" }); return; }
  // Self-edit gated by `canEditOwn`; admin/super_admin bypass.
  if (isSelf && !isAdminLike) {
    const rolePerms = await getRoleProfilePerms();
    if (!rolePerms[viewer.role]?.canEditOwn) {
      res.status(403).json({ message: "Your role can't change badge visibility" });
      return;
    }
  }
  if (typeof req.body?.hidden !== "boolean") { res.status(400).json({ message: "hidden boolean required" }); return; }
  const hidden = !!req.body.hidden;
  const updated = await pool.query(
    "update user_badges set hidden = $1 where user_id = $2 and badge_key = $3 returning id",
    [hidden, targetUserId, badgeKey],
  );
  if (updated.rowCount === 0) { res.status(404).json({ message: "Badge not earned" }); return; }
  await pool.query(
    `insert into badge_audit_log (id, badge_key, user_id, actor_id, action, reason, metadata)
     values ($1, $2, $3, $4, $5, '', '{}'::jsonb)`,
    [id("bal"), badgeKey, targetUserId, viewer.id, hidden ? "hidden" : "shown"],
  );
  const fresh = await pool.query<UserBadgeRow>(
    `${USER_BADGE_SELECT} where ub.user_id = $1 and ub.badge_key = $2`,
    [targetUserId, badgeKey],
  );
  res.json(userBadgeDto(fresh.rows[0]));
});

router.get("/users/:userId/badges/history", async (req: AuthedRequest, res) => {
  await seed();
  // Read-only history: self/admin/super_admin/manager.
  const viewer = req.portalUser!;
  const targetUserId = String(req.params.userId);
  const isSelf = viewer.id === targetUserId;
  const isPrivileged =
    viewer.role === "super_admin" || viewer.role === "admin" || viewer.role === "manager";
  if (!isSelf && !isPrivileged) {
    res.status(403).json({ message: "Forbidden" });
    return;
  }
  const limit = Math.min(Math.max(Number(req.query.limit ?? 100), 1), 500);
  const r = await pool.query(
    `select bal.*, bd.name as badge_name, actor.name as actor_name
       from badge_audit_log bal
       left join badge_definitions bd on bd.key = bal.badge_key
       left join portal_users actor on actor.id = bal.actor_id
      where bal.user_id = $1
      order by bal.created_at desc
      limit $2`,
    [targetUserId, limit],
  );
  res.json(r.rows.map((row) => ({
    id: row.id,
    badgeKey: row.badge_key,
    badgeName: row.badge_name ?? row.badge_key,
    actorId: row.actor_id,
    actorName: row.actor_name,
    action: row.action,
    reason: row.reason ?? "",
    metadata: row.metadata ?? {},
    createdAt: iso(row.created_at) ?? today(),
  })));
});

// Wipe a user's badge audit history. badge_admin only (super_admin / admin).
// This deletes only the per-user audit trail in badge_audit_log; it does NOT
// revoke earned badges (use the revoke endpoint for that). The wipe itself is
// recorded in the global audit() log so the action is traceable.
router.delete("/users/:userId/badges/history", requireBadgeAdmin, async (req: AuthedRequest, res) => {
  await seed();
  const actor = req.portalUser!;
  const targetUserId = String(req.params.userId);
  const removed = await pool.query(
    "delete from badge_audit_log where user_id = $1",
    [targetUserId],
  );
  await audit(
    actor.id,
    "badge_history_wipe",
    "user",
    targetUserId,
    `${actor.name} wiped badge history for user ${targetUserId}`,
    { removed: removed.rowCount ?? 0 },
  );
  res.json({ removed: removed.rowCount ?? 0 });
});

// ============================================================
// Leaderboards (Task #63)
// ============================================================

type LeaderboardCategoryKey =
  | "ticketsClosed"
  | "fastestResolution"
  | "mostHoursWorked"
  | "bestFirstResponse"
  | "mostTasksCompleted"
  | "mostAssetsManaged"
  | "mostImproved"
  | "customerSatisfaction";

type LeaderboardCategoryMeta = {
  key: LeaderboardCategoryKey;
  name: string;
  description: string;
  unit: string;
  // 'desc' = higher is better; 'asc' = lower is better.
  direction: "desc" | "asc";
};

const LEADERBOARD_CATEGORIES: LeaderboardCategoryMeta[] = [
  { key: "ticketsClosed", name: "Most tickets closed", description: "Tickets resolved during the period.", unit: "tickets", direction: "desc" },
  { key: "fastestResolution", name: "Fastest resolution", description: "Average resolution time on tickets closed in the period.", unit: "h", direction: "asc" },
  { key: "mostHoursWorked", name: "Most hours worked", description: "Total hours clocked in.", unit: "h", direction: "desc" },
  { key: "bestFirstResponse", name: "Best first response", description: "Average hours to first reply on assigned tickets.", unit: "h", direction: "asc" },
  { key: "mostTasksCompleted", name: "Most recurring tasks completed", description: "Recurring/maintenance tasks marked completed during the period.", unit: "tasks", direction: "desc" },
  { key: "mostAssetsManaged", name: "Most assets managed", description: "Number of assets currently assigned to the user.", unit: "assets", direction: "desc" },
  { key: "mostImproved", name: "Most improved", description: "Tickets-closed % change vs the previous equal-length period.", unit: "%", direction: "desc" },
  { key: "customerSatisfaction", name: "Customer satisfaction", description: "Average CSAT score across resolved tickets.", unit: "score", direction: "desc" },
];

type LeaderboardCategorySettings = { enabled: boolean; sensitive: boolean };
type LeaderboardSettings = {
  enabled: boolean;
  managerScopeOnlyTeam: boolean;
  categories: Record<LeaderboardCategoryKey, LeaderboardCategorySettings>;
};

function defaultLeaderboardSettings(): LeaderboardSettings {
  const categories = {} as Record<LeaderboardCategoryKey, LeaderboardCategorySettings>;
  for (const cat of LEADERBOARD_CATEGORIES) {
    categories[cat.key] = { enabled: true, sensitive: false };
  }
  return { enabled: true, managerScopeOnlyTeam: true, categories };
}

async function getLeaderboardSettings(): Promise<LeaderboardSettings> {
  const r = await pool.query<{ value: Record<string, unknown> }>(
    "select value from system_settings where key = 'leaderboards'",
  );
  const def = defaultLeaderboardSettings();
  const stored = r.rows[0]?.value ?? {};
  const merged: LeaderboardSettings = {
    enabled: typeof stored.enabled === "boolean" ? stored.enabled : def.enabled,
    managerScopeOnlyTeam:
      typeof stored.managerScopeOnlyTeam === "boolean" ? stored.managerScopeOnlyTeam : def.managerScopeOnlyTeam,
    categories: { ...def.categories },
  };
  const storedCats = (stored.categories as Record<string, Partial<LeaderboardCategorySettings>> | undefined) ?? {};
  for (const cat of LEADERBOARD_CATEGORIES) {
    const s = storedCats[cat.key];
    if (s) {
      merged.categories[cat.key] = {
        enabled: typeof s.enabled === "boolean" ? s.enabled : merged.categories[cat.key].enabled,
        sensitive: typeof s.sensitive === "boolean" ? s.sensitive : merged.categories[cat.key].sensitive,
      };
    }
  }
  return merged;
}

async function saveLeaderboardSettings(next: LeaderboardSettings): Promise<void> {
  await pool.query(
    `insert into system_settings (key, value, updated_at) values ('leaderboards', $1::jsonb, now())
       on conflict (company_id, key) do update set value = excluded.value, updated_at = now()`,
    [JSON.stringify(next)],
  );
}

type PeriodKey = "daily" | "weekly" | "monthly" | "quarterly" | "yearly" | "custom";

function resolvePeriodRange(period: PeriodKey, fromQ: string | null, toQ: string | null): { from: Date; to: Date } {
  const now = new Date();
  if (period === "custom" && fromQ && toQ) {
    const f = new Date(fromQ);
    let t = new Date(toQ);
    if (!isNaN(f.getTime()) && !isNaN(t.getTime()) && f <= t) {
      // Date-only "to" (no time component) is treated as inclusive end-of-day:
      // bump to the next day midnight so the half-open `< to` query covers it.
      if (
        t.getUTCHours() === 0 && t.getUTCMinutes() === 0 &&
        t.getUTCSeconds() === 0 && t.getUTCMilliseconds() === 0
      ) {
        t = new Date(t.getTime() + 24 * 60 * 60 * 1000);
      }
      return { from: f, to: t };
    }
  }
  const to = now;
  const from = new Date(now);
  if (period === "daily") from.setUTCDate(from.getUTCDate() - 1);
  else if (period === "weekly") from.setUTCDate(from.getUTCDate() - 7);
  else if (period === "monthly") from.setUTCMonth(from.getUTCMonth() - 1);
  else if (period === "quarterly") from.setUTCMonth(from.getUTCMonth() - 3);
  else if (period === "yearly") from.setUTCFullYear(from.getUTCFullYear() - 1);
  else from.setUTCMonth(from.getUTCMonth() - 1);
  return { from, to };
}

function previousPeriodRange(from: Date, to: Date): { from: Date; to: Date } {
  const span = to.getTime() - from.getTime();
  return { from: new Date(from.getTime() - span), to: new Date(from.getTime()) };
}

// Returns the user IDs eligible to be ranked for the given viewer.
// Server-side enforcement of: role-level "can appear on leaderboard",
// per-user opt-out, role/department/team filters, and manager scope.
async function eligibleUserIds(
  viewer: PortalUser,
  settings: LeaderboardSettings,
  filters: { role?: string | null; department?: string | null; team?: string | null },
): Promise<{ ids: string[]; users: Map<string, { id: string; name: string; role: string; department: string; avatarUrl: string | null }> }> {
  const conditions: string[] = ["pu.status = 'active'", "rpp.can_appear_on_leaderboard = true"];
  const params: unknown[] = [];
  if (filters.role) { params.push(filters.role); conditions.push(`pu.role = $${params.length}::portal_role`); }
  if (filters.department) { params.push(filters.department); conditions.push(`pu.department = $${params.length}`); }
  if (filters.team) { params.push(filters.team); conditions.push(`pu.manager_id = $${params.length}`); }
  if (settings.managerScopeOnlyTeam && viewer.role === "manager") {
    params.push(viewer.id);
    conditions.push(`(pu.manager_id = $${params.length} or pu.id = $${params.length})`);
  }
  const sql = `
    select pu.id, pu.name, pu.role, pu.department, pu.avatar_url
      from portal_users pu
      join role_profile_permissions rpp on rpp.role = pu.role::text
     where ${conditions.join(" and ")}
       and pu.id not in (select user_id from leaderboard_excluded_users)
  `;
  const r = await pool.query<{ id: string; name: string; role: string; department: string; avatar_url: string | null }>(sql, params);
  const users = new Map<string, { id: string; name: string; role: string; department: string; avatarUrl: string | null }>();
  for (const row of r.rows) {
    users.set(row.id, { id: row.id, name: row.name, role: row.role, department: row.department, avatarUrl: row.avatar_url });
  }
  return { ids: r.rows.map((r) => r.id), users };
}

type RawScore = { userId: string; value: number };

async function scoreTicketsClosed(userIds: string[], from: Date, to: Date): Promise<RawScore[]> {
  if (userIds.length === 0) return [];
  const r = await pool.query<{ user_id: string; value: string }>(
    `select assigned_to_id as user_id, count(*)::int as value
       from tickets
      where assigned_to_id = any($1::text[]) and resolved_at is not null
        and resolved_at >= $2 and resolved_at < $3
      group by 1`,
    [userIds, from, to],
  );
  return r.rows.map((row) => ({ userId: row.user_id, value: Number(row.value) }));
}

async function scoreFastestResolution(userIds: string[], from: Date, to: Date): Promise<RawScore[]> {
  if (userIds.length === 0) return [];
  // Require at least 3 closed tickets so a single one-off win can't dominate.
  const r = await pool.query<{ user_id: string; value: string }>(
    `select assigned_to_id as user_id,
            round(avg(extract(epoch from (resolved_at - created_at)) / 3600.0)::numeric, 2) as value
       from tickets
      where assigned_to_id = any($1::text[]) and resolved_at is not null
        and resolved_at >= $2 and resolved_at < $3
      group by 1
     having count(*) >= 3`,
    [userIds, from, to],
  );
  return r.rows.map((row) => ({ userId: row.user_id, value: Number(row.value) }));
}

async function scoreHoursWorked(userIds: string[], from: Date, to: Date): Promise<RawScore[]> {
  if (userIds.length === 0) return [];
  const r = await pool.query<{ user_id: string; value: string }>(
    `select user_id,
            round(sum(extract(epoch from (coalesce(clock_out_at, clock_in_at) - clock_in_at)) / 3600.0)::numeric, 2) as value
       from time_entries
      where user_id = any($1::text[])
        and clock_in_at >= $2 and clock_in_at < $3
      group by 1`,
    [userIds, from, to],
  );
  return r.rows.map((row) => ({ userId: row.user_id, value: Number(row.value) }));
}

async function scoreBestFirstResponse(userIds: string[], from: Date, to: Date): Promise<RawScore[]> {
  if (userIds.length === 0) return [];
  // Reuse the same first-response shape used by the trends endpoint.
  const r = await pool.query<{ user_id: string; value: string }>(
    `select t.assigned_to_id as user_id,
            round(avg(extract(epoch from (fc.first_at - t.created_at)) / 3600.0)::numeric, 2) as value
       from tickets t
       join lateral (
         select min(created_at) as first_at
           from ticket_comments
          where ticket_id = t.id and author_id = t.assigned_to_id and created_at >= t.created_at
       ) fc on fc.first_at is not null
      where t.assigned_to_id = any($1::text[])
        and t.created_at >= $2 and t.created_at < $3
      group by 1
     having count(*) >= 3`,
    [userIds, from, to],
  );
  return r.rows.map((row) => ({ userId: row.user_id, value: Number(row.value) }));
}

async function scoreTasksCompleted(userIds: string[], from: Date, to: Date): Promise<RawScore[]> {
  if (userIds.length === 0) return [];
  const r = await pool.query<{ user_id: string; value: string }>(
    `select assigned_to_id as user_id, count(*)::int as value
       from tasks
      where assigned_to_id = any($1::text[]) and status = 'Completed'
        and recurring = true
        and updated_at >= $2 and updated_at < $3
      group by 1`,
    [userIds, from, to],
  );
  return r.rows.map((row) => ({ userId: row.user_id, value: Number(row.value) }));
}

async function scoreAssetsManaged(userIds: string[]): Promise<RawScore[]> {
  if (userIds.length === 0) return [];
  // Point-in-time snapshot — assets table doesn't track per-period assignment
  // history, so this is the count currently assigned to the user.
  const r = await pool.query<{ user_id: string; value: string }>(
    `select assigned_user_id as user_id, count(*)::int as value
       from assets
      where assigned_user_id = any($1::text[])
      group by 1`,
    [userIds],
  );
  return r.rows.map((row) => ({ userId: row.user_id, value: Number(row.value) }));
}

async function scoreMostImproved(userIds: string[], from: Date, to: Date): Promise<RawScore[]> {
  if (userIds.length === 0) return [];
  const prev = previousPeriodRange(from, to);
  const [curr, prior] = await Promise.all([
    scoreTicketsClosed(userIds, from, to),
    scoreTicketsClosed(userIds, prev.from, prev.to),
  ]);
  const priorMap = new Map(prior.map((s) => [s.userId, s.value]));
  const out: RawScore[] = [];
  for (const c of curr) {
    const p = priorMap.get(c.userId) ?? 0;
    if (p === 0 && c.value === 0) continue;
    // Use absolute delta when there's no baseline so brand-new contributors
    // surface at all, otherwise straight percentage change.
    const delta = p === 0 ? c.value * 100 : ((c.value - p) / p) * 100;
    out.push({ userId: c.userId, value: Math.round(delta * 10) / 10 });
  }
  return out;
}

function rankCategory(meta: LeaderboardCategoryMeta, scores: RawScore[], topN = 10): RawScore[] {
  const sorted = [...scores].sort((a, b) =>
    meta.direction === "desc" ? b.value - a.value : a.value - b.value,
  );
  return sorted.slice(0, topN);
}

const requireLeaderboardAdmin = (req: AuthedRequest, res: Response, next: NextFunction) => {
  const role = req.portalUser?.role;
  if (role !== "super_admin" && role !== "admin") {
    res.status(403).json({ message: "Forbidden" });
    return;
  }
  next();
};

router.get("/leaderboards", requirePermissionDb("leaderboards", "view"), async (req: AuthedRequest, res) => {
  await seed();
  const viewer = req.portalUser!;
  const settings = await getLeaderboardSettings();
  if (!settings.enabled) {
    res.json({
      enabled: false,
      period: "monthly",
      from: new Date().toISOString(),
      to: new Date().toISOString(),
      scope: { role: null, department: null, team: null, managerOnlyTeam: settings.managerScopeOnlyTeam && viewer.role === "manager" },
      categories: [],
    });
    return;
  }

  const periodRaw = String(req.query.period ?? "monthly");
  const period: PeriodKey = (["daily", "weekly", "monthly", "quarterly", "yearly", "custom"] as PeriodKey[]).includes(
    periodRaw as PeriodKey,
  )
    ? (periodRaw as PeriodKey)
    : "monthly";
  const fromQ = req.query.from ? String(req.query.from) : null;
  const toQ = req.query.to ? String(req.query.to) : null;
  const { from, to } = resolvePeriodRange(period, fromQ, toQ);

  const filters = {
    role: req.query.role ? String(req.query.role) : null,
    department: req.query.department ? String(req.query.department) : null,
    team: req.query.team ? String(req.query.team) : null,
  };

  const { ids, users } = await eligibleUserIds(viewer, settings, filters);
  const isAdminLike = viewer.role === "super_admin" || viewer.role === "admin";

  const out: {
    key: LeaderboardCategoryKey;
    name: string;
    description: string;
    unit: string;
    direction: "desc" | "asc";
    sensitive: boolean;
    noData: boolean;
    entries: { rank: number; userId: string; userName: string; role: string; department: string; avatarUrl: string | null; value: number }[];
  }[] = [];

  for (const cat of LEADERBOARD_CATEGORIES) {
    const cfg = settings.categories[cat.key];
    if (!cfg.enabled) continue;
    if (cfg.sensitive && !isAdminLike) continue;

    let scores: RawScore[];
    if (cat.key === "ticketsClosed") scores = await scoreTicketsClosed(ids, from, to);
    else if (cat.key === "fastestResolution") scores = await scoreFastestResolution(ids, from, to);
    else if (cat.key === "mostHoursWorked") scores = await scoreHoursWorked(ids, from, to);
    else if (cat.key === "bestFirstResponse") scores = await scoreBestFirstResponse(ids, from, to);
    else if (cat.key === "mostTasksCompleted") scores = await scoreTasksCompleted(ids, from, to);
    else if (cat.key === "mostAssetsManaged") scores = await scoreAssetsManaged(ids);
    else if (cat.key === "mostImproved") scores = await scoreMostImproved(ids, from, to);
    // customerSatisfaction: wired up but stays empty until a CSAT data source
    // exists; the frontend renders a "no data" state for empty categories.
    else scores = [];

    const ranked = rankCategory(cat, scores);
    out.push({
      key: cat.key,
      name: cat.name,
      description: cat.description,
      unit: cat.unit,
      direction: cat.direction,
      sensitive: cfg.sensitive,
      noData: ranked.length === 0,
      entries: ranked.map((s, i) => {
        const u = users.get(s.userId);
        return {
          rank: i + 1,
          userId: s.userId,
          userName: u?.name ?? "(unknown)",
          role: u?.role ?? "",
          department: u?.department ?? "",
          avatarUrl: u?.avatarUrl ?? null,
          value: s.value,
        };
      }),
    });
  }

  res.json({
    enabled: true,
    period,
    from: from.toISOString(),
    to: to.toISOString(),
    scope: {
      role: filters.role,
      department: filters.department,
      team: filters.team,
      managerOnlyTeam: settings.managerScopeOnlyTeam && viewer.role === "manager",
    },
    categories: out,
  });
});

router.get("/leaderboards/admin/settings", requireLeaderboardAdmin, async (_req: AuthedRequest, res) => {
  await seed();
  const settings = await getLeaderboardSettings();
  res.json({
    settings,
    catalog: LEADERBOARD_CATEGORIES.map((c) => ({
      key: c.key,
      name: c.name,
      description: c.description,
      unit: c.unit,
      direction: c.direction,
    })),
  });
});

router.patch("/leaderboards/admin/settings", requireLeaderboardAdmin, async (req: AuthedRequest, res) => {
  await seed();
  const actor = req.portalUser!;
  const current = await getLeaderboardSettings();
  const body = (req.body ?? {}) as Partial<LeaderboardSettings>;
  const next: LeaderboardSettings = {
    enabled: typeof body.enabled === "boolean" ? body.enabled : current.enabled,
    managerScopeOnlyTeam:
      typeof body.managerScopeOnlyTeam === "boolean" ? body.managerScopeOnlyTeam : current.managerScopeOnlyTeam,
    categories: { ...current.categories },
  };
  const incoming = (body.categories ?? {}) as Record<string, Partial<LeaderboardCategorySettings>>;
  for (const cat of LEADERBOARD_CATEGORIES) {
    const patch = incoming[cat.key];
    if (!patch) continue;
    next.categories[cat.key] = {
      enabled: typeof patch.enabled === "boolean" ? patch.enabled : current.categories[cat.key].enabled,
      sensitive: typeof patch.sensitive === "boolean" ? patch.sensitive : current.categories[cat.key].sensitive,
    };
  }
  await saveLeaderboardSettings(next);
  await audit(actor.id, "leaderboard_settings_update", "leaderboard", "settings", `${actor.name} updated leaderboard settings`);
  res.json(next);
});

router.get("/leaderboards/admin/exclusions", requireLeaderboardAdmin, async (_req: AuthedRequest, res) => {
  await seed();
  const r = await pool.query<{
    user_id: string;
    excluded_by_id: string | null;
    reason: string;
    created_at: Date;
    user_name: string;
    user_role: string;
    actor_name: string | null;
  }>(
    `select e.user_id, e.excluded_by_id, e.reason, e.created_at,
            pu.name as user_name, pu.role as user_role,
            actor.name as actor_name
       from leaderboard_excluded_users e
       left join portal_users pu on pu.id = e.user_id
       left join portal_users actor on actor.id = e.excluded_by_id
      order by e.created_at desc`,
  );
  res.json(r.rows.map((row) => ({
    userId: row.user_id,
    userName: row.user_name ?? "(removed user)",
    userRole: row.user_role ?? "",
    excludedById: row.excluded_by_id,
    excludedByName: row.actor_name,
    reason: row.reason ?? "",
    createdAt: iso(row.created_at) ?? today(),
  })));
});

router.post("/leaderboards/admin/exclusions", requireLeaderboardAdmin, async (req: AuthedRequest, res) => {
  await seed();
  const actor = req.portalUser!;
  const userId = String(req.body?.userId ?? "").trim();
  const reason = String(req.body?.reason ?? "");
  if (!userId) { res.status(400).json({ message: "userId is required" }); return; }
  const exists = await pool.query<{ id: string; name: string }>("select id, name from portal_users where id = $1", [userId]);
  if (!exists.rows[0]) { res.status(404).json({ message: "User not found" }); return; }
  await pool.query(
    `insert into leaderboard_excluded_users (user_id, excluded_by_id, reason)
     values ($1,$2,$3)
     on conflict (user_id) do update set excluded_by_id = excluded.excluded_by_id, reason = excluded.reason, created_at = now()`,
    [userId, actor.id, reason],
  );
  await audit(actor.id, "leaderboard_exclude", "leaderboard", userId, `${actor.name} excluded ${exists.rows[0].name} from leaderboards`);
  res.status(201).json({ userId, reason });
});

router.delete("/leaderboards/admin/exclusions/:userId", requireLeaderboardAdmin, async (req: AuthedRequest, res) => {
  await seed();
  const actor = req.portalUser!;
  const userId = String(req.params.userId);
  const r = await pool.query("delete from leaderboard_excluded_users where user_id = $1", [userId]);
  if ((r.rowCount ?? 0) > 0) {
    await audit(actor.id, "leaderboard_unexclude", "leaderboard", userId, `${actor.name} re-included a user on leaderboards`);
  }
  res.status(204).end();
});

export default router;
