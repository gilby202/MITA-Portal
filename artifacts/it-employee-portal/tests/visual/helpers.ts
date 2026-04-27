import { test, type Page, type Locator } from "@playwright/test";

export const DEMO_USER_ID = process.env.PLAYWRIGHT_DEMO_USER_ID ?? "u-super";

const STABILIZE_CSS = `
  *, *::before, *::after {
    transition-duration: 0s !important;
    transition-delay: 0s !important;
    animation-duration: 0s !important;
    animation-delay: 0s !important;
    caret-color: transparent !important;
  }
  /* Hide scrollbars so platform-dependent rendering doesn't drift snapshots. */
  ::-webkit-scrollbar { display: none !important; }
  html, body { scrollbar-width: none !important; }
  /* Stop blinking carets / cursors. */
  input, textarea, [contenteditable] { caret-color: transparent !important; }
  /* Mask known volatile / live-updating elements so wall-clock drift between
     baseline and verification runs doesn't trip the diff. Add new selectors
     here as new ticking widgets are introduced. */
  [data-volatile="true"],
  time,
  [data-testid$="-timestamp"],
  [data-testid$="-relative-time"],
  [data-testid="text-elapsed"] {
    color: transparent !important;
    background: rgba(120, 120, 120, 0.18) !important;
    border-radius: 4px !important;
  }
`;

/**
 * Sign the visiting browser into the portal as a seeded demo user before any
 * application code runs. Mirrors what `DemoSignIn` writes to localStorage when
 * a tester clicks an account in the picker.
 *
 * The init script swallows `SecurityError` (only thrown when the embedding
 * context disables storage — e.g. third-party-cookie-blocked iframes) so the
 * test's first navigation produces a clear "still on demo sign-in" failure
 * rather than a confusing storage exception. All other errors propagate.
 */
export async function signInAsDemoUser(
  page: Page,
  userId: string = DEMO_USER_ID,
): Promise<void> {
  await page.addInitScript((id: string) => {
    try {
      window.localStorage.setItem("portalDemoUserId", id);
    } catch (err) {
      if (!(err instanceof DOMException) || err.name !== "SecurityError") {
        throw err;
      }
    }
  }, userId);
}

/**
 * Inject snapshot-stabilizing CSS (kills animations, hides carets, masks
 * known volatile timestamp regions). Idempotent and safe to call after any
 * navigation — Playwright re-applies init scripts on each page load.
 */
export async function injectSnapshotStyles(page: Page): Promise<void> {
  await page.addInitScript((css: string) => {
    const apply = () => {
      if (document.getElementById("__visual-test-styles")) return;
      const style = document.createElement("style");
      style.id = "__visual-test-styles";
      style.textContent = css;
      (document.head ?? document.documentElement).appendChild(style);
    };
    if (document.readyState === "loading") {
      document.addEventListener("DOMContentLoaded", apply, { once: true });
    } else {
      apply();
    }
  }, STABILIZE_CSS);
}

/**
 * Wait until the app considers itself idle enough for a stable screenshot.
 *
 * NOTE: We deliberately do *not* wait for `networkidle`. The portal opens a
 * long-lived SSE connection (`NotificationsRealtimeProvider`) that keeps the
 * network "busy" indefinitely, so `networkidle` would always time out.
 * Instead we wait for the layout shell to mount, all in-flight non-streaming
 * REST calls to settle, all skeletons/spinners to disappear, and webfonts to
 * finish loading.
 */
export async function waitForAppReady(page: Page): Promise<void> {
  // 1) The protected layout always renders a <main> element once auth resolves
  //    and a route component starts mounting. If we never see it, something
  //    upstream is broken — fail loudly rather than silently snapshot the
  //    sign-in screen.
  await page.locator("main").first().waitFor({ state: "visible", timeout: 20_000 });

  // 2) Wait for known loading affordances to disappear. Each selector targets
  //    a *transient* busy state — we deliberately exclude generic
  //    `.animate-pulse` because the design also uses it for permanent
  //    presence-indicator dots that never detach. If none of these nodes are
  //    mounted when we look, the page is already idle and we move on.
  const busyLocators: Locator[] = [
    page.locator('[data-testid="status-profile-redirect-loading"]'),
    page.locator('[data-state="loading"]'),
    // shadcn Skeleton (className includes both animate-pulse + bg-primary/10)
    page.locator(".animate-pulse.bg-primary\\/10"),
    page.locator('[role="status"][aria-live]'),
  ];
  for (const loc of busyLocators) {
    if ((await loc.count()) === 0) continue;
    await loc.first().waitFor({ state: "detached", timeout: 6_000 });
  }

  // 3) Wait for non-streaming REST traffic to drain. We poll instead of
  //    relying on `networkidle` so SSE doesn't block us. A timeout here means
  //    *some* REST request has been pending for >10s; we surface that as a
  //    test annotation rather than a hard failure so a single slow endpoint
  //    can't block the whole snapshot suite, but the warning is visible in
  //    the Playwright HTML report for debugging.
  try {
    await page.waitForFunction(
      () => {
        const perf = performance.getEntriesByType(
          "resource",
        ) as PerformanceResourceTiming[];
        return perf.every((e) => e.responseEnd !== 0);
      },
      undefined,
      { timeout: 10_000 },
    );
  } catch (err) {
    if (!(err instanceof Error) || !/Timeout/.test(err.message)) throw err;
    test.info().annotations.push({
      type: "warning",
      description: "REST traffic did not drain within 10s; snapshot may capture an in-flight state.",
    });
  }

  // 4) Fonts — small sub-pixel shifts on first paint produce noisy diffs.
  await page.evaluate(async () => {
    await document.fonts?.ready;
  });

  // 5) Final settle for any post-data-fetch re-renders (sorting, virtualised
  //    lists, etc).
  await page.waitForTimeout(300);
}

/**
 * Open a dialog by clicking a trigger that contains the given visible text,
 * then wait for the resulting Radix Dialog to be fully painted.
 */
export async function openDialogByText(page: Page, text: string): Promise<void> {
  await page
    .getByRole("button", { name: text, exact: false })
    .first()
    .click();
  await page.locator('[role="dialog"]').first().waitFor({ state: "visible" });
  // Let Radix finish its mount + initial focus ring without an animation frame
  // shifting the screenshot.
  await page.waitForTimeout(150);
}
