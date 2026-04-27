// Route-level integration test for malformed-date rejection on the PTO
// endpoints. The generated request schema accepts any string for date
// fields, so the routes themselves must enforce strict YYYY-MM-DD before
// any Postgres `$1::date` cast runs. This test pins the contract:
//
//   * POST /api/pto-requests with bad startDate or endDate -> 400 with
//     { message, field, code: "invalid_date" } (no 500).
//   * PUT  /api/pto/policy with a malformed blackout range -> 400 that
//     names the offending range index in both `field` and `message`.
//
// Mirrors the auth/setup pattern used by ptoConcurrencyHttp.test.ts.

import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { pool } from "@workspace/db";
import app from "../src/app";

type ErrorBody = { message?: string; code?: string; field?: string };

let server: Server;
let baseUrl = "";

function uniq(prefix: string): string {
  return `${prefix}_${Date.now()}_${Math.floor(Math.random() * 1e9)}`;
}

const department = uniq("dept_dates");
const techId = uniq("u_tech_dates");
const adminId = uniq("u_admin_dates");

async function seedUser(id: string, name: string, role: "technician" | "admin", dept: string): Promise<void> {
  await pool.query(
    `insert into portal_users (id, name, email, role, department, pto_balance_hours)
     values ($1, $2, $3, $4, $5, '160')`,
    [id, name, `${id}@example.test`, role, dept],
  );
}

before(async () => {
  await pool.query("select 1");
  await new Promise<void>((resolve, reject) => {
    server = app.listen(0, (err?: Error) => (err ? reject(err) : resolve()));
  });
  const addr = server.address() as AddressInfo;
  baseUrl = `http://127.0.0.1:${addr.port}`;
  await seedUser(techId, "Date Tester", "technician", department);
  await seedUser(adminId, "Date Admin", "admin", department);
});

after(async () => {
  await pool.query("delete from portal_users where id = any($1::text[])", [[techId, adminId]]);
  if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
});

async function postPto(body: Record<string, unknown>): Promise<{ status: number; body: ErrorBody }> {
  const res = await fetch(`${baseUrl}/api/pto-requests`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-demo-user-id": techId },
    body: JSON.stringify(body),
  });
  return { status: res.status, body: (await res.json()) as ErrorBody };
}

async function putPolicy(blackoutRanges: { start: string; end: string; reason: string }[]): Promise<{ status: number; body: ErrorBody }> {
  const res = await fetch(`${baseUrl}/api/pto/policy`, {
    method: "PUT",
    headers: { "content-type": "application/json", "x-demo-user-id": adminId },
    body: JSON.stringify({
      minNoticeDays: 1,
      maxConsecutiveDays: 30,
      maxBalanceHours: 160,
      maxOverlapPerDay: 2,
      blackoutRanges,
    }),
  });
  return { status: res.status, body: (await res.json()) as ErrorBody };
}

describe("PTO endpoints reject malformed dates with 400, not 500", () => {
  it("POST /pto-requests rejects a non-ISO startDate", async () => {
    const r = await postPto({ type: "Sick", startDate: "not-a-date", endDate: "2027-12-30", notes: "" });
    assert.equal(r.status, 400);
    assert.equal(r.body.code, "invalid_date");
    assert.equal(r.body.field, "startDate");
    assert.match(r.body.message ?? "", /YYYY-MM-DD/);
  });

  it("POST /pto-requests rejects an impossible calendar startDate (Feb 30)", async () => {
    const r = await postPto({ type: "Sick", startDate: "2027-02-30", endDate: "2027-12-30", notes: "" });
    assert.equal(r.status, 400);
    assert.equal(r.body.code, "invalid_date");
    assert.equal(r.body.field, "startDate");
  });

  it("POST /pto-requests rejects an out-of-range endDate (month 13)", async () => {
    const r = await postPto({ type: "Sick", startDate: "2027-04-30", endDate: "2027-13-01", notes: "" });
    assert.equal(r.status, 400);
    assert.equal(r.body.code, "invalid_date");
    assert.equal(r.body.field, "endDate");
  });

  it("PUT /pto/policy rejects a malformed blackout end with the offending range index", async () => {
    const r = await putPolicy([
      { start: "2027-12-24", end: "2027-12-26", reason: "Holiday" },
      { start: "2027-07-01", end: "bogus", reason: "x" },
    ]);
    assert.equal(r.status, 400);
    assert.equal(r.body.code, "invalid_date");
    assert.equal(r.body.field, "blackoutRanges.1.end");
    assert.match(r.body.message ?? "", /Blackout range #2/);
  });

  it("PUT /pto/policy rejects a malformed blackout start with the offending range index", async () => {
    const r = await putPolicy([{ start: "2027-02-30", end: "2027-12-30", reason: "Bad start" }]);
    assert.equal(r.status, 400);
    assert.equal(r.body.code, "invalid_date");
    assert.equal(r.body.field, "blackoutRanges.0.start");
    assert.match(r.body.message ?? "", /Blackout range #1/);
  });
});
