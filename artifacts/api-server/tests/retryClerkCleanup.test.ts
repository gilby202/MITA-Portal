import { describe, it } from "node:test";
import assert from "node:assert/strict";

function parseFailedClerkIds(metadata: Record<string, unknown>): string[] {
  return Array.isArray(metadata.failedClerkIds)
    ? (metadata.failedClerkIds as unknown[]).filter((id): id is string => typeof id === "string")
    : [];
}

function canRetryEntry(action: string, metadata: Record<string, unknown>): boolean {
  const allowedActions = new Set(["wipe_company", "delete_company", "retry_clerk_cleanup"]);
  if (!allowedActions.has(action)) return false;
  const failedClerkIds = parseFailedClerkIds(metadata);
  const clerkAccountsFailed = typeof metadata.clerkAccountsFailed === "number" ? metadata.clerkAccountsFailed : 0;
  return clerkAccountsFailed > 0 && failedClerkIds.length > 0;
}

describe("parseFailedClerkIds", () => {
  it("returns an empty array when metadata has no failedClerkIds key", () => {
    assert.deepEqual(parseFailedClerkIds({}), []);
    assert.deepEqual(parseFailedClerkIds({ clerkAccountsFailed: 3 }), []);
  });

  it("returns an empty array when failedClerkIds is not an array", () => {
    assert.deepEqual(parseFailedClerkIds({ failedClerkIds: null }), []);
    assert.deepEqual(parseFailedClerkIds({ failedClerkIds: "user_abc" }), []);
    assert.deepEqual(parseFailedClerkIds({ failedClerkIds: 42 }), []);
  });

  it("returns an empty array when failedClerkIds is an empty array", () => {
    assert.deepEqual(parseFailedClerkIds({ failedClerkIds: [] }), []);
  });

  it("returns the valid string IDs from the array", () => {
    const meta = { failedClerkIds: ["user_aaa", "user_bbb", "user_ccc"] };
    assert.deepEqual(parseFailedClerkIds(meta), ["user_aaa", "user_bbb", "user_ccc"]);
  });

  it("filters out non-string items mixed into the array", () => {
    const meta = { failedClerkIds: ["user_aaa", 42, null, "user_bbb", undefined] };
    assert.deepEqual(parseFailedClerkIds(meta), ["user_aaa", "user_bbb"]);
  });
});

describe("canRetryEntry", () => {
  const metaWithFailures = {
    clerkAccountsFailed: 3,
    failedClerkIds: ["user_x1", "user_x2", "user_x3"],
  };

  it("allows retry for wipe_company entries with stored failed IDs", () => {
    assert.ok(canRetryEntry("wipe_company", metaWithFailures));
  });

  it("allows retry for delete_company entries with stored failed IDs", () => {
    assert.ok(canRetryEntry("delete_company", metaWithFailures));
  });

  it("allows retry for retry_clerk_cleanup entries with stored failed IDs (chained retries)", () => {
    assert.ok(canRetryEntry("retry_clerk_cleanup", metaWithFailures));
  });

  it("denies retry for unrelated actions", () => {
    assert.ok(!canRetryEntry("activate", metaWithFailures));
    assert.ok(!canRetryEntry("regenerate_code", metaWithFailures));
    assert.ok(!canRetryEntry("deactivate", metaWithFailures));
  });

  it("denies retry when clerkAccountsFailed is 0", () => {
    const meta = { clerkAccountsFailed: 0, failedClerkIds: ["user_x1"] };
    assert.ok(!canRetryEntry("wipe_company", meta));
  });

  it("denies retry when failedClerkIds is absent (pre-feature entries)", () => {
    const legacyMeta = { clerkAccountsFailed: 3 };
    assert.ok(!canRetryEntry("wipe_company", legacyMeta));
  });

  it("denies retry when failedClerkIds is an empty array", () => {
    const meta = { clerkAccountsFailed: 3, failedClerkIds: [] };
    assert.ok(!canRetryEntry("wipe_company", meta));
  });
});
