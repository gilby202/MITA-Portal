// Verifies that POST /pto-requests computes the "advance notice" check
// against the viewer's local calendar day (supplied via clientToday) rather
// than UTC — and that the server clamps clientToday to ±1 day of UTC so a
// malicious client can't backdate clientToday to bypass minNoticeDays.

import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { pool } from "@workspace/db";
import app from "../src/app";

type ResBody = { status?: string; message?: string; code?: string; field?: string; id?: string };

let server: Server;
let baseUrl = "";

function uniq(prefix: string): string {
  return `${prefix}_${Date.now()}_${Math.floor(Math.random() * 1e9)}`;
}

const department = uniq("dept_localday");
const techId = uniq("u_tech_localday");
const adminId = uniq("u_admin_localday");

function utcDayStr(d: Date): string {
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, "0");
  const day = String(d.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function shiftDays(isoDay: string, days: number): string {
  const d = new Date(`${isoDay}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return utcDayStr(d);
}

const utcToday = utcDayStr(new Date());

async function seedUser(id: string, name: string, role: "technician" | "admin", dept: string): Promise<void> {
  await pool.query(
    `insert into portal_users (id, name, email, role, department, pto_balance_hours)
     values ($1, $2, $3, $4, $5, '160')`,
    [id, name, `${id}@example.test`, role, dept],
  );
}

async function setMinNotice(days: number): Promise<void> {
  const res = await fetch(`${baseUrl}/api/pto/policy`, {
    method: "PUT",
    headers: { "content-type": "application/json", "x-demo-user-id": adminId },
    body: JSON.stringify({
      minNoticeDays: days,
      maxConsecutiveDays: 30,
      maxBalanceHours: 160,
      maxOverlapPerDay: 5,
      blackoutRanges: [],
    }),
  });
  assert.equal(res.status, 200, `setting policy failed: ${await res.text()}`);
}

async function postPto(body: Record<string, unknown>): Promise<{ status: number; body: ResBody }> {
  const res = await fetch(`${baseUrl}/api/pto-requests`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-demo-user-id": techId },
    body: JSON.stringify(body),
  });
  return { status: res.status, body: (await res.json()) as ResBody };
}

before(async () => {
  await pool.query("select 1");
  await new Promise<void>((resolve, reject) => {
    server = app.listen(0, (err?: Error) => (err ? reject(err) : resolve()));
  });
  const addr = server.address() as AddressInfo;
  baseUrl = `http://127.0.0.1:${addr.port}`;
  await seedUser(techId, "Local-Day Tester", "technician", department);
  await seedUser(adminId, "Local-Day Admin", "admin", department);
});

after(async () => {
  // Restore default policy and clean up rows we created.
  await setMinNotice(7).catch(() => undefined);
  await pool.query("delete from pto_requests where user_id = $1", [techId]);
  await pool.query("delete from portal_users where id = any($1::text[])", [[techId, adminId]]);
  if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
});

describe("POST /pto-requests honours clientToday for the notice check (within ±1 day)", () => {
  it("accepts when clientToday shifts 'today' back by one day enough to satisfy notice", async () => {
    // Picture a viewer in UTC-08 right after midnight: their local day is
    // utcToday - 1. With minNotice=2 and startDate = utcToday + 1, the UTC
    // notice is 1 day (would reject) but the viewer's local notice is 2 days
    // (accepts). We use a startDate well past any blackout period.
    await setMinNotice(2);
    const startDate = shiftDays(utcToday, 1);
    const clientToday = shiftDays(utcToday, -1);
    const r = await postPto({
      type: "Sick",
      startDate,
      endDate: startDate,
      notes: "viewer-local notice",
      clientToday,
    });
    assert.ok(r.status === 200 || r.status === 201, `expected 2xx, got ${r.status} ${JSON.stringify(r.body)}`);
    assert.equal(r.body.status, "Pending");
  });

  it("rejects when no clientToday is sent and UTC notice falls short", async () => {
    // Same scenario as above but with no clientToday — server falls back to
    // UTC, notice is 1 < 2, request must be rejected.
    await setMinNotice(2);
    const startDate = shiftDays(utcToday, 1);
    const r = await postPto({
      type: "Sick",
      startDate,
      endDate: startDate,
      notes: "no client hint",
    });
    assert.equal(r.status, 400);
    assert.equal(r.body.code, "notice");
    assert.equal(r.body.field, "startDate");
  });
});

describe("POST /pto-requests clamps clientToday so it can't bypass minNoticeDays", () => {
  it("ignores a wildly backdated clientToday and falls back to UTC for the notice check", async () => {
    // Simulates a malicious client sending clientToday = far in the past to
    // try to make the notice window appear huge. The server must clamp this
    // to ±1 day of UTC and reject.
    await setMinNotice(5);
    const startDate = shiftDays(utcToday, 1); // UTC notice = 1
    const r = await postPto({
      type: "Sick",
      startDate,
      endDate: startDate,
      notes: "backdated clientToday should be ignored",
      clientToday: shiftDays(utcToday, -3650), // ~10 years ago
    });
    assert.equal(r.status, 400, `expected backdated request to be rejected, got ${r.status} ${JSON.stringify(r.body)}`);
    assert.equal(r.body.code, "notice");
    assert.equal(r.body.field, "startDate");
  });

  it("ignores a malformed clientToday and falls back to UTC", async () => {
    // A garbage value must not crash the route or be treated as valid;
    // server should silently fall back to UTC, so this still rejects on
    // the same notice-window grounds as the no-hint case.
    await setMinNotice(2);
    const startDate = shiftDays(utcToday, 1);
    const r = await postPto({
      type: "Sick",
      startDate,
      endDate: startDate,
      notes: "bad clientToday",
      clientToday: "not-a-date",
    });
    assert.equal(r.status, 400);
    assert.equal(r.body.code, "notice");
    assert.equal(r.body.field, "startDate");
  });

  it("ignores a clientToday more than 1 day ahead of UTC", async () => {
    // Forward-dating beyond the legitimate ±1 day window must also be
    // ignored — even though this case favors the user, allowing arbitrary
    // values here would be a different policy hole down the line.
    await setMinNotice(5);
    const startDate = shiftDays(utcToday, 1); // UTC notice = 1
    const r = await postPto({
      type: "Sick",
      startDate,
      endDate: startDate,
      notes: "forward-dated clientToday should be ignored",
      clientToday: shiftDays(utcToday, 30),
    });
    assert.equal(r.status, 400);
    assert.equal(r.body.code, "notice");
  });
});
