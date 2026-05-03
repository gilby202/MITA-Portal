// HTTP integration test: @-mention notifications across newly-instrumented
// surfaces (task notes, client notes, asset notes, profile bio, ticket
// description / internal notes).
//
// Each surface should produce exactly one `mention` notification for the
// mentioned user when the actor mentions someone other than themselves.

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { pool } from "@workspace/db";

process.env.PORTAL_TEST_AUTH_BYPASS = "1";
if (!process.env.NODE_ENV) process.env.NODE_ENV = "test";

const { default: app } = await import("../src/app");
const { bootstrap, withAdminContext } = await import("../src/routes/portal");

const RUN_ID = `mn${Date.now()}${Math.floor(Math.random() * 1e6)}`;
const COMPANY = `co-${RUN_ID}`;
const CODE = `MN${RUN_ID.slice(-4).toUpperCase()}`;
const ME = `u-${RUN_ID}-me`;
const TARGET = `u-${RUN_ID}-target`;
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

async function mentionsFor(userId: string, entityType?: string, entityId?: string) {
  return await withAdminContext(async () => {
    const r = await pool.query<{ title: string; entity_type: string; entity_id: string }>(
      `select title, entity_type, entity_id from notifications
       where user_id = $1 and category = 'mention'
       ${entityType ? "and entity_type = $2" : ""}
       ${entityId ? "and entity_id = $3" : ""}`,
      entityType && entityId ? [userId, entityType, entityId]
        : entityType ? [userId, entityType]
        : [userId],
    );
    return r.rows;
  });
}

const mentionToken = (id: string, name: string) => `@[${name}](${id})`;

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
    await seedUser(TARGET, "technician");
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
    for (const t of ["notifications", "client_notes", "tasks", "tickets", "assets", "portal_users", "clients"]) {
      await pool.query(`delete from ${t} where company_id = $1`, [COMPANY]).catch(() => undefined);
    }
    await pool.query(`delete from companies where id = $1`, [COMPANY]).catch(() => undefined);
  });
});

test("POST /tickets — @-mention in description fires a mention notification", async () => {
  const dueDate = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
  const res = await api("/tickets", {
    method: "POST",
    userId: ME,
    body: {
      title: `Mention ticket ${RUN_ID}`,
      description: `Hey ${mentionToken(TARGET, "Target User")} please look.`,
      clientId: CLIENT,
      category: "Support",
      priority: "Medium",
      status: "Open",
      dueDate,
    },
  });
  assert.strictEqual(res.status, 201, JSON.stringify(res.body));
  const ticketId = (res.body as { id: string }).id;
  const m = await mentionsFor(TARGET, "ticket", ticketId);
  assert.strictEqual(m.length, 1, `expected 1 ticket mention, got ${m.length}`);
});

test("POST /tasks — @-mention in notes fires a mention notification", async () => {
  const dueDate = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
  const res = await api("/tasks", {
    method: "POST",
    userId: ME,
    body: {
      title: `Mention task ${RUN_ID}`,
      dueDate,
      priority: "Low",
      status: "Pending",
      notes: `cc ${mentionToken(TARGET, "Target User")}`,
    },
  });
  assert.strictEqual(res.status, 201, JSON.stringify(res.body));
  const taskId = (res.body as { id: string }).id;
  const m = await mentionsFor(TARGET, "task", taskId);
  assert.strictEqual(m.length, 1);
});

test("PATCH /tasks/:id — adding a new mention in notes pings only the new user", async () => {
  const dueDate = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
  const create = await api("/tasks", {
    method: "POST",
    userId: ME,
    body: { title: `Edit-task ${RUN_ID}`, dueDate, priority: "Low", status: "Pending", notes: "no mentions yet" },
  });
  const taskId = (create.body as { id: string }).id;
  const before = await mentionsFor(TARGET, "task", taskId);
  assert.strictEqual(before.length, 0);
  const patch = await api(`/tasks/${taskId}`, {
    method: "PATCH",
    userId: ME,
    body: { notes: `now mentioning ${mentionToken(TARGET, "Target User")}` },
  });
  assert.strictEqual(patch.status, 200, JSON.stringify(patch.body));
  const after = await mentionsFor(TARGET, "task", taskId);
  assert.strictEqual(after.length, 1);
});

test("POST /clients/:id/notes — @-mention in body fires a mention notification", async () => {
  const res = await api(`/clients/${CLIENT}/notes`, {
    method: "POST",
    userId: ME,
    body: { body: `fyi ${mentionToken(TARGET, "Target User")}`, visibility: "general_internal" },
  });
  assert.strictEqual(res.status, 201, JSON.stringify(res.body));
  const m = await mentionsFor(TARGET, "client", CLIENT);
  assert.strictEqual(m.length, 1);
});

test("POST /assets — @-mention in notes fires a mention notification", async () => {
  const res = await api("/assets", {
    method: "POST",
    userId: ME,
    body: {
      assetTag: `MN-${RUN_ID.slice(-6)}`,
      category: "Laptop",
      serialNumber: "SN1",
      status: "Available",
      location: "HQ",
      notes: `assigned-by ${mentionToken(TARGET, "Target User")}`,
    },
  });
  assert.strictEqual(res.status, 201, JSON.stringify(res.body));
  const assetId = (res.body as { id: string }).id;
  const m = await mentionsFor(TARGET, "asset", assetId);
  assert.strictEqual(m.length, 1);
});

test("PATCH /profile/me — adding a new @-mention in bio pings the target", async () => {
  const res = await api("/profile/me", {
    method: "PATCH",
    userId: ME,
    body: { bio: `working with ${mentionToken(TARGET, "Target User")} on infra` },
  });
  assert.strictEqual(res.status, 200, JSON.stringify(res.body));
  const m = await mentionsFor(TARGET, "user", ME);
  assert.strictEqual(m.length, 1);
});

test("self-mention does not produce a notification", async () => {
  const dueDate = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
  const res = await api("/tasks", {
    method: "POST",
    userId: ME,
    body: { title: `self-mention ${RUN_ID}`, dueDate, priority: "Low", status: "Pending", notes: `me ${mentionToken(ME, "Me")}` },
  });
  assert.strictEqual(res.status, 201);
  const taskId = (res.body as { id: string }).id;
  const m = await mentionsFor(ME, "task", taskId);
  assert.strictEqual(m.length, 0);
});
