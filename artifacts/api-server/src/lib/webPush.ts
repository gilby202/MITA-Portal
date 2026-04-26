import webpush, { type PushSubscription as WebPushSubscription, type SendResult } from "web-push";
import { pool } from "@workspace/db";
import { logger } from "./logger";

/**
 * VAPID identity for the server. Loaded once at startup.
 *
 * Resolution order:
 *   1. `VAPID_PUBLIC_KEY` + `VAPID_PRIVATE_KEY` env vars (preferred for prod
 *      where the operator wants to manage them as platform secrets).
 *   2. Auto-generated and persisted into `app_settings` so a fresh
 *      development install bootstraps without manual setup.
 *
 * `subject` is the `mailto:` (or `https:`) URI included in every signed VAPID
 * JWT so push services can contact us about abuse. Defaults to a generic
 * mailto so dev installs work out of the box; can be overridden with
 * `VAPID_SUBJECT`.
 */
type VapidConfig = { publicKey: string; privateKey: string; subject: string };

let cached: VapidConfig | null = null;
let initPromise: Promise<VapidConfig | null> | null = null;
let configuredFlag = false;

const APP_SETTINGS_KEY_PUBLIC = "vapid_public_key";
const APP_SETTINGS_KEY_PRIVATE = "vapid_private_key";

function envSubject(): string {
  const raw = process.env["VAPID_SUBJECT"];
  if (raw && (raw.startsWith("mailto:") || raw.startsWith("https://"))) return raw;
  return "mailto:notifications@my-it-assistance.local";
}

async function readSetting(key: string): Promise<string | null> {
  try {
    const r = await pool.query<{ value: string | null }>("select value from app_settings where key = $1", [key]);
    return r.rows[0]?.value ?? null;
  } catch (err) {
    logger.warn({ err, key }, "webPush.readSetting failed");
    return null;
  }
}

async function writeSetting(key: string, value: string): Promise<void> {
  await pool.query(
    `insert into app_settings (key, value, updated_at) values ($1, $2, now())
     on conflict (key) do update set value = excluded.value, updated_at = now()`,
    [key, value],
  );
}

async function ensureAppSettingsTable(): Promise<void> {
  await pool.query(`create table if not exists app_settings (
    key text primary key,
    value text,
    updated_at timestamptz not null default now()
  )`);
}

async function loadVapidInner(): Promise<VapidConfig | null> {
  const envPub = process.env["VAPID_PUBLIC_KEY"];
  const envPriv = process.env["VAPID_PRIVATE_KEY"];
  if (envPub && envPriv) {
    return { publicKey: envPub, privateKey: envPriv, subject: envSubject() };
  }

  // Production posture: env-managed secrets are strongly preferred. The DB
  // bootstrap path below is a development convenience so a fresh install Just
  // Works — in production the operator should provide VAPID_PUBLIC_KEY and
  // VAPID_PRIVATE_KEY so the secret can be rotated without touching the db.
  if (process.env["NODE_ENV"] === "production") {
    logger.warn(
      {},
      "webPush: VAPID_PUBLIC_KEY/VAPID_PRIVATE_KEY env vars are not set; falling back to DB-stored keys. Set them as platform secrets for production-grade rotation.",
    );
  }

  try {
    await ensureAppSettingsTable();
    const storedPub = await readSetting(APP_SETTINGS_KEY_PUBLIC);
    const storedPriv = await readSetting(APP_SETTINGS_KEY_PRIVATE);
    if (storedPub && storedPriv) {
      return { publicKey: storedPub, privateKey: storedPriv, subject: envSubject() };
    }
    // Bootstrap: generate fresh keys and persist them so subsequent boots reuse
    // them. This is safe because the keys are server-only secrets stored in a
    // db row that is never exposed via any API.
    const generated = webpush.generateVAPIDKeys();
    await writeSetting(APP_SETTINGS_KEY_PUBLIC, generated.publicKey);
    await writeSetting(APP_SETTINGS_KEY_PRIVATE, generated.privateKey);
    logger.info({}, "webPush: generated and stored fresh VAPID key pair");
    return { publicKey: generated.publicKey, privateKey: generated.privateKey, subject: envSubject() };
  } catch (err) {
    logger.error({ err }, "webPush.loadVapid failed; push will be disabled");
    return null;
  }
}

/**
 * Load (and cache) the VAPID config used to sign Web Push messages. Returns
 * `null` if no keys are available and bootstrapping failed (e.g. db is down
 * during cold start) — callers should treat that as "push not configured".
 *
 * On failure we *clear* `initPromise` so the next caller retries. Otherwise
 * a transient startup failure (e.g. db not yet reachable) would leave push
 * permanently disabled until the process restarts.
 */
export async function loadVapid(): Promise<VapidConfig | null> {
  if (cached) return cached;
  if (!initPromise) {
    initPromise = loadVapidInner()
      .then((cfg) => {
        if (cfg) {
          cached = cfg;
          configuredFlag = true;
          webpush.setVapidDetails(cfg.subject, cfg.publicKey, cfg.privateKey);
        } else {
          // Allow the next call to retry instead of caching the null result.
          initPromise = null;
        }
        return cfg;
      })
      .catch((err) => {
        initPromise = null;
        logger.error({ err }, "webPush.loadVapid threw; will retry on next call");
        return null;
      });
  }
  return initPromise;
}

export function getCachedVapidPublicKey(): string | null {
  return cached?.publicKey ?? null;
}

export function isPushConfigured(): boolean {
  return configuredFlag;
}

/**
 * Allowlist of hostnames operated by real Web Push services. We only ever
 * accept subscription endpoints whose host matches one of these patterns —
 * otherwise an authenticated user could register an arbitrary URL and have
 * the server make outbound HTTP requests to it (SSRF) every time a
 * notification or test push fires.
 *
 * Each entry is either an exact hostname, a leading wildcard (`*.example.com`),
 * or a suffix match. New push backends are rare; extend this list deliberately.
 */
const PUSH_ENDPOINT_HOST_ALLOWLIST: Array<RegExp> = [
  /^fcm\.googleapis\.com$/, // Chrome / Edge / Android
  /^updates\.push\.services\.mozilla\.com$/, // Firefox
  /^(.+\.)?notify\.windows\.com$/, // Windows / older Edge
  /^web\.push\.apple\.com$/, // Safari / iOS PWA
  /^push\.apple\.com$/, // APNS
];

/**
 * Validate a Web Push subscription endpoint URL before we ever store or call
 * it. Rejects non-https schemes, malformed URLs, and any host not on our
 * allowlist of real Web Push backends. Throwing here turns subscription
 * creation into a 4xx instead of letting the bad endpoint reach `sendOne`.
 */
export function validatePushEndpoint(endpoint: string): void {
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    throw new Error("Push endpoint is not a valid URL.");
  }
  if (url.protocol !== "https:") {
    throw new Error("Push endpoint must use HTTPS.");
  }
  // Disallow embedded credentials, which the URL parser would forward.
  if (url.username || url.password) {
    throw new Error("Push endpoint must not contain credentials.");
  }
  const host = url.hostname.toLowerCase();
  const allowed = PUSH_ENDPOINT_HOST_ALLOWLIST.some((re) => re.test(host));
  if (!allowed) {
    throw new Error(`Push endpoint host "${host}" is not an allowed Web Push backend.`);
  }
}

export type StoredSubscription = {
  id: string;
  endpoint: string;
  p256dh: string;
  auth: string;
};

export type WebPushPayload = {
  title: string;
  body: string;
  /** Path within the app the SW should focus on click; absolute or relative. */
  url?: string | null;
  /** Used for SW dedupe + replace. */
  tag?: string | null;
  icon?: string | null;
  badge?: string | null;
  data?: Record<string, unknown>;
};

export type SendOutcome =
  | { ok: true; statusCode?: number }
  | { ok: false; statusCode?: number; gone: boolean; message: string };

/**
 * Send a single Web Push and translate the raw web-push response into a
 * compact outcome the caller can act on. Errors are not thrown; instead we
 * return `gone: true` for 404/410 so the caller can delete the subscription.
 */
export async function sendOne(sub: StoredSubscription, payload: WebPushPayload): Promise<SendOutcome> {
  const cfg = await loadVapid();
  if (!cfg) return { ok: false, gone: false, message: "vapid_not_configured" };

  const wp: WebPushSubscription = {
    endpoint: sub.endpoint,
    keys: { p256dh: sub.p256dh, auth: sub.auth },
  };
  try {
    const result: SendResult = await webpush.sendNotification(wp, JSON.stringify(payload), {
      TTL: 60 * 60 * 24, // 24h - keep until next time the device wakes up
      urgency: "high",
    });
    return { ok: true, statusCode: result.statusCode };
  } catch (err: unknown) {
    const status = (err as { statusCode?: number })?.statusCode;
    const message = err instanceof Error ? err.message : String(err);
    const gone = status === 404 || status === 410;
    return { ok: false, statusCode: status, gone, message };
  }
}

/**
 * Send the same payload to every active subscription belonging to a user.
 * Returns counts plus the ids of any subscriptions removed because the push
 * service reported them gone. Safe to call when push isn't configured (it
 * will return zeroes after a single warn-level log).
 */
export async function sendWebPush(
  userId: string,
  payload: WebPushPayload,
): Promise<{ sent: number; failed: number; removed: number; removedIds: string[] }> {
  const cfg = await loadVapid();
  if (!cfg) return { sent: 0, failed: 0, removed: 0, removedIds: [] };

  const subs = await pool.query<StoredSubscription>(
    "select id, endpoint, p256dh, auth from push_subscriptions where user_id = $1",
    [userId],
  );
  if (subs.rows.length === 0) return { sent: 0, failed: 0, removed: 0, removedIds: [] };

  let sent = 0;
  let failed = 0;
  const removedIds: string[] = [];

  await Promise.all(
    subs.rows.map(async (sub) => {
      const outcome = await sendOne(sub, payload);
      if (outcome.ok) {
        sent += 1;
        try {
          await pool.query(
            "update push_subscriptions set last_success_at = now(), last_seen_at = now(), failure_count = 0, last_error_at = null, last_error_message = null where id = $1",
            [sub.id],
          );
        } catch {
          /* best-effort */
        }
        return;
      }
      failed += 1;
      if (outcome.gone) {
        removedIds.push(sub.id);
        try {
          await pool.query("delete from push_subscriptions where id = $1", [sub.id]);
        } catch (delErr) {
          logger.warn({ delErr, subId: sub.id }, "webPush: failed to delete dead subscription");
        }
        return;
      }
      try {
        await pool.query(
          `update push_subscriptions
              set failure_count = failure_count + 1,
                  last_error_at = now(),
                  last_error_message = $2
            where id = $1`,
          [sub.id, outcome.message.slice(0, 500)],
        );
      } catch {
        /* best-effort */
      }
    }),
  );

  return { sent, failed, removed: removedIds.length, removedIds };
}
