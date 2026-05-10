import { createContext, useContext, useEffect, useRef, useState } from "react";
import { useLocation } from "wouter";
import { useAuth } from "@clerk/react";
import { useQueryClient } from "@tanstack/react-query";
import {
  getListNotificationsQueryKey,
  getGetUnreadNotificationCountQueryKey,
  getGetDashboardQueryKey,
  getListAdminTimesheetsQueryKey,
  useGetSession,
  type Notification as ApiNotification,
} from "@workspace/api-client-react";
import { CheckCircle2, AlertCircle, Info, Megaphone } from "lucide-react";
import { useToast } from "@/hooks/use-toast";
import { ToastAction } from "@/components/ui/toast";

const apiBase = "/api";
// Reconnect with capped exponential backoff so transient outages don't
// stampede the server on resume.
const BASE_RECONNECT_MS = 1_000;
const MAX_RECONNECT_MS = 30_000;
// How long the channel must be down before we surface the "stale" indicator.
// Below this we stay silent so brief blips (network hiccup, fast restart)
// don't flicker badges in front of the user.
const STALE_THRESHOLD_MS = 5_000;
// How long to keep the green "recovered" pulse on after a successful
// reconnect, so users actually notice the channel came back.
const RECOVERED_FLASH_MS = 3_000;

function iconFor(type: string) {
  if (type === "alert") return <AlertCircle className="h-4 w-4 text-destructive" />;
  if (type === "success") return <CheckCircle2 className="h-4 w-4 text-green-500" />;
  if (type === "announcement") return <Megaphone className="h-4 w-4 text-primary" />;
  return <Info className="h-4 w-4 text-primary" />;
}

/**
 * Connection state machine for the SSE channel:
 *   - "connected":    a `hello` event has been received on the current
 *                     EventSource and we have not seen `onerror` since.
 *   - "reconnecting": the EventSource hit `onerror` (or has not yet emitted
 *                     `hello` after a forced reopen) and we are inside the
 *                     backoff/retry loop.
 *
 * The `indicator` is what the UI should *show* — it lags `status` by
 * `STALE_THRESHOLD_MS` so brief blips do not flash a warning at the user.
 *   - "none":      nothing visible
 *   - "stale":     channel has been down for >5s, show calm warning
 *   - "recovered": channel just came back from a stale state, show a brief
 *                  positive confirmation, then fall back to "none"
 */
export type NotificationsLiveStatus = "connected" | "reconnecting";
export type NotificationsLiveIndicator = "none" | "stale" | "recovered";

interface NotificationsRealtimeContextValue {
  status: NotificationsLiveStatus;
  indicator: NotificationsLiveIndicator;
}

const NotificationsRealtimeContext =
  createContext<NotificationsRealtimeContextValue>({
    status: "connected",
    indicator: "none",
  });

/**
 * Read the current realtime channel status from anywhere inside the
 * `NotificationsRealtimeProvider`. Components outside the provider get the
 * default ("connected" / "none") so they degrade silently.
 */
export function useNotificationsRealtimeStatus(): NotificationsRealtimeContextValue {
  return useContext(NotificationsRealtimeContext);
}

/**
 * Subscribes to the server-sent-events notification stream for the current
 * portal user. On each `notification.created` event we:
 *   - invalidate the notifications list, unread count, and dashboard queries
 *     so every open surface (bell badge, list page, dashboard widget) reflects
 *     the new state without polling, and
 *   - surface a toast with title/body, a category icon, and a click-through
 *     link if the notification carries one.
 *
 * On `notification.read` we invalidate the same queries so marking-as-read in
 * one tab updates the badge in every other tab.
 *
 * Reconnects use capped exponential backoff. The `since` query param replays
 * notifications that arrived while the connection was down so nothing is
 * missed across reconnects.
 *
 * The provider also publishes a calm live-status indicator (see
 * `useNotificationsRealtimeStatus`) so surfaces like the bell can show users
 * when realtime hiccups and when it recovers — without noisy toasts.
 */
export function NotificationsRealtimeProvider({
  children,
}: {
  children?: React.ReactNode;
}) {
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const [, setLocation] = useLocation();
  const { data: session } = useGetSession();
  const { getToken } = useAuth();
  const userId = session?.user?.id ?? null;

  // Keep getToken in a ref so the effect below doesn't restart on every
  // render (Clerk returns a new function reference each time) — restarting
  // would tear down and rebuild the EventSource constantly and never let
  // it reach the "connected" state.
  const getTokenRef = useRef(getToken);
  useEffect(() => { getTokenRef.current = getToken; }, [getToken]);

  const lastEventAtRef = useRef<string | null>(null);
  const reconnectAttemptsRef = useRef(0);
  const reconnectTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const closedRef = useRef(false);
  const sourceRef = useRef<EventSource | null>(null);

  const [status, setStatus] = useState<NotificationsLiveStatus>("connected");
  const [indicator, setIndicator] = useState<NotificationsLiveIndicator>("none");

  useEffect(() => {
    if (!userId) return;
    if (typeof window === "undefined" || typeof EventSource === "undefined") return;

    closedRef.current = false;
    // We're entering the (re)connect loop. Until the server emits `hello`
    // we don't actually have a live channel, so reflect that semantically.
    // The visible indicator is debounced by 5s, so a fast cold start
    // (which is the common case) never shows anything.
    setStatus("reconnecting");

    const invalidateAll = () => {
      queryClient.invalidateQueries({ queryKey: getListNotificationsQueryKey() });
      queryClient.invalidateQueries({ queryKey: getGetUnreadNotificationCountQueryKey() });
      queryClient.invalidateQueries({ queryKey: getGetDashboardQueryKey() });
    };

    const connect = async () => {
      // EventSource cannot set custom headers, so we cannot attach the
      // `Authorization: Bearer <token>` header that customFetch uses on every
      // other API call. Without auth the server returns 401 and the channel
      // would loop forever in "reconnecting". Pass the token (and the saved
      // company code) as query params; the server promotes them back to the
      // expected headers before the auth middleware runs.
      let token: string | null = null;
      try {
        token = await getTokenRef.current();
      } catch {
        /* ignore — fall through; server will 401 and we'll retry */
      }
      if (closedRef.current) return;

      const companyCode =
        typeof window !== "undefined"
          ? window.localStorage.getItem("portalCompanyCode")
          : null;

      const params = new URLSearchParams();
      if (lastEventAtRef.current) params.set("since", lastEventAtRef.current);
      if (token) params.set("token", token);
      if (companyCode) params.set("companyCode", companyCode);
      const qs = params.toString();
      const url = qs
        ? `${apiBase}/notifications/stream?${qs}`
        : `${apiBase}/notifications/stream`;

      const source = new EventSource(url, { withCredentials: true });
      sourceRef.current = source;

      source.addEventListener("hello", () => {
        reconnectAttemptsRef.current = 0;
        // The server has accepted the (re)connection — flip the public live
        // status back to "connected" so the indicator can clear / flash.
        setStatus("connected");
        // On every (re)connect, force an authoritative refetch of the
        // notifications list, unread count, and dashboard. The `?since=`
        // replay only covers `notification.created` rows; read-state
        // changes that happened while we were disconnected would
        // otherwise be missed until the next poll.
        invalidateAll();
      });

      source.addEventListener("notification.created", (event) => {
        try {
          const notif = JSON.parse((event as MessageEvent).data) as ApiNotification;
          if (notif.createdAt) lastEventAtRef.current = notif.createdAt;
          invalidateAll();
          // Mirror server-side clock-in events into the admin "Currently
          // clocked in" panel so opted-in managers see new rows the instant
          // the notification fires (no 10s polling wait).
          if (notif.category === "time_clock.clocked_in") {
            queryClient.invalidateQueries({
              predicate: (q) => {
                const k = q.queryKey?.[0];
                return typeof k === "string"
                  && k.startsWith(getListAdminTimesheetsQueryKey()[0] as string);
              },
            });
          }
          const link = notif.link;
          toast({
            title: (
              <span className="flex items-center gap-2">
                {iconFor(notif.type)}
                <span>{notif.title}</span>
              </span>
            ),
            description: notif.body,
            action: link ? (
              <ToastAction
                altText="View"
                onClick={() => setLocation(link)}
                data-testid="toast-notification-view"
              >
                View
              </ToastAction>
            ) : undefined,
          });
        } catch {
          /* ignore malformed events */
        }
      });

      source.addEventListener("notification.read", () => {
        invalidateAll();
      });

      source.onerror = () => {
        // EventSource will retry on its own, but Chrome's exponential backoff
        // is fairly aggressive — close and schedule a manual reconnect with
        // our own backoff so we can also include the `since` cursor.
        try { source.close(); } catch { /* ignore */ }
        if (sourceRef.current === source) sourceRef.current = null;
        if (closedRef.current) return;

        // Surface to the UI that the channel is no longer live. The visible
        // indicator is debounced separately so brief blips stay silent.
        setStatus("reconnecting");

        const attempt = reconnectAttemptsRef.current++;
        const delay = Math.min(BASE_RECONNECT_MS * 2 ** attempt, MAX_RECONNECT_MS);
        reconnectTimerRef.current = setTimeout(connect, delay);
      };
    };

    connect();

    return () => {
      closedRef.current = true;
      if (reconnectTimerRef.current) {
        clearTimeout(reconnectTimerRef.current);
        reconnectTimerRef.current = null;
      }
      if (sourceRef.current) {
        try { sourceRef.current.close(); } catch { /* ignore */ }
        sourceRef.current = null;
      }
      // Reset to the neutral default so a logout (or userId change) doesn't
      // leave the indicator effect latched on a stale "reconnecting" — that
      // would eventually flip the dot to amber for a user who isn't even
      // connected to the channel.
      setStatus("connected");
      setIndicator("none");
    };
  }, [userId, queryClient, toast, setLocation]);

  // Drive the visible indicator off `status`. We intentionally only depend on
  // `status` so each transition starts a fresh debounce/flash window — the
  // current `indicator` value is read inside the updater to avoid restarting
  // the timer every time it changes.
  useEffect(() => {
    if (status === "reconnecting") {
      // Don't immediately scream "disconnected" — most blips resolve in
      // under a second. Only show the calm indicator after >5s.
      const t = setTimeout(() => setIndicator("stale"), STALE_THRESHOLD_MS);
      return () => clearTimeout(t);
    }
    // status === "connected"
    setIndicator((prev) => (prev === "stale" ? "recovered" : prev));
    // If we were stale (or already flashing recovered), schedule the
    // indicator back to "none" after the recovered flash window. If we were
    // already "none" this is a harmless no-op.
    const t = setTimeout(() => {
      setIndicator((prev) => (prev === "recovered" ? "none" : prev));
    }, RECOVERED_FLASH_MS);
    return () => clearTimeout(t);
  }, [status]);

  return (
    <NotificationsRealtimeContext.Provider value={{ status, indicator }}>
      {children}
    </NotificationsRealtimeContext.Provider>
  );
}
