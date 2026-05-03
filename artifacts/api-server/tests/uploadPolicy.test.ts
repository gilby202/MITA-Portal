// Upload + download safety policy suite (Task #199).
//
// Verifies:
//   (a) POST /storage/uploads/request-url rejects HTML, SVG, .html-renamed,
//       and oversized uploads with a clear 4xx error AND does not register
//       the path in tenant_objects (so a partially-leaked plaintext path
//       still 404s on download).
//   (b) GET /storage/objects/* never echoes a dangerous Content-Type back
//       even when the underlying GCS object stores one — the response
//       always carries Content-Disposition: attachment, X-Content-Type-Options:
//       nosniff, and a safe Content-Type (application/octet-stream for
//       anything not on the allowlist).
//   (c) A normal image upload request still succeeds end-to-end and gets
//       a tenant_objects row.
//
// We don't actually round-trip bytes through GCS in tests; the handler
// for (b) is exercised by directly seeding tenant_objects + stubbing
// ObjectStorageService so we can assert the Express response headers
// without hitting the sidecar. Layer (a) is pure HTTP.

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
  "upload policy suite must not run with NODE_ENV=production",
);

const { default: app } = await import("../src/app");
const { bootstrap, withAdminContext } = await import("../src/routes/portal");
const objectStorageMod = await import("../src/lib/objectStorage");

const RUN_ID = `up${Date.now()}${Math.floor(Math.random() * 1e6)}`;
const COMPANY = `co-${RUN_ID}`;
const CODE = `UP${RUN_ID.slice(-5).toUpperCase()}`;
const USER = `u-${RUN_ID}`;

let server: Server;
let baseUrl = "";

type ApiResponse<T = unknown> = { status: number; body: T; headers: Headers };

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
  return { status: res.status, body: parsed as T, headers: res.headers };
}

before(async () => {
  await pool.query("select 1");
  await bootstrap();

  await new Promise<void>((resolve, reject) => {
    server = app.listen(0, (err?: Error) => (err ? reject(err) : resolve()));
  });
  const addr = server.address() as AddressInfo;
  baseUrl = `http://127.0.0.1:${addr.port}`;

  // Trigger seed() so all tenant tables (including tenant_objects) exist.
  await api("/me");

  await withAdminContext(async () => {
    await pool.query(
      `insert into companies (id, name, code, is_active) values ($1, $2, $3, true)
         on conflict (id) do nothing`,
      [COMPANY, `${COMPANY} test co`, CODE],
    );
    await pool.query(
      `insert into portal_users (id, name, email, role, department, status, company_id)
         values ($1, $2, $3, 'super_admin', 'Test', 'active', $4)
         on conflict (id) do nothing`,
      [USER, `Admin ${USER}`, `${USER}@example.test`, COMPANY],
    );
  });
});

after(async () => {
  if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
  await withAdminContext(async () => {
    await pool.query("delete from tenant_objects where company_id = $1", [COMPANY]).catch(() => undefined);
    await pool.query("delete from portal_users where company_id = $1", [COMPANY]).catch(() => undefined);
    await pool.query("delete from companies where id = $1", [COMPANY]).catch(() => undefined);
  });
});

async function tenantObjectsCount(): Promise<number> {
  const r = await withAdminContext(() =>
    pool.query<{ c: string }>("select count(*)::text as c from tenant_objects where company_id = $1", [COMPANY]),
  );
  return Number(r.rows[0]?.c ?? "0");
}

// ────────────────────────────────────────────────────────────────────────
// (a) Upload-time rejection
// ────────────────────────────────────────────────────────────────────────

test("(a) POST /storage/uploads/request-url rejects HTML, SVG, renamed-html, and oversized uploads", async () => {
  const before = await tenantObjectsCount();

  const cases: Array<{ label: string; body: { name: string; size: number; contentType: string } }> = [
    { label: "text/html",        body: { name: "evil.html",      size: 1024,                contentType: "text/html" } },
    { label: "image/svg+xml",    body: { name: "evil.svg",       size: 512,                 contentType: "image/svg+xml" } },
    { label: "application/xml",  body: { name: "evil.xml",       size: 256,                 contentType: "application/xml" } },
    { label: "javascript",       body: { name: "evil.js",        size: 256,                 contentType: "application/javascript" } },
    { label: "renamed-html",     body: { name: "evil.html",      size: 1024,                contentType: "image/png" } },
    { label: "oversized",        body: { name: "big.png",        size: 50 * 1024 * 1024,    contentType: "image/png" } },
  ];

  for (const c of cases) {
    const res = await api<{ error?: string }>("/storage/uploads/request-url", {
      method: "POST",
      userId: USER,
      body: c.body,
    });
    assert.ok(
      res.status === 400 || res.status === 413,
      `expected 400/413 for ${c.label}, got ${res.status}: ${JSON.stringify(res.body)}`,
    );
    assert.ok(
      typeof res.body?.error === "string" && res.body.error.length > 0,
      `expected error message for ${c.label}, got ${JSON.stringify(res.body)}`,
    );
  }

  const after = await tenantObjectsCount();
  assert.strictEqual(after, before, "rejected uploads must NOT register tenant_objects rows");
});

// ────────────────────────────────────────────────────────────────────────
// (b) Download-time defense in depth
// ────────────────────────────────────────────────────────────────────────

test("(b) GET /storage/objects/* always returns a safe Content-Type, attachment disposition, and nosniff", async () => {
  // Seed a tenant_objects row so the ACL passes, then stub ObjectStorageService
  // so we don't have to round-trip bytes through GCS. The stubs simulate an
  // object whose stored Content-Type is text/html — exactly the dangerous case.
  const objectPath = `/objects/uploads/test-${RUN_ID}`;
  await withAdminContext(() =>
    pool.query(
      "insert into tenant_objects (object_path, company_id) values ($1, $2) on conflict (object_path) do nothing",
      [objectPath, COMPANY],
    ),
  );

  const proto = objectStorageMod.ObjectStorageService.prototype as unknown as {
    getObjectEntityFile: (p: string) => Promise<unknown>;
    downloadObject: (f: unknown) => Promise<Response>;
  };
  const origGetFile = proto.getObjectEntityFile;
  const origDownload = proto.downloadObject;

  proto.getObjectEntityFile = async () => ({} as unknown);
  proto.downloadObject = async () => {
    // Use a plain string body — the runtime fills in Content-Length and
    // closes the stream properly. Route MUST override the dangerous
    // Content-Type before it reaches the client.
    return new Response("<html><script>alert(1)</script></html>", {
      headers: {
        "Content-Type": "text/html",
        "Cache-Control": "private, max-age=3600",
      },
    });
  };

  try {
    const res = await api(`/storage${objectPath}`, { userId: USER });
    assert.strictEqual(res.status, 200);
    assert.strictEqual(
      res.headers.get("Content-Type"),
      "application/octet-stream",
      "dangerous Content-Type must be replaced with application/octet-stream",
    );
    assert.strictEqual(
      res.headers.get("X-Content-Type-Options"),
      "nosniff",
      "X-Content-Type-Options: nosniff must be set",
    );
    const cd = res.headers.get("Content-Disposition") ?? "";
    assert.ok(
      cd.startsWith("attachment"),
      `Content-Disposition must force attachment, got: ${cd}`,
    );
  } finally {
    proto.getObjectEntityFile = origGetFile;
    proto.downloadObject = origDownload;
  }
});

// ────────────────────────────────────────────────────────────────────────
// (c) Normal image upload still works
// ────────────────────────────────────────────────────────────────────────

test("(c) a normal image upload request still succeeds and registers a tenant_objects row", async () => {
  const before = await tenantObjectsCount();

  // Stub the GCS sidecar call — we don't need a real signed URL, just to
  // prove the handler reaches normalizeObjectEntityPath + the insert.
  const proto = objectStorageMod.ObjectStorageService.prototype as unknown as {
    getObjectEntityUploadURL: () => Promise<string>;
    normalizeObjectEntityPath: (raw: string) => string;
  };
  const origUpload = proto.getObjectEntityUploadURL;
  const origNormalize = proto.normalizeObjectEntityPath;
  const fakePath = `/objects/uploads/legit-${RUN_ID}`;
  proto.getObjectEntityUploadURL = async () => "https://storage.googleapis.com/fake-bucket/fake-path";
  proto.normalizeObjectEntityPath = () => fakePath;

  try {
    const res = await api<{ uploadURL: string; objectPath: string }>(
      "/storage/uploads/request-url",
      {
        method: "POST",
        userId: USER,
        body: { name: "photo.png", size: 200_000, contentType: "image/png" },
      },
    );
    assert.strictEqual(res.status, 200, `expected 200, got ${res.status}: ${JSON.stringify(res.body)}`);
    assert.strictEqual(res.body.objectPath, fakePath);
  } finally {
    proto.getObjectEntityUploadURL = origUpload;
    proto.normalizeObjectEntityPath = origNormalize;
  }

  const after = await tenantObjectsCount();
  assert.strictEqual(after, before + 1, "successful upload must register a tenant_objects row");
});
