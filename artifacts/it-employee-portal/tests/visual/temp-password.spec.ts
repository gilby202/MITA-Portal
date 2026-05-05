/**
 * E2E tests for the temp-password login flow.
 *
 * Covers:
 *  - Successful temp-password login (form → redirect → dashboard)
 *  - Invalid-credentials rejection (error message shown in form)
 *  - Banner visibility after a temp-password login (no Clerk session)
 *  - "Set password" button opens the set-permanent-password dialog
 *  - "Link SSO account" button navigates back to the sign-in page
 *  - Sign-out clears the session cookie and redirects to the landing page
 *
 * API calls are intercepted via page.route() so the tests are deterministic.
 *
 * IMPORTANT — Playwright route registration is LIFO: the most recently
 * registered handler for a matching URL takes priority. This file always
 * registers the broad catch-all FIRST so that per-test specific routes
 * registered afterwards take precedence over it.
 */
import { test, expect, type Page } from "@playwright/test";

// ---------------------------------------------------------------------------
// Mock response fixtures
// ---------------------------------------------------------------------------

const MOCK_COMPANY = { id: "co-test", name: "Acme Corp", code: "ACME01" };

const MOCK_SESSION_BODY = {
  user: {
    id: "u-test",
    clerkId: null,
    name: "Jane Temp",
    email: "jane@acme.com",
    role: "technician",
    department: "IT",
    managerId: null,
    status: "active",
    lastLoginAt: null,
    lastSeenAt: null,
    isOnline: false,
    ptoBalanceHours: 0,
    avatarUrl: null,
    companyId: "co-test",
    globalSuperAdmin: false,
    monitoringAcknowledgedAt: null,
    hasTempPassword: false,
    mustChangePassword: false,
  },
  permissions: [],
  demoAccounts: [],
  impersonatedBy: null,
  gsaViewingCompany: null,
};

const MOCK_BRANDING = {
  portalTitle: "IT Portal",
  logoDataUrl: null,
  logoSize: "md",
  primaryColor: null,
};

// ---------------------------------------------------------------------------
// Route-mocking helpers
// ---------------------------------------------------------------------------

/**
 * Wire up the catch-all fallback for /api/* calls that aren't specifically
 * overridden in a test. Must be registered FIRST so that more-specific routes
 * added later (LIFO ordering) take precedence over it.
 */
async function registerCatchAllApiMock(page: Page): Promise<void> {
  await page.route(/\/api\//, (route) => {
    route.fulfill({ status: 200, contentType: "application/json", body: "null" });
  });
}

/**
 * Override specific endpoints the Layout shell needs so the portal renders
 * without network errors. Call AFTER registerCatchAllApiMock.
 */
async function mockLayoutApis(page: Page): Promise<void> {
  // Specific routes registered AFTER the catch-all take precedence (LIFO).
  await page.route(/\/api\/notifications\/unread-count/, (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ count: 0 }) }),
  );
  await page.route(/\/api\/companies\/me/, (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(MOCK_COMPANY) }),
  );
  await page.route(/\/api\/branding/, (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(MOCK_BRANDING) }),
  );
  await page.route(/\/api\/session/, (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(MOCK_SESSION_BODY) }),
  );
}

/**
 * Register the company-lookup mock (POST /api/companies/lookup) so the
 * sign-in page validates the code successfully and renders TempPasswordSignIn.
 * Call AFTER registerCatchAllApiMock so this takes precedence.
 */
async function mockCompanyLookup(page: Page): Promise<void> {
  await page.route(/\/api\/companies\/lookup/, (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(MOCK_COMPANY) }),
  );
}

/**
 * Navigate to /sign-in?code=ACME01 and wait until the temp-password section
 * of the form is rendered. The sign-in page validates the company code
 * asynchronously before showing the TempPasswordSignIn component.
 */
async function gotoSignInAndWaitForForm(page: Page): Promise<void> {
  await page.goto("/sign-in?code=ACME01", { waitUntil: "domcontentloaded" });
  // 50s inner timeout leaves breathing room inside the 60s describe timeout.
  await page.locator("#tmp-email").waitFor({ state: "visible", timeout: 50_000 });
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

test.describe("Temp-password login flow", () => {
  // The sign-in page performs async work (company-code validation, Clerk init)
  // that can take >30s in parallel runs on a constrained machine. Raise the
  // per-describe timeout so individual assertion budgets aren't squeezed.
  test.setTimeout(60_000);

  test("sign-in form appears when a valid company code is in the URL", async ({
    page,
  }) => {
    await registerCatchAllApiMock(page);
    await mockCompanyLookup(page);

    await gotoSignInAndWaitForForm(page);

    await expect(page.locator("#tmp-email")).toBeVisible();
    await expect(page.locator("#tmp-password")).toBeVisible();
    await expect(page.getByRole("button", { name: /sign in/i })).toBeVisible();
  });

  test("successful login redirects to the portal dashboard", async ({ page }) => {
    await registerCatchAllApiMock(page);
    await mockCompanyLookup(page);

    // Register temp-login success response — must come after catch-all.
    await page.route(/\/api\/auth\/temp-login/, (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(MOCK_SESSION_BODY),
      }),
    );

    // Layout APIs for the /portal page after redirect.
    await mockLayoutApis(page);

    await gotoSignInAndWaitForForm(page);

    await page.fill("#tmp-email", "jane@acme.com");
    await page.fill("#tmp-password", "TempPass123!");
    await page.getByRole("button", { name: /sign in/i }).click();

    await expect(page).toHaveURL(/\/portal/, { timeout: 20_000 });
  });

  test("invalid credentials show an error message without navigating away", async ({
    page,
  }) => {
    await registerCatchAllApiMock(page);
    await mockCompanyLookup(page);

    // Server rejects the credentials.
    await page.route(/\/api\/auth\/temp-login/, (route) =>
      route.fulfill({
        status: 401,
        contentType: "application/json",
        body: JSON.stringify({ message: "Invalid email or password" }),
      }),
    );

    await gotoSignInAndWaitForForm(page);

    await page.fill("#tmp-email", "jane@acme.com");
    await page.fill("#tmp-password", "WrongPassword");
    await page.getByRole("button", { name: /sign in/i }).click();

    // Error message should appear in the form.
    const errorMsg = page.locator('[data-testid="error-temp-login"]');
    await expect(errorMsg).toBeVisible({ timeout: 8_000 });
    await expect(errorMsg).toContainText(/invalid email or password/i);

    // User stays on the sign-in page.
    await expect(page).toHaveURL(/\/sign-in/);
  });

  test("temporary-access banner is visible after a temp-password login", async ({
    page,
  }) => {
    await registerCatchAllApiMock(page);
    await mockCompanyLookup(page);

    await page.route(/\/api\/auth\/temp-login/, (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(MOCK_SESSION_BODY),
      }),
    );

    await mockLayoutApis(page);

    await gotoSignInAndWaitForForm(page);
    await page.fill("#tmp-email", "jane@acme.com");
    await page.fill("#tmp-password", "TempPass123!");
    await page.getByRole("button", { name: /sign in/i }).click();

    await expect(page).toHaveURL(/\/portal/, { timeout: 20_000 });

    // The banner renders when `!user` (no Clerk session) but `session?.user` exists.
    const banner = page.locator('[data-testid="banner-temp-access"]');
    await expect(banner).toBeVisible({ timeout: 20_000 });
    await expect(banner).toContainText(/temporary password/i);
  });

  test("'Set password' button in the banner opens the password-change dialog", async ({
    page,
  }) => {
    // Navigate directly to /portal with the session pre-mocked.
    await registerCatchAllApiMock(page);
    await mockLayoutApis(page);

    await page.goto("/portal", { waitUntil: "domcontentloaded" });

    const banner = page.locator('[data-testid="banner-temp-access"]');
    await expect(banner).toBeVisible({ timeout: 25_000 });

    const setPasswordBtn = page.locator('[data-testid="button-temp-access-set-password"]');
    await expect(setPasswordBtn).toBeVisible();
    await setPasswordBtn.click();

    // The SetPermanentPasswordDialog should open as a Radix Dialog.
    const dialog = page.locator('[role="dialog"]');
    await expect(dialog).toBeVisible({ timeout: 5_000 });
    await expect(dialog).toContainText(/password/i);
  });

  test("'Link SSO account' button navigates to the sign-in page", async ({
    page,
  }) => {
    // Pre-seed portalCompanyCode in localStorage so the banner button builds
    // the /sign-in?code=ACME01 URL instead of a bare /sign-in that would
    // redirect back to the landing page (no code → redirect to /).
    await page.addInitScript(() => {
      try {
        window.localStorage.setItem("portalCompanyCode", "ACME01");
      } catch { /* ignore sandboxed storage */ }
    });

    await registerCatchAllApiMock(page);
    await mockLayoutApis(page);
    await mockCompanyLookup(page);

    await page.goto("/portal", { waitUntil: "domcontentloaded" });

    const banner = page.locator('[data-testid="banner-temp-access"]');
    await expect(banner).toBeVisible({ timeout: 25_000 });

    const linkAccountBtn = page.locator('[data-testid="button-temp-access-link-account"]');
    await expect(linkAccountBtn).toBeVisible();

    // After clicking, override the session to 401 so the sign-in page stays on
    // /sign-in rather than seeing a valid session and looping back to /portal.
    await page.route(/\/api\/session/, (route) =>
      route.fulfill({ status: 401, contentType: "application/json", body: '{"message":"Unauthorized"}' }),
    );

    await linkAccountBtn.click();

    await expect(page).toHaveURL(/\/sign-in/, { timeout: 8_000 });
  });

  test("sign-out calls temp-logout, clears the session, and redirects away from the portal", async ({
    page,
    context,
  }) => {
    await registerCatchAllApiMock(page);
    await mockLayoutApis(page);

    // Track whether POST /api/auth/temp-logout was actually invoked so we can
    // assert the cookie-clearing side-effect endpoint was reached.
    let tempLogoutCalled = false;
    await page.route(/\/api\/auth\/temp-logout/, (route) => {
      tempLogoutCalled = true;
      route.fulfill({ status: 200, contentType: "application/json", body: '{"ok":true}' });
    });

    // Stub the other logout-related mutations so the hook resolves cleanly.
    await page.route(/\/api\/auth\/logout/, (route) =>
      route.fulfill({ status: 200, contentType: "application/json", body: "null" }),
    );
    await page.route(/\/api\/tickets.*view=working/, (route) =>
      route.fulfill({ status: 200, contentType: "application/json", body: "[]" }),
    );
    await page.route(/\/api\/time-clock\/clock-out/, (route) =>
      route.fulfill({ status: 200, contentType: "application/json", body: "null" }),
    );

    await page.goto("/portal", { waitUntil: "domcontentloaded" });

    const banner = page.locator('[data-testid="banner-temp-access"]');
    await expect(banner).toBeVisible({ timeout: 25_000 });

    // Open the user dropdown and click Sign out.
    const dropdownTrigger = page.getByRole("button", { name: /jane temp/i }).first();
    await expect(dropdownTrigger).toBeVisible({ timeout: 8_000 });
    await dropdownTrigger.click();

    const signOutItem = page.getByRole("menuitem", { name: /sign out/i });
    await expect(signOutItem).toBeVisible({ timeout: 5_000 });

    // After clicking sign-out the session becomes 401 — this is the most
    // recently registered handler for /api/session and therefore takes
    // precedence (LIFO), clearing the authenticated session state.
    await page.route(/\/api\/session/, (route) =>
      route.fulfill({ status: 401, contentType: "application/json", body: '{"message":"Unauthorized"}' }),
    );

    await signOutItem.click();

    // 1. The app navigates away from /portal immediately after sign-out.
    await expect(page).not.toHaveURL(/\/portal/, { timeout: 15_000 });

    // 2. The temp-logout endpoint was actually called — confirms the cookie-
    //    clearing side-effect ran, not just a client-side redirect.
    expect(tempLogoutCalled).toBe(true);

    // 3. Verify the session has been cleared: navigating back to /portal
    //    with the 401 session mock still active should redirect away again,
    //    confirming the app no longer holds an authenticated state.
    await page.goto("/portal", { waitUntil: "domcontentloaded" });
    await expect(page).not.toHaveURL(/\/portal/, { timeout: 10_000 });
  });
});
