# Threat Model

## Project Overview

This project is a pnpm TypeScript monorepo for an IT employee portal. The production application consists of an Express 5 API server (`artifacts/api-server`) and a React/Vite web client (`artifacts/it-employee-portal`) using Clerk for authentication, PostgreSQL with Drizzle/schema code for persistence, row-level security for multi-tenant isolation, object storage for uploaded files and activity screenshots, web push notifications, PDF report generation, and role/permission based access control. The `artifacts/mockup-sandbox` app is development-only and is not in production scope.

## Assets

- **User accounts and sessions** -- Clerk identities, bearer tokens, portal user records, active impersonation state, and role/permission assignments. Compromise allows impersonation or privilege escalation.
- **Tenant data** -- tickets, tasks, clients, assets, notes, SOPs, announcements, reports, time entries, PTO requests, notification data, and audit/activity logs. Cross-tenant access would expose one company's private operational data to another.
- **Sensitive client vault data** -- usernames, passwords, URLs, and notes stored in encrypted vault entries. Disclosure directly exposes customer credentials and secrets.
- **Activity monitoring data** -- screenshot object paths, screenshot bytes, route history, and activity events. This is highly privacy-sensitive employee monitoring data.
- **Uploaded objects and generated reports** -- profile images, SOP images, activity screenshots, scheduled report PDFs, and company exports. These must remain tenant-scoped and permission-gated.
- **Platform/global administrator capabilities** -- global super admin support mode, company wipe/delete/export, company-code regeneration, and impersonation. Abuse can affect all tenants.
- **Application secrets** -- database credentials, Clerk secret key, VAPID private key, object storage credentials, vault encryption key/session secret, SMTP credentials.

## Trust Boundaries

- **Browser to API** -- the React client and all request bodies, query strings, object paths, company-code headers, and uploaded metadata are untrusted. The API must authenticate, authorize, validate, and rate-limit sensitive operations server-side.
- **Public pre-auth to tenant bootstrap** -- `/api/companies/lookup`, `/api/companies`, and `/api/companies/claim` are intentionally public. These routes must not allow code enumeration, tenant takeover, or resource exhaustion.
- **Authenticated user to tenant API** -- after `currentUser`, `tenantClient` sets `app.current_company_id` and switches to the non-superuser `portal_app` role so PostgreSQL RLS scopes tenant tables. Any path using raw pool clients or admin context must preserve tenant guarantees explicitly.
- **Tenant user to privileged roles** -- role checks and DB-backed permissions separate regular users, managers, admins, super admins, and global super admins. Frontend gating is cosmetic; backend middleware/checks are authoritative.
- **Global super admin to all tenants** -- GSA support and company-management routes bypass ordinary tenant isolation through explicit admin-mode contexts and must be tightly authenticated, audited, and constrained.
- **API to PostgreSQL** -- all SQL using user-controlled values must be parameterized. Dynamic SQL fragments are only acceptable when assembled from fixed server-side strings and validated enums.
- **API to object storage** -- direct upload URL issuance and object download routes cross into Google/Replit object storage. Paths must be normalized, tenant-registered, type/size-limited, and permission-checked before bytes are exposed.
- **API to external services** -- Clerk, web push endpoints, email/SMTP, and object storage calls use server secrets. Errors and logs must not expose secrets or private payloads.

## Scan Anchors

- Production API entry points: `artifacts/api-server/src/index.ts`, `artifacts/api-server/src/app.ts`, `artifacts/api-server/src/routes/index.ts`, `artifacts/api-server/src/routes/portal.ts`, `artifacts/api-server/src/routes/storage.ts`.
- Production frontend entry points: `artifacts/it-employee-portal/src/main.tsx`, `artifacts/it-employee-portal/src/App.tsx`, generated/custom API client under `lib/api-client-react`.
- Highest-risk code areas: `portal.ts` authentication/tenant middleware (`currentUser`, `tenantClient`, `withAdminContext`, `withTenantContext`), global admin routes (`/global/*`), impersonation routes, company pre-auth routes, vault routes, activity screenshot routes, object-storage routes, reports/export routes, asset CSV import/export, and permission administration.
- Public surfaces: `/api/healthz`, `/api/companies/public`, `/api/companies/lookup`, `/api/companies`, `/api/companies/claim`, and public object route `/api/storage/public-objects/*`.
- Authenticated surfaces: all routes mounted after `router.use(currentUser)`, plus private storage routes requiring Clerk auth.
- Admin/GSA surfaces: `/api/admin/*`, `/api/global/*`, impersonation, company wipe/delete/export, permission management, activity screenshot browsing, report export/schedules.
- Dev-only areas usually out of scope: `artifacts/mockup-sandbox`, Playwright tests, `.github` workflow placeholders, test-only auth bypasses guarded by `NODE_ENV !== "production"`, and files under `node_modules` or build caches.

## Threat Categories

### Spoofing

Users authenticate through Clerk. Production routes must reject test headers and require a valid Clerk user ID before mapping to an active `portal_users` row. Company-code selection must not let a non-GSA user enter another tenant, and impersonation must remain limited to real super admins with audit records under the real actor.

### Tampering

The client can submit arbitrary ticket/task/client/asset fields, vault visibility, activity screenshot object paths, report options, and permission changes. The API must validate all inputs with generated Zod schemas or equivalent checks and must enforce business rules server-side, including role visibility and tenant membership.

### Information Disclosure

Tenant data, vault entries, reports, screenshots, company codes, object paths, and audit logs must only be returned to authorized users in the active tenant or to legitimate GSAs. Object storage downloads must not reveal unregistered or cross-tenant objects. Logs and error responses must not include secrets, vault contents, bearer tokens, or raw private payloads.

### Denial of Service

Public company/bootstrap routes, upload URL issuance, JSON body parsing, reports/exports, PDF generation, background sweeps, and object downloads can consume database, CPU, memory, external API, or storage resources. Public and high-cost authenticated routes need bounded request sizes, pagination, validation, and rate limiting.

### Elevation of Privilege

Backend RBAC/permission checks must protect every sensitive operation. Super admin, global super admin, permission administration, company wipe/delete/export, activity screenshot viewing, vault reveal/edit/delete, reports, and cross-tenant support mode require explicit server-side authorization. All SQL must stay parameterized, and admin-mode database contexts must not leak into ordinary tenant-scoped requests.

### Repudiation

Sensitive actions such as vault reveal, permission changes, user management, impersonation, company wipe/delete/export, report generation, and activity monitoring changes require durable audit logging that records the real actor, target entity, tenant context, and timestamp. Impersonated actions must be attributable to the real administrator, not only the impersonated user.