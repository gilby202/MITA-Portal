// HTTP-level integration test that proves the opt-in announcement push
// fan-out HONORS each recipient's quiet-hours window in the real wire path
// (Express → route → filterAnnouncementPushRecipients → sendWebPush).
//
// Strategy: VAPID is configured up-front (env vars) and we seed real-shaped
// `push_subscriptions` rows for two technicians — one in an active quiet
// window, one not. After POST /announcements with sendPush=true, the actual
// outbound web-push call fails (the fake fcm.googleapis.com endpoint we
// register is unreachable), which causes the route to bump
// `failure_count` on the rows it attempted. The quiet-hours user's
// subscription must remain untouched (failure_count=0); the active user's
// must have been attempted (failure_count > 0). That difference is the
// observable proof that quiet hours suppression runs end-to-end.

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import webpush from "web-push";
import { pool } from "@workspace/db";

process.env.PORTAL_TEST_AUTH_BYPASS = "1";
if (!process.env.NODE_ENV) process.env.NODE_ENV = "test";
assert.notStrictEqual(process.env.NODE_ENV, "production", "must not run in production");

// Generate ephemeral VAPID keys for THIS test process so loadVapid() returns
// a real config and sendWebPush actually attempts an outbound POST. We don't
// need the keys to be persistable — env beats DB lookup.
const VAPID = webpush.generateVAPIDKeys();
process.env.VAPID_PUBLIC_KEY = VAPID.publicKey;
process.env.VAPID_PRIVATE_KEY = VAPID.privateKey;

const { default: app } = await import("../src/app");
const { bootstrap, withAdminContext, seedCompanyDefaults } = await import("../src/routes/portal");

const RUN_ID = `qh${Date.now()}${Math.floor(Math.random() * 1e6)}`;
const COMPANY = `co-${RUN_ID}`;
const CODE = `QH${RUN_ID.slice(-5).toUpperCase()}`;
const AUTHOR = `u-${RUN_ID}-author`;
const ACTIVE_USER = `u-${RUN_ID}-active`;
const QUIET_USER = `u-${RUN_ID}-quiet`;
const MENTION_USER = `u-${RUN_ID}-mention`;
const SUB_ACTIVE = `sub-${RUN_ID}-a`;
const SUB_QUIET = `sub-${RUN_ID}-q`;
const SUB_AUTHOR = `sub-${RUN_ID}-au`;
const SUB_MENTION = `sub-${RUN_ID}-m`;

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
  return { status: res.status, body: parsed as { id?: string; message?: string } };
}

// Build a window centered on now (UTC) so the user is currently *inside* it.
function quietWindowAroundNow(): { start: string; end: string } {
  const now = new Date();
  const startMin = (now.getUTCHours() * 60 + now.getUTCMinutes() - 30 + 24 * 60) % (24 * 60);
  const endMin = (now.getUTCHours() * 60 + now.getUTCMinutes() + 30) % (24 * 60);
  const fmt = (m: number) => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
  return { start: fmt(startMin), end: fmt(endMin) };
}

before(async () => {
  await pool.query("select 1");
  await bootstrap();
  await new Promise<void>((resolve, reject) => {
    server = app.listen(0, (err?: Error) => (err ? reject(err) : resolve()));
  });
  const addr = server.address() as AddressInfo;
  baseUrl = `http://127.0.0.1:${addr.port}`;
  await api("/me"); // triggers seed() / migrations

  await withAdminContext(async () => {
    await pool.query(
      `insert into companies (id, name, code, is_active) values ($1, $2, $3, true)
       on conflict (id) do nothing`,
      [COMPANY, `${COMPANY} test co`, CODE],
    );
    const seedUser = async (id: string, role: string, quiet?: { start: string; end: string }) => {
      await pool.query(
        `insert into portal_users
           (id, name, email, role, department, status, company_id,
            quiet_hours_enabled, quiet_hours_start, quiet_hours_end, quiet_hours_timezone)
         values ($1, $2, $3, $4::portal_role, 'Test', 'active', $5, $6, $7, $8, 'UTC')
         on conflict (id) do nothing`,
        [
          id, `User ${id}`, `${id}@example.test`, role, COMPANY,
          quiet ? true : false,
          quiet?.start ?? "20:00",
          quiet?.end ?? "08:00",
        ],
      );
    };
    await seedUser(AUTHOR, "super_admin");
    await seedUser(ACTIVE_USER, "technician");
    await seedUser(QUIET_USER, "technician", quietWindowAroundNow());
    await seedUser(MENTION_USER, "technician");

    // Real-shaped push subscriptions targeting an allowlisted host
    // (fcm.googleapis.com). The endpoint is intentionally unreachable —
    // sendOne() will catch the network error and bump failure_count.
    const insertSub = async (id: string, userId: string) => {
      await pool.query(
        `insert into push_subscriptions (id, user_id, endpoint, p256dh, auth, company_id)
         values ($1, $2, $3, $4, $5, $6)
         on conflict (endpoint) do nothing`,
        [
          id, userId,
          `https://fcm.googleapis.com/fcm/send/${id}-${RUN_ID}`,
          // Valid base64url-shaped placeholder keys; web-push only validates length.
          "BNcRdreALRFXTkOOUHK1EtK2wtZ1pZ7E5DOHiD3jRgfqo3rjdTJDQHfYBkpJWj9G0pDg5wTRsxKUaC6PqhFyPaQ",
          "k8JV6sjdYhfXi5EZbZMSOQ",
          COMPANY,
        ],
      );
    };
    await insertSub(SUB_ACTIVE, ACTIVE_USER);
    await insertSub(SUB_QUIET, QUIET_USER);
    await insertSub(SUB_AUTHOR, AUTHOR);
    await insertSub(SUB_MENTION, MENTION_USER);
  });
  await seedCompanyDefaults(COMPANY);
});

after(async () => {
  if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
  await withAdminContext(async () => {
    await pool.query(`delete from push_subscriptions where user_id in ($1,$2,$3,$4)`, [AUTHOR, ACTIVE_USER, QUIET_USER, MENTION_USER]).catch(() => undefined);
    for (const t of ["announcement_reads", "announcements", "notifications", "activity_logs", "notification_preferences", "portal_users"]) {
      await pool.query(`delete from ${t} where company_id = $1`, [COMPANY]).catch(() => undefined);
    }
    await pool.query(`delete from companies where id = $1`, [COMPANY]).catch(() => undefined);
  });
});

async function readSub(id: string): Promise<{ failure_count: number; last_error_at: Date | null }> {
  const r = await pool.query<{ failure_count: number; last_error_at: Date | null }>(
    "select failure_count, last_error_at from push_subscriptions where id = $1",
    [id],
  );
  if (!r.rows[0]) throw new Error(`subscription ${id} not found`);
  return r.rows[0];
}

async function waitFor(predicate: () => Promise<boolean>, timeoutMs: number): Promise<boolean> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (await predicate()) return true;
    await new Promise((r) => setTimeout(r, 100));
  }
  return false;
}

test("opt-in announcement push: explicit fan-out attempts active recipient and skips author / mentioned / quiet-hours users", async () => {
  for (const id of [SUB_ACTIVE, SUB_QUIET, SUB_AUTHOR, SUB_MENTION]) {
    assert.strictEqual((await readSub(id)).failure_count, 0, `${id} should start with failure_count=0`);
  }

  const res = await api("/announcements", {
    method: "POST",
    userId: AUTHOR,
    body: {
      title: `Quiet ${RUN_ID}`,
      // @mention the mention user — must be excluded from the explicit
      // push fan-out per spec (already covered by an in-app assertion in
      // announcementPushHttp; this asserts the explicit push path too).
      body: `Push routing test. cc @[Mentioned](${MENTION_USER})`,
      pinned: false,
      targetRoles: ["technician"],
      sendPush: true,
      pushRoles: ["technician"],
    },
  });
  assert.strictEqual(res.status, 201, `expected 201, got ${res.status}: ${JSON.stringify(res.body)}`);

  // Push fan-out is fire-and-forget via tenantCtx.exit(); poll for the
  // failure_count update on the active subscription.
  const attempted = await waitFor(async () => (await readSub(SUB_ACTIVE)).failure_count > 0, 5000);
  assert.ok(attempted, "active user's push should have been attempted (sendOne would bump failure_count on network error)");

  // Author is implicitly always excluded (super_admin role isn't in
  // pushRoles=['technician'] anyway), but pin the assertion for clarity.
  const afterAuthor = await readSub(SUB_AUTHOR);
  assert.strictEqual(afterAuthor.failure_count, 0, "author's push must NOT have been attempted");

  // Mentioned user IS a technician (in pushRoles) but must still be skipped
  // because they're @mentioned — proves filterAnnouncementPushRecipients
  // runs in the real HTTP path, not just the unit test.
  const afterMention = await readSub(SUB_MENTION);
  assert.strictEqual(afterMention.failure_count, 0, "@mentioned user's push must NOT have been attempted");
  assert.strictEqual(afterMention.last_error_at, null, "@mentioned user's last_error_at must remain null");

  // Quiet user's subscription must remain pristine — the route never called
  // sendWebPush for them.
  const afterQuiet = await readSub(SUB_QUIET);
  assert.strictEqual(afterQuiet.failure_count, 0, "quiet-hours user's push must NOT have been attempted");
  assert.strictEqual(afterQuiet.last_error_at, null, "quiet-hours user's last_error_at must remain null");
});
