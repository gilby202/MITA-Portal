/**
 * Notification fan-out smoke script.
 *
 * Inserts one notification per category against an existing user (the first
 * super_admin) and prints what was created. This lets us quickly verify that
 * every category in the closed taxonomy is accepted by `createNotification`,
 * passes Zod parsing, and lands in the notifications table with the right
 * fields and link routing.
 *
 * Run with: pnpm --filter @workspace/api-server exec tsx scripts/notification-smoke.ts
 */
import { pool } from "@workspace/db";
import { NOTIFICATION_CATEGORIES } from "../src/lib/notificationsBus";
import { createNotification } from "../src/routes/portal";

async function main() {
  const u = await pool.query<{ id: string; name: string }>(
    "select id, name from portal_users where role = 'super_admin' and status = 'active' limit 1",
  );
  const recipient = u.rows[0];
  if (!recipient) {
    console.error("No super_admin user found — seed the portal first.");
    process.exit(1);
  }
  console.log(`Smoking notification fan-out against ${recipient.name} (${recipient.id})`);

  for (const category of NOTIFICATION_CATEGORIES) {
    const [type, sub] = category.split(".");
    const created = await createNotification({
      recipients: { userId: recipient.id },
      category,
      title: `[smoke] ${category}`,
      body: `Smoke notification for category ${category}.`,
      type,
      entityType: type === "system" ? null : type,
      entityId: `smoke-${category}`,
      link: null,
    });
    const row = created[0];
    console.log(
      `  ${category.padEnd(24)} -> id=${row?.id} link=${row?.link ?? "(none)"} sub=${sub ?? ""}`,
    );
  }

  console.log("Done. Inspect with: select category, title, link from notifications where title like '[smoke]%';");
  await pool.end();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
