// Regression test for Task #195.
//
// The /api/time-clock/timesheet endpoint declares `format: date`
// (i.e. bare "YYYY-MM-DD") for `weekStart`, `weekEnd`, and every
// `days[].date` in the OpenAPI contract. A previous version of the
// server piped the response through the orval-generated zod schema,
// which applied z.coerce.date() and turned those strings into JS Date
// objects — and `res.json()` then serialized them as full ISO
// timestamps ("2026-04-27T00:00:00.000Z"), violating the contract and
// crashing date-fns `format()` calls on the client (Invalid time value).
//
// This test holds the wire format steady so we don't drift again.
//
// Auth + tenant bootstrap mirrors activityMonitoring.test.ts.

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
  "timesheet date-format test must not run with NODE_ENV=production",
);

const { default: app } = await import("../src/app");
const { withAdminContext, seedCompanyDefaults } = await import(
  "../src/routes/portal"
);

const RUN = `tsd${Date.now()}${Math.floor(Math.random() * 1e6)}`;
const COMPANY = `co-${RUN}`;
const CODE = `TSD${RUN.slice(-5).toUpperCase()}`;
const TECH = `u-${RUN}-tech`;

let server: Server;
let baseUrl = "";

const ISO_DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

before(async () => {
  // Note: we deliberately do NOT call bootstrap() here. The api-server
  // workflow has already run it, and re-running it from a parallel
  // process can race on advisory locks and stall this suite for minutes.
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
    await pool.query(
      `insert into portal_users (id, name, email, role, department, status, company_id)
       values ($1, $2, $3, 'technician', 'Test', 'active', $4)
       on conflict (id) do nothing`,
      [TECH, "Timesheet Date Tester", `${TECH}@example.test`, COMPANY],
    );
  });
  await seedCompanyDefaults(COMPANY);
});

after(async () => {
  if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
  await withAdminContext(async () => {
    const tables = ["time_entries", "system_settings", "app_settings", "portal_users"];
    for (const t of tables) {
      await pool.query(`delete from ${t} where company_id = $1`, [COMPANY]).catch(() => undefined);
    }
    await pool.query(`delete from companies where id = $1`, [COMPANY]).catch(() => undefined);
  });
});

test("(195) GET /api/time-clock/timesheet emits bare YYYY-MM-DD calendar-day strings", async () => {
  const res = await fetch(`${baseUrl}/api/time-clock/timesheet`, {
    headers: { "x-test-portal-user-id": TECH },
  });
  const rawBody = await res.text();
  assert.equal(
    res.status,
    200,
    `expected 200, got ${res.status}: ${rawBody.slice(0, 200)}`,
  );
  const body = JSON.parse(rawBody) as {
    weekStart: unknown;
    weekEnd: unknown;
    weekHours: unknown;
    todayHours: unknown;
    days: Array<{ date: unknown; dayOfWeek: unknown; hours: unknown; entries: unknown }>;
  };

  // Top-level week boundaries must be calendar-day strings.
  assert.equal(typeof body.weekStart, "string", "weekStart must be a string");
  assert.equal(typeof body.weekEnd, "string", "weekEnd must be a string");
  assert.match(
    body.weekStart as string,
    ISO_DAY_RE,
    `weekStart="${body.weekStart}" must match YYYY-MM-DD`,
  );
  assert.match(
    body.weekEnd as string,
    ISO_DAY_RE,
    `weekEnd="${body.weekEnd}" must match YYYY-MM-DD`,
  );
  assert.ok(
    !(body.weekStart as string).includes("T"),
    "weekStart must not contain a time component",
  );
  assert.ok(
    !(body.weekEnd as string).includes("T"),
    "weekEnd must not contain a time component",
  );

  // The week must always be 7 days.
  assert.equal(body.days.length, 7, "timesheet must return 7 days");

  // Every day's `date` must also be a bare calendar-day string. We assert
  // on every entry rather than spot-checking so a partial regression in
  // a single day still fails the test.
  for (const [i, day] of body.days.entries()) {
    assert.equal(typeof day.date, "string", `days[${i}].date must be a string`);
    assert.match(
      day.date as string,
      ISO_DAY_RE,
      `days[${i}].date="${day.date}" must match YYYY-MM-DD`,
    );
    assert.ok(
      !(day.date as string).includes("T"),
      `days[${i}].date must not contain a time component (got "${day.date}")`,
    );
  }

  // The 7 days must start at weekStart — sanity check that the rest of
  // the response wasn't silently re-shaped while we were chasing the
  // string-vs-Date issue.
  assert.equal(body.days[0].date, body.weekStart, "days[0].date must equal weekStart");
});
