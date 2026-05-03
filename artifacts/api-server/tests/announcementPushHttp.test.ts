// Integration test for the opt-in "Send a push notification" flow added to
// POST /announcements (Task #230).
//
// Validated via real Express HTTP, the test-auth bypass, and direct DB
// inspection. We focus on what is deterministically observable without
// standing up real VAPID keys / browser subscriptions:
//
//   1. sendPush=false (default) → 201, audit metadata is { sendPush:false }.
//   2. sendPush=true with a valid pushRoles subset → 201, audit metadata is
//      { sendPush:true, pushRoles:[...] }, and the standard in-app fan-out
//      excludes the author and any @mentioned users.
//   3. sendPush=true with pushRoles NOT a subset of targetRoles → 400 with a
//      clear message AND zero side effects: no announcement row, no audit
//      row, no notification rows.

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { pool } from "@workspace/db";

process.env.PORTAL_TEST_AUTH_BYPASS = "1";
if (!process.env.NODE_ENV) process.env.NODE_ENV = "test";
assert.notStrictEqual(process.env.NODE_ENV, "production", "must not run in production");

const { default: app } = await import("../src/app");
const { bootstrap, withAdminContext, seedCompanyDefaults } = await import("../src/routes/portal");

const RUN_ID = `annpush${Date.now()}${Math.floor(Math.random() * 1e6)}`;
const COMPANY = `co-${RUN_ID}`;
const CODE = `AP${RUN_ID.slice(-5).toUpperCase()}`;
const AUTHOR = `u-${RUN_ID}-author`;        // super_admin (has publish)
const TECH = `u-${RUN_ID}-tech`;             // technician
const MANAGER = `u-${RUN_ID}-mgr`;            // manager (mentionable)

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
  // Trigger seed() so the schema (announcements, activity_logs, …) exists.
  await api("/me");

  await withAdminContext(async () => {
    await pool.query(
      `insert into companies (id, name, code, is_active) values ($1, $2, $3, true)
       on conflict (id) do nothing`,
      [COMPANY, `${COMPANY} test co`, CODE],
    );
    const seedUser = async (id: string, role: string) => {
      await pool.query(
        `insert into portal_users (id, name, email, role, department, status, company_id)
         values ($1, $2, $3, $4::portal_role, 'Test', 'active', $5)
         on conflict (id) do nothing`,
        [id, `User ${id}`, `${id}@example.test`, role, COMPANY],
      );
    };
    await seedUser(AUTHOR, "super_admin");
    await seedUser(TECH, "technician");
    await seedUser(MANAGER, "manager");
  });
  await seedCompanyDefaults(COMPANY);
});

after(async () => {
  if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
  await withAdminContext(async () => {
    const tables = [
      "announcement_reads",
      "announcement_edits",
      "announcements",
      "notifications",
      "activity_logs",
      "notification_preferences",
      "push_subscriptions",
      "portal_users",
    ];
    for (const t of tables) {
      // push_subscriptions has no company_id column — scope by user instead.
      if (t === "push_subscriptions") {
        await pool.query(`delete from ${t} where user_id in ($1,$2,$3)`, [AUTHOR, TECH, MANAGER]).catch(() => undefined);
      } else {
        await pool.query(`delete from ${t} where company_id = $1`, [COMPANY]).catch(() => undefined);
      }
    }
    await pool.query(`delete from companies where id = $1`, [COMPANY]).catch(() => undefined);
  });
});

type AuditMetadata = { sendPush?: boolean; pushRoles?: string[] };
async function loadPublishAudit(announcementId: string): Promise<{ metadata: AuditMetadata } | null> {
  const r = await pool.query<{ metadata: AuditMetadata }>(
    "select metadata from activity_logs where action = 'announcement_publish' and entity_id = $1",
    [announcementId],
  );
  return r.rows[0] ?? null;
}

test("sendPush=false records audit with sendPush:false and no push metadata", async () => {
  const res = await api<{ id: string }>("/announcements", {
    method: "POST",
    userId: AUTHOR,
    body: {
      title: `Plain ${RUN_ID}`,
      body: "Just an announcement.",
      pinned: false,
      targetRoles: ["technician"],
      sendPush: false,
    },
  });
  assert.strictEqual(res.status, 201, `expected 201, got ${res.status}: ${JSON.stringify(res.body)}`);
  const audit = await loadPublishAudit(res.body.id);
  assert.ok(audit, "audit row missing");
  assert.deepStrictEqual(audit.metadata, { sendPush: false });
});

test("sendPush=true with valid pushRoles subset records intent + excludes author/mention from in-app fan-out", async () => {
  const res = await api<{ id: string }>("/announcements", {
    method: "POST",
    userId: AUTHOR,
    body: {
      title: `Push ${RUN_ID}`,
      body: `Ping @[Manager](${MANAGER})`,
      pinned: false,
      targetRoles: ["technician", "manager"],
      sendPush: true,
      pushRoles: ["technician"],
    },
  });
  assert.strictEqual(res.status, 201, `expected 201, got ${res.status}: ${JSON.stringify(res.body)}`);
  const audit = await loadPublishAudit(res.body.id);
  assert.ok(audit, "audit row missing");
  assert.strictEqual(audit.metadata.sendPush, true);
  assert.deepStrictEqual(audit.metadata.pushRoles, ["technician"]);

  // In-app fan-out: technician gets the announcement.new row; client_user
  // (mentioned) is excluded from announcement.new (they get a mention row
  // separately); author is excluded from both.
  const inApp = await pool.query<{ user_id: string; category: string }>(
    "select user_id, category from notifications where entity_type = 'announcement' and entity_id = $1",
    [res.body.id],
  );
  const newRows = inApp.rows.filter((r) => r.category === "announcement.new");
  assert.ok(newRows.some((r) => r.user_id === TECH), "technician should receive announcement.new");
  assert.ok(!newRows.some((r) => r.user_id === AUTHOR), "author should NOT receive announcement.new for own post");
  assert.ok(!newRows.some((r) => r.user_id === MANAGER), "mentioned user should NOT receive announcement.new (gets mention instead)");
});

test("sendPush=true with pushRoles NOT a subset of targetRoles → 400 and zero side effects", async () => {
  const beforeAnn = await pool.query<{ n: number }>("select count(*)::int as n from announcements where company_id = $1", [COMPANY]);
  const beforeAud = await pool.query<{ n: number }>("select count(*)::int as n from activity_logs where company_id = $1 and action = 'announcement_publish'", [COMPANY]);
  const beforeNotif = await pool.query<{ n: number }>("select count(*)::int as n from notifications where company_id = $1 and entity_type = 'announcement'", [COMPANY]);

  const res = await api<{ message?: string }>("/announcements", {
    method: "POST",
    userId: AUTHOR,
    body: {
      title: `Bad ${RUN_ID}`,
      body: "Should not persist.",
      pinned: false,
      targetRoles: ["technician"],
      sendPush: true,
      pushRoles: ["technician", "manager"], // manager not in audience → invalid
    },
  });
  assert.strictEqual(res.status, 400, `expected 400, got ${res.status}: ${JSON.stringify(res.body)}`);
  assert.match(res.body.message ?? "", /push/i);

  const afterAnn = await pool.query<{ n: number }>("select count(*)::int as n from announcements where company_id = $1", [COMPANY]);
  const afterAud = await pool.query<{ n: number }>("select count(*)::int as n from activity_logs where company_id = $1 and action = 'announcement_publish'", [COMPANY]);
  const afterNotif = await pool.query<{ n: number }>("select count(*)::int as n from notifications where company_id = $1 and entity_type = 'announcement'", [COMPANY]);

  assert.strictEqual(afterAnn.rows[0]!.n, beforeAnn.rows[0]!.n, "announcements row count must be unchanged");
  assert.strictEqual(afterAud.rows[0]!.n, beforeAud.rows[0]!.n, "audit row count must be unchanged");
  assert.strictEqual(afterNotif.rows[0]!.n, beforeNotif.rows[0]!.n, "notifications row count must be unchanged");
});
