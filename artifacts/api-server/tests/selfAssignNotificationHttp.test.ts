// HTTP integration test: self-assignment notifications.
//
// Previously the create/update handlers for tickets and tasks skipped the
// notify() call when the assignee equalled the actor (`!== req.portalUser!.id`).
// That meant a user picking up their own ticket got no inbox record. The
// product change is to *always* notify on assignment so newly-assigned
// items are never invisible — including self-assignment.
//
// Verifies:
//   1. POST /tickets with assignedToId === me  → notification row created.
//   2. PATCH /tickets/:id reassigning to me   → notification row created.
//   3. POST /tasks   with assignedToId === me  → notification row created.

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { pool } from "@workspace/db";

process.env.PORTAL_TEST_AUTH_BYPASS = "1";
if (!process.env.NODE_ENV) process.env.NODE_ENV = "test";

const { default: app } = await import("../src/app");
const { bootstrap, withAdminContext } = await import("../src/routes/portal");

const RUN_ID = `sa${Date.now()}${Math.floor(Math.random() * 1e6)}`;
const COMPANY = `co-${RUN_ID}`;
const CODE = `SA${RUN_ID.slice(-4).toUpperCase()}`;
const ME = `u-${RUN_ID}-me`;
const OTHER = `u-${RUN_ID}-other`;
const CLIENT = `cl-${RUN_ID}`;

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

async function notificationsFor(userId: string, category: string, entityId?: string): Promise<Array<{ title: string; entity_id: string }>> {
  return await withAdminContext(async () => {
    const r = await pool.query<{ title: string; entity_id: string }>(
      entityId
        ? `select title, entity_id from notifications where user_id = $1 and category = $2 and entity_id = $3`
        : `select title, entity_id from notifications where user_id = $1 and category = $2`,
      entityId ? [userId, category, entityId] : [userId, category],
    );
    return r.rows;
  });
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
    await pool.query(
      `insert into companies (id, name, code, is_active) values ($1, $2, $3, true) on conflict (id) do nothing`,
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
    await seedUser(ME, "super_admin");
    await seedUser(OTHER, "technician");
    await pool.query(
      `insert into clients (id, business_name, main_contact, phone, email, address, status, company_id)
       values ($1, $2, '', '', '', '', 'active', $3)
       on conflict (id) do nothing`,
      [CLIENT, `Client ${RUN_ID}`, COMPANY],
    );
  });
});

after(async () => {
  if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
  await withAdminContext(async () => {
    for (const t of ["notifications", "tasks", "tickets", "portal_users", "clients"]) {
      await pool.query(`delete from ${t} where company_id = $1`, [COMPANY]).catch(() => undefined);
    }
    await pool.query(`delete from companies where id = $1`, [COMPANY]).catch(() => undefined);
  });
});

test("POST /tickets — self-assignment creates a ticket.assigned notification for the creator", async () => {
  const dueDate = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
  const res = await api("/tickets", {
    method: "POST",
    userId: ME,
    body: {
      title: `Self-assign ticket ${RUN_ID}`,
      description: "Picked up by myself.",
      clientId: CLIENT,
      category: "Support",
      priority: "Medium",
      status: "Open",
      assignedToId: ME,
      dueDate,
    },
  });
  assert.strictEqual(res.status, 201, `expected 201, got ${res.status}: ${JSON.stringify(res.body)}`);
  const ticketId = (res.body as { id: string }).id;

  const notifs = await notificationsFor(ME, "ticket.assigned", ticketId);
  assert.strictEqual(notifs.length, 1, `expected exactly 1 self-assignment notification, got ${notifs.length}`);
  assert.match(notifs[0].title, /assigned/i);
});

test("PATCH /tickets/:id — reassigning to self creates a ticket.assigned notification", async () => {
  const dueDate = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
  // Create a ticket assigned to OTHER, then reassign to ME.
  const create = await api("/tickets", {
    method: "POST",
    userId: ME,
    body: {
      title: `Reassign ticket ${RUN_ID}`,
      description: "Reassign to self.",
      clientId: CLIENT,
      category: "Support",
      priority: "Low",
      status: "Open",
      assignedToId: OTHER,
      dueDate,
    },
  });
  assert.strictEqual(create.status, 201);
  const ticketId = (create.body as { id: string }).id;

  const before = await notificationsFor(ME, "ticket.assigned", ticketId);
  assert.strictEqual(before.length, 0, "ME should have no notification before reassignment");

  const patch = await api(`/tickets/${ticketId}`, {
    method: "PATCH",
    userId: ME,
    body: { assignedToId: ME },
  });
  assert.strictEqual(patch.status, 200, `expected 200, got ${patch.status}: ${JSON.stringify(patch.body)}`);

  const after = await notificationsFor(ME, "ticket.assigned", ticketId);
  assert.strictEqual(after.length, 1, "ME should be notified after reassigning a ticket to themselves");
});

test("POST /tasks — self-assignment creates a task.assigned notification", async () => {
  const dueDate = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
  const res = await api("/tasks", {
    method: "POST",
    userId: ME,
    body: {
      title: `Self-assign task ${RUN_ID}`,
      assignedToId: ME,
      dueDate,
      priority: "Medium",
      status: "Pending",
    },
  });
  assert.strictEqual(res.status, 201, `expected 201, got ${res.status}: ${JSON.stringify(res.body)}`);
  const taskId = (res.body as { id: string }).id;

  const notifs = await notificationsFor(ME, "task.assigned", taskId);
  assert.strictEqual(notifs.length, 1, `expected exactly 1 self-task-assignment notification, got ${notifs.length}`);
});
