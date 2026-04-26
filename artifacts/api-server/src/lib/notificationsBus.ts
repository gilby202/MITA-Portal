import { EventEmitter } from "node:events";
import type { Response } from "express";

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
  | "system";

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

type Client = { res: Response; userId: string };
const clients = new Set<Client>();

export function registerSseClient(userId: string, res: Response): () => void {
  const client: Client = { userId, res };
  clients.add(client);
  return () => {
    clients.delete(client);
  };
}

export function sseClientCount(userId?: string): number {
  if (!userId) return clients.size;
  let n = 0;
  for (const c of clients) if (c.userId === userId) n += 1;
  return n;
}

function writeEvent(res: Response, name: string, data: unknown) {
  try {
    res.write(`event: ${name}\n`);
    res.write(`data: ${JSON.stringify(data)}\n\n`);
  } catch {
    /* connection likely closed; cleanup happens via 'close' handler */
  }
}

// Fan out events from the bus to matching SSE clients.
subscribe((event) => {
  for (const client of clients) {
    if (client.userId !== event.userId) continue;
    if (event.kind === "notification.created") {
      writeEvent(client.res, "notification.created", event.notification);
    } else if (event.kind === "notification.read") {
      writeEvent(client.res, "notification.read", { id: event.id });
    }
  }
});
