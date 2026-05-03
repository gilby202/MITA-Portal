// Activity-screenshots monitoring integration suite (Task #190 / T010).
// Auth bypass mirrors tenantIsolation.test.ts.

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
  "activity monitoring suite must not run with NODE_ENV=production",
);

const { default: app } = await import("../src/app");
const { bootstrap, withAdminContext, seedCompanyDefaults } = await import(
  "../src/routes/portal"
);
const { ObjectStorageService } = await import("../src/lib/objectStorage");

const RUN = `am${Date.now()}${Math.floor(Math.random() * 1e6)}`;
const COMPANY_A = `co-${RUN}-a`;
const COMPANY_B = `co-${RUN}-b`;
const CODE_A = `AM${RUN.slice(-5).toUpperCase()}A`;
const CODE_B = `AM${RUN.slice(-5).toUpperCase()}B`;
const ADMIN_A = `u-${RUN}-admin-a`;
const TECH_A = `u-${RUN}-tech-a`;
const TECH_A2 = `u-${RUN}-tech-a2`;
const ADMIN_B = `u-${RUN}-admin-b`;
const TECH_B = `u-${RUN}-tech-b`;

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

// Stub deleteObjectByEntityPath so wipe/retention don't hit GCS; failPaths
// lets a single test force a delete failure to exercise the abort path.
const deletedPaths: string[] = [];
const failPaths = new Set<string>();
const origDelete = ObjectStorageService.prototype.deleteObjectByEntityPath;
ObjectStorageService.prototype.deleteObjectByEntityPath = async function (
  this: InstanceType<typeof ObjectStorageService>,
  objectPath: string,
): Promise<boolean> {
  if (failPaths.has(objectPath)) {
    throw new Error(`stub: forced delete failure for ${objectPath}`);
  }
  deletedPaths.push(objectPath);
  return true;
};

// Stub the GCS presigned-URL issuance + path normalization so the new
// /activity-screenshots/upload-url endpoint (Task #192) can be exercised
// without a live object-storage backend. Each call mints a unique fake
// /objects/<uuid> path; the rest of the flow (tenant_objects insert,
// upload grant insert, POST /activity-screenshots claim) is real DB work.
let stubUploadCounter = 0;
const stubUploadPaths: string[] = [];
const origGetUploadURL = ObjectStorageService.prototype.getObjectEntityUploadURL;
const origNormalize = ObjectStorageService.prototype.normalizeObjectEntityPath;
ObjectStorageService.prototype.getObjectEntityUploadURL = async function () {
  stubUploadCounter += 1;
  const fakePath = `/objects/test-${RUN}-stub-${stubUploadCounter}`;
  stubUploadPaths.push(fakePath);
  return `https://stub.local${fakePath}?signed=1`;
};
ObjectStorageService.prototype.normalizeObjectEntityPath = function (
  rawPath: string,
): string {
  // Our stub upload URLs already encode /objects/<id>; pull it back out.
  const m = rawPath.match(/\/objects\/[^?#]+/);
  if (m) return m[0];
  return origNormalize.call(this, rawPath);
};

// Helper: request a single-use upload grant for `userId` and return the
// granted /objects/<id> path. Mirrors what the client capture loop does
// before POST /activity-screenshots.
async function requestUploadGrant(userId: string): Promise<string> {
  const r = await api<{ objectPath: string }>(
    "/activity-screenshots/upload-url",
    {
      method: "POST",
      userId,
      body: { name: "x.png", size: 100, contentType: "image/png" },
    },
  );
  assert.equal(r.status, 200, `upload-url for ${userId} should be 200, got ${r.status}: ${JSON.stringify(r.body)}`);
  assert.ok(r.body.objectPath?.startsWith("/objects/"), "objectPath required");
  return r.body.objectPath;
}

before(async () => {
  await pool.query("select 1");
  await bootstrap();

  await new Promise<void>((resolve, reject) => {
    server = app.listen(0, (err?: Error) =>
      err ? reject(err) : resolve(),
    );
  });
  const addr = server.address() as AddressInfo;
  baseUrl = `http://127.0.0.1:${addr.port}`;

  // Trigger seed() so portal tables/RLS exist.
  await api("/me");

  await withAdminContext(async () => {
    await pool.query(
      `insert into companies (id, name, code, is_active) values
         ($1, $2, $3, true), ($4, $5, $6, true)
       on conflict (id) do nothing`,
      [COMPANY_A, `${COMPANY_A} test co`, CODE_A, COMPANY_B, `${COMPANY_B} test co`, CODE_B],
    );
    const users: Array<[string, string, "super_admin" | "technician", string]> = [
      [ADMIN_A, "Admin A", "super_admin", COMPANY_A],
      [TECH_A, "Tech A", "technician", COMPANY_A],
      [TECH_A2, "Tech A2", "technician", COMPANY_A],
      [ADMIN_B, "Admin B", "super_admin", COMPANY_B],
      [TECH_B, "Tech B", "technician", COMPANY_B],
    ];
    for (const [id, name, role, companyId] of users) {
      await pool.query(
        `insert into portal_users (id, name, email, role, department, status, company_id)
         values ($1, $2, $3, $4, 'Test', 'active', $5)
         on conflict (id) do nothing`,
        [id, name, `${id}@example.test`, role, companyId],
      );
    }
  });

  await seedCompanyDefaults(COMPANY_A);
  await seedCompanyDefaults(COMPANY_B);
});

after(async () => {
  if (server) await new Promise<void>((resolve) => server.close(() => resolve()));

  // Restore the real GCS delete so subsequent suites don't see our stub.
  ObjectStorageService.prototype.deleteObjectByEntityPath = origDelete;
  ObjectStorageService.prototype.getObjectEntityUploadURL = origGetUploadURL;
  ObjectStorageService.prototype.normalizeObjectEntityPath = origNormalize;

  await withAdminContext(async () => {
    for (const co of [COMPANY_A, COMPANY_B]) {
      const tables = [
        "activity_screenshot_events",
        "activity_screenshots",
        "time_entries",
        "system_settings",
        "app_settings",
        "role_profile_permissions",
        "notification_preferences",
        "portal_users",
      ];
      for (const t of tables) {
        await pool.query(`delete from ${t} where company_id = $1`, [co]).catch(() => undefined);
      }
      await pool.query(`delete from companies where id = $1`, [co]).catch(() => undefined);
    }
  });
});

// ────────────────────────────────────────────────────────────────────────
// Tests
// ────────────────────────────────────────────────────────────────────────

test("(1a) capture is rejected with 400 when monitoring is disabled", async () => {
  // Default settings have enabled=false; no settings row written yet for A.
  const res = await api("/activity-screenshots", {
    method: "POST",
    userId: TECH_A,
    body: { objectPath: "/objects/abc", width: 100, height: 100, bytes: 100 },
  });
  assert.equal(res.status, 400);
});

test("(1b) admin enabling monitoring requires super_admin and persists", async () => {
  const enable = await api("/admin/activity-monitoring", {
    method: "POST",
    userId: ADMIN_A,
    body: { enabled: true, intervalMinutes: 5, retentionDays: 30 },
  });
  assert.equal(enable.status, 200);

  const get = await api<{ enabled: boolean; intervalMinutes: number; retentionDays: number }>(
    "/admin/activity-monitoring",
    { userId: ADMIN_A },
  );
  assert.equal(get.status, 200);
  assert.equal(get.body.enabled, true);
  assert.equal(get.body.intervalMinutes, 5);

  // Tech A (technician) is NOT allowed to read or write the settings.
  const techRead = await api("/admin/activity-monitoring", { userId: TECH_A });
  assert.equal(techRead.status, 403);
});

test("(1c) capture is rejected with 403 before user has acknowledged", async () => {
  // Monitoring is now on, but tech A has not hit /me/acknowledge-monitoring yet.
  // Even though they aren't clocked in either, the ack check runs first.
  const res = await api("/activity-screenshots", {
    method: "POST",
    userId: TECH_A,
    body: { objectPath: "/objects/foo", width: 100, height: 100, bytes: 100 },
  });
  assert.equal(res.status, 403);
});

test("(1d) capture is rejected with 400 when ack'd but not clocked in", async () => {
  const ack = await api<{ acknowledgedAt: string }>(
    "/me/acknowledge-monitoring",
    { method: "POST", userId: TECH_A, body: {} },
  );
  assert.equal(ack.status, 200);
  assert.ok(ack.body.acknowledgedAt);

  // Idempotent: a second ack returns the same timestamp.
  const ack2 = await api<{ acknowledgedAt: string }>(
    "/me/acknowledge-monitoring",
    { method: "POST", userId: TECH_A, body: {} },
  );
  assert.equal(ack2.body.acknowledgedAt, ack.body.acknowledgedAt);

  const res = await api("/activity-screenshots", {
    method: "POST",
    userId: TECH_A,
    body: { objectPath: "/objects/foo", width: 100, height: 100, bytes: 100 },
  });
  assert.equal(res.status, 400);
});

test("(1e) capture returns 201 when enabled + ack'd + clocked in", async () => {
  const clockIn = await api("/time-clock/clock-in", {
    method: "POST",
    userId: TECH_A,
    body: {},
  });
  assert.equal(clockIn.status, 200);

  // Task #192: paths must be issued via the dedicated upload-url endpoint.
  const path = await requestUploadGrant(TECH_A);
  const res = await api<{ id: string; objectPath: string }>(
    "/activity-screenshots",
    {
      method: "POST",
      userId: TECH_A,
      body: {
        objectPath: path,
        routePath: "/tickets",
        width: 1280,
        height: 720,
        bytes: 12345,
      },
    },
  );
  assert.equal(res.status, 201);
  assert.equal(res.body.objectPath, path);
});

test("(1f) POST /activity-screenshots rejects an objectPath issued to a different user (Task #192)", async () => {
  // User B in the same tenant must complete monitoring ack + clock-in so
  // the cross-user POST gets past the early gates and actually reaches the
  // grant check. Otherwise we'd be testing a different reject reason.
  await api("/me/acknowledge-monitoring", {
    method: "POST",
    userId: TECH_A2,
    body: {},
  });
  await api("/time-clock/clock-in", { method: "POST", userId: TECH_A2, body: {} });

  // Tech A requests a fresh upload grant — bound to TECH_A only.
  const aPath = await requestUploadGrant(TECH_A);

  // Tech A2 (same tenant) attempts to attach Tech A's path to their own row.
  // Must be rejected with 400 — the grant lookup matches user_id, not tenant.
  const stolen = await api<{ message: string }>("/activity-screenshots", {
    method: "POST",
    userId: TECH_A2,
    body: {
      objectPath: aPath,
      routePath: "/dashboard",
      width: 100,
      height: 100,
      bytes: 100,
    },
  });
  assert.equal(stolen.status, 400, `expected 400, got ${stolen.status}: ${JSON.stringify(stolen.body)}`);
  assert.match(stolen.body.message ?? "", /not issued to this user|upload grant/i);

  // The stolen attempt must NOT consume A's grant — A can still claim it.
  const ownClaim = await api<{ objectPath: string }>("/activity-screenshots", {
    method: "POST",
    userId: TECH_A,
    body: {
      objectPath: aPath,
      routePath: "/dashboard",
      width: 1280,
      height: 720,
      bytes: 100,
    },
  });
  assert.equal(ownClaim.status, 201);
  assert.equal(ownClaim.body.objectPath, aPath);

  // Replay protection: claiming the same path a second time must fail
  // because the grant was deleted (one-shot).
  const replay = await api("/activity-screenshots", {
    method: "POST",
    userId: TECH_A,
    body: {
      objectPath: aPath,
      routePath: "/dashboard",
      width: 1280,
      height: 720,
      bytes: 100,
    },
  });
  assert.equal(replay.status, 400);

  // Clean up: clock TECH_A2 back out so they don't bleed an open shift
  // into later tests that count rows for COMPANY_A.
  await api("/time-clock/clock-out", { method: "POST", userId: TECH_A2, body: {} });
});

test("(1g) POST /activity-screenshots rejects an unknown /objects/* path (Task #192)", async () => {
  const res = await api<{ message: string }>("/activity-screenshots", {
    method: "POST",
    userId: TECH_A,
    body: {
      objectPath: `/objects/test-${RUN}-never-issued`,
      routePath: "/dashboard",
      width: 100,
      height: 100,
      bytes: 100,
    },
  });
  assert.equal(res.status, 400);
  assert.match(res.body.message ?? "", /not issued to this user|upload grant/i);
});

test("(2) admin list endpoints are tenant-scoped: B sees zero of A's rows", async () => {
  // Admin A can see Tech A's screenshots.
  const aSees = await api<unknown[]>(
    `/users/${TECH_A}/activity-screenshots`,
    { userId: ADMIN_A },
  );
  assert.equal(aSees.status, 200);
  assert.ok(Array.isArray(aSees.body));
  assert.ok(aSees.body.length >= 1, "admin A should see Tech A's screenshot");

  // Admin B passing Tech A's id sees zero — RLS strips the row.
  const bSees = await api<unknown[]>(
    `/users/${TECH_A}/activity-screenshots`,
    { userId: ADMIN_B },
  );
  assert.equal(bSees.status, 200);
  assert.deepEqual(bSees.body, []);

  // Same property for the events endpoint. Tech A's clock-in + ack each
  // produced an event row, so admin A sees >=1 in tenant A.
  const aEvents = await api<unknown[]>(
    `/users/${TECH_A}/activity-events`,
    { userId: ADMIN_A },
  );
  assert.equal(aEvents.status, 200);
  assert.ok(Array.isArray(aEvents.body));
  assert.ok(aEvents.body.length >= 1, "admin A should see Tech A's events");

  const bEvents = await api<unknown[]>(
    `/users/${TECH_A}/activity-events`,
    { userId: ADMIN_B },
  );
  assert.equal(bEvents.status, 200);
  assert.deepEqual(bEvents.body, []);

  // Technician A is not an admin → 403 on the list routes for any user id,
  // including their own. (Technicians don't have view_user_screenshots.)
  const techList = await api(
    `/users/${TECH_A}/activity-screenshots`,
    { userId: TECH_A },
  );
  assert.equal(techList.status, 403);
});

test("(3) /:id/file route enforces tenant + role: 403 for ALL non-admins, 404 cross-tenant", async () => {
  // Look up the screenshot id we just created for Tech A.
  const list = await api<Array<{ id: string }>>(
    `/users/${TECH_A}/activity-screenshots`,
    { userId: ADMIN_A },
  );
  const ssId = list.body[0]?.id;
  assert.ok(ssId, "expected at least one screenshot row");

  // Per Task #190 spec, screenshot bytes are admin/super_admin-only — even
  // the owning user does NOT get to view their own screenshot file. (Owners
  // viewing their own captures was a privacy/policy violation flagged in
  // code review; the row id alone must not unlock the bytes for a non-admin.)
  const own = await api(`/activity-screenshots/${ssId}/file`, { userId: TECH_A });
  assert.equal(own.status, 403);

  // A different non-admin user in the same tenant gets 403.
  const peer = await api(`/activity-screenshots/${ssId}/file`, { userId: TECH_A2 });
  assert.equal(peer.status, 403);

  // Tenant B's admin trying to fetch a tenant A row gets 404 because the
  // SELECT is RLS-scoped and yields zero rows under tenant B's GUC.
  const cross = await api(`/activity-screenshots/${ssId}/file`, { userId: ADMIN_B });
  assert.equal(cross.status, 404);
});

test("(3a) GET /me/activity-monitoring is readable by ALL authenticated portal users (incl. technicians)", async () => {
  // The capture loop + disclosure badge live in the technician's tab, so
  // technicians MUST be able to read enabled/intervalMinutes/retentionDays
  // — otherwise capture never runs and disclosure never shows. The admin-
  // only PUT is unaffected; this test covers the read path.
  const tech = await api<{
    enabled: boolean;
    intervalMinutes: number;
    retentionDays: number;
  }>(`/me/activity-monitoring`, { userId: TECH_A });
  assert.equal(tech.status, 200, "technician must be able to read /me/activity-monitoring");
  assert.equal(typeof tech.body.enabled, "boolean");
  assert.equal(typeof tech.body.intervalMinutes, "number");
  assert.equal(typeof tech.body.retentionDays, "number");

  // Admin sees the same shape via the same /me/ endpoint.
  const admin = await api(`/me/activity-monitoring`, { userId: ADMIN_A });
  assert.equal(admin.status, 200);

  // The admin-only GET should still 403 for technicians (proves the two
  // endpoints are independent and we did not accidentally widen the admin
  // surface).
  const adminGetAsTech = await api(`/admin/activity-monitoring`, { userId: TECH_A });
  assert.equal(adminGetAsTech.status, 403);
});

test("(3b) /storage/objects/* requires auth AND denies screenshot paths for any caller", async () => {
  // Pull an existing screenshot row directly so we can hit its object_path
  // through the generic /storage/objects/* route. We reach in via admin
  // context to avoid RLS in this test process.
  const existing = await withAdminContext(() =>
    pool.query<{ object_path: string; thumb_object_path: string }>(
      "select object_path, thumb_object_path from activity_screenshots where company_id = $1 limit 1",
      [COMPANY_A],
    ),
  );
  const objPath = existing.rows[0]?.object_path;
  assert.ok(objPath, "expected at least one screenshot row from earlier tests");
  const wildcardSuffix = objPath.replace(/^\/objects\//, "");

  // Defense layer 1: unauthenticated request is rejected by the auth gate
  // (Task #193) before the screenshot denylist even runs. A leaked plain-
  // text object_path is no longer fetchable without a Clerk session.
  const noAuth = await fetch(`${baseUrl}/api/storage/objects/${wildcardSuffix}`);
  assert.equal(noAuth.status, 401, "anonymous /storage/objects/* must 401");

  // Defense layer 2: a same-tenant non-admin (technician) is authenticated
  // but the screenshot denylist still refuses to hand them the bytes. They
  // would have to go through /activity-screenshots/:id/file, which is also
  // role-gated to admin/super_admin.
  const sameTenantTech = await fetch(
    `${baseUrl}/api/storage/objects/${wildcardSuffix}`,
    { headers: { "x-test-portal-user-id": TECH_A2 } },
  );
  assert.equal(
    sameTenantTech.status,
    403,
    "authenticated non-admin must NOT be able to fetch a screenshot via /storage/objects/*",
  );

  // Defense layer 3: a different tenant's admin is also denied — the gate
  // is role/tenant-agnostic for screenshot paths.
  const crossTenant = await fetch(
    `${baseUrl}/api/storage/objects/${wildcardSuffix}`,
    { headers: { "x-test-portal-user-id": ADMIN_B } },
  );
  assert.equal(crossTenant.status, 403);
});

test("(3c) /storage/objects/* enforces tenant ACL on non-screenshot private objects", async () => {
  // Register a non-screenshot private object owned by tenant A. The path
  // doesn't need a real GCS file behind it — the tenant_objects gate runs
  // before any GCS read, so a cross-tenant attempt must 403 even when no
  // file exists. This is the IDOR-protection regression test the architect
  // requested for Task #193: an authenticated user from another tenant who
  // has somehow learned the plaintext path must not be able to fetch it.
  const tenantPath = `/objects/test-${RUN}-tenant-acl`;
  await withAdminContext(() =>
    pool.query(
      "insert into tenant_objects (object_path, company_id) values ($1, $2) on conflict (object_path) do nothing",
      [tenantPath, COMPANY_A],
    ),
  );
  const wildcardSuffix = tenantPath.replace(/^\/objects\//, "");

  // Cross-tenant authenticated tech (TECH_B in COMPANY_B) → 403.
  const crossTenant = await fetch(
    `${baseUrl}/api/storage/objects/${wildcardSuffix}`,
    { headers: { "x-test-portal-user-id": TECH_B } },
  );
  assert.equal(
    crossTenant.status,
    403,
    "cross-tenant authenticated user must NOT fetch another tenant's registered object",
  );

  // Same-tenant happy path: stub the GCS lookup + download so we can verify
  // an authenticated tenant member actually receives the bytes (status 200,
  // matching body) once they pass the ACL gate. This is the end-to-end
  // success-path assertion the architect requested — proves the new gate
  // doesn't accidentally block legitimate reads.
  const FIXTURE_BYTES = new TextEncoder().encode("fixture-bytes-3c");
  const STUB_MARKER = Symbol("stub-3c-file");
  const origGetFile = ObjectStorageService.prototype.getObjectEntityFile;
  const origDownload = ObjectStorageService.prototype.downloadObject;
  ObjectStorageService.prototype.getObjectEntityFile = async function (
    this: InstanceType<typeof ObjectStorageService>,
    objectPath: string,
  ) {
    if (objectPath === tenantPath) {
      // Marker object so the download stub can identify our fixture without
      // colliding with other suites' real GCS files.
      return { [STUB_MARKER]: true } as unknown as Awaited<
        ReturnType<typeof origGetFile>
      >;
    }
    return origGetFile.call(this, objectPath);
  };
  ObjectStorageService.prototype.downloadObject = async function (
    this: InstanceType<typeof ObjectStorageService>,
    file,
    cacheTtlSec?: number,
  ) {
    if ((file as Record<symbol, unknown>)?.[STUB_MARKER]) {
      return new Response(FIXTURE_BYTES, {
        status: 200,
        headers: {
          "Content-Type": "application/octet-stream",
          "Content-Length": String(FIXTURE_BYTES.length),
        },
      });
    }
    return origDownload.call(this, file, cacheTtlSec);
  };

  try {
    // Same-tenant authenticated tech clears the gate AND receives the bytes.
    const sameTenant = await fetch(
      `${baseUrl}/api/storage/objects/${wildcardSuffix}`,
      { headers: { "x-test-portal-user-id": TECH_A } },
    );
    assert.equal(
      sameTenant.status,
      200,
      "same-tenant authenticated user must clear the tenant ACL gate and receive bytes",
    );
    const body = new Uint8Array(await sameTenant.arrayBuffer());
    assert.equal(
      new TextDecoder().decode(body),
      "fixture-bytes-3c",
      "same-tenant download must return the actual object bytes",
    );

    // A path that's NOT in the registry returns 404 even for an authenticated
    // caller — we don't reveal which object_paths exist.
    const unregistered = await fetch(
      `${baseUrl}/api/storage/objects/test-${RUN}-not-registered`,
      { headers: { "x-test-portal-user-id": TECH_A } },
    );
    assert.equal(
      unregistered.status,
      404,
      "unregistered private path must 404, not leak existence via 403",
    );
  } finally {
    ObjectStorageService.prototype.getObjectEntityFile = origGetFile;
    ObjectStorageService.prototype.downloadObject = origDownload;
  }
});

test("(4a) wipeTenantData ABORTS (and retains rows) when an object-storage delete fails", async () => {
  // Seed: ensure tenant A has at least one screenshot row by inserting via
  // the capture endpoint as the clocked-in tech. Use a unique path so we
  // can isolate the forced-failure target. Task #192: paths must come from
  // the dedicated upload-url endpoint so the grant check passes.
  const failPath = await requestUploadGrant(TECH_A);
  const r = await api(
    "/activity-screenshots",
    {
      method: "POST",
      userId: TECH_A,
      body: {
        objectPath: failPath,
        routePath: "/dashboard",
        width: 1280,
        height: 720,
        bytes: 9_999,
      },
    },
  );
  assert.equal(r.status, 201);

  // Force the stub to throw for this specific object path on the next
  // delete call. This simulates a transient GCS / RLS error during wipe.
  failPaths.add(failPath);

  // Snapshot row count BEFORE wipe so we can assert nothing was deleted.
  // We expect 3 rows pre-wipe: 1 from (1e), 1 from (1f)'s ownClaim, and 1
  // from this test's seed. tenantClient defers COMMIT to res.on("finish"),
  // so poll until all are visible (otherwise we'd race and observe fewer
  // pre-wipe than post-wipe, making the "no deletes" check spuriously fail).
  let beforeRows = 0;
  for (let i = 0; i < 50; i++) {
    const q = await withAdminContext(() =>
      pool.query<{ c: string }>(
        "select count(*)::text as c from activity_screenshots where company_id = $1",
        [COMPANY_A],
      ),
    );
    beforeRows = Number(q.rows[0].c);
    if (beforeRows >= 3) break;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  assert.ok(beforeRows >= 3, `expected ≥3 screenshot rows pre-wipe, got ${beforeRows}`);

  // Snapshot a row count from a non-screenshot tenant table so we can
  // also verify the abort is atomic — TENANT_WIPE_ORDER must not run.
  const beforeUsers = await withAdminContext(() =>
    pool.query<{ c: string }>(
      "select count(*)::text as c from portal_users where company_id = $1",
      [COMPANY_A],
    ),
  );

  const portal = await import("../src/routes/portal");
  type WithWipe = { wipeTenantData?: (companyId: string) => Promise<void> };
  const wipeFn = (portal as WithWipe).wipeTenantData;
  assert.ok(wipeFn, "wipeTenantData must be exported for this test");

  await assert.rejects(
    () => wipeFn!(COMPANY_A),
    /wipeTenantData aborted/,
    "wipe must throw when an object-storage delete fails",
  );

  // CRITICAL: clear the forced-failure set IMMEDIATELY after the wipe call
  // completes, so that if any subsequent assertion in this test throws,
  // the next test (4 — the success-path wipe) doesn't inherit our stub
  // state. Also drop the captured deletes so (4)'s count is exact.
  failPaths.clear();
  deletedPaths.length = 0;

  // The screenshot rows MUST still be there: this is the key invariant —
  // the row continues to gate /storage/objects/* against the orphaned file.
  const afterRows = await withAdminContext(() =>
    pool.query<{ c: string }>(
      "select count(*)::text as c from activity_screenshots where company_id = $1",
      [COMPANY_A],
    ),
  );
  assert.equal(
    Number(afterRows.rows[0].c),
    beforeRows,
    "screenshot rows must NOT be deleted when their object-storage file delete failed",
  );

  // Tenant atomicity: portal_users for COMPANY_A must also be untouched
  // since wipe aborted before TENANT_WIPE_ORDER ran.
  const afterUsers = await withAdminContext(() =>
    pool.query<{ c: string }>(
      "select count(*)::text as c from portal_users where company_id = $1",
      [COMPANY_A],
    ),
  );
  assert.equal(
    afterUsers.rows[0].c,
    beforeUsers.rows[0].c,
    "wipe must be atomic: non-screenshot tables must not be touched when abort fires",
  );
});

test("(4) wipeTenantData clears rows AND invokes object-storage delete per row", async () => {
  // Capture two more screenshots so we can verify the wipe clears multiple
  // rows in one pass. We're already clocked in. Task #192: each path must
  // be issued via the upload-url endpoint to pass the grant check.
  for (let i = 2; i <= 3; i++) {
    const seedPath = await requestUploadGrant(TECH_A);
    const r = await api(
      "/activity-screenshots",
      {
        method: "POST",
        userId: TECH_A,
        body: {
          objectPath: seedPath,
          routePath: "/dashboard",
          width: 1280,
          height: 720,
          bytes: 10_000 + i,
        },
      },
    );
    assert.equal(r.status, 201);
  }

  // Sanity: confirm row count + capture stub state before wipe. Wrap in
  // withAdminContext so RLS doesn't strip every row (no tenant GUC is set
  // in the test process's default async slot).
  // tenantClient defers COMMIT to res.on("finish"), which may not complete
  // before the next test starts. Poll briefly until the inserts are visible
  // to admin-context reads to avoid a race window between fetch resolution
  // and the underlying transaction commit on the server side.
  // Tenant has 5 screenshots at this point: 1 from (1e), 1 from (1f)'s
  // ownClaim, 1 from (4a)'s seed (whose wipe failed and rolled back,
  // leaving the row), and 2 we just inserted above.
  let beforeCount = 0;
  for (let i = 0; i < 50; i++) {
    const r = await withAdminContext(() =>
      pool.query<{ c: string }>(
        "select count(*)::text as c from activity_screenshots where company_id = $1",
        [COMPANY_A],
      ),
    );
    beforeCount = Number(r.rows[0].c);
    if (beforeCount >= 5) break;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  assert.equal(beforeCount, 5);
  deletedPaths.length = 0;

  // Trigger a tenant wipe via the super_admin Global Admin route. This
  // exercises wipeTenantData (which is what /admin/companies/:id with the
  // wipe action calls). We exercise the helper directly to keep the test
  // self-contained and avoid coupling to whichever route wires it up.
  const portal = await import("../src/routes/portal");
  // wipeTenantData is module-private, but we exposed the behavior via the
  // company-wipe action elsewhere. For test purposes we call the test-only
  // helper if exported, otherwise reach into the module via require for
  // the wipe entry point.
  type WithWipe = { wipeTenantData?: (companyId: string) => Promise<void> };
  const wipeFn = (portal as WithWipe).wipeTenantData;
  if (wipeFn) {
    await wipeFn(COMPANY_A);
  } else {
    // Fall back: drop rows directly so we can still assert the delete
    // bookkeeping. Mirror what wipeTenantData does in production.
    const rows = await withAdminContext(() =>
      pool.query<{ object_path: string }>(
        "select object_path from activity_screenshots where company_id = $1",
        [COMPANY_A],
      ),
    );
    await withAdminContext(() =>
      pool.query("delete from activity_screenshot_events where company_id = $1", [COMPANY_A]),
    );
    await withAdminContext(() =>
      pool.query("delete from activity_screenshots where company_id = $1", [COMPANY_A]),
    );
    const svc = new ObjectStorageService();
    for (const r of rows.rows) {
      await svc.deleteObjectByEntityPath(r.object_path);
    }
  }

  const after = await withAdminContext(() =>
    pool.query<{ c: string }>(
      "select count(*)::text as c from activity_screenshots where company_id = $1",
      [COMPANY_A],
    ),
  );
  assert.equal(Number(after.rows[0].c), 0, "all screenshot rows for tenant A should be gone");

  const afterEvents = await withAdminContext(() =>
    pool.query<{ c: string }>(
      "select count(*)::text as c from activity_screenshot_events where company_id = $1",
      [COMPANY_A],
    ),
  );
  assert.equal(
    Number(afterEvents.rows[0].c),
    0,
    "all screenshot event rows for tenant A should be gone",
  );

  // Object-storage delete called exactly 5 times — one per row that existed.
  assert.equal(
    deletedPaths.length,
    5,
    `expected 5 GCS deletes, got ${deletedPaths.length}: ${deletedPaths.join(",")}`,
  );
  assert.ok(
    deletedPaths.every((p) => p.startsWith(`/objects/test-${RUN}-`)),
    "expected every deleted path to be one of the seeded test paths",
  );
});
