import { boolean, index, integer, jsonb, numeric, pgEnum, pgTable, primaryKey, serial, text, timestamp } from "drizzle-orm/pg-core";

export const appSettingsTable = pgTable("app_settings", {
  key: text("key").primaryKey(),
  value: text("value"),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const roleEnum = pgEnum("portal_role", [
  "super_admin",
  "admin",
  "manager",
  "technician",
  "dispatcher",
  "sales",
  "billing",
  "read_only",
]);

export const portalUsersTable = pgTable("portal_users", {
  id: text("id").primaryKey(),
  clerkId: text("clerk_id").unique(),
  name: text("name").notNull(),
  email: text("email").notNull(),
  role: roleEnum("role").notNull(),
  department: text("department").notNull(),
  managerId: text("manager_id"),
  status: text("status").notNull().default("active"),
  lastLoginAt: timestamp("last_login_at", { withTimezone: true }),
  lastSeenAt: timestamp("last_seen_at", { withTimezone: true }),
  ptoBalanceHours: numeric("pto_balance_hours").notNull().default("80"),
  quietHoursEnabled: boolean("quiet_hours_enabled").notNull().default(false),
  quietHoursStart: text("quiet_hours_start").notNull().default("20:00"),
  quietHoursEnd: text("quiet_hours_end").notNull().default("08:00"),
  quietHoursTimezone: text("quiet_hours_timezone").notNull().default("UTC"),
  avatarUrl: text("avatar_url"),
  jobTitle: text("job_title").notNull().default(""),
  bio: text("bio").notNull().default(""),
  skills: jsonb("skills").$type<string[]>().notNull().default([]),
  contactPhone: text("contact_phone").notNull().default(""),
  contactLinks: jsonb("contact_links").$type<{ label: string; url: string }[]>().notNull().default([]),
  profileVisibility: jsonb("profile_visibility").$type<Record<string, "hidden" | "visible">>().notNull().default({}),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  globalSuperAdmin: boolean("global_super_admin").notNull().default(false),
  monitoringAcknowledgedAt: timestamp("monitoring_acknowledged_at", { withTimezone: true }),
});

export const roleProfilePermissionsTable = pgTable("role_profile_permissions", {
  role: text("role").primaryKey(),
  canEditOwn: boolean("can_edit_own").notNull().default(true),
  canViewHiddenStats: boolean("can_view_hidden_stats").notNull().default(false),
  canAppearOnLeaderboard: boolean("can_appear_on_leaderboard").notNull().default(true),
  canExportReport: boolean("can_export_report").notNull().default(false),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const userProfileOverridesTable = pgTable("user_profile_overrides", {
  userId: text("user_id").primaryKey(),
  publicEnabled: boolean("public_enabled"),
  fieldOverrides: jsonb("field_overrides").$type<Record<string, "visible" | "hidden">>().notNull().default({}),
  adminNotes: text("admin_notes").notNull().default(""),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  updatedBy: text("updated_by"),
});

export const profileAuditLogTable = pgTable("profile_audit_log", {
  id: text("id").primaryKey(),
  actorId: text("actor_id").notNull(),
  actorRole: text("actor_role").notNull(),
  targetUserId: text("target_user_id"),
  scope: text("scope").notNull(),
  field: text("field").notNull(),
  oldValue: text("old_value"),
  newValue: text("new_value"),
  summary: text("summary").notNull().default(""),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const notificationPreferencesTable = pgTable(
  "notification_preferences",
  {
    userId: text("user_id").notNull(),
    category: text("category").notNull(),
    channel: text("channel").notNull(),
    enabled: boolean("enabled").notNull().default(true),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    pk: primaryKey({ columns: [t.userId, t.category, t.channel] }),
  }),
);

export const dashboardLayoutsTable = pgTable("dashboard_layouts", {
  userId: text("user_id").primaryKey(),
  tileOrder: jsonb("tile_order").$type<string[]>().notNull().default([]),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const timeEntriesTable = pgTable("time_entries", {
  id: text("id").primaryKey(),
  userId: text("user_id").notNull(),
  clockInAt: timestamp("clock_in_at", { withTimezone: true }).notNull().defaultNow(),
  clockOutAt: timestamp("clock_out_at", { withTimezone: true }),
  note: text("note").notNull().default(""),
  entryType: text("entry_type").notNull().default("normal"),
  autoClockOutReason: text("auto_clock_out_reason"),
  edited: boolean("edited").notNull().default(false),
  editReason: text("edit_reason"),
  editedById: text("edited_by_id"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const timeEntryEditsTable = pgTable("time_entry_edits", {
  id: text("id").primaryKey(),
  entryId: text("entry_id").notNull(),
  editorId: text("editor_id").notNull(),
  field: text("field").notNull(),
  oldValue: text("old_value"),
  newValue: text("new_value"),
  reason: text("reason").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const userSchedulesTable = pgTable("user_schedules", {
  userId: text("user_id").primaryKey(),
  daysOfWeek: jsonb("days_of_week").$type<number[]>().notNull().default([1, 2, 3, 4, 5]),
  startTime: text("start_time").notNull().default("09:00"),
  endTime: text("end_time").notNull().default("17:00"),
  expectedDailyHours: numeric("expected_daily_hours").notNull().default("8"),
  lunchMinutes: integer("lunch_minutes").notNull().default(30),
  active: boolean("active").notNull().default(true),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const slaLevelsTable = pgTable("sla_levels", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  responseHours: numeric("response_hours").notNull().default("4"),
  responseHoursMax: numeric("response_hours_max"),
  resolutionHours: numeric("resolution_hours").notNull().default("24"),
  resolutionHoursMax: numeric("resolution_hours_max"),
  color: text("color").notNull().default("blue"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const clientsTable = pgTable("clients", {
  id: text("id").primaryKey(),
  businessName: text("business_name").notNull().default(""),
  mainContact: text("main_contact").notNull().default(""),
  mainContactFirst: text("main_contact_first").notNull().default(""),
  mainContactLast: text("main_contact_last").notNull().default(""),
  phone: text("phone").notNull(),
  email: text("email").notNull(),
  address: text("address").notNull(),
  tags: jsonb("tags").$type<string[]>().notNull().default([]),
  locations: jsonb("locations").$type<string[]>().notNull().default([]),
  contacts: jsonb("contacts").$type<string[]>().notNull().default([]),
  devices: jsonb("devices").$type<string[]>().notNull().default([]),
  slaLevelId: text("sla_level_id"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const ticketsTable = pgTable("tickets", {
  id: text("id").primaryKey(),
  ticketNumber: serial("ticket_number").notNull(),
  ticketCode: text("ticket_code"),
  title: text("title").notNull(),
  description: text("description").notNull().default(""),
  clientId: text("client_id").notNull(),
  category: text("category").notNull(),
  source: text("source").notNull().default("Portal"),
  priority: text("priority").notNull(),
  status: text("status").notNull(),
  slaLevelId: text("sla_level_id"),
  assignedToId: text("assigned_to_id"),
  createdById: text("created_by_id").notNull(),
  dueDate: timestamp("due_date", { withTimezone: true }).notNull(),
  billingStatus: text("billing_status").notNull().default("Non-billable"),
  internalNotes: text("internal_notes").notNull().default(""),
  resolvedAt: timestamp("resolved_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const ticketWorkSessionsTable = pgTable("ticket_work_sessions", {
  id: text("id").primaryKey(),
  ticketId: text("ticket_id").notNull(),
  userId: text("user_id").notNull(),
  startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
  stoppedAt: timestamp("stopped_at", { withTimezone: true }),
  notes: text("notes").notNull().default(""),
});

export const ticketCommentsTable = pgTable("ticket_comments", {
  id: text("id").primaryKey(),
  ticketId: text("ticket_id").notNull(),
  authorId: text("author_id").notNull(),
  body: text("body").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const clientNotesTable = pgTable("client_notes", {
  id: text("id").primaryKey(),
  clientId: text("client_id").notNull(),
  body: text("body").notNull(),
  visibility: text("visibility").notNull(),
  createdById: text("created_by_id").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const vaultItemsTable = pgTable("vault_items", {
  id: text("id").primaryKey(),
  clientId: text("client_id").notNull(),
  title: text("title").notNull(),
  type: text("type").notNull(),
  visibility: text("visibility").notNull(),
  encryptedBody: text("encrypted_body").notNull(),
  lastAccessedById: text("last_accessed_by_id"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const tasksTable = pgTable("tasks", {
  id: text("id").primaryKey(),
  title: text("title").notNull(),
  assignedToId: text("assigned_to_id"),
  assignedRole: roleEnum("assigned_role"),
  clientId: text("client_id"),
  ticketId: text("ticket_id"),
  dueDate: timestamp("due_date", { withTimezone: true }).notNull(),
  priority: text("priority").notNull(),
  status: text("status").notNull(),
  recurring: boolean("recurring").notNull().default(false),
  sourceRuleId: text("source_rule_id"),
  notes: text("notes").notNull().default(""),
  createdById: text("created_by_id").notNull(),
  completedById: text("completed_by_id"),
  completedAt: timestamp("completed_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const recurringRulesTable = pgTable("recurring_rules", {
  id: text("id").primaryKey(),
  title: text("title").notNull(),
  cadence: text("cadence").notNull(),
  assignmentType: text("assignment_type").notNull(),
  assignee: text("assignee").notNull(),
  clientId: text("client_id"),
  ticketId: text("ticket_id"),
  dayOfWeek: integer("day_of_week"),
  dayOfMonth: integer("day_of_month"),
  timeOfDay: text("time_of_day"),
  priority: text("priority").notNull().default("Medium"),
  nextRunAt: timestamp("next_run_at", { withTimezone: true }).notNull(),
  active: boolean("active").notNull().default(true),
});

export const announcementsTable = pgTable("announcements", {
  id: text("id").primaryKey(),
  title: text("title").notNull(),
  body: text("body").notNull(),
  pinned: boolean("pinned").notNull().default(false),
  targetRoles: jsonb("target_roles").$type<string[]>().notNull().default([]),
  publishedById: text("published_by_id").notNull(),
  publishedAt: timestamp("published_at", { withTimezone: true }).notNull().defaultNow(),
  archived: boolean("archived").notNull().default(false),
  autoArchiveAt: timestamp("auto_archive_at", { withTimezone: true }),
  updatedAt: timestamp("updated_at", { withTimezone: true }),
});

export const announcementEditsTable = pgTable("announcement_edits", {
  id: text("id").primaryKey(),
  announcementId: text("announcement_id").notNull(),
  editorId: text("editor_id").notNull(),
  field: text("field").notNull(),
  oldValue: text("old_value"),
  newValue: text("new_value"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const announcementReadsTable = pgTable(
  "announcement_reads",
  {
    announcementId: text("announcement_id").notNull(),
    userId: text("user_id").notNull(),
    readAt: timestamp("read_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    pk: primaryKey({ columns: [t.announcementId, t.userId] }),
  }),
);

export const sopsTable = pgTable("sops", {
  id: text("id").primaryKey(),
  title: text("title").notNull(),
  description: text("description").notNull(),
  content: text("content").notNull().default(""),
  category: text("category").notNull(),
  version: text("version").notNull(),
  ownerId: text("owner_id").notNull(),
  allowedRoles: jsonb("allowed_roles").$type<string[]>().notNull().default([]),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  lastUpdatedAt: timestamp("last_updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const assetsTable = pgTable("assets", {
  id: text("id").primaryKey(),
  assetTag: text("asset_tag").notNull().unique(),
  category: text("category").notNull(),
  assignedUserId: text("assigned_user_id"),
  assignedClientId: text("assigned_client_id"),
  serialNumber: text("serial_number").notNull(),
  purchaseDate: timestamp("purchase_date", { withTimezone: true }),
  warrantyDate: timestamp("warranty_date", { withTimezone: true }),
  status: text("status").notNull(),
  location: text("location").notNull(),
  notes: text("notes").notNull().default(""),
});

export const notificationsTable = pgTable("notifications", {
  id: text("id").primaryKey(),
  userId: text("user_id"),
  role: roleEnum("role"),
  title: text("title").notNull(),
  body: text("body").notNull(),
  type: text("type").notNull(),
  category: text("category").notNull().default("system"),
  link: text("link"),
  entityType: text("entity_type"),
  entityId: text("entity_id"),
  read: boolean("read").notNull().default(false),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const ptoPoliciesTable = pgTable("pto_policies", {
  id: text("id").primaryKey(),
  minNoticeDays: integer("min_notice_days").notNull().default(7),
  maxConsecutiveDays: integer("max_consecutive_days").notNull().default(15),
  maxBalanceHours: numeric("max_balance_hours").notNull().default("160"),
  maxOverlapPerDay: integer("max_overlap_per_day").notNull().default(2),
  blackoutRanges: jsonb("blackout_ranges").$type<{ start: string; end: string; reason: string }[]>().notNull().default([]),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  updatedBy: text("updated_by"),
});

export const ptoRequestsTable = pgTable("pto_requests", {
  id: text("id").primaryKey(),
  userId: text("user_id").notNull(),
  type: text("type").notNull(),
  startDate: timestamp("start_date", { withTimezone: true }).notNull(),
  endDate: timestamp("end_date", { withTimezone: true }).notNull(),
  status: text("status").notNull().default("Pending"),
  notes: text("notes").notNull().default(""),
  approverId: text("approver_id"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const dailyChecklistsTable = pgTable("daily_checklists", {
  id: text("id").primaryKey(),
  userId: text("user_id").notNull(),
  role: roleEnum("role").notNull(),
  date: text("date").notNull(),
  cadence: text("cadence").notNull().default("daily"),
  periodKey: text("period_key"),
});

export const checklistItemsTable = pgTable("checklist_items", {
  id: text("id").primaryKey(),
  checklistId: text("checklist_id").notNull(),
  label: text("label").notNull(),
  completed: boolean("completed").notNull().default(false),
  notes: text("notes").notNull().default(""),
  taskId: text("task_id"),
});

export const activityLogsTable = pgTable(
  "activity_logs",
  {
    id: text("id").primaryKey(),
    actorId: text("actor_id").notNull(),
    action: text("action").notNull(),
    entityType: text("entity_type").notNull(),
    entityId: text("entity_id").notNull(),
    summary: text("summary").notNull(),
    metadata: jsonb("metadata").$type<Record<string, unknown>>().notNull().default({}),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    // Supports the cursor-paginated activity feed which orders by
    // `created_at desc, id desc` and filters with `created_at < $cursor`.
    // Without this, the planner falls back to a sequential scan + sort
    // once the audit log grows past a few thousand rows.
    createdAtIdDescIdx: index("activity_logs_created_at_id_desc_idx").on(
      t.createdAt.desc(),
      t.id.desc(),
    ),
    // Supports the same query for non-privileged users, which adds
    // `actor_id = $user` to the where clause. The composite (actor_id,
    // created_at desc) lets Postgres jump straight to that user's most
    // recent rows in order.
    actorCreatedAtDescIdx: index("activity_logs_actor_id_created_at_desc_idx").on(
      t.actorId,
      t.createdAt.desc(),
    ),
  }),
);

// Periodic in-tab screenshots captured while a technician is clocked in.
// Used by admins to review what the user was working on during a shift. Files
// live in object storage; the row stores the metadata (where, when, who, how
// big) and a pointer (`objectPath`) under PRIVATE_OBJECT_DIR.
export const activityScreenshotsTable = pgTable(
  "activity_screenshots",
  {
    id: text("id").primaryKey(),
    userId: text("user_id").notNull(),
    timeEntryId: text("time_entry_id").notNull(),
    capturedAt: timestamp("captured_at", { withTimezone: true }).notNull().defaultNow(),
    routePath: text("route_path").notNull().default(""),
    objectPath: text("object_path").notNull(),
    // Lower-resolution JPEG thumbnail uploaded alongside the full PNG so the
    // grid view doesn't have to stream every full screenshot. Nullable for
    // backward compatibility with rows captured before thumbnails existed.
    thumbObjectPath: text("thumb_object_path"),
    width: integer("width").notNull().default(0),
    height: integer("height").notNull().default(0),
    bytes: integer("bytes").notNull().default(0),
  },
  (t) => ({
    userCapturedIdx: index("activity_screenshots_user_captured_at_idx").on(t.userId, t.capturedAt.desc()),
    timeEntryIdx: index("activity_screenshots_time_entry_idx").on(t.timeEntryId),
  }),
);

// Lightweight events emitted alongside screenshots so admins can correlate
// the visual record with what the user did between captures (e.g. clock in,
// route change, focus loss). Kept in its own table so we can grow the catalog
// of `kind` values without bloating the screenshot row.
export const activityScreenshotEventsTable = pgTable(
  "activity_screenshot_events",
  {
    id: text("id").primaryKey(),
    userId: text("user_id").notNull(),
    timeEntryId: text("time_entry_id").notNull(),
    occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull().defaultNow(),
    kind: text("kind").notNull(),
    detail: text("detail").notNull().default(""),
  },
  (t) => ({
    userOccurredIdx: index("activity_screenshot_events_user_occurred_at_idx").on(t.userId, t.occurredAt.desc()),
    timeEntryIdx: index("activity_screenshot_events_time_entry_idx").on(t.timeEntryId),
  }),
);

// Parent record for one bulk-import run. Each successful run gets a row here
// so admins can audit "who imported what, when, from which file" at the
// batch level instead of having to reconstruct it from N per-asset audit
// entries. `assetIds` is the canonical list of assets created by this batch
// (used for drill-down and for the optional one-click undo). `undoneAt` /
// `undoneById` mark a batch as rolled back; we keep the row for history
// rather than deleting it so the activity log retains a coherent trail.
export const assetImportBatchesTable = pgTable("asset_import_batches", {
  id: text("id").primaryKey(),
  actorId: text("actor_id").notNull(),
  filename: text("filename"),
  importedCount: integer("imported_count").notNull().default(0),
  skippedCount: integer("skipped_count").notNull().default(0),
  assetIds: jsonb("asset_ids").$type<string[]>().notNull().default([]),
  undoneAt: timestamp("undone_at", { withTimezone: true }),
  undoneById: text("undone_by_id"),
  undoneCount: integer("undone_count").notNull().default(0),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const documentAccessLogsTable = pgTable("document_access_logs", {
  id: text("id").primaryKey(),
  actorId: text("actor_id").notNull(),
  vaultItemId: text("vault_item_id").notNull(),
  action: text("action").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const systemSettingsTable = pgTable("system_settings", {
  key: text("key").primaryKey(),
  value: jsonb("value").$type<Record<string, unknown>>().notNull().default({}),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const pushSubscriptionsTable = pgTable("push_subscriptions", {
  id: text("id").primaryKey(),
  userId: text("user_id").notNull(),
  endpoint: text("endpoint").notNull().unique(),
  p256dh: text("p256dh").notNull(),
  auth: text("auth").notNull(),
  userAgent: text("user_agent"),
  label: text("label"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  lastSeenAt: timestamp("last_seen_at", { withTimezone: true }).notNull().defaultNow(),
  lastSuccessAt: timestamp("last_success_at", { withTimezone: true }),
  lastErrorAt: timestamp("last_error_at", { withTimezone: true }),
  lastErrorMessage: text("last_error_message"),
  failureCount: integer("failure_count").notNull().default(0),
});

// ---------- Badges & achievements (Task #62) ----------
// Catalog of all available badges. `key` is the human-stable identifier
// referenced from user_badges and audit log. `ruleType` + `ruleConfig`
// drive the auto-evaluation engine; manual-only badges set ruleType to
// 'manual'. Built-in catalog rows ship with builtIn=true and cannot be
// deleted (only disabled), so the audit log keeps referential integrity.
export const badgeDefinitionsTable = pgTable("badge_definitions", {
  key: text("key").primaryKey(),
  name: text("name").notNull(),
  description: text("description").notNull().default(""),
  icon: text("icon").notNull().default("award"),
  category: text("category").notNull().default("general"),
  ruleType: text("rule_type").notNull().default("manual"),
  ruleConfig: jsonb("rule_config").$type<Record<string, unknown>>().notNull().default({}),
  enabled: boolean("enabled").notNull().default(true),
  defaultPublic: boolean("default_public").notNull().default(true),
  builtIn: boolean("built_in").notNull().default(false),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

// One row per (user, badge). Hidden flag is per-user opt-out from
// displaying the badge on their public profile (admins always see it).
// source is 'auto' (granted by the engine) or 'manual' (granted by an
// admin via the award endpoint).
export const userBadgesTable = pgTable("user_badges", {
  id: text("id").primaryKey(),
  userId: text("user_id").notNull(),
  badgeKey: text("badge_key").notNull(),
  earnedAt: timestamp("earned_at", { withTimezone: true }).notNull().defaultNow(),
  source: text("source").notNull().default("auto"),
  awardedById: text("awarded_by_id"),
  reason: text("reason").notNull().default(""),
  hidden: boolean("hidden").notNull().default(false),
});

// Append-only audit trail for both definition mutations (created, edited,
// enabled, disabled) and per-user grants (earned, awarded, revoked,
// hidden, shown). userId is null for definition-scope events.
export const badgeAuditLogTable = pgTable("badge_audit_log", {
  id: text("id").primaryKey(),
  badgeKey: text("badge_key").notNull(),
  userId: text("user_id"),
  actorId: text("actor_id"),
  action: text("action").notNull(),
  reason: text("reason").notNull().default(""),
  metadata: jsonb("metadata").$type<Record<string, unknown>>().notNull().default({}),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

// ---------- Leaderboards (Task #63) ----------
// Explicit per-user opt-out from leaderboards. Role-level opt-out is handled
// by the existing role_profile_permissions.can_appear_on_leaderboard flag.
// Global config (master switch, per-category enabled, sensitive flags,
// manager-scope toggle) lives in system_settings under key 'leaderboards'.
export const leaderboardExcludedUsersTable = pgTable("leaderboard_excluded_users", {
  userId: text("user_id").primaryKey(),
  excludedById: text("excluded_by_id"),
  reason: text("reason").notNull().default(""),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const companiesTable = pgTable("companies", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  code: text("code").notNull().unique(),
  ownerUserId: text("owner_user_id"),
  isActive: boolean("is_active").notNull().default(true),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const globalActionsLogTable = pgTable("global_actions_log", {
  id: text("id").primaryKey(),
  actorId: text("actor_id").notNull(),
  action: text("action").notNull(),
  targetType: text("target_type").notNull(),
  targetId: text("target_id"),
  summary: text("summary").notNull(),
  metadata: jsonb("metadata").$type<Record<string, unknown>>().notNull().default({}),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export type PortalUser = typeof portalUsersTable.$inferSelect;
