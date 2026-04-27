import { test, expect, type Page } from "@playwright/test";
import {
  injectSnapshotStyles,
  openDialogByText,
  signInAsDemoUser,
  waitForAppReady,
} from "./helpers";

/**
 * Visual regression coverage for the key portal surfaces. Each test:
 *   1. Signs in as the seeded super-admin demo user.
 *   2. Navigates to the page under test.
 *   3. Optionally opens a dialog.
 *   4. Captures a full-page (or full-viewport for dialogs) screenshot which
 *      Playwright diffs against the committed baseline at a 1% pixel-ratio
 *      tolerance (configured globally in playwright.config.ts).
 *
 * Re-run with `--update-snapshots` after intentional layout changes to refresh
 * the baselines under `tests/visual/__screenshots__/`.
 */

test.beforeEach(async ({ page }) => {
  await injectSnapshotStyles(page);
  await signInAsDemoUser(page);
});

async function gotoAndStabilize(page: Page, path: string): Promise<void> {
  await page.goto(path, { waitUntil: "domcontentloaded" });
  await waitForAppReady(page);
}

test.describe("Dashboard", () => {
  test("portal home", async ({ page }) => {
    await gotoAndStabilize(page, "/portal");
    await expect(page).toHaveScreenshot("dashboard.png", { fullPage: true });
  });
});

test.describe("Tickets", () => {
  test("list view", async ({ page }) => {
    await gotoAndStabilize(page, "/tickets");
    await expect(page).toHaveScreenshot("tickets-list.png", { fullPage: true });
  });

  test("new ticket dialog", async ({ page }) => {
    await gotoAndStabilize(page, "/tickets");
    await openDialogByText(page, "New Ticket");
    await expect(page).toHaveScreenshot("tickets-new-dialog.png");
  });
});

test.describe("Tasks", () => {
  test("list view", async ({ page }) => {
    await gotoAndStabilize(page, "/tasks");
    await expect(page).toHaveScreenshot("tasks-list.png", { fullPage: true });
  });

  test("new task dialog", async ({ page }) => {
    await gotoAndStabilize(page, "/tasks");
    await openDialogByText(page, "New Task");
    await expect(page).toHaveScreenshot("tasks-new-dialog.png");
  });
});

test.describe("Clients", () => {
  test("list view", async ({ page }) => {
    await gotoAndStabilize(page, "/clients");
    await expect(page).toHaveScreenshot("clients-list.png", { fullPage: true });
  });

  test("add client dialog", async ({ page }) => {
    await gotoAndStabilize(page, "/clients");
    await openDialogByText(page, "Add Client");
    await expect(page).toHaveScreenshot("clients-add-dialog.png");
  });
});

test.describe("Admin · Users", () => {
  test("users tab", async ({ page }) => {
    // Admin defaults to the People tab which renders the User Directory card.
    await gotoAndStabilize(page, "/admin");
    await expect(page).toHaveScreenshot("admin-users.png", { fullPage: true });
  });

  test("add user dialog", async ({ page }) => {
    await gotoAndStabilize(page, "/admin");
    await openDialogByText(page, "Add User");
    await expect(page).toHaveScreenshot("admin-add-user-dialog.png");
  });
});

test.describe("Profile", () => {
  test("self profile", async ({ page }) => {
    await gotoAndStabilize(page, "/profile");
    // /profile redirects to /users/<id>; let the redirect settle.
    await waitForAppReady(page);
    await expect(page).toHaveScreenshot("profile.png", { fullPage: true });
  });
});
