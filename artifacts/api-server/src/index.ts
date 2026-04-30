import app from "./app";
import { logger } from "./lib/logger";
import {
  NOTIFICATION_SWEEP_INTERVAL_MS,
  bootstrap,
  runDueRecurringRules,
  runNotificationSweeps,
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
    setInterval(() => {
      void runDueRecurringRules();
    }, RECURRING_TICK_MS).unref();

    void runNotificationSweeps();
    setInterval(() => {
      void runNotificationSweeps();
    }, NOTIFICATION_SWEEP_MS).unref();
  });
});
