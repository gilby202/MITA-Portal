// Authorization regression test for Task #197.
//
// Verifies that the four ticket sub-endpoints (POST /tickets/:id/comments,
// POST /tickets/:id/work/start, POST /tickets/:id/work/stop, GET
// /tickets/:id/work) enforce the same canSeeTicket rule that GET
// /tickets/:id and PATCH /tickets/:id already enforce.
//
// Setup:
//   - One tenant, two seeded users:
//       * an admin (allowed by ticket_visibility.adminCanOverride)
//       * an employee (denied — role not in allowed_roles)
//   - One ticket with allowed_roles=['admin'] inserted directly via
//     withTenantContext so we don't depend on PATCH semantics.
//
// Assertions:
//   - Employee receives 403 from each of the four endpoints.
//   - No ticket_comments, ticket_work_sessions, or activity_logs rows
//     are created for the denied attempts.
//   - Non-existent ticket id returns 404 from each endpoint.
//   - Admin still gets 201/200 from the same endpoints.

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { pool } from "@workspace/db";

process.env.PORTAL_TEST_AUTH_BYPASS = "1";
if (!process.env.NODE_ENV) process.env.NODE_ENV = "test";
assert.notStrictEqual(process.env.NODE_ENV, "production", "ticket-visibility suite must not run with NODE_ENV=production");

const { default: app } = await import("../src/app");
const { bootstrap, withAdminContext, withTenantContext, seedCompanyDefaults } =
  await import("../src/routes/portal");

const RUN_ID = `tvs${Date.now()}${Math.floor(Math.random() * 1e6)}`;
const COMPANY = `co-${RUN_ID}`;
const CODE = `TVS${RUN_ID.slice(-5).toUpperCase()}`;
const ADMIN = `u-${RUN_ID}-admin`;
const EMPLOYEE = `u-${RUN_ID}-emp`;
const CLIENT = `cl-${RUN_ID}`;
const TICKET = `tk-${RUN_ID}`;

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

before(async () => {
  await pool.query("select 1");
  await bootstrap();

  await new Promise<void>((resolve, reject) => {
    server = app.listen(0, (err?: Error) => (err ? reject(err) : resolve()));
  });
  const addr = server.address() as AddressInfo;
  baseUrl = `http://127.0.0.1:${addr.port}`;

  // Trigger seed() (lazily runs migrations/RLS) before inserting via admin context.
  await api("/me");

  await withAdminContext(async () => {
    await pool.query(
      `insert into companies (id, name, code, is_active) values ($1, $2, $3, true)
       on conflict (id) do nothing`,
      [COMPANY, `${COMPANY} test co`, CODE],
    );
    await pool.query(
      `insert into portal_users (id, name, email, role, department, status, company_id)
       values ($1, $2, $3, 'admin', 'IT', 'active', $4)
       on conflict (id) do nothing`,
      [ADMIN, `Admin ${ADMIN}`, `${ADMIN}@example.test`, COMPANY],
    );
    await pool.query(
      `insert into portal_users (id, name, email, role, department, status, company_id)
       values ($1, $2, $3, 'technician', 'IT', 'active', $4)
       on conflict (id) do nothing`,
      [EMPLOYEE, `Employee ${EMPLOYEE}`, `${EMPLOYEE}@example.test`, COMPANY],
    );
  });
  await seedCompanyDefaults(COMPANY);

  // Force the ticket visibility settings to a deterministic baseline:
  // - defaultVisibility=all (irrelevant since allowed_roles is non-empty)
  // - adminCanOverride=true   (admin sees everything)
  // - managerCanSeeAll=false  (manager NOT a free pass — keeps employee strictly denied)
  await withTenantContext(COMPANY, async () => {
    await pool.query(
      `insert into system_settings (key, value, updated_at)
       values ('ticket_visibility', $1::jsonb, now())
       on conflict (company_id, key) do update set value = excluded.value, updated_at = now()`,
      [JSON.stringify({ defaultVisibility: "all", adminCanOverride: true, managerCanSeeAll: false })],
    );

    await pool.query(
      `insert into clients (id, business_name, main_contact, phone, email, address, tags)
       values ($1, $2, 'Test Contact', '555-0000', $3, '1 Test St', '[]'::jsonb)
       on conflict (id) do nothing`,
      [CLIENT, `Client-${RUN_ID}`, `client-${RUN_ID}@example.test`],
    );

    // Ticket restricted to admin role only — employee must NOT see it.
    await pool.query(
      `insert into tickets
         (id, ticket_code, title, description, client_id, category, source, priority, status, allowed_roles, created_by_id, due_date)
       values ($1, $2, $3, 'restricted ticket', $4, 'General', 'Portal', 'Medium', 'New', ARRAY['admin']::text[], $5, now() + interval '7 days')
       on conflict (id) do nothing`,
      [TICKET, `T-${RUN_ID}`, `Ticket-${RUN_ID}`, CLIENT, ADMIN],
    );

    // Admin needs an open clock-in entry so the /work/start success path
    // can run without tripping the "must be clocked in" 400.
    await pool.query(
      `insert into time_entries (id, user_id, clock_in_at, clock_out_at, note)
       values ($1, $2, now() - interval '5 minutes', null, '')
       on conflict (id) do nothing`,
      [`te-${RUN_ID}-admin`, ADMIN],
    );
    // Employee is also clocked in so a denied /work/start can't be
    // explained away by the "not clocked in" branch — visibility must
    // be checked first.
    await pool.query(
      `insert into time_entries (id, user_id, clock_in_at, clock_out_at, note)
       values ($1, $2, now() - interval '5 minutes', null, '')
       on conflict (id) do nothing`,
      [`te-${RUN_ID}-emp`, EMPLOYEE],
    );
  });
});

after(async () => {
  if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
  await withAdminContext(async () => {
    const tables = [
      "ticket_comments", "ticket_work_sessions", "activity_logs",
      "notifications", "time_entries", "tickets", "clients",
      "system_settings", "app_settings", "role_profile_permissions",
      "badge_definitions", "checklist_templates", "checklist_template_settings",
      "checklist_default_templates", "checklist_default_settings",
      "pto_policies", "user_schedules", "notification_preferences",
      "portal_users",
    ];
    for (const tbl of tables) {
      await pool.query(`delete from ${tbl} where company_id = $1`, [COMPANY]).catch(() => undefined);
    }
    await pool.query(`delete from companies where id = $1`, [COMPANY]).catch(() => undefined);
  });
});

async function dbCounts() {
  return withTenantContext(COMPANY, async () => {
    const c = await pool.query<{ n: string }>("select count(*)::text as n from ticket_comments where ticket_id = $1", [TICKET]);
    const w = await pool.query<{ n: string }>("select count(*)::text as n from ticket_work_sessions where ticket_id = $1", [TICKET]);
    const a = await pool.query<{ n: string }>(
      "select count(*)::text as n from activity_logs where entity_type = 'ticket' and entity_id = $1",
      [TICKET],
    );
    return { comments: Number(c.rows[0].n), sessions: Number(w.rows[0].n), audits: Number(a.rows[0].n) };
  });
}

test("employee (role not in allowed_roles) is blocked from all four ticket sub-endpoints with no DB side effects", async () => {
  const before = await dbCounts();

  const r1 = await api(`/tickets/${TICKET}/comments`, {
    method: "POST", userId: EMPLOYEE, body: { body: "hidden injection attempt" },
  });
  assert.strictEqual(r1.status, 403, `POST /comments expected 403, got ${r1.status} ${JSON.stringify(r1.body)}`);

  const r2 = await api(`/tickets/${TICKET}/work/start`, { method: "POST", userId: EMPLOYEE });
  assert.strictEqual(r2.status, 403, `POST /work/start expected 403, got ${r2.status} ${JSON.stringify(r2.body)}`);

  const r3 = await api(`/tickets/${TICKET}/work/stop`, {
    method: "POST", userId: EMPLOYEE, body: { notes: "should not stick" },
  });
  assert.strictEqual(r3.status, 403, `POST /work/stop expected 403, got ${r3.status} ${JSON.stringify(r3.body)}`);

  const r4 = await api(`/tickets/${TICKET}/work`, { userId: EMPLOYEE });
  assert.strictEqual(r4.status, 403, `GET /work expected 403, got ${r4.status} ${JSON.stringify(r4.body)}`);

  const after = await dbCounts();
  assert.deepStrictEqual(after, before, "denied requests created DB side effects");
});

test("non-existent ticket id returns 404 from all four sub-endpoints (not 500 / not silent insert)", async () => {
  const ghost = `tk-${RUN_ID}-ghost`;

  const r1 = await api(`/tickets/${ghost}/comments`, {
    method: "POST", userId: ADMIN, body: { body: "hello" },
  });
  assert.strictEqual(r1.status, 404, `POST /comments expected 404, got ${r1.status}`);

  const r2 = await api(`/tickets/${ghost}/work/start`, { method: "POST", userId: ADMIN });
  assert.strictEqual(r2.status, 404, `POST /work/start expected 404, got ${r2.status}`);

  const r3 = await api(`/tickets/${ghost}/work/stop`, { method: "POST", userId: ADMIN, body: {} });
  assert.strictEqual(r3.status, 404, `POST /work/stop expected 404, got ${r3.status}`);

  const r4 = await api(`/tickets/${ghost}/work`, { userId: ADMIN });
  assert.strictEqual(r4.status, 404, `GET /work expected 404, got ${r4.status}`);

  // No orphaned rows for the ghost ticket id.
  const orphans = await withAdminContext(async () => {
    const w = await pool.query("select id from ticket_work_sessions where ticket_id = $1", [ghost]);
    const c = await pool.query("select id from ticket_comments where ticket_id = $1", [ghost]);
    return w.rows.length + c.rows.length;
  });
  assert.strictEqual(orphans, 0, "ghost ticket id should not have created any rows");
});

test("admin (allowed by visibility) still has full access to all four sub-endpoints", async () => {
  // Comment.
  const r1 = await api(`/tickets/${TICKET}/comments`, {
    method: "POST", userId: ADMIN, body: { body: `admin comment ${RUN_ID}` },
  });
  assert.strictEqual(r1.status, 201, `admin POST /comments expected 201, got ${r1.status} ${JSON.stringify(r1.body)}`);

  // Work session start → stop.
  const r2 = await api<{ id: string }>(`/tickets/${TICKET}/work/start`, { method: "POST", userId: ADMIN });
  assert.strictEqual(r2.status, 200, `admin POST /work/start expected 200, got ${r2.status} ${JSON.stringify(r2.body)}`);

  const r3 = await api(`/tickets/${TICKET}/work/stop`, {
    method: "POST", userId: ADMIN, body: { notes: "done" },
  });
  assert.strictEqual(r3.status, 200, `admin POST /work/stop expected 200, got ${r3.status} ${JSON.stringify(r3.body)}`);

  // List work.
  const r4 = await api<{ sessions: unknown[] }>(`/tickets/${TICKET}/work`, { userId: ADMIN });
  assert.strictEqual(r4.status, 200, `admin GET /work expected 200, got ${r4.status} ${JSON.stringify(r4.body)}`);
  assert.ok(Array.isArray(r4.body.sessions) && r4.body.sessions.length > 0, "admin should see at least one session");
});
