import { EventEmitter } from "node:events";
import type { Response } from "express";
import { logger } from "./logger";

export type NotificationCategory =
  | "ticket.assigned"
  | "ticket.updated"
  | "ticket.commented"
  | "ticket.resolved"
  | "task.assigned"
  | "task.completed"
  | "task.due_soon"
  | "task.overdue"
  | "announcement.new"
  | "announcement.updated"
  | "sop.updated"
  | "pto.updated"
  | "asset.assigned"
  | "mention"
  | "system"
  | "time_clock.clocked_in"
  | "badge.earned";

export const NOTIFICATION_CATEGORIES: readonly NotificationCategory[] = [
  "ticket.assigned",
  "ticket.updated",
  "ticket.commented",
  "ticket.resolved",
  "task.assigned",
  "task.completed",
  "task.due_soon",
  "task.overdue",
  "announcement.new",
  "announcement.updated",
  "sop.updated",
  "pto.updated",
  "asset.assigned",
  "mention",
  "system",
  "time_clock.clocked_in",
  "badge.earned",
];

export type NotificationPayload = {
  id: string;
  title: string;
  body: string;
  type: string;
  category: NotificationCategory;
  link: string | null;
  entityType: string | null;
  entityId: string | null;
  read: boolean;
  createdAt: string;
};

export type NotificationEvent =
  | { kind: "notification.created"; userId: string; notification: NotificationPayload }
  | { kind: "notification.read"; userId: string; id: string };

class Bus extends EventEmitter {}

const bus = new Bus();
bus.setMaxListeners(0);

export function publishNotificationCreated(userId: string, notification: NotificationPayload) {
  bus.emit("event", { kind: "notification.created", userId, notification });
}

export function publishNotificationRead(userId: string, id: string) {
  bus.emit("event", { kind: "notification.read", userId, id });
}

export function subscribe(listener: (event: NotificationEvent) => void): () => void {
  bus.on("event", listener);
  return () => bus.off("event", listener);
}

// ---------------------------------------------------------------------------
// SSE client registry
// ---------------------------------------------------------------------------
//
// Each open SSE connection holds an HTTP request socket (and the file
// descriptor behind it). One browser open in many tabs, or a runaway client,
// can quickly chew through Node's FD budget and slow per-event fan-out.
//
// Hardening applied here:
//   * Per-user cap (SSE_MAX_PER_USER, default 5). When the cap is hit, the
//     oldest connection for that user is force-closed before the new one is
//     accepted. Force-close calls the route's onForceClose callback so its
//     heartbeat interval is cleared and the response is ended cleanly.
//   * O(1) per-user lookup. A Map<userId, ordered-Set<Client>> keeps fan-out
//     proportional to interested clients instead of every open SSE socket.
//   * Periodic gauge log (every 60s while there are active clients) so ops
//     can spot leaks. The route handler also logs each register/evict with
//     the new total counts so a tail of the logs shows churn in real time.

const MAX_PER_USER = (() => {
  const v = Number(process.env.SSE_MAX_PER_USER ?? 5);
  return Number.isFinite(v) && v > 0 ? Math.trunc(v) : 5;
})();

type Client = {
  res: Response;
  userId: string;
  connectedAt: number;
  onForceClose: () => void;
  // De-dupe: ids of notifications already written to this socket (e.g. during
  // the ?since= replay). Live fan-out checks this before delivering a
  // notification.created event so the user can't receive the same payload
  // twice when a bus event interleaves with replay.
  deliveredIds: Set<string>;
};

// JS Sets preserve insertion order, so iterating gives us oldest-first which
// is exactly what we need to evict the oldest tab when the cap is hit.
const byUser = new Map<string, Set<Client>>();
let totalClients = 0;

export type RegisterResult = {
  unsubscribe: () => void;
  /** Record that a notification with this id has already been delivered to
   *  this client (e.g. via the replay path). Live fan-out will skip duplicates. */
  markDelivered: (id: string) => void;
  evictedOldestForUser: boolean;
  totalForUser: number;
  totalClients: number;
};

export function registerSseClient(
  userId: string,
  res: Response,
  onForceClose: () => void = () => {},
): RegisterResult {
  let evicted = false;
  // Evict oldest entries until there's room for the new one. We re-acquire
  // the bucket on every iteration because the evicted client's onForceClose
  // typically calls unsubscribe(), which deletes the bucket from byUser when
  // it becomes empty (relevant when MAX_PER_USER == 1).
  while (true) {
    const bucket = byUser.get(userId);
    if (!bucket || bucket.size < MAX_PER_USER) break;
    const oldest = bucket.values().next().value as Client | undefined;
    if (!oldest) break;
    bucket.delete(oldest);
    totalClients = Math.max(0, totalClients - 1);
    if (bucket.size === 0) byUser.delete(userId);
    evicted = true;
    try {
      oldest.onForceClose();
    } catch (err) {
      logger.warn({ err, userId }, "sse.force_close.error");
    }
  }

  // Always re-fetch (or create) the bucket after eviction — onForceClose may
  // have removed it from byUser via the unsubscribe path.
  let bucket = byUser.get(userId);
  if (!bucket) {
    bucket = new Set<Client>();
    byUser.set(userId, bucket);
  }

  const client: Client = {
    userId,
    res,
    connectedAt: Date.now(),
    onForceClose,
    deliveredIds: new Set<string>(),
  };
  bucket.add(client);
  totalClients += 1;

  return {
    unsubscribe: () => {
      const set = byUser.get(userId);
      if (!set) return;
      if (set.delete(client)) {
        totalClients = Math.max(0, totalClients - 1);
      }
      if (set.size === 0) byUser.delete(userId);
    },
    markDelivered: (id: string) => {
      client.deliveredIds.add(id);
    },
    evictedOldestForUser: evicted,
    totalForUser: bucket.size,
    totalClients,
  };
}

export function sseClientCount(userId?: string): number {
  if (!userId) return totalClients;
  return byUser.get(userId)?.size ?? 0;
}

export function sseMaxPerUser(): number {
  return MAX_PER_USER;
}

function writeEvent(client: Client, name: string, data: unknown): boolean {
  try {
    client.res.write(`event: ${name}\n`);
    client.res.write(`data: ${JSON.stringify(data)}\n\n`);
    return true;
  } catch {
    // Socket is dead but 'close' hasn't fired yet — force the route's cleanup
    // so we don't leak the heartbeat interval or the registry entry.
    try { client.onForceClose(); } catch { /* ignore */ }
    return false;
  }
}

// Fan out events from the bus to matching SSE clients.
subscribe((event) => {
  const bucket = byUser.get(event.userId);
  if (!bucket || bucket.size === 0) return;
  for (const client of bucket) {
    if (event.kind === "notification.created") {
      // Skip if this client already received this notification via the
      // ?since= replay path (covers the rare race when a bus event fires
      // mid-replay).
      if (client.deliveredIds.has(event.notification.id)) continue;
      if (writeEvent(client, "notification.created", event.notification)) {
        client.deliveredIds.add(event.notification.id);
      }
    } else if (event.kind === "notification.read") {
      writeEvent(client, "notification.read", { id: event.id });
    }
  }
});

// Periodic gauge so ops can graph/alert on active SSE sockets.
const METRICS_INTERVAL_MS = 60_000;
const metricsTimer = setInterval(() => {
  if (totalClients > 0) {
    logger.info(
      { total: totalClients, distinctUsers: byUser.size, maxPerUser: MAX_PER_USER },
      "sse.active.gauge",
    );
  }
}, METRICS_INTERVAL_MS);
metricsTimer.unref();
