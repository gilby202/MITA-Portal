import { test, expect } from "@playwright/test";

test.describe("Announcement Push Notification UI", () => {
  test("should follow the push notification creation flow", async ({ page }) => {
    test.setTimeout(120000);
    console.log("Starting test...");
    
    // 1. Log in as a Super Admin via the landing page UI if needed
    console.log("Navigating to home...");
    await page.goto("/");
    
    // Wait for the demo picker if it appears
    console.log("Checking for demo picker...");
    const superAdminBtn = page.getByRole("button", { name: /Super Admin/i });
    if (await superAdminBtn.count() > 0) {
        console.log("Clicking Super Admin in demo picker...");
        await superAdminBtn.click();
    } else {
        console.log("Demo picker not found, setting localStorage directly...");
        await page.evaluate((id) => {
            window.localStorage.setItem("portalDemoUserId", id);
        }, "u-super");
        await page.goto("/");
    }
    
    // Wait for redirect to dashboard
    await page.waitForURL("**/home", { timeout: 30000 });
    console.log("Logged in, on dashboard.");

    // 2. Navigate to /announcements
    console.log("Navigating to /announcements...");
    await page.goto("/announcements");
    await page.waitForURL("**/announcements");
    
    // 3. Click the "New Announcement" button
    console.log("Waiting for 'New Announcement' button...");
    const newBtn = page.getByRole("button", { name: "New Announcement" });
    await newBtn.waitFor({ state: "visible", timeout: 30000 });
    await newBtn.click();
    
    await expect(page.getByText("New Announcement", { exact: true })).toBeVisible();
    console.log("Dialog opened.");

    // 4. Fill in title "Push Test Announcement" and body "Testing the new push toggle feature"
    await page.getByLabel("Title *").fill("Push Test Announcement");
    await page.getByTestId("ann-create-body").fill("Testing the new push toggle feature");

    // 5. Verify the new "Send a push notification" toggle is visible and OFF by default
    const pushToggle = page.getByTestId("ann-create-send-push");
    await expect(pushToggle).toBeVisible();
    await expect(pushToggle).toHaveAttribute("aria-checked", "false");
    console.log("Toggle verified OFF.");

    // 6. Verify the role picker (the "Push to" section) is NOT visible while the toggle is off
    await expect(page.getByText("Push to", { exact: true })).not.toBeVisible();

    // 7. Toggle "Send a push notification" ON. 
    await pushToggle.click();
    await expect(pushToggle).toHaveAttribute("aria-checked", "true");
    
    const pushToLabel = page.getByText("Push to", { exact: true });
    await expect(pushToLabel).toBeVisible();
    console.log("Push to section visible.");

    const roles = [
      "super_admin", "admin", "manager", "technician", 
      "dispatcher", "sales", "billing", "read_only"
    ];

    for (const role of roles) {
      const checkbox = page.getByTestId(`ann-create-push-role-${role}`);
      await expect(checkbox).toBeVisible();
      await expect(checkbox).toHaveAttribute("aria-checked", "true");
    }
    console.log("All 8 roles checked by default.");

    // 8. Select target roles "admin" and "manager" only in the "Target audience" section.
    console.log("Selecting target audience: admin, manager");
    await page.getByText("Admin", { exact: true }).first().click();
    await page.getByText("Manager", { exact: true }).first().click();

    // 9. Verify the "Push to" picker now shows only admin + manager (clamped) and both are checked.
    console.log("Verifying clamped push roles...");
    await expect(page.getByTestId("ann-create-push-role-admin")).toBeVisible();
    await expect(page.getByTestId("ann-create-push-role-manager")).toBeVisible();
    await expect(page.getByTestId("ann-create-push-role-super_admin")).not.toBeVisible();
    
    await expect(page.getByTestId("ann-create-push-role-admin")).toHaveAttribute("aria-checked", "true");
    await expect(page.getByTestId("ann-create-push-role-manager")).toHaveAttribute("aria-checked", "true");

    // 10. Uncheck "manager" in "Push to" so only admin remains.
    console.log("Unchecking manager in push roles...");
    await page.getByTestId("ann-create-push-role-manager").click();
    await expect(page.getByTestId("ann-create-push-role-manager")).toHaveAttribute("aria-checked", "false");
    await expect(page.getByTestId("ann-create-push-role-admin")).toHaveAttribute("aria-checked", "true");

    // 11. Click "Publish" and verify a success toast appears and the announcement shows up in the list.
    console.log("Publishing...");
    await page.getByRole("button", { name: "Publish", exact: true }).click();
    
    await expect(page.getByText("Announcement published")).toBeVisible();
    await expect(page.getByText("Push Test Announcement")).toBeVisible();
    console.log("Published and visible in list.");

    // 12. Reload and verify the announcement persisted.
    console.log("Reloading...");
    await page.reload();
    await expect(page.getByText("Push Test Announcement")).toBeVisible({ timeout: 30000 });
    console.log("Test finished successfully.");
  });
});
