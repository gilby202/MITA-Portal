import { test } from "node:test";
import assert from "node:assert/strict";
import {
  extractMentions,
  serializeMention,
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
