/**
 * Shared mention encoding for ticket comments and announcement bodies.
 *
 * Canonical token format: `@[Display Name](userId)`.
 *  - `Display Name` is any sequence not containing `]`.
 *  - `userId` matches `/^[A-Za-z0-9_-]+$/` so the regex can't accidentally
 *    swallow neighbouring punctuation.
 *
 * Both backend (fan-out) and frontend (input + renderer) parse with this
 * regex so the storage format stays in sync.
 */
export const MENTION_REGEX = /@\[([^\]]{1,80})\]\(([A-Za-z0-9_-]{1,64})\)/g;

/** Hard cap on how many distinct recipients a single post can mention. */
export const MAX_MENTIONS_PER_POST = 25;

export type MentionToken = {
  /** Visible name as it was typed; used for chip rendering. */
  displayName: string;
  /** Portal user id; used to look up the recipient and link the chip. */
  userId: string;
};

/**
 * Pull every `@[Name](id)` token out of `body` in document order, deduped
 * by `userId` (first occurrence wins), and capped at MAX_MENTIONS_PER_POST.
 *
 * The cap bounds notification fan-out from a single post and is why callers
 * never have to worry about pathological "@everyone" style abuse.
 */
export function extractMentions(body: string | null | undefined): MentionToken[] {
  if (!body) return [];
  const out: MentionToken[] = [];
  const seen = new Set<string>();
  // Reset lastIndex defensively — exec on a global regex is stateful.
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

/** Serialize a single mention back into the canonical token. */
export function serializeMention(token: MentionToken): string {
  // Strip `]` defensively so we can't break the parser.
  const name = token.displayName.replace(/\]/g, "");
  return `@[${name}](${token.userId})`;
}

/**
 * Return the tokens in `next` whose `userId` does not appear in `prev`.
 * Used by edit handlers (e.g. announcement PATCH) to only fan out a
 * mention notification for teammates who were *added* in this edit, never
 * for mentions that were already there in the previous version.
 *
 * Order is preserved from `next`. Dedup of `next` is the caller's job
 * (extractMentions already dedupes its own output by userId).
 */
export function diffMentions(prev: MentionToken[], next: MentionToken[]): MentionToken[] {
  const prevIds = new Set(prev.map((t) => t.userId));
  return next.filter((t) => !prevIds.has(t.userId));
}
