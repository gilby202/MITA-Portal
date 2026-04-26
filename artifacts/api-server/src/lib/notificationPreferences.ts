import {
  NOTIFICATION_CATEGORIES,
  type NotificationCategory,
} from "./notificationsBus";

export type NotificationChannel = "in_app" | "email" | "push";

export const NOTIFICATION_CHANNELS: readonly NotificationChannel[] = [
  "in_app",
  "email",
  "push",
];

export type NotificationGroup = "tickets" | "tasks" | "announcements" | "sops" | "mentions" | "badges" | "system";

export const NOTIFICATION_GROUPS: { key: NotificationGroup; label: string }[] = [
  { key: "tickets", label: "Tickets" },
  { key: "tasks", label: "Tasks" },
  { key: "announcements", label: "Announcements" },
  { key: "sops", label: "SOPs" },
  { key: "mentions", label: "Mentions" },
  { key: "badges", label: "Badges" },
  { key: "system", label: "System" },
];

export type ChannelPrefs = Record<NotificationChannel, boolean>;

export type CategoryMeta = {
  key: NotificationCategory;
  group: NotificationGroup;
  label: string;
  description: string;
  /**
   * Critical categories cannot be muted by users. Used for things the user
   * must see (e.g. account or role changes), so the gating logic always
   * forces delivery on every channel regardless of their stored prefs.
   */
  critical: boolean;
  defaults: ChannelPrefs;
};

const META_LIST: CategoryMeta[] = [
  {
    key: "ticket.assigned",
    group: "tickets",
    label: "Ticket assigned to me",
    description: "When a ticket is newly assigned to you.",
    critical: false,
    defaults: { in_app: true, email: true, push: true },
  },
  {
    key: "ticket.updated",
    group: "tickets",
    label: "Ticket I'm on was updated",
    description: "Status changes and edits on tickets you're involved with.",
    critical: false,
    defaults: { in_app: true, email: false, push: false },
  },
  {
    key: "ticket.commented",
    group: "tickets",
    label: "New comment on my ticket",
    description: "Someone commented on a ticket you created, are assigned to, or commented on.",
    critical: false,
    defaults: { in_app: true, email: true, push: false },
  },
  {
    key: "ticket.resolved",
    group: "tickets",
    label: "My ticket was resolved",
    description: "Your ticket was marked resolved or closed.",
    critical: false,
    defaults: { in_app: true, email: false, push: false },
  },
  {
    key: "task.assigned",
    group: "tasks",
    label: "Task assigned to me",
    description: "A task was assigned to you (directly or via your role).",
    critical: false,
    defaults: { in_app: true, email: true, push: true },
  },
  {
    key: "task.completed",
    group: "tasks",
    label: "Task I created was completed",
    description: "A task you created was marked done.",
    critical: false,
    defaults: { in_app: true, email: false, push: false },
  },
  {
    key: "task.due_soon",
    group: "tasks",
    label: "Task due soon",
    description: "Reminder before a task's due date.",
    critical: false,
    defaults: { in_app: true, email: true, push: true },
  },
  {
    key: "task.overdue",
    group: "tasks",
    label: "Task overdue",
    description: "A task assigned to you is past due.",
    critical: false,
    defaults: { in_app: true, email: true, push: true },
  },
  {
    key: "announcement.new",
    group: "announcements",
    label: "New announcement",
    description: "A new announcement was published to your role.",
    critical: false,
    defaults: { in_app: true, email: true, push: true },
  },
  {
    key: "announcement.updated",
    group: "announcements",
    label: "Announcement updated",
    description: "An announcement you can see was edited.",
    critical: false,
    defaults: { in_app: true, email: false, push: false },
  },
  {
    key: "sop.updated",
    group: "sops",
    label: "SOP updated",
    description: "An SOP you own or can see was edited.",
    critical: false,
    defaults: { in_app: true, email: false, push: false },
  },
  {
    key: "pto.updated",
    group: "system",
    label: "PTO request decision",
    description: "Your PTO request was approved, denied, or otherwise updated.",
    critical: false,
    defaults: { in_app: true, email: true, push: false },
  },
  {
    key: "asset.assigned",
    group: "system",
    label: "Asset assigned to me",
    description: "A device or asset was assigned to you.",
    critical: false,
    defaults: { in_app: true, email: true, push: false },
  },
  {
    key: "mention",
    group: "mentions",
    label: "I'm @mentioned",
    description: "Someone @mentioned you in a ticket comment or announcement.",
    critical: false,
    defaults: { in_app: true, email: true, push: true },
  },
  {
    key: "badge.earned",
    group: "badges",
    label: "Badge earned",
    description: "When you earn a new achievement badge.",
    critical: false,
    defaults: { in_app: true, email: false, push: false },
  },
  {
    key: "system",
    group: "system",
    label: "Account & system alerts",
    description: "Account changes, role changes, security events. Always on.",
    critical: true,
    defaults: { in_app: true, email: true, push: true },
  },
  {
    key: "time_clock.clocked_in",
    group: "system",
    label: "Team member clocked in",
    description: "When a team member starts a shift. Off by default — for managers and admins who want a heads-up.",
    critical: false,
    defaults: { in_app: false, email: false, push: false },
  },
];

export const CATEGORY_META: readonly CategoryMeta[] = META_LIST;

export const CATEGORY_META_BY_KEY: Readonly<Record<NotificationCategory, CategoryMeta>> =
  Object.fromEntries(META_LIST.map((m) => [m.key, m])) as Record<NotificationCategory, CategoryMeta>;

export type PreferenceMatrix = Record<NotificationCategory, ChannelPrefs>;

export function defaultPreferences(): PreferenceMatrix {
  const out = {} as PreferenceMatrix;
  for (const m of META_LIST) {
    out[m.key] = { ...m.defaults };
  }
  return out;
}

/**
 * Merge stored DB rows on top of the per-category defaults so unknown or
 * missing rows fall back to the right default. Critical categories are
 * always forced on so an old stored "false" can't suppress them.
 */
export function mergePreferences(
  rows: Iterable<{ category: string; channel: string; enabled: boolean }>,
): PreferenceMatrix {
  const matrix = defaultPreferences();
  for (const row of rows) {
    if (!isKnownCategory(row.category)) continue;
    if (!isKnownChannel(row.channel)) continue;
    matrix[row.category][row.channel] = row.enabled;
  }
  for (const m of META_LIST) {
    if (m.critical) {
      for (const ch of NOTIFICATION_CHANNELS) matrix[m.key][ch] = true;
    }
  }
  return matrix;
}

export function isKnownCategory(value: string): value is NotificationCategory {
  return (NOTIFICATION_CATEGORIES as readonly string[]).includes(value);
}

export function isKnownChannel(value: string): value is NotificationChannel {
  return (NOTIFICATION_CHANNELS as readonly string[]).includes(value);
}

export type QuietHours = {
  enabled: boolean;
  /** "HH:MM" 24-hour. */
  start: string;
  /** "HH:MM" 24-hour. */
  end: string;
  /** IANA timezone name (e.g. "America/Los_Angeles"). */
  timezone: string;
};

export const DEFAULT_QUIET_HOURS: QuietHours = {
  enabled: false,
  start: "20:00",
  end: "08:00",
  timezone: "UTC",
};

const HHMM_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;

export function parseHHMM(value: string): number | null {
  const m = HHMM_RE.exec(value);
  if (!m) return null;
  return Number(m[1]) * 60 + Number(m[2]);
}

export function nowMinutesInTz(now: Date, timezone: string): number {
  try {
    const fmt = new Intl.DateTimeFormat("en-US", {
      timeZone: timezone,
      hour12: false,
      hour: "2-digit",
      minute: "2-digit",
    });
    const parts = fmt.formatToParts(now);
    const h = Number(parts.find((p) => p.type === "hour")?.value ?? "0");
    const m = Number(parts.find((p) => p.type === "minute")?.value ?? "0");
    // "24" can appear in en-US for midnight; normalize to 0.
    return ((h % 24) * 60 + m) | 0;
  } catch {
    return now.getUTCHours() * 60 + now.getUTCMinutes();
  }
}

/**
 * True when `now` falls inside [start, end) in the user's timezone, with
 * support for ranges that wrap past midnight (e.g. 20:00 → 08:00).
 */
export function isInQuietHours(quiet: QuietHours, now: Date): boolean {
  if (!quiet.enabled) return false;
  const startM = parseHHMM(quiet.start);
  const endM = parseHHMM(quiet.end);
  if (startM === null || endM === null) return false;
  if (startM === endM) return false;
  const nowM = nowMinutesInTz(now, quiet.timezone);
  if (startM < endM) return nowM >= startM && nowM < endM;
  // wraps midnight
  return nowM >= startM || nowM < endM;
}

export type DeliveryAction = "deliver" | "skip";

export type DeliveryDecision = {
  channel: NotificationChannel;
  action: DeliveryAction;
  reason: "critical" | "channel_muted" | "quiet_hours" | "unknown_category" | "ok";
};

// Critical categories always deliver. Otherwise muted channels skip; during
// quiet hours non-in_app channels also skip (the in_app row still arrives so
// the inbox stays the source of truth — nothing is silently lost).
export function decideDelivery(opts: {
  category: NotificationCategory;
  channel: NotificationChannel;
  prefs: ChannelPrefs;
  quiet: QuietHours;
  now: Date;
}): DeliveryDecision {
  const meta = CATEGORY_META_BY_KEY[opts.category];
  if (!meta) {
    return { channel: opts.channel, action: "skip", reason: "unknown_category" };
  }
  if (meta.critical) {
    return { channel: opts.channel, action: "deliver", reason: "critical" };
  }
  if (!opts.prefs[opts.channel]) {
    return { channel: opts.channel, action: "skip", reason: "channel_muted" };
  }
  if (opts.channel !== "in_app" && isInQuietHours(opts.quiet, opts.now)) {
    return { channel: opts.channel, action: "skip", reason: "quiet_hours" };
  }
  return { channel: opts.channel, action: "deliver", reason: "ok" };
}
