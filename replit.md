# Workspace

## Overview

pnpm workspace monorepo using TypeScript. Each package manages its own dependencies.

## Stack

- **Monorepo tool**: pnpm workspaces
- **Node.js version**: 24
- **Package manager**: pnpm
- **TypeScript version**: 5.9
- **API framework**: Express 5
- **Database**: PostgreSQL + Drizzle ORM
- **Validation**: Zod (`zod/v4`), `drizzle-zod`
- **API codegen**: Orval (from OpenAPI spec)
- **Build**: esbuild (CJS bundle)

## Key Commands

- `pnpm --filter @workspace/api-spec run codegen` — regenerate API hooks and Zod schemas from OpenAPI spec
- `pnpm --filter @workspace/db run push` — push DB schema changes (dev only)
- `pnpm --filter @workspace/api-server run dev` — run API server locally
- `pnpm --filter @workspace/it-employee-portal run dev` — run the IT employee portal web app locally

## Team Page Activity Tracking

- `portal_users.last_activity_at` — updated on every `POST /api/presence/ping` (user interaction pings)
- `portal_users.last_seen_at` — updated on every authenticated API call (heartbeat)
- `portal_users.last_login_at` — set at login (session start time)
- `GET /api/presence` — returns all users with `lastSeenAt`, `lastActivityAt`, `lastLoginAt`, `isOnline`
- `POST /api/presence/ping` — called from frontend `useActivityTracker` hook on user activity (throttled 60s)
- Status logic: Active = lastActivityAt < idleThreshold; Idle = between thresholds; Inactive = past inactiveThreshold; Offline = lastSeenAt > sessionTimeout
- Settings: `idleThresholdMinutes` (default 3), `inactiveThresholdMinutes` (default 10), `showActivityTimers` (default true) in `system_settings.time_clock` JSON blob
- `useActivityTracker` hook in Layout detects mouse/keyboard/scroll events and pings backend, throttled to max once/minute

## My IT Assistance Employee Portal

- Root web artifact: `artifacts/it-employee-portal`, preview path `/`.
- API artifact: `artifacts/api-server`, with portal routes mounted from `artifacts/api-server/src/routes/portal.ts`.
- OpenAPI source of truth: `lib/api-spec/openapi.yaml`; generated React Query hooks live in `lib/api-client-react/src/generated/api.ts`.
- Portal database schema is in `lib/db/src/schema/portal.ts` and includes users, tickets, clients, notes, vault documents, document access logs, tasks, announcements, SOPs, assets, notifications, PTO, daily checklists, activity logs, time entries, SLA levels, and ticket work sessions.
- Ticket system features: per-ticket number (serial), start/stop time tracking with `ticket_work_sessions`, configurable SLA levels (Platinum/Gold/Silver seeded), billing status visible to manager+, source field (Phone/Email/Portal/Walk-in/Chat), full description field.
- SLA levels managed in Admin → Tickets tab (super_admin only). SLA levels can be assigned per-client (auto-populates on new ticket) and per-ticket.
- `customFetch` is exported from `@workspace/api-client-react` for use in `useQuery` calls that don't have generated hooks.
- `/employees` endpoint returns active portal users for assignment dropdowns (no manage_users permission required).
- After editing `lib/api-client-react/src/index.ts`, run `cd lib/api-client-react && pnpm exec tsc -p tsconfig.json` to rebuild the dist/ for TypeScript project references.
- Demo accounts are seeded with IDs `u-super`, `u-admin`, `u-manager`, `u-tech`, `u-dispatch`, `u-sales`, `u-billing`, and `u-readonly`.
- Backend authorization is enforced through role permissions and visibility gating for notes and vault items. Frontend demo switching stores `portalDemoUserId` in localStorage and sends it as `x-demo-user-id` on API calls.
- DB-backed permissions system: `features` table (16 features seeded with key, name, description, category), `role_permissions` (role × feature_key × action × allowed, 1024 rows), `user_permission_overrides` (user-level overrides taking priority over role baseline). Cache invalidated on write.
- `canDb(role, featureKey, action)` loads permissions from DB with 60s cache; `canDbWithOverride(userId, role, featureKey, action)` checks user overrides first.
- Clients module enhanced: `status`, `website`, `industry`, `account_manager`, `assigned_manager_id` fields. `client_contacts` table for structured contact management. PATCH /clients/:id, DELETE /clients/:id (archive), /clients/:id/contacts CRUD.
- Permissions management routes: GET/PUT /permissions/roles/:role, GET/PUT /permissions/users/:userId. Admin Permissions tab (super_admin only) with role × feature × action matrix and user override editor.
- Clients list: grid/list toggle, search by name/contact/email/industry, filter by status (all/active/inactive/archived), Add Client dialog, archive action.
- Client detail: tabbed (Overview, Contacts, Notes, Tickets), inline edit mode, contact CRUD dialog, note authoring with visibility selector.
- Role-based ticket visibility: `tickets.allowed_roles text[]` column; `canSeeTicket` helper; `ticket_visibility` system settings (`defaultVisibility`, `adminCanOverride`, `managerCanSeeAll`). GET/PUT `/api/ticket-visibility-settings`. Create dialog and ticket detail both have role checkbox pickers. Ticket detail shows Access Denied screen on 403. Admin → Tickets tab has Visibility Settings card.
- Notification preferences: `notification_preferences (user_id, category, channel, enabled)` PK on all three; `portal_users.quiet_hours_*` columns store the window (`enabled`, `start` HH:MM, `end` HH:MM, `timezone` IANA). `artifacts/api-server/src/lib/notificationPreferences.ts` exposes pure helpers (`CATEGORY_META`, `mergePreferences`, `decideDelivery`, `isInQuietHours`); `system` is the only critical category and bypasses all gating. Quiet-hours policy is **suppression**, not deferral: `createNotification` in `portal.ts` batch-loads each recipient's prefs+quiet, skips muted in_app channels (no DB row), and during quiet hours drops non-in_app channels (email/push) outright — the in_app row still arrives so the inbox remains the source of truth and nothing is silently lost. Outside quiet hours `deliverChannel(channel, userId, payload)` is invoked for email/push. Endpoints `GET /api/notifications/preferences` and `PUT /api/notifications/preferences` (full replace inside a transaction; PUT always forces critical=on). Frontend page at `/notifications/preferences` autosaves on every interaction (toggles immediate, time inputs debounced ~400ms, success toast + inline status indicator), with a grouped Switch matrix, quiet-hours time pickers, timezone select, Mute/Unmute-all helpers; linked from both the inbox header and the Profile page Notifications card. Unit tests in `artifacts/api-server/tests/notificationPreferences.test.ts` run via `pnpm --filter @workspace/api-server run test` (uses `tsx --test`).
- Asset bulk import / export (Task #44): `POST /api/assets/bulk-import` accepts `{ rows: [{rowNumber, assetTag, category, assignedUserEmail?, assignedClientName?, serialNumber, purchaseDate?, warrantyDate?, status, location, notes?}] }`, gated on `assets/add`. Each row is validated server-side (required fields, status whitelist, ISO-ish date parse, case-insensitive email→user and display-name→client lookups against active users / non-archived clients). Before insert, the server pre-checks for in-CSV duplicate `assetTag` values AND for tags that already exist in the DB (case-insensitive) — both surface as per-row errors instead of a transactional rollback. The remaining rows are inserted in a single transaction with **a savepoint per row**, so any race-condition unique-violation only skips that row (Postgres `23505` → `"already exists in inventory"`); the rest still commit. Per-row results return `{rowNumber, assetTag, ok, assetId|null, errors[]}` plus a top-level `{imported, skipped}`. Audit summaries note "via bulk import" with `{source: "bulk_import"}` metadata, and assignee notifications fire post-commit. `GET /api/assets/export.csv?ids=<comma-separated>` is gated on `assets/export` (new permission action, defaults to false except super_admin) and streams `text/csv; charset=utf-8` with stable column order: `id,assetTag,category,assignedUserEmail,assignedClientName,serialNumber,purchaseDate,warrantyDate,status,location,notes,warrantyHealth`. **Route ordering matters:** both new routes are registered BEFORE `/assets/:id` so Express doesn't route `export.csv` / `bulk-import` to the parameterized handler. The export uses its own `EXPORT_SELECT` (rather than reusing `ASSET_SELECT`) because the latter already contains FROM/JOIN clauses. Both endpoints are documented in `lib/api-spec/openapi.yaml` (`bulkImportAssets`, `exportAssetsCsv`). Frontend lives in `artifacts/it-employee-portal/src/pages/assets/index.tsx`: an `Export` button in the page header (gated on `assets/export`) downloads only the currently filtered assets via blob URL, and an `Import` button (gated on `assets/add`) opens `AssetImportDialog`, which uses `papaparse` for header-aware client-side parsing, validates each row against the same rules as the server (duplicate-tag detection happens server-side and is surfaced as a per-row error in the same preview table), lets the admin uncheck individual rows, and submits via `useBulkImportAssets`. Generated React Query hook: `useBulkImportAssets`; types: `BulkImportAssetRow`, `BulkImportAssetsInput`, `BulkImportAssetResultRow`, `BulkImportAssetsResult`.
- Browser push (Web Push, Task #18): `push_subscriptions` table stores per-device endpoints (unique on `endpoint`) plus VAPID keys, label, UA, and delivery telemetry (`last_success_at`, `failure_count`, `last_error_*`). `artifacts/api-server/src/lib/webPush.ts` loads the VAPID key pair from `VAPID_PUBLIC_KEY`/`VAPID_PRIVATE_KEY`/`VAPID_SUBJECT` env vars and otherwise auto-generates a pair on first boot, persisted in the `app_settings` table for reuse. **Production runbook:** set `VAPID_PUBLIC_KEY` and `VAPID_PRIVATE_KEY` as platform secrets (the DB-bootstrap path is a dev convenience and logs a warning when used in production); `VAPID_SUBJECT` defaults to `mailto:notifications@my-it-assistance.local` and should be overridden with a real contact URI for abuse reports. `sendWebPush(userId, payload)` fans out to all of a user's subscriptions via the `web-push` package, swallows errors per-subscription, deletes endpoints that return 404/410, and updates `failure_count`/`last_error_*` on transient failures. `deliverChannel("push", ...)` in `portal.ts` is now wired up — every notification that decides `deliver` on the push channel triggers a background `sendWebPush` call. Endpoints under `/api/push/*`: `vapid-public-key` (returns `{publicKey, configured}`), `subscriptions` (GET list / POST upsert by endpoint), `subscriptions/:id` (DELETE), `test` (POST: sends a sample push to all of the caller's devices and returns `{sent, failed, removed}`). Service worker at `artifacts/it-employee-portal/public/sw.js` is served at `${BASE_PATH}sw.js` so its scope matches the portal artifact only; it shows notifications on `push` events and on click focuses an existing portal tab (or opens a new one) at the notification's `data.url`, resolved against the SW scope so BASE_PATH is preserved. Subscription UI lives in `artifacts/it-employee-portal/src/components/push-subscriptions-card.tsx` and is rendered at the top of `/notifications/preferences`: it detects support, shows a Safari-limit notice, requests permission, registers the SW, calls `pushManager.subscribe`, lists all of the user's devices with "this device" highlighting, and offers per-row removal plus a "Send test" button that calls `/api/push/test`.
