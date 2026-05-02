import { Router, type IRouter, type Request, type Response, type NextFunction } from "express";
import { Readable } from "stream";
import { z } from "zod";
import { getAuth } from "@clerk/express";
import { pool } from "@workspace/db";
import { ObjectStorageService, ObjectNotFoundError } from "../lib/objectStorage";
import { withAdminContext } from "./portal";

// Defense-in-depth gate for /storage/objects/*. Mirrors the bypass guards
// used by portal.currentUser: in production we require a real Clerk session;
// otherwise we honor the x-test-portal-user-id test header only when both
// PORTAL_TEST_AUTH_BYPASS=1 and NODE_ENV!=='production'.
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
 * Request a presigned URL for file upload.
 * The client sends JSON metadata (name, size, contentType) — NOT the file.
 * Then uploads the file directly to the returned presigned URL.
 */
router.post("/storage/uploads/request-url", async (req: Request, res: Response) => {
  const parsed = RequestUploadUrlBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Missing or invalid required fields" });
    return;
  }

  try {
    const { name, size, contentType } = parsed.data;

    const uploadURL = await objectStorageService.getObjectEntityUploadURL();
    const objectPath = objectStorageService.normalizeObjectEntityPath(uploadURL);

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
});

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
 * Serve object entities from PRIVATE_OBJECT_DIR. Requires a signed-in portal
 * user (requireAuthForStorage) so a leaked plaintext object_path cannot be
 * fetched anonymously. Activity-screenshot paths are additionally denied
 * regardless of the caller — those bytes flow only through the gated
 * /activity-screenshots/:id/file route.
 */
router.get("/storage/objects/*path", requireAuthForStorage, async (req: Request, res: Response) => {
  try {
    const raw = req.params.path;
    const wildcardPath = Array.isArray(raw) ? raw.join("/") : raw;
    const objectPath = `/objects/${wildcardPath}`;

    // Activity screenshots use the same object-storage bucket as everything
    // else, but per Task #190 they must NEVER be served through this generic
    // route — they have to flow through the gated /activity-screenshots/:id
    // /file route which enforces admin/super_admin role + RLS tenant scoping.
    // We refuse to serve any object that's referenced by the activity_screenshots
    // table from this route, regardless of caller.
    //
    // SECURITY: this lookup MUST run under withAdminContext (admin_mode='true')
    // so it bypasses RLS. Otherwise — because /storage/objects/* is unauthen-
    // ticated and has no tenant GUC set — the row-level security policy on
    // activity_screenshots filters every row out of the SELECT, the denylist
    // returns empty, and the file is served. That would re-introduce the
    // exact ACL bypass this gate is meant to close.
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

    const objectFile = await objectStorageService.getObjectEntityFile(objectPath);
    const response = await objectStorageService.downloadObject(objectFile);

    res.status(response.status);
    response.headers.forEach((value, key) => res.setHeader(key, value));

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
});

export default router;
