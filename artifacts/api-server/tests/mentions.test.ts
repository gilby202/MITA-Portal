import { test } from "node:test";
import assert from "node:assert/strict";
import {
  extractMentions,
  serializeMention,
  diffMentions,
  MAX_MENTIONS_PER_POST,
  MENTION_REGEX,
} from "../src/lib/mentions.ts";

test("extractMentions returns [] for empty / null / undefined", () => {
  assert.deepEqual(extractMentions(""), []);
  assert.deepEqual(extractMentions(null), []);
  assert.deepEqual(extractMentions(undefined), []);
  assert.deepEqual(extractMentions("hello world, no mentions here"), []);
});

test("extractMentions parses a single token", () => {
  const out = extractMentions("hi @[Ada Lovelace](u_123) please review");
  assert.deepEqual(out, [{ displayName: "Ada Lovelace", userId: "u_123" }]);
});

test("extractMentions deduplicates by userId, first occurrence wins", () => {
  const out = extractMentions(
    "@[Ada](u_1) and @[Grace](u_2) and again @[Ada Lovelace](u_1)",
  );
  assert.deepEqual(out, [
    { displayName: "Ada", userId: "u_1" },
    { displayName: "Grace", userId: "u_2" },
  ]);
});

test("extractMentions caps at MAX_MENTIONS_PER_POST", () => {
  const tokens = Array.from(
    { length: MAX_MENTIONS_PER_POST + 5 },
    (_, i) => `@[User ${i}](u_${i})`,
  ).join(" ");
  const out = extractMentions(tokens);
  assert.equal(out.length, MAX_MENTIONS_PER_POST);
  assert.equal(out[0].userId, "u_0");
  assert.equal(out[MAX_MENTIONS_PER_POST - 1].userId, `u_${MAX_MENTIONS_PER_POST - 1}`);
});

test("extractMentions ignores tokens with empty display name", () => {
  const out = extractMentions("@[](u_1) hi @[Ada](u_2)");
  assert.deepEqual(out, [{ displayName: "Ada", userId: "u_2" }]);
});

test("extractMentions does not swallow neighbouring punctuation", () => {
  const out = extractMentions("hello @[Ada](u_1), how are you?");
  assert.deepEqual(out, [{ displayName: "Ada", userId: "u_1" }]);
});

test("MENTION_REGEX rejects ids with disallowed characters (spaces, parens)", () => {
  // Spaces in id should not match.
  assert.deepEqual(extractMentions("@[Ada](u 1)"), []);
  // Parentheses inside the id field should not match.
  assert.deepEqual(extractMentions("@[Ada](u(1))"), []);
});

test("serializeMention round-trips a token through extractMentions", () => {
  const token = { displayName: "Ada Lovelace", userId: "u_abc-123" };
  const body = `intro ${serializeMention(token)} outro`;
  assert.deepEqual(extractMentions(body), [token]);
});

test("serializeMention strips ']' defensively from the display name", () => {
  const token = { displayName: "weird ] name", userId: "u_1" };
  const out = serializeMention(token);
  assert.equal(out, "@[weird  name](u_1)");
  // And the result still parses back cleanly.
  assert.deepEqual(extractMentions(out), [
    { displayName: "weird  name", userId: "u_1" },
  ]);
});

test("diffMentions returns only newly-added userIds, preserving order from `next`", () => {
  const prev = extractMentions("@[Ada](u_1) @[Grace](u_2)");
  const next = extractMentions("@[Grace](u_2) @[Linus](u_3) @[Ada](u_1) @[Hedy](u_4)");
  // u_2 and u_1 already existed in prev → drop. u_3 then u_4 are new, in
  // the order they appeared in `next`.
  assert.deepEqual(diffMentions(prev, next), [
    { displayName: "Linus", userId: "u_3" },
    { displayName: "Hedy", userId: "u_4" },
  ]);
});

test("diffMentions returns [] when no new mentions were added", () => {
  const prev = extractMentions("@[Ada](u_1) @[Grace](u_2)");
  // Even with re-ordering or display-name changes, same userIds → no new.
  const next = extractMentions("@[Grace H.](u_2) @[Ada Lovelace](u_1)");
  assert.deepEqual(diffMentions(prev, next), []);
});

test("diffMentions returns all of next when prev is empty", () => {
  const next = extractMentions("@[Ada](u_1) @[Grace](u_2)");
  assert.deepEqual(diffMentions([], next), next);
});

test("diffMentions returns [] when next is empty (mentions removed in edit)", () => {
  const prev = extractMentions("@[Ada](u_1)");
  // Removing mentions in an edit should NOT trigger any new notifications.
  assert.deepEqual(diffMentions(prev, []), []);
});
