import { describe, it } from "node:test";
import assert from "node:assert/strict";

type SourceEntry = { id: string; target_id: string | null; metadata: Record<string, unknown> };
type RetryRow = { id: string; retried_entry_id: string; metadata: Record<string, unknown>; created_at: Date };

function resolveCanonical(
  startId: string,
  sourceIds: Set<string>,
  retryById: Map<string, RetryRow>,
): string | null {
  const visited = new Set<string>();
  let current = startId;
  for (let depth = 0; depth < 50; depth++) {
    if (visited.has(current)) return null;
    visited.add(current);
    if (sourceIds.has(current)) return current;
    const row = retryById.get(current);
    if (!row) return null;
    current = row.retried_entry_id;
  }
  return null;
}

function buildCanonicalMap(allRetries: RetryRow[], sourceIds: Set<string>): Map<string, string> {
  const retryById = new Map(allRetries.map((r) => [r.id, r]));
  const canonicalOf = new Map<string, string>();
  for (const retry of allRetries) {
    const canonical = resolveCanonical(retry.retried_entry_id, sourceIds, retryById);
    if (canonical) canonicalOf.set(retry.id, canonical);
  }
  return canonicalOf;
}

function findLatestRetryBySource(allRetries: RetryRow[], canonicalOf: Map<string, string>): Map<string, RetryRow> {
  const latest = new Map<string, RetryRow>();
  for (const retry of allRetries) {
    const sourceId = canonicalOf.get(retry.id);
    if (!sourceId) continue;
    const current = latest.get(sourceId);
    if (!current || retry.created_at > current.created_at) {
      latest.set(sourceId, retry);
    }
  }
  return latest;
}

function filterUnresolved(sourceEntries: SourceEntry[], latestRetryBySource: Map<string, RetryRow>): SourceEntry[] {
  return sourceEntries.filter((s) => {
    const latestRetry = latestRetryBySource.get(s.id);
    if (!latestRetry) return true;
    const failed = typeof latestRetry.metadata.clerkAccountsFailed === "number"
      ? latestRetry.metadata.clerkAccountsFailed : 0;
    const hasIds = Array.isArray(latestRetry.metadata.failedClerkIds)
      && (latestRetry.metadata.failedClerkIds as unknown[]).length > 0;
    return failed > 0 && hasIds;
  });
}

function makeDate(offsetMs: number): Date {
  return new Date(1000000 + offsetMs);
}

const baseSourceMeta = {
  clerkAccountsFailed: 2,
  failedClerkIds: ["user_a", "user_b"],
};
const resolvedMeta = { clerkAccountsFailed: 0, failedClerkIds: [] };
const stillFailedMeta = { clerkAccountsFailed: 1, failedClerkIds: ["user_a"] };

describe("resolveCanonical", () => {
  it("returns the source id when the retry points directly to a source", () => {
    const sources = new Set(["src1"]);
    const retries = new Map<string, RetryRow>([
      ["ret1", { id: "ret1", retried_entry_id: "src1", metadata: {}, created_at: makeDate(100) }],
    ]);
    assert.equal(resolveCanonical("src1", sources, retries), "src1");
  });

  it("returns null for a dangling retriedEntryId (parent not found)", () => {
    const sources = new Set<string>(["src1"]);
    const retries = new Map<string, RetryRow>();
    assert.equal(resolveCanonical("ghost", sources, retries), null);
  });

  it("follows a two-level chain to the canonical source", () => {
    const sources = new Set(["src1"]);
    const retries = new Map<string, RetryRow>([
      ["ret1", { id: "ret1", retried_entry_id: "src1", metadata: {}, created_at: makeDate(100) }],
      ["ret2", { id: "ret2", retried_entry_id: "ret1", metadata: {}, created_at: makeDate(200) }],
    ]);
    assert.equal(resolveCanonical("ret1", sources, retries), "src1");
    assert.equal(resolveCanonical("ret2", sources, retries), "src1");
  });

  it("returns null and does not loop on a cycle", () => {
    const sources = new Set<string>();
    const retries = new Map<string, RetryRow>([
      ["ret1", { id: "ret1", retried_entry_id: "ret2", metadata: {}, created_at: makeDate(100) }],
      ["ret2", { id: "ret2", retried_entry_id: "ret1", metadata: {}, created_at: makeDate(200) }],
    ]);
    assert.equal(resolveCanonical("ret1", sources, retries), null);
  });
});

describe("filterUnresolved (bulk retry chain logic)", () => {
  it("returns all sources when there are no retries", () => {
    const sources: SourceEntry[] = [
      { id: "src1", target_id: "co1", metadata: baseSourceMeta },
      { id: "src2", target_id: "co2", metadata: baseSourceMeta },
    ];
    const latestRetry = new Map<string, RetryRow>();
    assert.equal(filterUnresolved(sources, latestRetry).length, 2);
  });

  it("excludes sources whose latest retry succeeded (clerkAccountsFailed = 0)", () => {
    const sources: SourceEntry[] = [
      { id: "src1", target_id: "co1", metadata: baseSourceMeta },
    ];
    const latestRetry = new Map<string, RetryRow>([
      ["src1", { id: "ret1", retried_entry_id: "src1", metadata: resolvedMeta, created_at: makeDate(100) }],
    ]);
    assert.equal(filterUnresolved(sources, latestRetry).length, 0);
  });

  it("includes sources whose latest retry still has failures", () => {
    const sources: SourceEntry[] = [
      { id: "src1", target_id: "co1", metadata: baseSourceMeta },
    ];
    const latestRetry = new Map<string, RetryRow>([
      ["src1", { id: "ret1", retried_entry_id: "src1", metadata: stillFailedMeta, created_at: makeDate(100) }],
    ]);
    assert.equal(filterUnresolved(sources, latestRetry).length, 1);
  });

  it("returns empty list when all sources are resolved", () => {
    const sources: SourceEntry[] = [
      { id: "src1", target_id: "co1", metadata: baseSourceMeta },
      { id: "src2", target_id: "co2", metadata: baseSourceMeta },
    ];
    const latestRetry = new Map<string, RetryRow>([
      ["src1", { id: "ret1", retried_entry_id: "src1", metadata: resolvedMeta, created_at: makeDate(100) }],
      ["src2", { id: "ret2", retried_entry_id: "src2", metadata: resolvedMeta, created_at: makeDate(100) }],
    ]);
    assert.equal(filterUnresolved(sources, latestRetry).length, 0);
  });

  it("returns only the unresolved subset in a mixed batch", () => {
    const sources: SourceEntry[] = [
      { id: "src1", target_id: "co1", metadata: baseSourceMeta },
      { id: "src2", target_id: "co2", metadata: baseSourceMeta },
    ];
    const latestRetry = new Map<string, RetryRow>([
      ["src1", { id: "ret1", retried_entry_id: "src1", metadata: resolvedMeta, created_at: makeDate(100) }],
      ["src2", { id: "ret2", retried_entry_id: "src2", metadata: stillFailedMeta, created_at: makeDate(100) }],
    ]);
    const result = filterUnresolved(sources, latestRetry);
    assert.equal(result.length, 1);
    assert.equal(result[0].id, "src2");
  });

  it("treats latest retry with empty failedClerkIds as resolved even if count > 0", () => {
    const sources: SourceEntry[] = [
      { id: "src1", target_id: "co1", metadata: baseSourceMeta },
    ];
    const latestRetry = new Map<string, RetryRow>([
      ["src1", { id: "ret1", retried_entry_id: "src1", metadata: { clerkAccountsFailed: 2, failedClerkIds: [] }, created_at: makeDate(100) }],
    ]);
    assert.equal(filterUnresolved(sources, latestRetry).length, 0);
  });
});

describe("buildCanonicalMap + findLatestRetryBySource (multi-hop chains)", () => {
  it("correctly maps a retry-of-retry to the original source", () => {
    const sources: SourceEntry[] = [{ id: "src1", target_id: "co1", metadata: baseSourceMeta }];
    const sourceIds = new Set(sources.map((s) => s.id));
    const allRetries: RetryRow[] = [
      { id: "ret1", retried_entry_id: "src1", metadata: stillFailedMeta, created_at: makeDate(100) },
      { id: "ret2", retried_entry_id: "ret1", metadata: stillFailedMeta, created_at: makeDate(200) },
    ];
    const canonicalOf = buildCanonicalMap(allRetries, sourceIds);
    assert.equal(canonicalOf.get("ret1"), "src1");
    assert.equal(canonicalOf.get("ret2"), "src1");

    const latestBySource = findLatestRetryBySource(allRetries, canonicalOf);
    assert.equal(latestBySource.get("src1")?.id, "ret2");
  });

  it("picks the most recent retry when multiple retries exist for one source", () => {
    const sources: SourceEntry[] = [{ id: "src1", target_id: "co1", metadata: baseSourceMeta }];
    const sourceIds = new Set(sources.map((s) => s.id));
    const allRetries: RetryRow[] = [
      { id: "ret1", retried_entry_id: "src1", metadata: stillFailedMeta, created_at: makeDate(100) },
      { id: "ret2", retried_entry_id: "src1", metadata: resolvedMeta, created_at: makeDate(300) },
    ];
    const canonicalOf = buildCanonicalMap(allRetries, sourceIds);
    const latestBySource = findLatestRetryBySource(allRetries, canonicalOf);
    assert.equal(latestBySource.get("src1")?.id, "ret2");
    assert.equal(latestBySource.get("src1")?.metadata.clerkAccountsFailed, 0);
  });

  it("handles a source with no retries (should appear unresolved)", () => {
    const sources: SourceEntry[] = [{ id: "src1", target_id: "co1", metadata: baseSourceMeta }];
    const sourceIds = new Set(sources.map((s) => s.id));
    const allRetries: RetryRow[] = [];
    const canonicalOf = buildCanonicalMap(allRetries, sourceIds);
    const latestBySource = findLatestRetryBySource(allRetries, canonicalOf);
    const unresolved = filterUnresolved(sources, latestBySource);
    assert.equal(unresolved.length, 1);
  });

  it("filters out dangling retries (retriedEntryId points to unknown entry)", () => {
    const sources: SourceEntry[] = [{ id: "src1", target_id: "co1", metadata: baseSourceMeta }];
    const sourceIds = new Set(sources.map((s) => s.id));
    const allRetries: RetryRow[] = [
      { id: "ret1", retried_entry_id: "ghost", metadata: resolvedMeta, created_at: makeDate(100) },
    ];
    const canonicalOf = buildCanonicalMap(allRetries, sourceIds);
    assert.equal(canonicalOf.has("ret1"), false);
    const latestBySource = findLatestRetryBySource(allRetries, canonicalOf);
    const unresolved = filterUnresolved(sources, latestBySource);
    assert.equal(unresolved.length, 1);
  });
});
