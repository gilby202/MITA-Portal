import type { NotificationCategory, NotificationPayload } from "./notificationsBus";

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
