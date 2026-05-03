// HTTP integration test for DELETE /activity (super_admin clear-activity-log).
//
// Verifies:
//   1. super_admin can clear their company's activity log (200, returns
//      {deleted:N}, original rows gone, the clear itself recorded).
//   2. Non-super_admin (admin / manager / technician) gets 403 with zero
//      side effects.
//   3. Tenant isolation: rows belonging to a different company are NEVER
//      touched by the wipe.

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { pool } from "@workspace/db";

process.env.PORTAL_TEST_AUTH_BYPASS = "1";
if (!process.env.NODE_ENV) process.env.NODE_ENV = "test";

const { default: app } = await import("../src/app");
const { bootstrap, withAdminContext } = await import("../src/routes/portal");

const RUN_ID = `cl${Date.now()}${Math.floor(Math.random() * 1e6)}`;
const COMPANY_A = `co-${RUN_ID}-a`;
const COMPANY_B = `co-${RUN_ID}-b`;
const CODE_A = `CA${RUN_ID.slice(-4).toUpperCase()}`;
const CODE_B = `CB${RUN_ID.slice(-4).toUpperCase()}`;
const SUPER_A = `u-${RUN_ID}-super-a`;
const ADMIN_A = `u-${RUN_ID}-admin-a`;
const TECH_A = `u-${RUN_ID}-tech-a`;
const SUPER_B = `u-${RUN_ID}-super-b`;

let server: Server;
let baseUrl = "";

async function api(path: string, opts: { method?: string; userId?: string; body?: unknown } = {}) {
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
  return { status: res.status, body: parsed as Record<string, unknown> };
}

async function seedActivityRow(companyId: string, actorId: string, action: string): Promise<string> {
  const row = await pool.query<{ id: string }>(
    `insert into activity_logs (id, actor_id, action, entity_type, entity_id, summary, metadata, company_id)
     values ($1, $2, $3, 'test', $4, $5, '{}'::jsonb, $6)
     returning id`,
    [`act-${RUN_ID}-${Math.random().toString(36).slice(2, 8)}`, actorId, action, `e-${RUN_ID}`, `seed for ${companyId}`, companyId],
  );
  return row.rows[0].id;
}

async function countActivity(companyId: string): Promise<number> {
  const r = await pool.query<{ n: string }>(
    "select count(*)::text as n from activity_logs where company_id = $1",
    [companyId],
  );
  return Number(r.rows[0].n);
}

before(async () => {
  await pool.query("select 1");
  await bootstrap();
  await new Promise<void>((resolve, reject) => {
    server = app.listen(0, (err?: Error) => (err ? reject(err) : resolve()));
  });
  const addr = server.address() as AddressInfo;
  baseUrl = `http://127.0.0.1:${addr.port}`;
  await api("/me");

  await withAdminContext(async () => {
    for (const [id, code] of [[COMPANY_A, CODE_A], [COMPANY_B, CODE_B]] as const) {
      await pool.query(
        `insert into companies (id, name, code, is_active) values ($1, $2, $3, true)
         on conflict (id) do nothing`,
        [id, `${id} test co`, code],
      );
    }
    const seedUser = async (id: string, role: string, companyId: string) => {
      await pool.query(
        `insert into portal_users (id, name, email, role, department, status, company_id)
         values ($1, $2, $3, $4::portal_role, 'Test', 'active', $5)
         on conflict (id) do nothing`,
        [id, `User ${id}`, `${id}@example.test`, role, companyId],
      );
    };
    await seedUser(SUPER_A, "super_admin", COMPANY_A);
    await seedUser(ADMIN_A, "admin", COMPANY_A);
    await seedUser(TECH_A, "technician", COMPANY_A);
    await seedUser(SUPER_B, "super_admin", COMPANY_B);
  });
});

after(async () => {
  if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
  await withAdminContext(async () => {
    for (const co of [COMPANY_A, COMPANY_B]) {
      for (const t of ["activity_logs", "portal_users"]) {
        await pool.query(`delete from ${t} where company_id = $1`, [co]).catch(() => undefined);
      }
      await pool.query(`delete from companies where id = $1`, [co]).catch(() => undefined);
    }
  });
});

test("DELETE /activity — super_admin wipes their company's log, records the clear, leaves other companies untouched", async () => {
  // Seed: 3 rows in company A, 2 rows in company B.
  await withAdminContext(async () => {
    await seedActivityRow(COMPANY_A, SUPER_A, "test_action_1");
    await seedActivityRow(COMPANY_A, ADMIN_A, "test_action_2");
    await seedActivityRow(COMPANY_A, TECH_A, "test_action_3");
    await seedActivityRow(COMPANY_B, SUPER_B, "other_co_1");
    await seedActivityRow(COMPANY_B, SUPER_B, "other_co_2");
  });

  const beforeA = await withAdminContext(async () => countActivity(COMPANY_A));
  const beforeB = await withAdminContext(async () => countActivity(COMPANY_B));
  assert.ok(beforeA >= 3, `expected >=3 rows in company A before clear, got ${beforeA}`);
  assert.strictEqual(beforeB, 2, "expected exactly 2 rows in company B");

  const res = await api("/activity", { method: "DELETE", userId: SUPER_A });
  assert.strictEqual(res.status, 200, `expected 200, got ${res.status}: ${JSON.stringify(res.body)}`);
  assert.ok(typeof res.body.deleted === "number", `expected deleted to be a number, got ${typeof res.body.deleted}`);
  assert.strictEqual(res.body.deleted, beforeA, `deleted count should equal pre-wipe row count (${beforeA}), got ${res.body.deleted}`);

  // Company A should now contain exactly ONE row — the audit entry recorded
  // for the clear action itself.
  const afterA = await withAdminContext(async () => countActivity(COMPANY_A));
  assert.strictEqual(afterA, 1, "company A should have exactly 1 row (the re-recorded clear) after wipe");

  const clearRow = await withAdminContext(async () =>
    pool.query<{ action: string; actor_id: string; entity_type: string; entity_id: string }>(
      "select action, actor_id, entity_type, entity_id from activity_logs where company_id = $1",
      [COMPANY_A],
    ),
  );
  assert.strictEqual(clearRow.rows[0].action, "activity_log_clear");
  assert.strictEqual(clearRow.rows[0].actor_id, SUPER_A);
  assert.strictEqual(clearRow.rows[0].entity_type, "activity_log");
  assert.strictEqual(clearRow.rows[0].entity_id, COMPANY_A);

  // Tenant isolation: company B is completely untouched.
  const afterB = await withAdminContext(async () => countActivity(COMPANY_B));
  assert.strictEqual(afterB, 2, "company B's rows must NOT be affected by company A's wipe");
});

test("DELETE /activity — admin (non-super) returns 403 and does not delete anything", async () => {
  await withAdminContext(async () => {
    await seedActivityRow(COMPANY_A, ADMIN_A, "should_survive_admin");
    await seedActivityRow(COMPANY_A, TECH_A, "should_survive_tech");
  });
  const before = await withAdminContext(async () => countActivity(COMPANY_A));

  const res = await api("/activity", { method: "DELETE", userId: ADMIN_A });
  assert.strictEqual(res.status, 403, `admin must be forbidden, got ${res.status}`);

  const after = await withAdminContext(async () => countActivity(COMPANY_A));
  assert.strictEqual(after, before, "row count must not change after a forbidden request");
});

test("DELETE /activity — technician returns 403", async () => {
  const res = await api("/activity", { method: "DELETE", userId: TECH_A });
  assert.strictEqual(res.status, 403);
});
