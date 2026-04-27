// Route-level integration test for the per-department PTO booking lock.
// Spins up the real Express app on an ephemeral port and exercises the
// HTTP surface (POST /api/pto-requests and PATCH /api/pto-requests/:id)
// with concurrent requests, asserting:
//   * Two simultaneous overlapping POSTs in the same department: exactly
//     `maxOverlapPerDay` succeed; the rest get HTTP 400 with code "overlap".
//   * Approving a Pending request that would push the day over the limit
//     returns HTTP 400 with code "overlap" and leaves the row Pending.
//
// We act as different users via the `x-demo-user-id` header which the
// portal's `currentUser` middleware honors outside production.

import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { pool } from "@workspace/db";
import app from "../src/app";

type ErrorBody = { message?: string; code?: string; field?: string };
type CreatedPto = { id: string; status: string };
type StatusBody = { status: string };
type QueryResult<R> = { rows: R[]; rowCount?: number | null };

let server: Server;
let baseUrl = "";

function uniq(prefix: string): string {
  return `${prefix}_${Date.now()}_${Math.floor(Math.random() * 1e9)}`;
}

function futureDate(daysAhead: number): string {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() + daysAhead);
  return d.toISOString().slice(0, 10);
}

const department = uniq("dept_http");
const userIds: string[] = [];
const adminId = uniq("u_admin_http");
const insertedPtoIds: string[] = [];

async function seedUser(id: string, name: string, role: "technician" | "admin", dept: string): Promise<void> {
  await pool.query(
    `insert into portal_users (id, name, email, role, department, pto_balance_hours)
     values ($1, $2, $3, $4, $5, '160')`,
    [id, name, `${id}@example.test`, role, dept],
  );
}

before(async () => {
  // Confirm DB is reachable.
  await pool.query("select 1");

  // Spin up the app on an ephemeral port so we don't collide with any
  // other workflow that may already be bound to PORT.
  await new Promise<void>((resolve, reject) => {
    server = app.listen(0, (err?: Error) => (err ? reject(err) : resolve()));
  });
  const addr = server.address() as AddressInfo;
  baseUrl = `http://127.0.0.1:${addr.port}`;

  for (let i = 0; i < 3; i++) {
    const id = uniq("u_http");
    userIds.push(id);
    await seedUser(id, `HTTP Tester ${i}`, "technician", department);
  }
  await seedUser(adminId, "HTTP Admin", "admin", department);
});

after(async () => {
  if (insertedPtoIds.length > 0) {
    await pool.query("delete from pto_requests where id = any($1::text[])", [insertedPtoIds]);
  }
  // Anything else that landed in this department (defensive cleanup).
  await pool.query(
    `delete from pto_requests where user_id in (
       select id from portal_users where department = $1
     )`,
    [department],
  );
  await pool.query("delete from portal_users where department = $1", [department]);
  await pool.query("delete from portal_users where id = $1", [adminId]);
  if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
});

async function postPto(actorId: string, opts: { startDate: string; endDate: string; type?: string }): Promise<{ status: number; body: CreatedPto & ErrorBody }> {
  const res = await fetch(`${baseUrl}/api/pto-requests`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-demo-user-id": actorId,
    },
    body: JSON.stringify({
      type: opts.type ?? "Sick",
      startDate: opts.startDate,
      endDate: opts.endDate,
      notes: "",
    }),
  });
  const body = (await res.json()) as CreatedPto & ErrorBody;
  if (body.id && (body.status === "Pending" || body.status === "Approved")) {
    insertedPtoIds.push(body.id);
  }
  return { status: res.status, body };
}

async function patchPto(actorId: string, ptoId: string, status: "Approved" | "Denied"): Promise<{ status: number; body: ErrorBody & { status?: string } }> {
  const res = await fetch(`${baseUrl}/api/pto-requests/${ptoId}`, {
    method: "PATCH",
    headers: {
      "content-type": "application/json",
      "x-demo-user-id": actorId,
    },
    body: JSON.stringify({ status }),
  });
  const body = (await res.json()) as ErrorBody & { status?: string };
  return { status: res.status, body };
}

describe("PTO booking concurrency over HTTP", () => {
  it("rejects racers when multiple users submit overlapping PTO at the same instant", async () => {
    // Read the configured cap so the assertion adapts to whatever
    // max_overlap_per_day the seeded policy currently uses.
    const policyRow = await pool.query<{ max_overlap_per_day: number }>(
      "select max_overlap_per_day from pto_policies order by id limit 1",
    );
    const cap = Number(policyRow.rows[0]?.max_overlap_per_day ?? 2);
    assert.ok(cap >= 1, "policy should define a positive cap");
    assert.ok(userIds.length > cap, `test needs more users than the cap (${cap}); have ${userIds.length}`);

    const day = futureDate(14);
    const results = await Promise.all(
      userIds.map((uid) => postPto(uid, { startDate: day, endDate: day })),
    );
    const ok = results.filter((r) => r.status === 201);
    const rejected = results.filter((r) => r.status === 400);
    assert.equal(
      ok.length,
      cap,
      `expected exactly ${cap} successful submissions, got ${ok.length}: ${JSON.stringify(results.map((r) => ({ s: r.status, c: r.body.code, m: r.body.message })))}`,
    );
    assert.equal(rejected.length, userIds.length - cap, `expected ${userIds.length - cap} rejected submissions, got ${rejected.length}`);
    for (const r of rejected) {
      assert.equal(r.body.code, "overlap");
      assert.match(r.body.message ?? "", /Would exceed max \d+ .* teammates? off on /);
    }
  });

  it("blocks an approval that would push the day over the limit", async () => {
    // Set up a fresh day so we don't interact with the previous test.
    const day = futureDate(28);
    // Two distinct users get Approved PTO for that day directly in the DB
    // (skipping the POST guard so we can model "day already at the cap").
    for (let i = 0; i < 2; i++) {
      const ptoId = uniq("pto_http_seed");
      insertedPtoIds.push(ptoId);
      await pool.query(
        "insert into pto_requests (id, user_id, type, start_date, end_date, status, notes) values ($1,$2,'Sick',$3,$4,'Approved','')",
        [ptoId, userIds[i], day, day],
      );
    }
    // The third user has a Pending request that pre-dates the new lock.
    const pendingId = uniq("pto_http_pending");
    insertedPtoIds.push(pendingId);
    await pool.query(
      "insert into pto_requests (id, user_id, type, start_date, end_date, status, notes) values ($1,$2,'Sick',$3,$4,'Pending','')",
      [pendingId, userIds[2], day, day],
    );

    // Admin tries to approve it via HTTP — must be blocked with overlap error.
    const result = await patchPto(adminId, pendingId, "Approved");
    assert.equal(result.status, 400, `expected 400, got ${result.status} body=${JSON.stringify(result.body)}`);
    assert.equal(result.body.code, "overlap");
    assert.match(result.body.message ?? "", /Would exceed max \d+ .* teammates? off on /);

    // The Pending row must still be Pending — the transaction rolled back.
    const after = await pool.query<StatusBody>(
      "select status from pto_requests where id = $1",
      [pendingId],
    );
    const statusRows: QueryResult<StatusBody> = after;
    assert.equal(statusRows.rows[0]?.status, "Pending");
  });
});
