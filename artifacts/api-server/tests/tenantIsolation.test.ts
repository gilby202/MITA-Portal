// Multi-tenant isolation suite (Task #148).
//
// Goals proven here:
//
//   (a) Two seeded companies + admin users. Rows created via the public HTTP
//       API in tenant A are invisible to tenant B from BOTH the API surface
//       and direct DB reads (via withTenantContext, the same RLS-scoped path
//       request handlers use).
//
//   (b) The background-job code paths — runDueRecurringRules and
//       runNotificationSweeps — stamp the BEFORE INSERT trigger's GUC-derived
//       company_id correctly: A's recurring rule produces a task in A only,
//       A's stale clock-in produces a notification in A only, and the same
//       for B. No cross-tenant bleed in either direction.
//
//   (c) A row-level failure injected mid-sweep does NOT abort the rest of
//       the sweep, AND notification_sweep_status (the singleton bookkeeping
//       row) still advances total_runs / last_run_at. Same property is
//       verified for runDueRecurringRules: one rule's failure does not stop
//       other rules from generating tasks.
//
//   (d) The accompanying GitHub Actions workflow runs this suite on PRs and
//       blocks merges on failure (see .github/workflows/tenant-isolation.yml).
//
// The suite uses the strictly-guarded test auth bypass (PORTAL_TEST_AUTH_BYPASS
// + non-production NODE_ENV) so requests can act as a seeded portal user
// without standing up real Clerk sessions.

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { pool } from "@workspace/db";

// IMPORTANT: set the bypass flag BEFORE importing app/portal so the module
// load doesn't capture a stale value of process.env. The flag is also re-read
// on every request inside readTestBypassUserId, so this is mostly defensive.
process.env.PORTAL_TEST_AUTH_BYPASS = "1";
if (!process.env.NODE_ENV) process.env.NODE_ENV = "test";
assert.notStrictEqual(process.env.NODE_ENV, "production", "tenant isolation suite must not run with NODE_ENV=production");

const { default: app } = await import("../src/app");
const {
  bootstrap,
  withAdminContext,
  withTenantContext,
  seedCompanyDefaults,
  runDueRecurringRules,
  runNotificationSweeps,
} = await import("../src/routes/portal");

// ────────────────────────────────────────────────────────────────────────
// Test scaffolding
// ────────────────────────────────────────────────────────────────────────

const RUN_ID = `iso${Date.now()}${Math.floor(Math.random() * 1e6)}`;
const COMPANY_A = `co-${RUN_ID}-a`;
const COMPANY_B = `co-${RUN_ID}-b`;
const CODE_A = `ISO${RUN_ID.slice(-5).toUpperCase()}A`;
const CODE_B = `ISO${RUN_ID.slice(-5).toUpperCase()}B`;
const ADMIN_A = `u-${RUN_ID}-a`;
const ADMIN_B = `u-${RUN_ID}-b`;

let server: Server;
let baseUrl = "";

type ApiResponse<T = unknown> = { status: number; body: T };

async function api<T = unknown>(
  path: string,
  opts: { method?: string; userId?: string; body?: unknown } = {},
): Promise<ApiResponse<T>> {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (opts.userId) headers["x-test-portal-user-id"] = opts.userId;
  const res = await fetch(`${baseUrl}/api${path}`, {
    method: opts.method ?? "GET",
    headers,
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
  });
  const text = await res.text();
  let parsed: unknown = text;
  try { parsed = JSON.parse(text); } catch { /* keep text */ }
  return { status: res.status, body: parsed as T };
}

function futureIsoDate(daysAhead: number): string {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() + daysAhead);
  return d.toISOString();
}

// ────────────────────────────────────────────────────────────────────────
// Setup: bootstrap → start server → trigger seed() → seed two tenants
// ────────────────────────────────────────────────────────────────────────

before(async () => {
  await pool.query("select 1");

  // bootstrap creates the portal_app role that withTenantContext / withAdminContext
  // switch to (postgres superuser bypasses RLS, so we can't use it for these tests).
  await bootstrap();

  // Boot the Express app on an ephemeral port. The first /api/* request triggers
  // currentUser → seed() which runs all migrations (TENANT_TABLES, _set_company_id
  // trigger, RLS policies). We need the schema in place before withAdminContext
  // can insert portal_users with explicit company_id.
  await new Promise<void>((resolve, reject) => {
    server = app.listen(0, (err?: Error) => (err ? reject(err) : resolve()));
  });
  const addr = server.address() as AddressInfo;
  baseUrl = `http://127.0.0.1:${addr.port}`;

  // Warmup: any /api/* request behind currentUser triggers seed(). We use
  // /api/me — we don't care about the response body, only that seed has run.
  await api("/me");

  // Seed two distinct companies + a super_admin owner per tenant. The trigger
  // requires either GUC or explicit company_id; withAdminContext sets admin_mode
  // (no GUC) and lets us pass company_id explicitly.
  await withAdminContext(async () => {
    await pool.query(
      `insert into companies (id, name, code, is_active) values
         ($1, $2, $3, true), ($4, $5, $6, true)
       on conflict (id) do nothing`,
      [COMPANY_A, `${COMPANY_A} test co`, CODE_A, COMPANY_B, `${COMPANY_B} test co`, CODE_B],
    );
    for (const [userId, companyId] of [[ADMIN_A, COMPANY_A], [ADMIN_B, COMPANY_B]] as const) {
      await pool.query(
        `insert into portal_users (id, name, email, role, department, status, company_id)
         values ($1, $2, $3, 'super_admin', 'Test', 'active', $4)
         on conflict (id) do nothing`,
        [userId, `Admin ${userId}`, `${userId}@example.test`, companyId],
      );
    }
  });

  await seedCompanyDefaults(COMPANY_A);
  await seedCompanyDefaults(COMPANY_B);
});

after(async () => {
  // Drop test-only constraints in case a failed assertion left them around.
  await pool.query("alter table notifications drop constraint if exists tenant_iso_notif_check").catch(() => undefined);
  await pool.query("alter table tasks drop constraint if exists tenant_iso_tasks_check").catch(() => undefined);

  if (server) await new Promise<void>((resolve) => server.close(() => resolve()));

  // Cleanup. company_id-scoped DELETEs reach across both companies in one
  // pass via admin_mode. Order matters where FKs (or the absence of cascades)
  // exist, but RLS does NOT block these because admin_mode='true' bypasses
  // the policy entirely.
  await withAdminContext(async () => {
    for (const co of [COMPANY_A, COMPANY_B]) {
      const cleanupTables = [
        "notifications",
        "tasks",
        "recurring_rules",
        "time_entries",
        "ticket_comments",
        "ticket_work_sessions",
        "tickets",
        "client_notes",
        "client_contacts",
        "vault_items",
        "clients",
        "sla_levels",
        "system_settings",
        "app_settings",
        "role_profile_permissions",
        "badge_definitions",
        "checklist_templates",
        "checklist_template_settings",
        "checklist_default_templates",
        "checklist_default_settings",
        "pto_policies",
        "pto_requests",
        "user_schedules",
        "activity_logs",
        "profile_audit_log",
        "user_profile_overrides",
        "notification_preferences",
        "portal_users",
      ];
      for (const tbl of cleanupTables) {
        await pool.query(`delete from ${tbl} where company_id = $1`, [co]).catch(() => undefined);
      }
      await pool.query(`delete from companies where id = $1`, [co]).catch(() => undefined);
    }
  });
});

// ────────────────────────────────────────────────────────────────────────
// (a) Cross-tenant API + DB invisibility
// ────────────────────────────────────────────────────────────────────────

test("(a) API-created rows in tenant A are invisible to tenant B via API and via direct DB reads", async () => {
  // Each tenant creates a uniquely-named client via the public POST /clients.
  const clientNameA = `Client-A-${RUN_ID}`;
  const clientNameB = `Client-B-${RUN_ID}`;

  const createA = await api<{ id: string }>("/clients", {
    method: "POST",
    userId: ADMIN_A,
    body: {
      businessName: clientNameA,
      mainContactFirst: "First",
      mainContactLast: "Last",
      phone: "555-0101",
      email: `a-${RUN_ID}@example.test`,
      address: "1 A St",
      tags: [],
    },
  });
  assert.strictEqual(createA.status, 201, `tenant A POST /clients failed: ${JSON.stringify(createA)}`);
  const clientIdA = createA.body.id;
  assert.ok(clientIdA, "tenant A client id missing");

  const createB = await api<{ id: string }>("/clients", {
    method: "POST",
    userId: ADMIN_B,
    body: {
      businessName: clientNameB,
      mainContactFirst: "First",
      mainContactLast: "Last",
      phone: "555-0102",
      email: `b-${RUN_ID}@example.test`,
      address: "1 B St",
      tags: [],
    },
  });
  assert.strictEqual(createB.status, 201, `tenant B POST /clients failed: ${JSON.stringify(createB)}`);
  const clientIdB = createB.body.id;
  assert.ok(clientIdB, "tenant B client id missing");
  assert.notStrictEqual(clientIdA, clientIdB);

  // API listings: each tenant must see only its own client.
  const listA = await api<Array<{ id: string; businessName?: string }>>("/clients", { userId: ADMIN_A });
  assert.strictEqual(listA.status, 200);
  const idsInA = new Set((listA.body ?? []).map((c) => c.id));
  assert.ok(idsInA.has(clientIdA), "tenant A list missing its own client");
  assert.ok(!idsInA.has(clientIdB), "tenant A list LEAKED tenant B's client");

  const listB = await api<Array<{ id: string }>>("/clients", { userId: ADMIN_B });
  assert.strictEqual(listB.status, 200);
  const idsInB = new Set((listB.body ?? []).map((c) => c.id));
  assert.ok(idsInB.has(clientIdB), "tenant B list missing its own client");
  assert.ok(!idsInB.has(clientIdA), "tenant B list LEAKED tenant A's client");

  // Direct GET-by-id across tenants must 404 (RLS hides the row entirely).
  const aReadsB = await api(`/clients/${clientIdB}`, { userId: ADMIN_A });
  assert.strictEqual(aReadsB.status, 404, "tenant A could read tenant B's client by id");
  const bReadsA = await api(`/clients/${clientIdA}`, { userId: ADMIN_B });
  assert.strictEqual(bReadsA.status, 404, "tenant B could read tenant A's client by id");

  // Same property at the DB layer: withTenantContext is the SAME mechanism
  // request handlers use, so this proves RLS — not just route filtering —
  // is what enforces isolation.
  const aSeen = await withTenantContext(COMPANY_A, async () => {
    const r = await pool.query("select id, business_name, company_id from clients where id = any($1::text[])", [[clientIdA, clientIdB]]);
    return r.rows;
  });
  assert.deepStrictEqual(
    aSeen.map((r) => r.id),
    [clientIdA],
    `withTenantContext(A) should see only A's row, got ${JSON.stringify(aSeen)}`,
  );
  assert.strictEqual(aSeen[0].company_id, COMPANY_A);

  const bSeen = await withTenantContext(COMPANY_B, async () => {
    const r = await pool.query("select id, business_name, company_id from clients where id = any($1::text[])", [[clientIdA, clientIdB]]);
    return r.rows;
  });
  assert.deepStrictEqual(
    bSeen.map((r) => r.id),
    [clientIdB],
    `withTenantContext(B) should see only B's row, got ${JSON.stringify(bSeen)}`,
  );
  assert.strictEqual(bSeen[0].company_id, COMPANY_B);

  // Now do the same for tickets, which depend on a client. Each tenant
  // creates a ticket pointing at its own client; the other tenant must
  // never see it.
  const ticketCreateA = await api<{ id: string }>("/tickets", {
    method: "POST",
    userId: ADMIN_A,
    body: {
      title: `Ticket-A-${RUN_ID}`,
      description: "iso-test A",
      clientId: clientIdA,
      category: "General",
      source: "Portal",
      priority: "Medium",
      status: "New",
      dueDate: futureIsoDate(7),
      billingStatus: "Non-billable",
    },
  });
  assert.strictEqual(ticketCreateA.status, 201, `tenant A POST /tickets failed: ${JSON.stringify(ticketCreateA)}`);
  const ticketIdA = ticketCreateA.body.id;

  const ticketCreateB = await api<{ id: string }>("/tickets", {
    method: "POST",
    userId: ADMIN_B,
    body: {
      title: `Ticket-B-${RUN_ID}`,
      description: "iso-test B",
      clientId: clientIdB,
      category: "General",
      source: "Portal",
      priority: "Medium",
      status: "New",
      dueDate: futureIsoDate(7),
      billingStatus: "Non-billable",
    },
  });
  assert.strictEqual(ticketCreateB.status, 201, `tenant B POST /tickets failed: ${JSON.stringify(ticketCreateB)}`);
  const ticketIdB = ticketCreateB.body.id;

  const aReadsTicketB = await api(`/tickets/${ticketIdB}`, { userId: ADMIN_A });
  assert.strictEqual(aReadsTicketB.status, 404, "tenant A could read tenant B's ticket by id");
  const bReadsTicketA = await api(`/tickets/${ticketIdA}`, { userId: ADMIN_B });
  assert.strictEqual(bReadsTicketA.status, 404, "tenant B could read tenant A's ticket by id");

  // Direct DB confirmation for tickets too.
  const ticketRowsA = await withTenantContext(COMPANY_A, async () => {
    const r = await pool.query("select id, company_id from tickets where id = any($1::text[])", [[ticketIdA, ticketIdB]]);
    return r.rows;
  });
  assert.deepStrictEqual(ticketRowsA.map((r) => r.id), [ticketIdA]);
  assert.strictEqual(ticketRowsA[0].company_id, COMPANY_A);

  const ticketRowsB = await withTenantContext(COMPANY_B, async () => {
    const r = await pool.query("select id, company_id from tickets where id = any($1::text[])", [[ticketIdA, ticketIdB]]);
    return r.rows;
  });
  assert.deepStrictEqual(ticketRowsB.map((r) => r.id), [ticketIdB]);
  assert.strictEqual(ticketRowsB[0].company_id, COMPANY_B);
});

// ────────────────────────────────────────────────────────────────────────
// (b) Background sweeps stamp the right company_id
// ────────────────────────────────────────────────────────────────────────

test("(b) background sweeps stamp the correct company_id on generated tasks and notifications", async () => {
  const ruleIdA = `rr-${RUN_ID}-a-ok`;
  const ruleIdB = `rr-${RUN_ID}-b-ok`;
  const ruleTitleA = `Recurring-A-${RUN_ID}`;
  const ruleTitleB = `Recurring-B-${RUN_ID}`;

  const past = new Date(Date.now() - 60_000);

  await withTenantContext(COMPANY_A, async () => {
    await pool.query(
      `insert into recurring_rules
         (id, title, cadence, assignment_type, assignee, day_of_week, day_of_month, time_of_day, priority, next_run_at, active)
       values ($1, $2, 'daily', 'employee', $3, null, null, '09:00', 'Medium', $4, true)`,
      [ruleIdA, ruleTitleA, ADMIN_A, past],
    );
  });
  await withTenantContext(COMPANY_B, async () => {
    await pool.query(
      `insert into recurring_rules
         (id, title, cadence, assignment_type, assignee, day_of_week, day_of_month, time_of_day, priority, next_run_at, active)
       values ($1, $2, 'daily', 'employee', $3, null, null, '09:00', 'Medium', $4, true)`,
      [ruleIdB, ruleTitleB, ADMIN_B, past],
    );
  });

  await runDueRecurringRules();

  // Each rule must have produced at least one task, stamped with the
  // creating tenant's company_id and ONLY visible from that tenant.
  const tasksFromA = await withAdminContext(async () => {
    const r = await pool.query(
      "select id, company_id, title from tasks where source_rule_id = $1",
      [ruleIdA],
    );
    return r.rows;
  });
  assert.ok(tasksFromA.length > 0, "rule A produced no tasks");
  for (const row of tasksFromA) {
    assert.strictEqual(row.company_id, COMPANY_A, `task from rule A has wrong company_id: ${JSON.stringify(row)}`);
  }

  const tasksFromB = await withAdminContext(async () => {
    const r = await pool.query(
      "select id, company_id, title from tasks where source_rule_id = $1",
      [ruleIdB],
    );
    return r.rows;
  });
  assert.ok(tasksFromB.length > 0, "rule B produced no tasks");
  for (const row of tasksFromB) {
    assert.strictEqual(row.company_id, COMPANY_B, `task from rule B has wrong company_id: ${JSON.stringify(row)}`);
  }

  // RLS check: tenant A must not see tasks generated for tenant B and vice versa.
  const aSeesAnyB = await withTenantContext(COMPANY_A, async () => {
    const r = await pool.query("select id from tasks where source_rule_id = $1", [ruleIdB]);
    return r.rows.length;
  });
  assert.strictEqual(aSeesAnyB, 0, "tenant A leaked tasks from tenant B's recurring rule");
  const bSeesAnyA = await withTenantContext(COMPANY_B, async () => {
    const r = await pool.query("select id from tasks where source_rule_id = $1", [ruleIdA]);
    return r.rows.length;
  });
  assert.strictEqual(bSeesAnyA, 0, "tenant B leaked tasks from tenant A's recurring rule");

  // Now exercise the notification sweep via stale time_entries (the "forgot
  // to clock out" path). One per tenant, both 13 hours stale.
  const entryIdA = `te-${RUN_ID}-a-ok`;
  const entryIdB = `te-${RUN_ID}-b-ok`;
  const stale = new Date(Date.now() - 13 * 60 * 60 * 1000);

  await withTenantContext(COMPANY_A, async () => {
    await pool.query(
      `insert into time_entries (id, user_id, clock_in_at, clock_out_at, note)
       values ($1, $2, $3, null, '')`,
      [entryIdA, ADMIN_A, stale],
    );
  });
  await withTenantContext(COMPANY_B, async () => {
    await pool.query(
      `insert into time_entries (id, user_id, clock_in_at, clock_out_at, note)
       values ($1, $2, $3, null, '')`,
      [entryIdB, ADMIN_B, stale],
    );
  });

  await runNotificationSweeps();

  // Sweep notification entity_id is `${entry.id}:${YYYY-MM-DD}`. Use the
  // entry id prefix so this works regardless of which day boundary the
  // sweep computed.
  const notifsForA = await withAdminContext(async () => {
    const r = await pool.query(
      "select id, company_id, user_id, entity_id from notifications where entity_type = 'time_entry' and entity_id like $1",
      [`${entryIdA}:%`],
    );
    return r.rows;
  });
  assert.ok(notifsForA.length > 0, "no notification produced for tenant A's stale entry");
  for (const row of notifsForA) {
    assert.strictEqual(row.company_id, COMPANY_A, `notification for tenant A has wrong company_id: ${JSON.stringify(row)}`);
    assert.strictEqual(row.user_id, ADMIN_A);
  }

  const notifsForB = await withAdminContext(async () => {
    const r = await pool.query(
      "select id, company_id, user_id, entity_id from notifications where entity_type = 'time_entry' and entity_id like $1",
      [`${entryIdB}:%`],
    );
    return r.rows;
  });
  assert.ok(notifsForB.length > 0, "no notification produced for tenant B's stale entry");
  for (const row of notifsForB) {
    assert.strictEqual(row.company_id, COMPANY_B, `notification for tenant B has wrong company_id: ${JSON.stringify(row)}`);
    assert.strictEqual(row.user_id, ADMIN_B);
  }

  // RLS: tenant A must not see B's sweep-generated notification and vice versa.
  const aSeesBNotif = await withTenantContext(COMPANY_A, async () => {
    const r = await pool.query("select id from notifications where entity_id like $1", [`${entryIdB}:%`]);
    return r.rows.length;
  });
  assert.strictEqual(aSeesBNotif, 0, "tenant A leaked tenant B's sweep notification");
  const bSeesANotif = await withTenantContext(COMPANY_B, async () => {
    const r = await pool.query("select id from notifications where entity_id like $1", [`${entryIdA}:%`]);
    return r.rows.length;
  });
  assert.strictEqual(bSeesANotif, 0, "tenant B leaked tenant A's sweep notification");
});

// ────────────────────────────────────────────────────────────────────────
// (c) Single-row failure injection — sweeps must NOT abort and the global
//     status singleton must still advance.
// ────────────────────────────────────────────────────────────────────────

test("(c) single-row failures do not abort sweeps; bookkeeping still updates", async () => {
  // ── Recurring-rule sweep: poison rule A by adding a CHECK constraint on
  //    tasks.title. Rule A's title contains the poison sentinel; rule B is
  //    a normal title and must still produce its task even after rule A
  //    fails inside its own withTenantContext.
  const POISON_TITLE = `__POISON_${RUN_ID}__`;
  await pool.query(
    `alter table tasks add constraint tenant_iso_tasks_check check (title not like '__POISON_${RUN_ID}__%')`,
  );

  const failingRuleId = `rr-${RUN_ID}-a-fail`;
  const okRuleId = `rr-${RUN_ID}-b-ok2`;
  const okTitle = `Recurring-OK-${RUN_ID}`;
  const past = new Date(Date.now() - 60_000);

  await withTenantContext(COMPANY_A, async () => {
    await pool.query(
      `insert into recurring_rules
         (id, title, cadence, assignment_type, assignee, day_of_week, day_of_month, time_of_day, priority, next_run_at, active)
       values ($1, $2, 'daily', 'employee', $3, null, null, '09:00', 'Medium', $4, true)`,
      [failingRuleId, `${POISON_TITLE}rule`, ADMIN_A, past],
    );
  });
  await withTenantContext(COMPANY_B, async () => {
    await pool.query(
      `insert into recurring_rules
         (id, title, cadence, assignment_type, assignee, day_of_week, day_of_month, time_of_day, priority, next_run_at, active)
       values ($1, $2, 'daily', 'employee', $3, null, null, '09:00', 'Medium', $4, true)`,
      [okRuleId, okTitle, ADMIN_B, past],
    );
  });

  // Must not throw — the per-rule try/catch is what we're verifying.
  await runDueRecurringRules();

  const failedTasks = await withAdminContext(async () => {
    const r = await pool.query("select id from tasks where source_rule_id = $1", [failingRuleId]);
    return r.rows;
  });
  assert.strictEqual(failedTasks.length, 0, "poisoned rule should not have produced any tasks");

  const okTasks = await withAdminContext(async () => {
    const r = await pool.query("select id, company_id from tasks where source_rule_id = $1", [okRuleId]);
    return r.rows;
  });
  assert.ok(okTasks.length > 0, "rule B should still have produced a task even after rule A failed");
  for (const row of okTasks) {
    assert.strictEqual(row.company_id, COMPANY_B);
  }

  await pool.query(`alter table tasks drop constraint tenant_iso_tasks_check`);

  // ── Notification sweep: poison one tenant's stale time_entry so the
  //    notification INSERT fails for it, and confirm:
  //      1. the OTHER tenant's notification still gets created
  //      2. notification_sweep_status advanced (last_run_at moved forward,
  //         total_runs incremented)
  const failEntryId = `__POISON_${RUN_ID}__entry`;
  const okEntryId = `te-${RUN_ID}-b-ok2`;
  const stale = new Date(Date.now() - 13 * 60 * 60 * 1000);

  await pool.query(
    `alter table notifications add constraint tenant_iso_notif_check check (entity_id is null or entity_id not like '__POISON_${RUN_ID}__%')`,
  );

  await withTenantContext(COMPANY_A, async () => {
    await pool.query(
      `insert into time_entries (id, user_id, clock_in_at, clock_out_at, note)
       values ($1, $2, $3, null, '')`,
      [failEntryId, ADMIN_A, stale],
    );
  });
  await withTenantContext(COMPANY_B, async () => {
    await pool.query(
      `insert into time_entries (id, user_id, clock_in_at, clock_out_at, note)
       values ($1, $2, $3, null, '')`,
      [okEntryId, ADMIN_B, stale],
    );
  });

  // Snapshot the status singleton before the sweep so we can prove the
  // bookkeeping update still happens despite a row-level failure inside
  // the sweep loop.
  const before = await pool.query<{ last_run_at: Date | null; total_runs: string }>(
    "select last_run_at, total_runs from notification_sweep_status where id = 'singleton'",
  );
  const beforeRunAt = before.rows[0]?.last_run_at ? new Date(before.rows[0].last_run_at).getTime() : 0;
  const beforeTotalRuns = Number(before.rows[0]?.total_runs ?? 0);

  // Sweep must NOT throw — its inner try/catch around each notifyOnce is
  // what allows a single bad row to be skipped.
  await runNotificationSweeps();

  // The poisoned entry must NOT have produced a notification (the CHECK
  // rejected the insert, the outer try/catch swallowed the error).
  const poisonedNotifs = await withAdminContext(async () => {
    const r = await pool.query(
      "select id from notifications where entity_type = 'time_entry' and entity_id like $1",
      [`${failEntryId}:%`],
    );
    return r.rows;
  });
  assert.strictEqual(poisonedNotifs.length, 0, "poisoned notification should not exist");

  // The OK entry must still have produced its notification, stamped with
  // company B.
  const okNotifs = await withAdminContext(async () => {
    const r = await pool.query(
      "select id, company_id from notifications where entity_type = 'time_entry' and entity_id like $1",
      [`${okEntryId}:%`],
    );
    return r.rows;
  });
  assert.ok(okNotifs.length > 0, "ok entry should have produced a notification despite poisoned sibling");
  for (const row of okNotifs) {
    assert.strictEqual(row.company_id, COMPANY_B);
  }

  // notification_sweep_status singleton: last_run_at MUST move forward and
  // total_runs MUST increment by at least 1, regardless of the per-row
  // failure inside the sweep loop.
  const afterRow = await pool.query<{ last_run_at: Date | null; total_runs: string }>(
    "select last_run_at, total_runs from notification_sweep_status where id = 'singleton'",
  );
  const afterRunAt = afterRow.rows[0]?.last_run_at ? new Date(afterRow.rows[0].last_run_at).getTime() : 0;
  const afterTotalRuns = Number(afterRow.rows[0]?.total_runs ?? 0);
  assert.ok(
    afterRunAt > beforeRunAt,
    `notification_sweep_status.last_run_at did not advance (before=${beforeRunAt}, after=${afterRunAt})`,
  );
  assert.ok(
    afterTotalRuns > beforeTotalRuns,
    `notification_sweep_status.total_runs did not increment (before=${beforeTotalRuns}, after=${afterTotalRuns})`,
  );

  await pool.query(`alter table notifications drop constraint tenant_iso_notif_check`);
});
