#!/usr/bin/env node
// Post-codegen patch for orval's overly-strict `query?: UseQueryOptions<...>`
// parameter typing. In TanStack Query v5, `UseQueryOptions` requires
// `queryKey`, but the orval-generated wrapper defaults it via
// `queryOptions?.queryKey ?? getXxxQueryKey()`. We wrap the user-facing
// option with `Partial<...>` so call sites can pass `{ refetchInterval, ... }`
// without restating the queryKey.
import { readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { dirname, resolve, join } from "node:path";

const __dirname = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(__dirname, "..", "..", "..");
const apiTsPath = join(
  repoRoot,
  "lib",
  "api-client-react",
  "src",
  "generated",
  "api.ts",
);

const src = await readFile(apiTsPath, "utf8");
const marker = "query?: UseQueryOptions<";
let out = "";
let i = 0;
let count = 0;
while (i < src.length) {
  const idx = src.indexOf(marker, i);
  if (idx === -1) {
    out += src.slice(i);
    break;
  }
  out += src.slice(i, idx);
  out += "query?: Partial<UseQueryOptions<";
  let depth = 1;
  let j = idx + marker.length;
  while (j < src.length && depth > 0) {
    const ch = src[j];
    if (ch === "<") depth++;
    else if (ch === ">") depth--;
    j++;
  }
  // src[idx+marker.length .. j-1] is the inside + the closing '>'
  out += src.slice(idx + marker.length, j) + ">";
  i = j;
  count++;
}

if (count > 0) {
  await writeFile(apiTsPath, out);
  console.log(
    `[fix-query-options] wrapped ${count} \`query?: UseQueryOptions<...>\` in Partial<>`,
  );
} else {
  console.log("[fix-query-options] no UseQueryOptions params found");
}
