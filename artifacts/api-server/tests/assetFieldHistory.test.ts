// Asset field history integration suite (Task #48).
//
// Proves that PATCH /assets/:id writes one row per changed non-assignment
// field (status, location) to asset_field_history, in the SAME transaction
// as the asset UPDATE and the asset_assignment_history row, and that
// GET /assets/:id/history returns assignment + field rows merged into one
// reverse-chronological timeline.
//
// Uses the same test-auth bypass + ephemeral Express server pattern as
// tenantIsolation.test.ts so we exercise the real route handler (RLS,
// triggers, transaction, the works) without a Clerk session.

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
  "asset field history suite must not run with NODE_ENV=production",
);

const { default: app } = await import("../src/app");
const { bootstrap, withAdminContext, seedCompanyDefaults } = await import(
  "../src/routes/portal"
);

const RUN_ID = `afh${Date.now()}${Math.floor(Math.random() * 1e6)}`;
const COMPANY = `co-${RUN_ID}`;
const CODE = `AFH${RUN_ID.slice(-5).toUpperCase()}`;
const ADMIN = `u-${RUN_ID}`;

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
  try {
    parsed = JSON.parse(text);
  } catch {
    /* keep text */
  }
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
  // Warmup triggers seed() so tables/triggers exist before we insert directly.
  await api("/me");

  await withAdminContext(async () => {
    await pool.query(
      `insert into companies (id, name, code, is_active)
       values ($1, $2, $3, true)
       on conflict (id) do nothing`,
      [COMPANY, `${COMPANY} test co`, CODE],
    );
    await pool.query(
      `insert into portal_users (id, name, email, role, department, status, company_id)
       values ($1, $2, $3, 'super_admin', 'Test', 'active', $4)
       on conflict (id) do nothing`,
      [ADMIN, `Admin ${ADMIN}`, `${ADMIN}@example.test`, COMPANY],
    );
  });
  await seedCompanyDefaults(COMPANY);
});

after(async () => {
  if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
  await withAdminContext(async () => {
    for (const tbl of [
      "asset_field_history",
      "asset_assignment_history",
      "assets",
      "activity_logs",
      "portal_users",
    ]) {
      await pool
        .query(`delete from ${tbl} where company_id = $1`, [COMPANY])
        .catch(() => undefined);
    }
    await pool
      .query("delete from companies where id = $1", [COMPANY])
      .catch(() => undefined);
  });
});

type AssetRow = { id: string; assetTag: string };
type HistoryEntry = {
  id: string;
  kind: "assignment" | "field";
  changedAt: string;
  changedById: string | null;
  changedByName: string | null;
  field?: string | null;
  prevValue?: string | null;
  newValue?: string | null;
  prevUserId?: string | null;
  newUserId?: string | null;
};

async function createAsset(tag: string): Promise<AssetRow> {
  const created = await api<AssetRow>("/assets", {
    method: "POST",
    userId: ADMIN,
    body: {
      assetTag: tag,
      category: "Laptop",
      serialNumber: `${tag}-SN`,
      status: "in_use",
      location: "Rack A1",
    },
  });
  assert.strictEqual(
    created.status,
    201,
    `POST /assets failed: ${JSON.stringify(created)}`,
  );
  return created.body;
}

async function patchAsset(
  assetId: string,
  patch: { assetTag: string; status: string; location: string },
): Promise<void> {
  const r = await api(`/assets/${assetId}`, {
    method: "PATCH",
    userId: ADMIN,
    body: {
      assetTag: patch.assetTag,
      category: "Laptop",
      serialNumber: `${patch.assetTag}-SN`,
      status: patch.status,
      location: patch.location,
    },
  });
  assert.strictEqual(
    r.status,
    200,
    `PATCH /assets/${assetId} failed: ${JSON.stringify(r)}`,
  );
}

test("PATCH /assets/:id writes one asset_field_history row per changed status/location field, in same tx", async () => {
  const tag = `AFH-${RUN_ID}-1`;
  const asset = await createAsset(tag);

  // Edit both status and location in one PATCH. Same transaction, so both
  // field-history rows must share the asset's updated state and a near-
  // identical changed_at.
  await patchAsset(asset.id, { assetTag: tag, status: "in_repair", location: "Repair Bench" });

  const fieldRows = await pool.query(
    `select field, prev_value, new_value, changed_by, changed_at
       from asset_field_history
      where asset_id = $1
      order by field asc`,
    [asset.id],
  );
  assert.strictEqual(fieldRows.rows.length, 2, "expected exactly 2 field-history rows for one PATCH that changed status + location");

  const byField = Object.fromEntries(fieldRows.rows.map((r) => [r.field, r]));
  assert.deepStrictEqual(
    { field: byField.status.field, prev: byField.status.prev_value, next: byField.status.new_value },
    { field: "status", prev: "in_use", next: "in_repair" },
  );
  assert.deepStrictEqual(
    { field: byField.location.field, prev: byField.location.prev_value, next: byField.location.new_value },
    { field: "location", prev: "Rack A1", next: "Repair Bench" },
  );
  assert.strictEqual(byField.status.changed_by, ADMIN);
  assert.strictEqual(byField.location.changed_by, ADMIN);

  // Same transaction → same statement_timestamp(). Allow up to 50ms slack
  // just in case the column default ever changes to clock_timestamp().
  const drift = Math.abs(
    new Date(byField.status.changed_at as Date).getTime() -
      new Date(byField.location.changed_at as Date).getTime(),
  );
  assert.ok(drift < 50, `status and location field rows should share a timestamp; drift=${drift}ms`);

  // PATCH that does NOT change status/location must not write field-history rows.
  await patchAsset(asset.id, { assetTag: tag, status: "in_repair", location: "Repair Bench" });
  const noopRows = await pool.query(
    "select count(*)::int as n from asset_field_history where asset_id = $1",
    [asset.id],
  );
  assert.strictEqual(noopRows.rows[0].n, 2, "no-op PATCH must not write new field-history rows");

  // PATCH that only clears the location: one row, prev=Repair Bench → next=''.
  await patchAsset(asset.id, { assetTag: tag, status: "in_repair", location: "" });
  const afterClear = await pool.query(
    `select field, prev_value, new_value
       from asset_field_history
      where asset_id = $1
      order by changed_at asc, id asc`,
    [asset.id],
  );
  assert.strictEqual(afterClear.rows.length, 3, "clear-location PATCH must add exactly one new row");
  const last = afterClear.rows[afterClear.rows.length - 1];
  assert.deepStrictEqual(
    { field: last.field, prev: last.prev_value, next: last.new_value },
    { field: "location", prev: "Repair Bench", next: "" },
  );
});

test("GET /assets/:id/history merges assignment + field rows newest-first; same-tx rows stay together", async () => {
  const tag = `AFH-${RUN_ID}-2`;
  const asset = await createAsset(tag);

  // Edit 1: change status + location together. Two field rows share a tx.
  await patchAsset(asset.id, { assetTag: tag, status: "in_repair", location: "Bench 7" });
  // Edit 2: only status. One field row.
  await patchAsset(asset.id, { assetTag: tag, status: "retired", location: "Bench 7" });
  // Edit 3: assign to the admin user. One assignment-history row.
  const assignRes = await api(`/assets/${asset.id}`, {
    method: "PATCH",
    userId: ADMIN,
    body: {
      assetTag: tag,
      category: "Laptop",
      serialNumber: `${tag}-SN`,
      status: "retired",
      location: "Bench 7",
      assignedUserId: ADMIN,
    },
  });
  assert.strictEqual(assignRes.status, 200, `assign PATCH failed: ${JSON.stringify(assignRes)}`);

  const hist = await api<HistoryEntry[]>(`/assets/${asset.id}/history`, { userId: ADMIN });
  assert.strictEqual(hist.status, 200);
  const entries = hist.body;
  assert.ok(Array.isArray(entries), "history should be an array");

  // Expect 4 entries total: 2 field (edit 1) + 1 field (edit 2) + 1 assignment (edit 3).
  assert.strictEqual(entries.length, 4, `expected 4 history entries, got ${entries.length}: ${JSON.stringify(entries)}`);

  // Newest first: top entry should be the assignment from edit 3.
  assert.strictEqual(entries[0].kind, "assignment");
  assert.strictEqual(entries[0].newUserId, ADMIN);

  // Reverse chronological order: timestamps must be non-increasing.
  for (let i = 1; i < entries.length; i++) {
    const prev = new Date(entries[i - 1].changedAt).getTime();
    const cur = new Date(entries[i].changedAt).getTime();
    assert.ok(prev >= cur, `entries not sorted newest-first at index ${i}: ${entries[i - 1].changedAt} vs ${entries[i].changedAt}`);
  }

  const kinds = entries.map((e) => e.kind);
  const fields = entries.map((e) => e.field ?? null);

  // Edit 2 (single field) must come BEFORE the two edit-1 rows but AFTER the edit-3 assignment.
  // Across all 4 rows, assignment count == 1 and field count == 3.
  assert.strictEqual(kinds.filter((k) => k === "assignment").length, 1);
  assert.strictEqual(kinds.filter((k) => k === "field").length, 3);

  // Edit-1 produced one status row + one location row that should sit next
  // to each other at the bottom (oldest two entries) since both edits 2 and 3
  // happened later. Find them and assert they're adjacent.
  const edit1Status = entries.findIndex((e) => e.kind === "field" && e.field === "status" && e.newValue === "in_repair");
  const edit1Location = entries.findIndex((e) => e.kind === "field" && e.field === "location" && e.newValue === "Bench 7");
  assert.ok(edit1Status >= 0 && edit1Location >= 0, "edit-1 field rows missing from history");
  assert.strictEqual(
    Math.abs(edit1Status - edit1Location),
    1,
    `same-transaction status+location rows should be adjacent in the timeline (got indices ${edit1Status} and ${edit1Location})`,
  );

  // Sanity: the changed_by / changed_by_name surface through the join.
  for (const e of entries) {
    assert.strictEqual(e.changedById, ADMIN, `entry ${e.id} changedById mismatch`);
    assert.strictEqual(e.changedByName, `Admin ${ADMIN}`, `entry ${e.id} changedByName mismatch`);
  }

  // 404 on unknown asset id stays a 404 (not a 200 with []).
  const missing = await api(`/assets/does-not-exist-${RUN_ID}/history`, { userId: ADMIN });
  assert.strictEqual(missing.status, 404);
});

test("PATCH that fails (e.g. unique violation on assetTag) leaves NO orphan field-history rows", async () => {
  // Create two assets with distinct tags. PATCH the first to use the
  // second's tag -> the unique constraint on asset_tag must abort the tx,
  // and our field-history insert must NOT survive the rollback.
  const tagA = `AFH-${RUN_ID}-A`;
  const tagB = `AFH-${RUN_ID}-B`;
  const a = await createAsset(tagA);
  await createAsset(tagB);

  const before = await pool.query(
    "select count(*)::int as n from asset_field_history where asset_id = $1",
    [a.id],
  );
  const beforeCount = before.rows[0].n;

  const r = await api(`/assets/${a.id}`, {
    method: "PATCH",
    userId: ADMIN,
    body: {
      assetTag: tagB, // collides with B
      category: "Laptop",
      serialNumber: `${tagA}-SN`,
      status: "in_repair", // would-be field change
      location: "Aborted Location", // would-be field change
    },
  });
  // The route currently lets the unique-violation propagate as a 500.
  // What we care about here is the rollback semantics, not the status code,
  // so we just assert it didn't 200.
  assert.notStrictEqual(r.status, 200, "unique-tag PATCH should not have succeeded");

  const after = await pool.query(
    "select count(*)::int as n from asset_field_history where asset_id = $1",
    [a.id],
  );
  assert.strictEqual(
    after.rows[0].n,
    beforeCount,
    "aborted PATCH must not leave orphan asset_field_history rows",
  );

  // And the asset itself must still have its original status/location.
  const fresh = await api<{ status: string; location: string }>(`/assets/${a.id}`, { userId: ADMIN });
  assert.strictEqual(fresh.status, 200);
  assert.strictEqual(fresh.body.status, "in_use");
  assert.strictEqual(fresh.body.location, "Rack A1");
});
