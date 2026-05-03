/**
 * Upload + download safety policy (Task #199).
 *
 * Centralizes the rules used by /storage/uploads/request-url and
 * /storage/objects/* to keep attacker-controlled HTML/JS/SVG from being
 * served back as same-origin executable content.
 *
 * Two layers:
 *
 *   1. Upload-time rejection — `assertUploadAllowed` rejects forbidden
 *      content types, forbidden file extensions, and oversized files
 *      BEFORE we issue a presigned PUT URL. This keeps the GCS object
 *      from existing in the first place.
 *
 *   2. Download-time defense in depth — `safeDownloadContentType` strips
 *      any stored Content-Type that browsers will execute (text/html,
 *      image/svg+xml, application/javascript, etc.) and replaces it with
 *      application/octet-stream. The route additionally always sends
 *      Content-Disposition: attachment + X-Content-Type-Options: nosniff.
 *
 * Existing GCS objects predating this policy may have a dangerous
 * Content-Type stored as their object metadata; layer 2 protects them too.
 */

export const MAX_UPLOAD_BYTES = 25 * 1024 * 1024; // 25 MB

// MIME types we are willing to upload AND echo back as-is on download.
// Deliberately omits text/html, image/svg+xml, application/xml,
// application/xhtml+xml, application/javascript, etc.
const ALLOWED_MIME = new Set<string>([
  // Images (no SVG — it's an XML/JS execution surface)
  "image/png",
  "image/jpeg",
  "image/jpg",
  "image/gif",
  "image/webp",
  "image/bmp",
  "image/tiff",
  "image/heic",
  "image/heif",
  "image/avif",

  // Documents
  "application/pdf",
  "application/msword",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/vnd.ms-excel",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "application/vnd.ms-powerpoint",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  "application/vnd.oasis.opendocument.text",
  "application/vnd.oasis.opendocument.spreadsheet",
  "application/vnd.oasis.opendocument.presentation",
  "application/rtf",

  // Plain text (NOT text/html / text/xml)
  "text/plain",
  "text/csv",
  "text/markdown",
  "text/tab-separated-values",
  "application/json",

  // Archives
  "application/zip",
  "application/x-zip-compressed",
  "application/x-7z-compressed",
  "application/x-tar",
  "application/gzip",
  "application/x-gzip",

  // Audio / video (recorded clips for tickets, etc.)
  "audio/mpeg",
  "audio/mp3",
  "audio/wav",
  "audio/x-wav",
  "audio/ogg",
  "audio/mp4",
  "audio/webm",
  "video/mp4",
  "video/webm",
  "video/quicktime",
  "video/x-msvideo",

  // Generic fallback. Safe because we always send Content-Disposition:
  // attachment + nosniff on download.
  "application/octet-stream",
]);

// File extensions we refuse outright regardless of the supplied
// Content-Type — defense against renames like `evil.html` shipped with
// `Content-Type: image/png`.
const FORBIDDEN_EXTENSIONS = new Set<string>([
  "html",
  "htm",
  "xhtml",
  "shtml",
  "svg",
  "svgz",
  "xml",
  "xsl",
  "xslt",
  "mhtml",
  "mht",
  "js",
  "mjs",
  "cjs",
  "jsx",
  "ts",
  "tsx",
  "wasm",
  "vbs",
  "vbe",
  "ws",
  "wsf",
  "wsh",
  "ps1",
  "psm1",
  "psd1",
  "sh",
  "bash",
  "zsh",
  "bat",
  "cmd",
  "com",
  "exe",
  "scr",
  "msi",
  "msp",
  "dll",
  "jar",
  "class",
  "phar",
  "php",
  "phtml",
  "phps",
  "pl",
  "py",
  "rb",
  "swf",
  "htaccess",
  "htpasswd",
]);

// MIME types that browsers will actively render (and possibly execute
// JavaScript from) when served same-origin. We never echo these back.
const DANGEROUS_DOWNLOAD_MIME = new Set<string>([
  "text/html",
  "text/html; charset=utf-8",
  "application/xhtml+xml",
  "application/xml",
  "text/xml",
  "image/svg+xml",
  "application/javascript",
  "application/x-javascript",
  "text/javascript",
  "text/ecmascript",
  "application/ecmascript",
  "application/vnd.mozilla.xul+xml",
  "text/vbscript",
  "application/x-shockwave-flash",
  "text/cache-manifest",
]);

function getExtension(name: string): string | null {
  const lower = name.toLowerCase();
  // Disallow any dotfile that matches a forbidden ext, e.g. ".htaccess"
  const slashIdx = Math.max(lower.lastIndexOf("/"), lower.lastIndexOf("\\"));
  const base = slashIdx >= 0 ? lower.slice(slashIdx + 1) : lower;
  if (base.startsWith(".") && !base.slice(1).includes(".")) {
    return base.slice(1) || null;
  }
  const dot = base.lastIndexOf(".");
  if (dot < 0 || dot === base.length - 1) return null;
  return base.slice(dot + 1);
}

export type UploadDecision =
  | { ok: true }
  | { ok: false; status: 400 | 413; error: string };

export function assertUploadAllowed(input: {
  name: string;
  size: number;
  contentType: string;
}): UploadDecision {
  if (typeof input.size !== "number" || !Number.isFinite(input.size) || input.size < 0) {
    return { ok: false, status: 400, error: "Invalid file size" };
  }
  if (input.size > MAX_UPLOAD_BYTES) {
    return {
      ok: false,
      status: 413,
      error: `File is too large. Maximum size is ${Math.round(MAX_UPLOAD_BYTES / (1024 * 1024))} MB.`,
    };
  }
  const normalizedType = (input.contentType || "").trim().toLowerCase().split(";")[0]?.trim() ?? "";
  if (!normalizedType) {
    return { ok: false, status: 400, error: "Missing file content type" };
  }
  if (DANGEROUS_DOWNLOAD_MIME.has(normalizedType) || !ALLOWED_MIME.has(normalizedType)) {
    return {
      ok: false,
      status: 400,
      error: `File type "${input.contentType}" is not allowed. Common image, document, audio/video, and archive formats are accepted.`,
    };
  }
  const ext = getExtension(input.name || "");
  if (ext && FORBIDDEN_EXTENSIONS.has(ext)) {
    return {
      ok: false,
      status: 400,
      error: `Files with extension ".${ext}" are not allowed for security reasons.`,
    };
  }
  return { ok: true };
}

/**
 * Given a Content-Type from object metadata, return a safe value to send
 * to the browser. Anything dangerous (or missing) collapses to
 * application/octet-stream so the browser will not try to render it
 * inline at the portal origin.
 */
export function safeDownloadContentType(stored: string | null | undefined): string {
  if (!stored) return "application/octet-stream";
  const normalized = stored.trim().toLowerCase().split(";")[0]?.trim() ?? "";
  if (!normalized) return "application/octet-stream";
  if (DANGEROUS_DOWNLOAD_MIME.has(normalized)) return "application/octet-stream";
  if (!ALLOWED_MIME.has(normalized)) return "application/octet-stream";
  return normalized;
}

/**
 * Build a sanitized Content-Disposition header value. We always force
 * `attachment` so the browser saves the file rather than rendering it.
 * The optional filename is stripped of CR/LF/quotes/path separators that
 * could break the header or fool the browser; if nothing usable remains
 * we omit the filename entirely and let the browser pick from the URL.
 */
export function buildAttachmentContentDisposition(rawName?: string | null): string {
  if (!rawName) return "attachment";
  // Strip path separators and dangerous header chars.
  const cleaned = rawName
    .replace(/[\r\n"\\/]/g, "")
    .replace(/[^\x20-\x7E]/g, "_")
    .trim()
    .slice(0, 200);
  if (!cleaned) return "attachment";
  return `attachment; filename="${cleaned}"`;
}
