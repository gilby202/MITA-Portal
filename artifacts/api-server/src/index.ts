// Load .env from the api-server package directory before any other module
// (notably @workspace/db) is imported — those modules read process.env at
// module-init time and will throw if vars are missing.
import "dotenv/config";

import app from "./app";
import { logger } from "./lib/logger";
import {
  NOTIFICATION_SWEEP_INTERVAL_MS,
  ACTIVITY_RETENTION_SWEEP_INTERVAL_MS,
  bootstrap,
  runDueRecurringRules,
  runDueReportSchedules,
  runNotificationSweeps,
  runActivityRetentionSweep,
} from "./routes/portal";

const RECURRING_TICK_MS = 60_000;
const NOTIFICATION_SWEEP_MS = NOTIFICATION_SWEEP_INTERVAL_MS;

const rawPort = process.env["PORT"];

if (!rawPort) {
  throw new Error(
    "PORT environment variable is required but was not provided.",
  );
}

const port = Number(rawPort);

if (Number.isNaN(port) || port <= 0) {
  throw new Error(`Invalid PORT value: "${rawPort}"`);
}

app.listen(port, (err) => {
  if (err) {
    logger.error({ err }, "Error listening on port");
    process.exit(1);
  }

  logger.info({ port }, "Server listening");

  // Bootstrap must complete before any withAdminContext/withTenantContext call
  // (e.g. from the sweeps below). It creates the portal_app DB role so that
  // RLS policies are actually enforced — postgres superuser bypasses RLS.
  void bootstrap().then(() => {
    void runDueRecurringRules();
    void runDueReportSchedules();
    setInterval(() => {
      void runDueRecurringRules();
      void runDueReportSchedules();
    }, RECURRING_TICK_MS).unref();

    void runNotificationSweeps();
    setInterval(() => {
      void runNotificationSweeps();
    }, NOTIFICATION_SWEEP_MS).unref();

    // Activity screenshot retention runs on a daily cadence. We don't run it
    // immediately on boot to avoid coupling app cold-start latency to a full
    // GCS-delete pass on bucketed older data.
    setInterval(() => {
      void runActivityRetentionSweep();
    }, ACTIVITY_RETENTION_SWEEP_INTERVAL_MS).unref();
  });
});
