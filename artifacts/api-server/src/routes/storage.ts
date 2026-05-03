import { Router, type IRouter, type Request, type Response, type NextFunction } from "express";
import { Readable } from "stream";
import { z } from "zod";
import { getAuth } from "@clerk/express";
import { pool } from "@workspace/db";
import { ObjectStorageService, ObjectNotFoundError } from "../lib/objectStorage";
import {
  assertUploadAllowed,
  safeDownloadContentType,
  buildAttachmentContentDisposition,
} from "../lib/uploadPolicy";
import { withAdminContext } from "./portal";

// Defense-in-depth gate for /storage/* private routes. Mirrors the bypass
// guards used by portal.currentUser: in production we require a real Clerk
// session; otherwise we honor the x-test-portal-user-id test header only when
// both PORTAL_TEST_AUTH_BYPASS=1 and NODE_ENV!=='production'. Lightweight —
// it just confirms a session token is present, the route handler then runs
// the full portal-user lookup via resolveStorageCaller.
function requireAuthForStorage(req: Request, res: Response, next: NextFunction) {
  if (
    process.env.NODE_ENV !== "production" &&
    process.env.PORTAL_TEST_AUTH_BYPASS === "1"
  ) {
    const raw = req.header("x-test-portal-user-id");
    if (typeof raw === "string" && raw.trim()) {
      next();
      return;
    }
  }
  const auth = getAuth(req);
  if (!auth?.userId) {
    res.status(401).json({ error: "Authentication required" });
    return;
  }
  next();
}

type StorageCaller = {
  id: string;
  companyId: string;
  globalSuperAdmin: boolean;
};

// Resolve the calling portal user (id, company, GSA flag) for storage ACL
// checks. Mirrors the resolution used by portal.currentUser but without the
// extra impersonation / suspension / inactivity logic — the storage gate
// only needs to know "which tenant does this caller belong to".
//
// Runs under withAdminContext so the lookup bypasses RLS (this middleware
// has no tenant GUC set yet). Returns null when no portal user matches.
async function resolveStorageCaller(req: Request): Promise<StorageCaller | null> {
  const testBypassUserId =
    process.env.NODE_ENV !== "production" &&
    process.env.PORTAL_TEST_AUTH_BYPASS === "1"
      ? req.header("x-test-portal-user-id")?.trim() || null
      : null;

  return await withAdminContext(async () => {
    if (testBypassUserId) {
      const r = await pool.query<{
        id: string;
        company_id: string;
        global_super_admin: boolean;
      }>(
        "select id, company_id, global_super_admin from portal_users where id = $1 and status = 'active'",
        [testBypassUserId],
      );
      if (r.rows[0]) {
        return {
          id: r.rows[0].id,
          companyId: r.rows[0].company_id,
          globalSuperAdmin: !!r.rows[0].global_super_admin,
        };
      }
    }
    const auth = getAuth(req);
    if (auth?.userId) {
      const r = await pool.query<{
        id: string;
        company_id: string;
        global_super_admin: boolean;
      }>(
        "select id, company_id, global_super_admin from portal_users where clerk_id = $1 and status = 'active'",
        [auth.userId],
      );
      if (r.rows[0]) {
        return {
          id: r.rows[0].id,
          companyId: r.rows[0].company_id,
          globalSuperAdmin: !!r.rows[0].global_super_admin,
        };
      }
    }
    return null;
  });
}

const RequestUploadUrlBody = z.object({
  name: z.string(),
  size: z.number(),
  contentType: z.string(),
});
const RequestUploadUrlResponse = z.object({
  uploadURL: z.string(),
  objectPath: z.string(),
  metadata: z.object({ name: z.string(), size: z.number(), contentType: z.string() }),
});

const router: IRouter = Router();
const objectStorageService = new ObjectStorageService();

/**
 * POST /storage/uploads/request-url
 *
 * Request a presigned URL for file upload. Requires a signed-in portal user.
 * The newly-issued objectPath is registered in `tenant_objects` bound to the
 * caller's tenant, so that the matching GET /storage/objects/* download is
 * gated by the same tenant ACL (Task #193).
 *
 * The client sends JSON metadata (name, size, contentType) — NOT the file.
 * Then uploads the file directly to the returned presigned URL.
 */
router.post(
  "/storage/uploads/request-url",
  requireAuthForStorage,
  async (req: Request, res: Response) => {
    const parsed = RequestUploadUrlBody.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: "Missing or invalid required fields" });
      return;
    }

    const caller = await resolveStorageCaller(req);
    if (!caller) {
      res.status(401).json({ error: "Authentication required" });
      return;
    }

    // Reject HTML/SVG/script uploads and oversized files BEFORE we issue
    // a presigned URL or touch tenant_objects. Without this, an attacker
    // can upload arbitrary HTML and trick a same-tenant teammate into
    // executing it at the portal origin via /storage/objects/* (Task #199).
    const decision = assertUploadAllowed(parsed.data);
    if (!decision.ok) {
      res.status(decision.status).json({ error: decision.error });
      return;
    }

    try {
      const { name, size, contentType } = parsed.data;

      const uploadURL = await objectStorageService.getObjectEntityUploadURL();
      const objectPath = objectStorageService.normalizeObjectEntityPath(uploadURL);

      // Bind the new path to the caller's tenant so GET /storage/objects/*
      // can enforce tenant-match on download. withAdminContext because this
      // route has no tenant GUC set; tenant_objects has no RLS either way.
      await withAdminContext(() =>
        pool.query(
          "insert into tenant_objects (object_path, company_id) values ($1, $2) on conflict (object_path) do nothing",
          [objectPath, caller.companyId],
        ),
      );

      res.json(
        RequestUploadUrlResponse.parse({
          uploadURL,
          objectPath,
          metadata: { name, size, contentType },
        }),
      );
    } catch (error) {
      req.log.error({ err: error }, "Error generating upload URL");
      res.status(500).json({ error: "Failed to generate upload URL" });
    }
  },
);

/**
 * GET /storage/public-objects/*
 *
 * Serve public assets from PUBLIC_OBJECT_SEARCH_PATHS.
 * These are unconditionally public — no authentication or ACL checks.
 * IMPORTANT: Always provide this endpoint when object storage is set up.
 */
router.get("/storage/public-objects/*filePath", async (req: Request, res: Response) => {
  try {
    const raw = req.params.filePath;
    const filePath = Array.isArray(raw) ? raw.join("/") : raw;
    const file = await objectStorageService.searchPublicObject(filePath);
    if (!file) {
      res.status(404).json({ error: "File not found" });
      return;
    }

    const response = await objectStorageService.downloadObject(file);

    res.status(response.status);
    response.headers.forEach((value, key) => res.setHeader(key, value));

    if (response.body) {
      const nodeStream = Readable.fromWeb(response.body as ReadableStream<Uint8Array>);
      nodeStream.pipe(res);
    } else {
      res.end();
    }
  } catch (error) {
    req.log.error({ err: error }, "Error serving public object");
    res.status(500).json({ error: "Failed to serve public object" });
  }
});

/**
 * GET /storage/objects/*
 *
 * Serve object entities from PRIVATE_OBJECT_DIR. Defense-in-depth gate
 * (Task #193):
 *
 *   1. requireAuthForStorage   — 401 if no session / test header.
 *   2. resolveStorageCaller    — 401 if no portal_users row matches.
 *   3. activity_screenshots    — 403 for any path in that table; those
 *                                bytes flow only through the gated
 *                                /activity-screenshots/:id/file route.
 *   4. tenant_objects ACL      — 404 if path is not registered, 403 if
 *                                registered to a different tenant (and
 *                                the caller is not a GSA).
 *   5. download object bytes.
 */
router.get(
  "/storage/objects/*path",
  requireAuthForStorage,
  async (req: Request, res: Response) => {
    try {
      const raw = req.params.path;
      const wildcardPath = Array.isArray(raw) ? raw.join("/") : raw;
      const objectPath = `/objects/${wildcardPath}`;

      const caller = await resolveStorageCaller(req);
      if (!caller) {
        res.status(401).json({ error: "Authentication required" });
        return;
      }

      // Activity screenshots use the same object-storage bucket as everything
      // else, but per Task #190 they must NEVER be served through this
      // generic route — they have to flow through the gated
      // /activity-screenshots/:id/file route which enforces admin/super_admin
      // role + RLS tenant scoping. We refuse any object referenced by the
      // activity_screenshots table from this route, regardless of caller.
      //
      // Lookup runs under withAdminContext (admin_mode bypass) so RLS on
      // activity_screenshots doesn't filter the row out.
      const screenshotMatch = await withAdminContext(() =>
        pool.query<{ id: string }>(
          "select id from activity_screenshots where object_path = $1 or thumb_object_path = $1 limit 1",
          [objectPath],
        ),
      );
      if (screenshotMatch.rows[0]) {
        res.status(403).json({ error: "Forbidden" });
        return;
      }

      // Tenant ACL via the tenant_objects registry. Anything not in the
      // registry returns 404 — don't reveal which paths exist. A registered
      // path bound to a different tenant returns 403 unless the caller is
      // a global super admin.
      const ownerRow = await withAdminContext(() =>
        pool.query<{ company_id: string }>(
          "select company_id from tenant_objects where object_path = $1",
          [objectPath],
        ),
      );
      if (!ownerRow.rows[0]) {
        res.status(404).json({ error: "Object not found" });
        return;
      }
      if (
        ownerRow.rows[0].company_id !== caller.companyId &&
        !caller.globalSuperAdmin
      ) {
        res.status(403).json({ error: "Forbidden" });
        return;
      }

      const objectFile = await objectStorageService.getObjectEntityFile(objectPath);
      const response = await objectStorageService.downloadObject(objectFile);

      res.status(response.status);
      response.headers.forEach((value, key) => res.setHeader(key, value));

      // Defense-in-depth (Task #199): override the stored Content-Type so
      // attacker-uploaded HTML/SVG/JS that predates the upload allowlist —
      // or anything GCS happens to return as text/html — cannot execute
      // at the portal origin. Always force download with a sanitized
      // filename and disable MIME sniffing.
      const storedType = response.headers.get("Content-Type");
      res.setHeader("Content-Type", safeDownloadContentType(storedType));
      res.setHeader("X-Content-Type-Options", "nosniff");
      // The basename of the URL is a UUID — fine as a default filename;
      // it just tells the browser "save, don't render".
      const filenameHint = wildcardPath.split("/").pop() ?? null;
      res.setHeader(
        "Content-Disposition",
        buildAttachmentContentDisposition(filenameHint),
      );

      if (response.body) {
        const nodeStream = Readable.fromWeb(response.body as ReadableStream<Uint8Array>);
        nodeStream.pipe(res);
      } else {
        res.end();
      }
    } catch (error) {
      if (error instanceof ObjectNotFoundError) {
        req.log.warn({ err: error }, "Object not found");
        res.status(404).json({ error: "Object not found" });
        return;
      }
      req.log.error({ err: error }, "Error serving object");
      res.status(500).json({ error: "Failed to serve object" });
    }
  },
);

export default router;
