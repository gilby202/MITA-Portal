#!/usr/bin/env node
// Post-codegen fix for orval's "double Params" naming when an endpoint has
// BOTH path AND query parameters. In that case orval generates:
//   - lib/api-zod/src/generated/api.ts          : `XxxParams` Zod schema (path)
//   - lib/api-zod/src/generated/types/xxx.ts    : `XxxParams` TypeScript type (query)
// Re-exporting both via `export *` then collides on the same name.
//
// We resolve it by renaming the path Zod schema in api.ts to `XxxPathParams`,
// which keeps the TS query-Params type usable under its original name. The
// path Zod schemas are only used by the API server (`api.XxxParams.parse`),
// and we update those call sites in tandem.
import { readFile, writeFile, readdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { dirname, join, resolve } from "node:path";

const __dirname = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(__dirname, "..", "..", "..");
const apiTsPath = join(repoRoot, "lib", "api-zod", "src", "generated", "api.ts");
const typesDir = join(repoRoot, "lib", "api-zod", "src", "generated", "types");

const apiSrc = await readFile(apiTsPath, "utf8");
const typeFiles = await readdir(typesDir);

// Find all `XxxParams` types declared in types/ (they describe query params).
const queryParamNames = new Set();
for (const f of typeFiles) {
  if (!f.endsWith(".ts") || f === "index.ts") continue;
  const src = await readFile(join(typesDir, f), "utf8");
  const m = src.match(/^export type ([A-Z][A-Za-z0-9]+Params)\s*=/m);
  if (m) queryParamNames.add(m[1]);
}

// In api.ts, find every `export const XxxParams = zod.object({...})` (path)
// where `XxxParams` is also a query-Params type in types/, and rename the
// const to `XxxPathParams` so the names no longer collide on re-export.
const collisions = [];
for (const name of queryParamNames) {
  const re = new RegExp(`(^|\\n)export const ${name}\\b`, "g");
  if (re.test(apiSrc)) collisions.push(name);
}

let patched = apiSrc;
for (const name of collisions) {
  patched = patched.replace(
    new RegExp(`(^|\\n)export const ${name}\\b`, "g"),
    `$1export const ${name}PathParams`,
  );
}

if (patched !== apiSrc) {
  await writeFile(apiTsPath, patched);
  console.log(
    `[fix-zod-collisions] renamed path-Params Zod schemas to *PathParams: ${collisions.join(", ")}`,
  );
} else {
  console.log("[fix-zod-collisions] no collisions found");
}
