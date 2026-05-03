// Task #203 — role hierarchy enforcement on /api/admin/users.
//
// The portal admin endpoints must restrict creation, editing, and deletion
// of users to roles that rank strictly below the actor's own. super_admin
// is exempt from the rank check and may operate on any role.
//
// Auth + tenant bootstrap mirrors timesheetDateFormat.test.ts.

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { pool } from "@workspace/db";

process.env.PORTAL_TEST_AUTH_BYPASS = "1";
if (!process.env.NODE_ENV) process.env.NODE_ENV = "test";
assert.notStrictEqual(
  process.env.NODE_ENV,
  "production",
  "user role hierarchy test must not run with NODE_ENV=production",
);

const { default: app } = await import("../src/app");
const { withAdminContext, seedCompanyDefaults } = await import(
  "../src/routes/portal"
);

const RUN = `urh${Date.now()}${Math.floor(Math.random() * 1e6)}`;
const COMPANY = `co-${RUN}`;
const CODE = `URH${RUN.slice(-5).toUpperCase()}`;
const SUPER = `u-${RUN}-super`;
const ADMIN = `u-${RUN}-admin`;
const MANAGER = `u-${RUN}-manager`;
const TECH = `u-${RUN}-tech`;
const PEER_ADMIN = `u-${RUN}-padmin`;
const PEER_MANAGER = `u-${RUN}-pmgr`;

let server: Server;
let baseUrl = "";

async function seedUser(id: string, role: string) {
  await pool.query(
    `insert into portal_users (id, name, email, role, department, status, company_id)
     values ($1, $2, $3, $4, 'Test', 'active', $5)
     on conflict (id) do nothing`,
    [id, id, `${id}@example.test`, role, COMPANY],
  );
}

async function asUser(userId: string, init: RequestInit & { path: string }) {
  const { path, headers, ...rest } = init;
  const res = await fetch(`${baseUrl}${path}`, {
    ...rest,
    headers: {
      "content-type": "application/json",
      "x-test-portal-user-id": userId,
      ...(headers as Record<string, string> | undefined),
    },
  });
  const text = await res.text();
  let body: unknown = undefined;
  try { body = text ? JSON.parse(text) : undefined; } catch { body = text; }
  return { status: res.status, body: body as any, raw: text };
}

before(async () => {
  await pool.query("select 1");
  await new Promise<void>((resolve, reject) => {
    server = app.listen(0, (err?: Error) => (err ? reject(err) : resolve()));
  });
  const addr = server.address() as AddressInfo;
  baseUrl = `http://127.0.0.1:${addr.port}`;

  await withAdminContext(async () => {
    await pool.query(
      `insert into companies (id, name, code, is_active)
       values ($1, $2, $3, true)
       on conflict (id) do nothing`,
      [COMPANY, `${COMPANY} test co`, CODE],
    );
    await seedUser(SUPER, "super_admin");
    await seedUser(ADMIN, "admin");
    await seedUser(MANAGER, "manager");
    await seedUser(TECH, "technician");
    await seedUser(PEER_ADMIN, "admin");
    await seedUser(PEER_MANAGER, "manager");
  });
  await seedCompanyDefaults(COMPANY);
});

after(async () => {
  if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
  await withAdminContext(async () => {
    // Clean up anything created during the run by either the seeded users
    // or the test bodies themselves.
    await pool.query(
      `delete from portal_users where company_id = $1`,
      [COMPANY],
    ).catch(() => undefined);
    await pool.query(
      `delete from companies where id = $1`,
      [COMPANY],
    ).catch(() => undefined);
  });
});

test("(203) admin cannot create another admin", async () => {
  const res = await asUser(ADMIN, {
    path: "/api/admin/users",
    method: "POST",
    body: JSON.stringify({
      name: `${RUN} blocked admin`,
      email: `${RUN}-blocked-admin@example.test`,
      role: "admin",
      department: "Test",
    }),
  });
  assert.equal(res.status, 403, `expected 403, got ${res.status}: ${res.raw}`);
  assert.match(String(res.body?.message ?? ""), /below your own/i);
});

test("(203) admin can create a manager", async () => {
  const res = await asUser(ADMIN, {
    path: "/api/admin/users",
    method: "POST",
    body: JSON.stringify({
      name: `${RUN} ok manager`,
      email: `${RUN}-ok-manager@example.test`,
      role: "manager",
      department: "Test",
    }),
  });
  assert.equal(res.status, 201, `expected 201, got ${res.status}: ${res.raw}`);
  assert.equal(res.body?.role, "manager");
});

test("(203) admin cannot edit a peer admin", async () => {
  const res = await asUser(ADMIN, {
    path: `/api/admin/users/${PEER_ADMIN}`,
    method: "PATCH",
    body: JSON.stringify({ department: "Hijacked" }),
  });
  assert.equal(res.status, 403, `expected 403, got ${res.status}: ${res.raw}`);
});

test("(203) admin can edit a manager", async () => {
  const res = await asUser(ADMIN, {
    path: `/api/admin/users/${MANAGER}`,
    method: "PATCH",
    body: JSON.stringify({ department: "Edited" }),
  });
  assert.equal(res.status, 200, `expected 200, got ${res.status}: ${res.raw}`);
});

test("(203) admin cannot promote a manager to admin", async () => {
  const res = await asUser(ADMIN, {
    path: `/api/admin/users/${MANAGER}`,
    method: "PATCH",
    body: JSON.stringify({ role: "admin" }),
  });
  assert.equal(res.status, 403, `expected 403, got ${res.status}: ${res.raw}`);
});

test("(203) admin cannot change own role", async () => {
  const res = await asUser(ADMIN, {
    path: `/api/admin/users/${ADMIN}`,
    method: "PATCH",
    body: JSON.stringify({ role: "super_admin" }),
  });
  assert.equal(res.status, 403, `expected 403, got ${res.status}: ${res.raw}`);
  assert.match(String(res.body?.message ?? ""), /your own role/i);
});

test("(203) admin can edit own non-role fields", async () => {
  const res = await asUser(ADMIN, {
    path: `/api/admin/users/${ADMIN}`,
    method: "PATCH",
    body: JSON.stringify({ department: "Self-Edit" }),
  });
  assert.equal(res.status, 200, `expected 200, got ${res.status}: ${res.raw}`);
});

test("(203) admin cannot delete a peer admin", async () => {
  const res = await asUser(ADMIN, {
    path: `/api/admin/users/${PEER_ADMIN}`,
    method: "DELETE",
  });
  assert.equal(res.status, 403, `expected 403, got ${res.status}: ${res.raw}`);
});

test("(203) super_admin can create another admin", async () => {
  const res = await asUser(SUPER, {
    path: "/api/admin/users",
    method: "POST",
    body: JSON.stringify({
      name: `${RUN} super made admin`,
      email: `${RUN}-super-admin@example.test`,
      role: "admin",
      department: "Test",
    }),
  });
  assert.equal(res.status, 201, `expected 201, got ${res.status}: ${res.raw}`);
});

test("(203) super_admin can delete a peer admin (rank-exempt)", async () => {
  const res = await asUser(SUPER, {
    path: `/api/admin/users/${PEER_ADMIN}`,
    method: "DELETE",
  });
  assert.ok(
    res.status === 200 || res.status === 204,
    `expected 200/204, got ${res.status}: ${res.raw}`,
  );
});

test("(203) super_admin can delete a technician", async () => {
  const res = await asUser(SUPER, {
    path: `/api/admin/users/${TECH}`,
    method: "DELETE",
  });
  assert.ok(
    res.status === 200 || res.status === 204,
    `expected 200/204, got ${res.status}: ${res.raw}`,
  );
});
