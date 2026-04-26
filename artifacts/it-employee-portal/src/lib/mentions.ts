/**
 * Mention encoding shared with the backend.
 *
 * Canonical token format: `@[Display Name](userId)`.
 * Keep this regex in lockstep with `artifacts/api-server/src/lib/mentions.ts`.
 */
export const MENTION_REGEX = /@\[([^\]]{1,80})\]\(([A-Za-z0-9_-]{1,64})\)/g;

export const MAX_MENTIONS_PER_POST = 25;

export type MentionToken = {
  displayName: string;
  userId: string;
};

export type MentionPart =
  | { kind: "text"; value: string }
  | { kind: "mention"; token: MentionToken };

/** Same dedupe + cap rules as the server-side helper. */
export function extractMentions(body: string | null | undefined): MentionToken[] {
  if (!body) return [];
  const out: MentionToken[] = [];
  const seen = new Set<string>();
  MENTION_REGEX.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = MENTION_REGEX.exec(body)) !== null) {
    const displayName = match[1].trim();
    const userId = match[2];
    if (!displayName || !userId) continue;
    if (seen.has(userId)) continue;
    seen.add(userId);
    out.push({ displayName, userId });
    if (out.length >= MAX_MENTIONS_PER_POST) break;
  }
  MENTION_REGEX.lastIndex = 0;
  return out;
}

/**
 * Walk a body string and split it into alternating plain-text and mention
 * parts. Used by the chip renderer so plain text is rendered as text and
 * mention tokens become styled chips.
 */
export function tokenizeMentions(body: string | null | undefined): MentionPart[] {
  if (!body) return [];
  const out: MentionPart[] = [];
  let lastIndex = 0;
  MENTION_REGEX.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = MENTION_REGEX.exec(body)) !== null) {
    if (match.index > lastIndex) {
      out.push({ kind: "text", value: body.slice(lastIndex, match.index) });
    }
    out.push({
      kind: "mention",
      token: { displayName: match[1].trim(), userId: match[2] },
    });
    lastIndex = match.index + match[0].length;
  }
  if (lastIndex < body.length) {
    out.push({ kind: "text", value: body.slice(lastIndex) });
  }
  MENTION_REGEX.lastIndex = 0;
  return out;
}

export function serializeMention(token: MentionToken): string {
  const name = token.displayName.replace(/\]/g, "");
  return `@[${name}](${token.userId})`;
}
