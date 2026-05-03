import type { NotificationCategory, NotificationPayload } from "./notificationsBus";
import type { NotificationChannel, QuietHours } from "./notificationPreferences";
import { isInQuietHours } from "./notificationPreferences";

export type Role =
  | "super_admin"
  | "admin"
  | "manager"
  | "technician"
  | "dispatcher"
  | "sales"
  | "billing"
  | "read_only";

export type CreateNotificationInput = {
  recipients: {
    userId?: string | null;
    userIds?: string[] | null;
    role?: Role | null;
  };
  category: NotificationCategory;
  title: string;
  body: string;
  type: string;
  link?: string | null;
  entityType?: string | null;
  entityId?: string | null;
  /**
   * Channels to suppress for this delivery (after the per-user preference
   * decision). Used by callers that want to drive a specific channel
   * themselves (e.g. the announcement publish flow handling its own opt-in
   * Web Push fan-out and not wanting `createNotification` to send a second
   * push to the same user).
   */
  suppressChannels?: readonly NotificationChannel[];
};

/**
 * Map an entity (type + id) to the canonical link the in-app notification
 * should deep-link to when the caller doesn't provide an explicit `link`.
 *
 * Returns `null` when either piece is missing or the entity type isn't
 * something we link to today.
 */
export function defaultLinkFor(
  entityType: string | null | undefined,
  entityId: string | null | undefined,
): string | null {
  if (!entityType || !entityId) return null;
  switch (entityType) {
    case "ticket": return `/tickets/${entityId}`;
    case "client": return `/clients/${entityId}`;
    case "task": return "/tasks";
    case "announcement": return "/announcements";
    // Asset notifications today are all "this was assigned to you", so deep
    // link to the recipient's own filtered list rather than the whole inventory.
    case "asset": return "/assets?mine=1";
    case "user": return `/users/${entityId}`;
    case "pto": return "/pto";
    case "sop": return "/sops";
    default: return null;
  }
}

/**
 * Build a row payload object from a database row. Pulled out so tests can
 * exercise the shape conversion without going through the full notification
 * pipeline.
 */
export function notificationFromRow(row: {
  id: string;
  title: string;
  body: string;
  type: string;
  category?: string | null;
  link?: string | null;
  entity_type?: string | null;
  entity_id?: string | null;
  read?: boolean | null;
  created_at?: Date | string | null;
}): NotificationPayload {
  const created = row.created_at instanceof Date
    ? row.created_at.toISOString()
    : (typeof row.created_at === "string" && row.created_at)
      ? new Date(row.created_at).toISOString()
      : new Date().toISOString();
  return {
    id: row.id,
    title: row.title,
    body: row.body,
    type: row.type,
    category: ((row.category ?? "system") as NotificationCategory),
    link: row.link ?? defaultLinkFor(row.entity_type, row.entity_id),
    entityType: row.entity_type ?? null,
    entityId: row.entity_id ?? null,
    read: Boolean(row.read),
    createdAt: created,
  };
}

/**
 * Resolve the announcement push roles for the create flow.
 *
 * Inputs:
 *  - `targetRoles` is the announcement's audience (empty = "everyone").
 *  - `pushRoles` is the author's optional override; when empty/omitted it
 *    means "same as targetRoles".
 *
 * Returns the deduped, ordered list of roles that should actually receive a
 * push, or an `error` string if the request is invalid (push role outside
 * the audience). Pure so it can be unit tested without a database.
 *
 *  - audience=[] → push roles can be ANY of the eight roles.
 *  - audience=[admin,manager], pushRoles=[manager] → ["manager"]
 *  - audience=[admin,manager], pushRoles=[technician] → error
 *  - audience=[admin,manager], pushRoles=[] → ["admin","manager"]
 *  - audience=[], pushRoles=[] → []  (caller should treat as "all roles")
 */
export type ResolvePushRolesResult =
  | { ok: true; roles: Role[] }
  | { ok: false; error: string };

export function resolveAnnouncementPushRoles(
  targetRoles: readonly Role[],
  pushRoles: readonly Role[] | null | undefined,
): ResolvePushRolesResult {
  const audience = Array.from(new Set(targetRoles));
  const requested = Array.from(new Set(pushRoles ?? []));
  if (requested.length === 0) {
    return { ok: true, roles: audience };
  }
  if (audience.length > 0) {
    const outside = requested.filter((r) => !audience.includes(r));
    if (outside.length > 0) {
      return {
        ok: false,
        error: `pushRoles must be a subset of targetRoles; received roles outside the audience: ${outside.join(", ")}`,
      };
    }
  }
  return { ok: true, roles: requested };
}

/**
 * Resolve the de-duplicated set of recipient userIds for a notification
 * request. Recipients can be specified by a single `userId`, a list of
 * `userIds`, a `role` (resolved via the supplied role resolver), or any
 * combination — a user that matches more than one source is only included
 * once.
 *
 * The role resolver is injected so this function can be unit tested without
 * a database. In production `portal.ts` passes a closure that runs a
 * SELECT against `portal_users`.
 */
/**
 * Pure routing/filtering for the opt-in announcement Web Push fan-out.
 *
 * Given the SQL-resolved `candidateIds` (active users in the requested
 * pushRoles), drop the author and any @mentioned users, then split the
 * remainder into who should be pushed now vs. who is suppressed by their
 * personal quiet hours window.
 *
 * Pulled out of the route so the recipient logic can be unit tested
 * exhaustively without standing up VAPID, push_subscriptions, or HTTP.
 */
export type AnnouncementPushRoutingResult = {
  sendIds: string[];
  suppressedIds: string[];
};

export function filterAnnouncementPushRecipients(opts: {
  candidateIds: readonly string[];
  authorId: string;
  mentionedIds: ReadonlySet<string>;
  quietByUser: ReadonlyMap<string, QuietHours>;
  now: Date;
}): AnnouncementPushRoutingResult {
  const sendIds: string[] = [];
  const suppressedIds: string[] = [];
  const seen = new Set<string>();
  for (const uid of opts.candidateIds) {
    if (seen.has(uid)) continue;
    seen.add(uid);
    if (uid === opts.authorId) continue;
    if (opts.mentionedIds.has(uid)) continue;
    const quiet = opts.quietByUser.get(uid);
    if (quiet && isInQuietHours(quiet, opts.now)) {
      suppressedIds.push(uid);
      continue;
    }
    sendIds.push(uid);
  }
  return { sendIds, suppressedIds };
}

export async function resolveRecipientIds(
  recipients: CreateNotificationInput["recipients"],
  resolveRoleMembers: (role: Role) => Promise<string[]>,
): Promise<Set<string>> {
  const out = new Set<string>();
  if (recipients.userId) out.add(recipients.userId);
  for (const uid of recipients.userIds ?? []) {
    if (uid) out.add(uid);
  }
  if (recipients.role) {
    const roleMembers = await resolveRoleMembers(recipients.role);
    for (const uid of roleMembers) {
      if (uid) out.add(uid);
    }
  }
  return out;
}
