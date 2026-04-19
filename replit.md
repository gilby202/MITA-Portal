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

## My IT Assistance Employee Portal

- Root web artifact: `artifacts/it-employee-portal`, preview path `/`.
- API artifact: `artifacts/api-server`, with portal routes mounted from `artifacts/api-server/src/routes/portal.ts`.
- OpenAPI source of truth: `lib/api-spec/openapi.yaml`; generated React Query hooks live in `lib/api-client-react/src/generated/api.ts`.
- Portal database schema is in `lib/db/src/schema/portal.ts` and includes users, tickets, clients, notes, vault documents, document access logs, tasks, announcements, SOPs, assets, notifications, PTO, daily checklists, activity logs, and time entries.
- Demo accounts are seeded with IDs `u-super`, `u-admin`, `u-manager`, `u-tech`, `u-dispatch`, `u-sales`, `u-billing`, and `u-readonly`.
- Backend authorization is enforced through role permissions and visibility gating for notes and vault items. Frontend demo switching stores `portalDemoUserId` in localStorage and sends it as `x-demo-user-id` on API calls.
