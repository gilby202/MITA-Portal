# Overview

This project is a pnpm monorepo using TypeScript, focused on developing an IT assistance employee portal. The portal aims to streamline IT operations, manage employee requests, track assets, and facilitate internal communication through a comprehensive web application and API. It includes features for ticket management, client and asset tracking, user activity monitoring, notification systems, and a robust permission framework. The system is designed for scalability and maintainability, serving as a central hub for IT support and employee self-service.

## User Preferences

I prefer to work iteratively, with small, focused changes. Please ask for confirmation before making significant architectural changes or adding new external dependencies. When implementing new features, consider the impact on performance and security. I prefer detailed explanations for complex logic or design decisions. I expect the code to be well-structured, readable, and follow established TypeScript best practices. I want to be informed about the implications of any changes made to the database schema.

# System Architecture

The project is structured as a pnpm monorepo. The core components include an `api-server` (Express 5 with PostgreSQL and Drizzle ORM) and an `it-employee-portal` (React-based web application). OpenAPI specification (`lib/api-spec/openapi.yaml`) is the source of truth for API definitions, with `Orval` generating React Query hooks and Zod schemas for type safety and API interaction.

Key architectural decisions and features include:

-   **Data Management**: PostgreSQL with Drizzle ORM for database interactions. Zod for validation.
-   **API Design**: RESTful API built with Express 5.
-   **Frontend**: React application for the IT employee portal. UI/UX emphasizes a clear, intuitive interface with tabbed navigation and inline editing where appropriate.
-   **Monorepo Structure**: pnpm workspaces manage shared libraries (e.g., `api-spec`, `db`, `api-client-react`).
-   **Authentication & Authorization**: Role-based permissions are managed via DB-backed tables (`features`, `role_permissions`, `user_permission_overrides`), with caching for performance. Backend enforces role-based access and visibility gating.
-   **User Activity Tracking**: Mechanisms for tracking user presence, last activity, and login times, with configurable idle/inactive thresholds.
-   **Ticket Management System**: Features include per-ticket numbering, time tracking, configurable SLA levels, various sources, and detailed descriptions. Role-based ticket visibility is implemented through `tickets.allowed_roles` and system settings.
-   **Client Management**: Comprehensive client profiles with status, industry, contacts, and related tickets/notes.
-   **Asset Management**: CRUD operations for assets, including bulk import/export functionality with detailed server-side validation and atomic row processing using savepoints.
-   **Notification System**: Flexible notification preferences per user, supporting categories and channels (in-app, email, push). Quiet hours feature suppresses non-critical notifications.
-   **Web Push Notifications**: Integration with browser push notifications for real-time alerts, using VAPID keys.
-   **Badges & Achievements**: A system for awarding badges based on predefined rules (e.g., tickets closed, assets assigned, SOP edits), with an audit log and user-specific visibility settings. Built-in badges are provided and are immutable in terms of rules.
-   **PDF Report Export**: Per-user profile PDF reports with 7 report types (summary, time_attendance, tickets, tasks, assets, badges, full). Permission-gated via `role_profile_permissions.can_export_report` — accessible to admins/managers/super_admin (any target) or self when permission enabled. Branded with company logo from `app_settings.logo_data_url`. Audit-logged to `profile_audit_log` (scope=report_export). Frontend dialog in `profile.tsx` lets users pick type, date range, and section toggles for full reports. Backend endpoint: `POST /api/users/:userId/report` → returns binary PDF.
-   **Build Process**: `esbuild` for CJS bundle.
-   **Visual Regression Tests**: Playwright snapshot suite under `artifacts/it-employee-portal/tests/visual/` covers Dashboard, Tickets/Tasks/Clients lists + their create dialogs, the Admin People (Users) tab + Add User dialog, and the Profile page at three viewports (375×812, 768×1024, 1440×900). Baselines live in `__screenshots__/`. Two run modes: `pnpm --filter @workspace/it-employee-portal test:visual` reuses Replit's dev workflows on `http://localhost:80`, while `pnpm --filter @workspace/it-employee-portal test:visual:ci` is self-contained — Playwright's `webServer` invokes `artifacts/it-employee-portal/scripts/start-test-stack.sh` to boot the api-server and the portal (with a `/api` Vite proxy gated by `VITE_API_PROXY_TARGET`). Refresh baselines with `…test:visual:update`. CI is wired in `.github/workflows/visual-regression.yml` (Postgres service, `pnpm --filter @workspace/db run push-force`, cached Playwright Chromium, failure-only `playwright-report` upload).

# External Dependencies

-   **Monorepo Tool**: pnpm
-   **Node.js**: Version 24
-   **TypeScript**: Version 5.9
-   **API Framework**: Express 5
-   **Database**: PostgreSQL
-   **ORM**: Drizzle ORM
-   **Validation Library**: Zod (`zod/v4`), `drizzle-zod`
-   **API Code Generation**: Orval (from OpenAPI spec)
-   **Bundler**: esbuild
-   **Web Push Library**: `web-push` package for server-side push notification sending.
-   **CSV Parsing**: `papaparse` (client-side for asset import preview).