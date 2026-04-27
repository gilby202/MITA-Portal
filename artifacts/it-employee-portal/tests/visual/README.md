# Visual regression tests

Playwright snapshot tests that screenshot the key portal surfaces at three
viewports and fail when the diff exceeds 1% of pixels (configured in
`../../playwright.config.ts`).

## What's covered

| Surface | Page | Dialog |
| --- | --- | --- |
| Dashboard | `/portal` | – |
| Tickets | `/tickets` | New Ticket |
| Tasks | `/tasks` | New Task |
| Clients | `/clients` | Add Client |
| Admin · Users | `/admin` (default People tab) | Add User |
| Profile | `/profile` (redirects to `/users/<self>`) | – |

Each surface is captured at:

- `phone-375` — 375 × 812
- `tablet-768` — 768 × 1024
- `desktop-1440` — 1440 × 900

Baselines live next to this file under `__screenshots__/` and are committed to
the repo so they're easy to review and update intentionally.

## Running

There are two ways to run the suite, depending on whether you already have
the dev stack up.

### Local Replit dev (reuses the existing workflows)

`test:visual` defaults to `PLAYWRIGHT_BASE_URL=http://localhost:80` and skips
Playwright's bundled web-server, so it just hits whatever the platform path
router is already serving.

```bash
# Start the portal + api-server workflows in Replit, then:
pnpm --filter @workspace/it-employee-portal test:visual

# After an intentional layout change, refresh baselines and commit them:
pnpm --filter @workspace/it-employee-portal test:visual:update
```

### CI / fresh machine (self-contained)

`test:visual:ci` lets Playwright launch its own stack via
`scripts/start-test-stack.sh`. The script boots the api-server on
`$API_SERVER_PORT` (default 8080) and the portal on `$PORTAL_PORT`
(default 21212) with the portal proxying `/api` to the api-server, so no
upstream router is required.

```bash
# Required env: DATABASE_URL, VITE_CLERK_PUBLISHABLE_KEY (test value is fine)
pnpm --filter @workspace/it-employee-portal test:visual:ci
```

Override `PLAYWRIGHT_BASE_URL` to point either script at a different host:

```bash
PLAYWRIGHT_BASE_URL=https://staging.example.com pnpm --filter @workspace/it-employee-portal test:visual
```

Install the browser + system deps used by the suite (one-time per machine):

```bash
pnpm --filter @workspace/it-employee-portal test:visual:install
```

## Authentication

Tests sign in by writing the seeded `u-super` demo user id to
`localStorage.portalDemoUserId` before any application code runs — the same
mechanism `DemoSignIn` uses when a real tester picks an account. Override with
`PLAYWRIGHT_DEMO_USER_ID=<id>` if you want to capture screenshots from a
different role.

## Reducing flakiness

`helpers.ts` injects CSS that:

- disables animations and transitions,
- hides scrollbars (their look depends on the host platform),
- hides input carets, and
- masks known live/relative-time elements (e.g. the clocked-in elapsed timer)
  with a flat grey rectangle so wall-clock drift between runs doesn't trip the
  diff.

If a future widget introduces a new ticking value, add its `data-testid` to the
mask block in `helpers.ts` — don't crank the global diff threshold.

## CI

A ready-to-use GitHub Actions workflow lives at
[`.github/workflows/visual-regression.yml`](../../../../.github/workflows/visual-regression.yml).
On every PR / push to `main` that touches the portal, the api-server, or
shared `lib/**`, it:

1. Stands up Postgres 16 as a service container.
2. Installs deps with pnpm and applies the Drizzle schema
   (`pnpm --filter @workspace/db run push-force`).
3. Caches and installs Playwright Chromium + system deps
   (`pnpm --filter @workspace/it-employee-portal run test:visual:install`).
4. Runs `pnpm --filter @workspace/it-employee-portal run test:visual:ci`,
   which uses Playwright's `webServer` to launch the api-server + portal
   from `scripts/start-test-stack.sh`.
5. Uploads `playwright-report/` and `test-results/` as a workflow artifact
   when any snapshot diff fails so reviewers can inspect actual / expected /
   diff images directly.

The config sets `forbidOnly: true`, `retries: 1`, and the GitHub reporter when
`CI=true`, so failing diffs surface as PR-annotation checks.

Locally, when a snapshot diff fails, Playwright writes the actual / expected /
diff images to `test-results/` and uploads them via the HTML reporter — open
the report with
`pnpm --filter @workspace/it-employee-portal exec playwright show-report`.
