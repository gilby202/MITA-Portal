// Transaction-commit guard suite (Task #189).
//
// Pathological bug class this guards against: a request handler returns 2xx
// and the response says "the row was updated", but the per-request transaction
// was actually aborted by a side-effect (e.g. background web-push delivery
// errored on the request's tenant-bound DB client) and the COMMIT silently
// became a ROLLBACK. The original bug surfaced on PATCH /admin/users/:id —
// the API returned 200 OK while the database row was unchanged.
//
// What this suite proves:
//
//   (1) For a representative write endpoint per category — user update,
//       ticket update, task complete, ticket comment add — a successful 2xx
//       response is matched by an actual DB change. We capture the row's
//       updated_at + the changed column BEFORE the request, fire the
//       request, and re-read the row via withAdminContext (which bypasses
//       RLS) to confirm updated_at advanced and the new column value
//       persisted.
//
//   (2) The notification path is *deliberately enabled* — VAPID keys are
//       provided via env vars and a real push_subscriptions row exists for
//       each recipient, so deliverChannel('push') actually invokes
//       sendWebPush. The webpush HTTPS call itself is stubbed so the test
//       doesn't hit the network, but every pool.query inside sendWebPush
//       still runs end-to-end. Any regression that re-routes background
//       push work back through the request's tenant transaction (i.e.
//       removes the tenantCtx.exit() in deliverChannel) would have its
//       queries hit the open request transaction and surface here.
//
//   (3) The defensive log line `tenantClient: COMMIT was converted to
//       ROLLBACK` is captured by patching logger.error before app import.
//       After every test (and in a final belt-and-suspenders test) the
//       captured buffer is asserted empty — so if any future change
//       reintroduces the silent-rollback bug, this suite fails loudly with
//       the offending log context attached.
//
// The suite reuses the strictly-guarded test auth bypass
// (PORTAL_TEST_AUTH_BYPASS + non-production NODE_ENV) so requests can act
// as a seeded portal user without standing up real Clerk sessions.

import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import webpush from "web-push";
import { pool } from "@workspace/db";

// ────────────────────────────────────────────────────────────────────────
// Module-load-time setup. Must run BEFORE any import that could read these
// env vars at module scope.
// ────────────────────────────────────────────────────────────────────────

// Real VAPID keys so loadVapid() takes the env-var fast path and never
// touches app_settings (which would otherwise require CREATE on schema
// public for portal_app and could itself abort the request transaction).
const vapid = webpush.generateVAPIDKeys();
process.env.VAPID_PUBLIC_KEY = vapid.publicKey;
process.env.VAPID_PRIVATE_KEY = vapid.privateKey;
process.env.VAPID_SUBJECT = "mailto:test@example.test";

// Stub the actual HTTPS push delivery. We deliberately keep every other
// part of the push pipeline live (loadVapid, the push_subscriptions
// SELECT, the per-sub iteration) — only the real network call to
// fcm.googleapis.com is replaced. That preserves the "background work
// runs queries through the request's connection pool" surface area we
// want to guard against without making the test depend on the network.
const _origSendNotification = webpush.sendNotification;
(webpush as unknown as { sendNotification: (...a: unknown[]) => Promise<unknown> }).sendNotification =
  async () => ({ statusCode: 201, body: "", headers: {} });

// Test-only auth bypass + non-prod NODE_ENV (must be set before app import).
process.env.PORTAL_TEST_AUTH_BYPASS = "1";
if (!process.env.NODE_ENV) process.env.NODE_ENV = "test";
assert.notStrictEqual(
  process.env.NODE_ENV,
  "production",
  "transaction-commit-guard suite must not run with NODE_ENV=production",
);

// Import the logger BEFORE app/portal so we can wrap logger.error and have
// the wrapper observed by every later caller (portal.ts captures the same
// singleton; method lookups on `logger.error` happen at call time, so the
// patched function is what actually fires from inside tenantClient).
const { logger } = await import("../src/lib/logger");

type CapturedRollback = { ctx: unknown; msg: string; testLabel: string | null };
// Per-test buffer: cleared by beforeEach so each per-endpoint test only
// blames its own request when the sentinel fires.
const rollbackLogEntries: CapturedRollback[] = [];
// All-time buffer: NEVER cleared. Used by the final belt-and-suspenders
// test to catch rollback logs fired by void-fired async push tasks AFTER
// the test that triggered them already passed (and after beforeEach
// cleared the per-test buffer for the next test). Without this we'd lose
// genuine cross-test late-log signal.
const allRollbackLogEntries: CapturedRollback[] = [];
let currentTestLabel: string | null = null;
const ROLLBACK_SENTINEL = "COMMIT was converted to ROLLBACK";

const origLoggerError = logger.error.bind(logger);
const patchedLoggerError = function patchedLoggerError(...args: unknown[]): void {
  // Pino accepts (msg), (ctx, msg), (ctx, msg, ...interpolation). Find the
  // first string argument — that is the human-readable message.
  const msg = args.find((a): a is string => typeof a === "string");
  if (msg && msg.includes(ROLLBACK_SENTINEL)) {
    const entry: CapturedRollback = {
      ctx: typeof args[0] === "object" && args[0] !== null ? args[0] : null,
      msg,
      testLabel: currentTestLabel,
    };
    rollbackLogEntries.push(entry);
    allRollbackLogEntries.push(entry);
  }
  (origLoggerError as unknown as (...a: unknown[]) => void)(...args);
};
(logger as unknown as { error: unknown }).error = patchedLoggerError;

const { default: app } = await import("../src/app");
const { bootstrap, withAdminContext, withTenantContext, seedCompanyDefaults } =
  await import("../src/routes/portal");

// ────────────────────────────────────────────────────────────────────────
// Test scaffolding
// ────────────────────────────────────────────────────────────────────────

const RUN_ID = `tcg${Date.now()}${Math.floor(Math.random() * 1e6)}`;
const COMPANY_ID = `co-${RUN_ID}`;
const COMPANY_CODE = `TCG${RUN_ID.slice(-5).toUpperCase()}`;
const ADMIN_ID = `u-${RUN_ID}-adm`;
const WORKER_ID = `u-${RUN_ID}-wrk`;

let server: Server;
let baseUrl = "";
let clientId = "";
let ticketId = "";
let taskId = "";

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
  // The request transaction is committed asynchronously inside the
  // res.on("finish") handler installed by tenantClient — fetch() resolves
  // as soon as the response body is received, which is *before* COMMIT
  // returns from Postgres. Without a brief settling pause, a follow-up
  // read for the row we just wrote can race the in-flight COMMIT and see
  // the pre-update snapshot, producing a false positive for this guard.
  await new Promise((r) => setTimeout(r, 75));
  return { status: res.status, body: parsed as T };
}

function futureIsoDate(daysAhead: number): string {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() + daysAhead);
  return d.toISOString();
}

// Read a row via admin_mode so RLS doesn't filter it out. This is the same
// mechanism withAdminContext uses for migrations — superuser would bypass
// RLS too, but going through portal_app + admin_mode keeps us honest about
// the policy actually being in place.
async function readRow<T extends Record<string, unknown>>(
  table: string,
  id: string,
): Promise<T | null> {
  const r = await withAdminContext(async () =>
    pool.query<T>(`select * from ${table} where id = $1`, [id]),
  );
  return (r.rows[0] as T | undefined) ?? null;
}

function assertNoRollbackLog(label: string): void {
  // Tag the per-test buffer with the test label *now* so any late entries
  // (fired by void async work after this test returns) carry the label of
  // the test that originally triggered them.
  currentTestLabel = label;
  if (rollbackLogEntries.length === 0) return;
  const summary = rollbackLogEntries
    .map((e) => `  ${e.msg} ${JSON.stringify(e.ctx)}`)
    .join("\n");
  assert.fail(
    `${label}: tenantClient logged "${ROLLBACK_SENTINEL}" — a successful HTTP response was paired with a silently-rolled-back transaction:\n${summary}`,
  );
}

// ────────────────────────────────────────────────────────────────────────
// Setup: bootstrap → start server → seed tenant, users, push subs, fixtures
// ────────────────────────────────────────────────────────────────────────

before(async () => {
  await pool.query("select 1");
  await bootstrap();

  await new Promise<void>((resolve, reject) => {
    server = app.listen(0, (err?: Error) => (err ? reject(err) : resolve()));
  });
  const addr = server.address() as AddressInfo;
  baseUrl = `http://127.0.0.1:${addr.port}`;

  // Warmup: trigger seed() so subsequent inserts find the schema in place.
  await api("/me");

  // Seed a fresh tenant + super_admin actor + technician recipient. The
  // technician is the assignee of the ticket and task so they can update
  // their own task without manage_tasks (PATCH /tasks/:id allows owners).
  await withAdminContext(async () => {
    await pool.query(
      `insert into companies (id, name, code, is_active) values ($1, $2, $3, true)
       on conflict (id) do nothing`,
      [COMPANY_ID, `${COMPANY_ID} test co`, COMPANY_CODE],
    );
    await pool.query(
      `insert into portal_users (id, name, email, role, department, status, company_id)
       values ($1, $2, $3, 'super_admin', 'Test', 'active', $4)
       on conflict (id) do nothing`,
      [ADMIN_ID, `Admin ${ADMIN_ID}`, `${ADMIN_ID}@example.test`, COMPANY_ID],
    );
    await pool.query(
      `insert into portal_users (id, name, email, role, department, status, company_id)
       values ($1, $2, $3, 'technician', 'Field', 'active', $4)
       on conflict (id) do nothing`,
      [WORKER_ID, `Worker ${WORKER_ID}`, `${WORKER_ID}@example.test`, COMPANY_ID],
    );
  });

  await seedCompanyDefaults(COMPANY_ID);

  // Push subscriptions for both users so deliverChannel('push') actually
  // runs sendWebPush for every notification fired in these tests. Without
  // a row here, sendWebPush's `if (subs.rows.length === 0) return` short-
  // circuits before exercising any of the connection-pool code path we
  // are guarding against. Endpoints use a real allowlisted host so a
  // hypothetical future test that registers them through the public API
  // (validatePushEndpoint) would also pass.
  await withTenantContext(COMPANY_ID, async () => {
    for (const uid of [ADMIN_ID, WORKER_ID]) {
      await pool.query(
        `insert into push_subscriptions (id, user_id, endpoint, p256dh, auth)
         values ($1, $2, $3, $4, $5)`,
        [
          `push-${uid}`,
          uid,
          `https://fcm.googleapis.com/fcm/send/test-${uid}-${RUN_ID}`,
          "BMxX".padEnd(88, "A"),
          "BAuth".padEnd(24, "A"),
        ],
      );
    }
  });

  // Fixture rows used by the per-endpoint tests.
  const cli = await api<{ id: string }>("/clients", {
    method: "POST",
    userId: ADMIN_ID,
    body: {
      businessName: `Client-${RUN_ID}`,
      mainContactFirst: "First",
      mainContactLast: "Last",
      phone: "555-0100",
      email: `c-${RUN_ID}@example.test`,
      address: "1 Test St",
      tags: [],
    },
  });
  assert.strictEqual(cli.status, 201, `client create failed: ${JSON.stringify(cli)}`);
  clientId = cli.body.id;

  const tic = await api<{ id: string }>("/tickets", {
    method: "POST",
    userId: ADMIN_ID,
    body: {
      title: `Ticket-${RUN_ID}`,
      description: "guard test",
      clientId,
      category: "General",
      source: "Portal",
      priority: "Medium",
      status: "New",
      assignedToId: WORKER_ID,
      dueDate: futureIsoDate(7),
      billingStatus: "Non-billable",
    },
  });
  assert.strictEqual(tic.status, 201, `ticket create failed: ${JSON.stringify(tic)}`);
  ticketId = tic.body.id;

  const tsk = await api<{ id: string }>("/tasks", {
    method: "POST",
    userId: ADMIN_ID,
    body: {
      title: `Task-${RUN_ID}`,
      assignedToId: WORKER_ID,
      dueDate: futureIsoDate(3),
      priority: "Medium",
      status: "Pending",
    },
  });
  assert.strictEqual(tsk.status, 201, `task create failed: ${JSON.stringify(tsk)}`);
  taskId = tsk.body.id;

  // Drain anything captured during setup — every per-test assertion below
  // wants to attribute rollback logs to the test that triggered them.
  // Both buffers are cleared here so setup-time noise doesn't surface as a
  // failure in the per-test or final cross-suite checks.
  rollbackLogEntries.length = 0;
  allRollbackLogEntries.length = 0;
});

after(async () => {
  if (server) await new Promise<void>((resolve) => server.close(() => resolve()));

  // Restore patches so other suites in the same process (if any) are
  // unaffected.
  (logger as unknown as { error: unknown }).error = origLoggerError;
  (webpush as unknown as { sendNotification: unknown }).sendNotification = _origSendNotification;

  // Cleanup: delete tenant-scoped rows in FK-safe-ish order. Failures are
  // swallowed so a partial setup doesn't mask the original test failure.
  await withAdminContext(async () => {
    const cleanupTables = [
      "notifications",
      "tasks",
      "ticket_comments",
      "ticket_work_sessions",
      "tickets",
      "client_notes",
      "client_contacts",
      "clients",
      "push_subscriptions",
      "activity_logs",
      "system_settings",
      "app_settings",
      "role_profile_permissions",
      "checklist_templates",
      "checklist_template_settings",
      "checklist_default_templates",
      "checklist_default_settings",
      "pto_policies",
      "notification_preferences",
      "portal_users",
    ];
    for (const tbl of cleanupTables) {
      await pool.query(`delete from ${tbl} where company_id = $1`, [COMPANY_ID]).catch(() => undefined);
    }
    await pool.query("delete from companies where id = $1", [COMPANY_ID]).catch(() => undefined);
  });
});

// Each test starts with a clean rollback-log buffer so any captured entry
// is attributable to the request fired by *that* test.
beforeEach(() => {
  rollbackLogEntries.length = 0;
});

// ────────────────────────────────────────────────────────────────────────
// Per-endpoint guards: 2xx response ⇔ DB row actually changed.
// ────────────────────────────────────────────────────────────────────────

test("PATCH /admin/users/:id (user update): 200 + DB row actually changed (push delivery enabled)", async () => {
  const beforeRow = await readRow<{ updated_at: Date; department: string }>("portal_users", WORKER_ID);
  assert.ok(beforeRow, "worker row missing before update");
  // Postgres now() has microsecond resolution; a tiny pause makes the
  // strictly-greater assertion below stable across fast hardware.
  await new Promise((r) => setTimeout(r, 5));

  const newDepartment = `Helpdesk-${Date.now()}`;
  const res = await api(`/admin/users/${WORKER_ID}`, {
    method: "PATCH",
    userId: ADMIN_ID,
    body: { department: newDepartment },
  });
  assert.strictEqual(res.status, 200, `unexpected status: ${JSON.stringify(res)}`);

  // Rollback-log check FIRST so a silent ROLLBACK is surfaced with its own
  // diagnostic message instead of being masked by the downstream "row did
  // not change" assertion (which is a *consequence* of the rollback).
  assertNoRollbackLog("PATCH /admin/users/:id");

  const afterRow = await readRow<{ updated_at: Date; department: string }>("portal_users", WORKER_ID);
  assert.ok(afterRow, "worker row missing after update");
  assert.strictEqual(
    afterRow.department,
    newDepartment,
    "200 OK but department column did not actually change in DB",
  );
  assert.ok(
    new Date(afterRow.updated_at).getTime() > new Date(beforeRow.updated_at).getTime(),
    `200 OK but updated_at did not advance (before=${new Date(beforeRow.updated_at).toISOString()} after=${new Date(afterRow.updated_at).toISOString()})`,
  );
});

test("PATCH /tickets/:id (ticket update): 200 + DB row actually changed (push delivery enabled)", async () => {
  const beforeRow = await readRow<{ updated_at: Date; status: string }>("tickets", ticketId);
  assert.ok(beforeRow, "ticket row missing before update");
  await new Promise((r) => setTimeout(r, 5));

  const res = await api(`/tickets/${ticketId}`, {
    method: "PATCH",
    userId: ADMIN_ID,
    body: { status: "In Progress" },
  });
  assert.strictEqual(res.status, 200, `unexpected status: ${JSON.stringify(res)}`);

  assertNoRollbackLog("PATCH /tickets/:id");

  const afterRow = await readRow<{ updated_at: Date; status: string }>("tickets", ticketId);
  assert.ok(afterRow, "ticket row missing after update");
  assert.strictEqual(
    afterRow.status,
    "In Progress",
    "200 OK but ticket status column did not actually change in DB",
  );
  assert.ok(
    new Date(afterRow.updated_at).getTime() > new Date(beforeRow.updated_at).getTime(),
    `200 OK but updated_at did not advance (before=${new Date(beforeRow.updated_at).toISOString()} after=${new Date(afterRow.updated_at).toISOString()})`,
  );
});

test("PATCH /tasks/:id (task complete): 200 + DB row actually changed (push delivery enabled)", async () => {
  const beforeRow = await readRow<{ updated_at: Date; status: string }>("tasks", taskId);
  assert.ok(beforeRow, "task row missing before update");
  await new Promise((r) => setTimeout(r, 5));

  // Worker is the assignee, so PATCH /tasks/:id allows them to update
  // without manage_tasks. Status flip to Completed also fires a
  // task.completed notification → push delivery to the task creator
  // (admin), exercising the bg-work code path.
  const res = await api(`/tasks/${taskId}`, {
    method: "PATCH",
    userId: WORKER_ID,
    body: { status: "Completed" },
  });
  assert.strictEqual(res.status, 200, `unexpected status: ${JSON.stringify(res)}`);

  assertNoRollbackLog("PATCH /tasks/:id");

  const afterRow = await readRow<{ updated_at: Date; status: string }>("tasks", taskId);
  assert.ok(afterRow, "task row missing after update");
  assert.strictEqual(
    afterRow.status,
    "Completed",
    "200 OK but task status column did not actually change in DB",
  );
  assert.ok(
    new Date(afterRow.updated_at).getTime() > new Date(beforeRow.updated_at).getTime(),
    `200 OK but updated_at did not advance (before=${new Date(beforeRow.updated_at).toISOString()} after=${new Date(afterRow.updated_at).toISOString()})`,
  );
});

test("POST /tickets/:id/comments (comment add): 201 + DB row actually inserted (push delivery enabled)", async () => {
  // ticket_comments has no updated_at column, so the proof of "the write
  // really happened" is that the comment row exists with the body we sent.
  const commentBody = `Guard comment ${Date.now()}`;
  const res = await api<{ id: string }>(`/tickets/${ticketId}/comments`, {
    method: "POST",
    userId: ADMIN_ID,
    body: { body: commentBody },
  });
  assert.strictEqual(res.status, 201, `unexpected status: ${JSON.stringify(res)}`);
  const commentId = res.body.id;
  assert.ok(commentId, "comment id missing in response");

  assertNoRollbackLog("POST /tickets/:id/comments");

  const row = await readRow<{ body: string; ticket_id: string }>(
    "ticket_comments",
    commentId,
  );
  assert.ok(
    row,
    `201 Created but comment row ${commentId} is not in DB — silent rollback`,
  );
  assert.strictEqual(
    row.body,
    commentBody,
    "201 Created but comment body did not actually persist",
  );
  assert.strictEqual(row.ticket_id, ticketId);
});

test("no rollback-guard log lines were emitted across all guarded write endpoints", async () => {
  // Belt-and-suspenders. Each per-endpoint test already checks the buffer
  // for its own request, but a final scan catches any rollback log fired
  // by the void-fired async push tasks AFTER the test that triggered them
  // had already returned (and after beforeEach cleared the per-test
  // buffer for the next test). We use the all-time buffer here — which
  // is *never* cleared by beforeEach — so genuine cross-test late-log
  // signal isn't lost. A short pause first gives any straggler async
  // push tasks a chance to either succeed cleanly or surface a rollback
  // log before we make the final assertion.
  await new Promise((r) => setTimeout(r, 250));
  if (allRollbackLogEntries.length > 0) {
    const summary = allRollbackLogEntries
      .map((e) => `  [${e.testLabel ?? "<no test>"}] ${e.msg} ${JSON.stringify(e.ctx)}`)
      .join("\n");
    assert.fail(
      `tenantClient logged "${ROLLBACK_SENTINEL}" ${allRollbackLogEntries.length} time(s) during this suite:\n${summary}`,
    );
  }
});
