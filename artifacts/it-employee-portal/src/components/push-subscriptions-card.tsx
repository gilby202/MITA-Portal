import { useEffect, useMemo, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  useGetPushVapidPublicKey,
  useListPushSubscriptions,
  useCreatePushSubscription,
  useDeletePushSubscription,
  useSendPushTest,
  getListPushSubscriptionsQueryKey,
} from "@workspace/api-client-react";
import type { PushSubscription as PushSubscriptionDTO } from "@workspace/api-client-react";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { BellOff, Loader2, Send, Trash2, AlertTriangle, Info, Bell } from "lucide-react";
import { useToast } from "@/hooks/use-toast";
import { useDateFormat } from "@/hooks/use-date-format";
import { formatDate as libFmtDate, DEFAULT_DATE_TIME_FORMAT, type DateTimeFormatSettings } from "@/lib/date-format";

/** Convert the URL-safe base64 VAPID public key into the Uint8Array PushManager wants. */
function urlBase64ToUint8Array(base64String: string): Uint8Array {
  const padding = "=".repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, "+").replace(/_/g, "/");
  const rawData = atob(base64);
  const out = new Uint8Array(rawData.length);
  for (let i = 0; i < rawData.length; i += 1) out[i] = rawData.charCodeAt(i);
  return out;
}

function arrayBufferToBase64(buffer: ArrayBuffer | null | undefined): string {
  if (!buffer) return "";
  const bytes = new Uint8Array(buffer);
  let binary = "";
  for (let i = 0; i < bytes.byteLength; i += 1) binary += String.fromCharCode(bytes[i]!);
  return btoa(binary);
}

type Support =
  | { ok: true }
  | { ok: false; reason: string };

function detectSupport(): Support {
  if (typeof window === "undefined") return { ok: false, reason: "Not in browser" };
  if (!("serviceWorker" in navigator)) {
    return { ok: false, reason: "Service workers are not supported in this browser." };
  }
  if (!("PushManager" in window)) {
    return { ok: false, reason: "Push messaging is not supported in this browser." };
  }
  if (!("Notification" in window)) {
    return { ok: false, reason: "Notifications are not supported in this browser." };
  }
  return { ok: true };
}

function isSafariLike(): boolean {
  const ua = typeof navigator === "undefined" ? "" : navigator.userAgent;
  return /Safari/.test(ua) && !/Chrome|Chromium|Edg|OPR/.test(ua);
}

function shortLabel(userAgent: string | null | undefined): string {
  if (!userAgent) return "Unknown browser";
  if (/Edg\//.test(userAgent)) return "Microsoft Edge";
  if (/Firefox\//.test(userAgent)) return "Firefox";
  if (/Chrome\//.test(userAgent)) return "Chrome";
  if (/Safari\//.test(userAgent)) return "Safari";
  return userAgent.slice(0, 60);
}

function formatRelative(iso: string | null | undefined, fmt: DateTimeFormatSettings = DEFAULT_DATE_TIME_FORMAT): string {
  if (!iso) return "—";
  const t = new Date(iso).getTime();
  if (Number.isNaN(t)) return "—";
  const diffMs = Date.now() - t;
  const sec = Math.round(diffMs / 1000);
  if (sec < 60) return "just now";
  const min = Math.round(sec / 60);
  if (min < 60) return `${min}m ago`;
  const hr = Math.round(min / 60);
  if (hr < 24) return `${hr}h ago`;
  const day = Math.round(hr / 24);
  if (day < 30) return `${day}d ago`;
  return libFmtDate(new Date(iso), fmt);
}

const SW_PATH = `${import.meta.env.BASE_URL}sw.js`;
const SW_SCOPE = import.meta.env.BASE_URL;

export function PushSubscriptionsCard() {
  const { fmt } = useDateFormat();
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const support = useMemo(() => detectSupport(), []);
  const safariNote = useMemo(() => isSafariLike(), []);

  const vapidQuery = useGetPushVapidPublicKey({
    query: { enabled: support.ok },
  });
  const listQuery = useListPushSubscriptions({
    query: { enabled: support.ok },
  });
  const createMutation = useCreatePushSubscription();
  const deleteMutation = useDeletePushSubscription();
  const testMutation = useSendPushTest();

  const [permission, setPermission] = useState<NotificationPermission | "unsupported">(
    typeof Notification === "undefined" ? "unsupported" : Notification.permission,
  );
  const [currentEndpoint, setCurrentEndpoint] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Read the existing subscription on this device (if any) so we can highlight
  // the matching server-side row and let the user disable from this device
  // without juggling endpoint strings.
  useEffect(() => {
    if (!support.ok) return;
    let cancelled = false;
    (async () => {
      try {
        const reg = await navigator.serviceWorker.getRegistration(SW_SCOPE);
        if (!reg) return;
        const sub = await reg.pushManager.getSubscription();
        if (!cancelled) setCurrentEndpoint(sub?.endpoint ?? null);
      } catch {
        /* ignore */
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [support.ok]);

  const subscriptions: PushSubscriptionDTO[] = listQuery.data ?? [];
  const isCurrentlySubscribed = !!currentEndpoint && subscriptions.some((s) => s.endpoint === currentEndpoint);

  async function ensureRegistration(): Promise<ServiceWorkerRegistration> {
    const existing = await navigator.serviceWorker.getRegistration(SW_SCOPE);
    if (existing) return existing;
    return navigator.serviceWorker.register(SW_PATH, { scope: SW_SCOPE });
  }

  async function handleEnable() {
    setError(null);
    if (!support.ok) {
      setError(support.reason);
      return;
    }
    if (!vapidQuery.data?.configured || !vapidQuery.data.publicKey) {
      setError("Push is not configured on the server yet.");
      return;
    }
    setBusy(true);
    try {
      const perm = await Notification.requestPermission();
      setPermission(perm);
      if (perm !== "granted") {
        setError("Notifications were blocked. Update your browser site settings to allow them.");
        return;
      }
      const reg = await ensureRegistration();
      // If the SW just installed, wait for it to be ready so subscribe() works.
      await navigator.serviceWorker.ready;
      const existingSub = await reg.pushManager.getSubscription();
      const sub =
        existingSub ??
        (await reg.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: urlBase64ToUint8Array(vapidQuery.data.publicKey) as BufferSource,
        }));
      const json = sub.toJSON();
      const p256dh = json.keys?.p256dh ?? arrayBufferToBase64(sub.getKey("p256dh"));
      const auth = json.keys?.auth ?? arrayBufferToBase64(sub.getKey("auth"));
      if (!p256dh || !auth) {
        throw new Error("Browser did not return push keys.");
      }
      await createMutation.mutateAsync({
        data: {
          endpoint: sub.endpoint,
          keys: { p256dh, auth },
          userAgent: navigator.userAgent,
          label: shortLabel(navigator.userAgent),
        },
      });
      setCurrentEndpoint(sub.endpoint);
      await queryClient.invalidateQueries({ queryKey: getListPushSubscriptionsQueryKey() });
      toast({ title: "Browser push enabled", description: "We'll notify this device for the channels you allow." });
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Could not enable push notifications.";
      setError(msg);
      toast({ variant: "destructive", title: "Could not enable push", description: msg });
    } finally {
      setBusy(false);
    }
  }

  async function handleDisableThisDevice() {
    if (!support.ok) return;
    setBusy(true);
    setError(null);
    try {
      const reg = await navigator.serviceWorker.getRegistration(SW_SCOPE);
      const sub = reg ? await reg.pushManager.getSubscription() : null;
      const endpoint = sub?.endpoint ?? currentEndpoint;
      if (sub) {
        await sub.unsubscribe();
      }
      const match = subscriptions.find((s) => s.endpoint === endpoint);
      if (match) {
        await deleteMutation.mutateAsync({ id: match.id });
      }
      setCurrentEndpoint(null);
      await queryClient.invalidateQueries({ queryKey: getListPushSubscriptionsQueryKey() });
      toast({ title: "Push disabled on this device" });
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Could not disable push.";
      setError(msg);
      toast({ variant: "destructive", title: "Could not disable push", description: msg });
    } finally {
      setBusy(false);
    }
  }

  async function handleRemove(sub: PushSubscriptionDTO) {
    setBusy(true);
    setError(null);
    try {
      await deleteMutation.mutateAsync({ id: sub.id });
      if (sub.endpoint === currentEndpoint) {
        const reg = await navigator.serviceWorker.getRegistration(SW_SCOPE);
        const local = reg ? await reg.pushManager.getSubscription() : null;
        if (local) await local.unsubscribe();
        setCurrentEndpoint(null);
      }
      await queryClient.invalidateQueries({ queryKey: getListPushSubscriptionsQueryKey() });
      toast({ title: "Device removed" });
    } catch (err) {
      toast({
        variant: "destructive",
        title: "Could not remove device",
        description: err instanceof Error ? err.message : "Unknown error",
      });
    } finally {
      setBusy(false);
    }
  }

  async function handleSendTest() {
    setError(null);
    try {
      const result = await testMutation.mutateAsync();
      if (result.sent === 0) {
        toast({
          variant: "destructive",
          title: "No active devices",
          description: "Enable push on at least one device first.",
        });
      } else {
        toast({
          title: "Test sent",
          description: `Delivered to ${result.sent} device${result.sent === 1 ? "" : "s"}.`,
        });
      }
    } catch (err) {
      toast({
        variant: "destructive",
        title: "Could not send test",
        description: err instanceof Error ? err.message : "Unknown error",
      });
    }
  }

  return (
    <Card data-testid="card-push-subscriptions">
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Bell className="h-5 w-5" /> Browser push devices
        </CardTitle>
        <CardDescription>
          Enable push to receive notifications even when the portal isn't focused. Each browser
          on each device is one subscription.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {!support.ok && (
          <div className="flex items-start gap-2 rounded-md border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900 dark:border-amber-900/50 dark:bg-amber-950/30 dark:text-amber-200" data-testid="text-push-unsupported">
            <AlertTriangle className="h-4 w-4 mt-0.5 shrink-0" />
            <div>
              {support.reason} Try Chrome, Edge, or Firefox on a desktop or Android device.
            </div>
          </div>
        )}

        {support.ok && safariNote && (
          <div className="flex items-start gap-2 rounded-md border border-blue-200 bg-blue-50 p-3 text-sm text-blue-900 dark:border-blue-900/50 dark:bg-blue-950/30 dark:text-blue-200">
            <Info className="h-4 w-4 mt-0.5 shrink-0" />
            <div>
              Safari supports browser push only after the portal is added to your home screen
              (iOS 16.4+) or installed as a web app on macOS. If enabling fails, try a Chromium
              browser instead.
            </div>
          </div>
        )}

        {support.ok && vapidQuery.data && !vapidQuery.data.configured && (
          <div className="flex items-start gap-2 rounded-md border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900 dark:border-amber-900/50 dark:bg-amber-950/30 dark:text-amber-200">
            <AlertTriangle className="h-4 w-4 mt-0.5 shrink-0" />
            <div>Push delivery is not configured on the server yet. Ask an administrator to set it up.</div>
          </div>
        )}

        {support.ok && permission === "denied" && (
          <div className="flex items-start gap-2 rounded-md border border-red-200 bg-red-50 p-3 text-sm text-red-900 dark:border-red-900/50 dark:bg-red-950/30 dark:text-red-200" data-testid="text-push-denied">
            <BellOff className="h-4 w-4 mt-0.5 shrink-0" />
            <div>
              Notifications are blocked for this site. Open your browser's site settings to allow
              them, then return here to enable push.
            </div>
          </div>
        )}

        {error && (
          <div className="rounded-md border border-destructive/50 bg-destructive/10 p-3 text-sm text-destructive" data-testid="text-push-error">
            {error}
          </div>
        )}

        <div className="flex flex-wrap gap-2">
          {!isCurrentlySubscribed ? (
            <Button
              onClick={handleEnable}
              disabled={
                !support.ok ||
                busy ||
                permission === "denied" ||
                vapidQuery.isLoading ||
                vapidQuery.data?.configured === false
              }
              data-testid="button-enable-push"
            >
              {busy ? <Loader2 className="h-4 w-4 mr-2 animate-spin" /> : <Bell className="h-4 w-4 mr-2" />}
              Enable on this device
            </Button>
          ) : (
            <Button
              variant="outline"
              onClick={handleDisableThisDevice}
              disabled={busy}
              data-testid="button-disable-push"
            >
              {busy ? <Loader2 className="h-4 w-4 mr-2 animate-spin" /> : <BellOff className="h-4 w-4 mr-2" />}
              Disable on this device
            </Button>
          )}
          <Button
            variant="outline"
            onClick={handleSendTest}
            disabled={!support.ok || subscriptions.length === 0 || testMutation.isPending}
            data-testid="button-send-push-test"
          >
            {testMutation.isPending ? (
              <Loader2 className="h-4 w-4 mr-2 animate-spin" />
            ) : (
              <Send className="h-4 w-4 mr-2" />
            )}
            Send test
          </Button>
        </div>

        <div className="space-y-2" data-testid="list-push-subscriptions">
          {listQuery.isLoading ? (
            <div className="text-xs text-gray-500">Loading devices…</div>
          ) : subscriptions.length === 0 ? (
            <div className="text-xs text-gray-500">No devices registered yet.</div>
          ) : (
            subscriptions.map((sub) => {
              const isCurrent = sub.endpoint === currentEndpoint;
              return (
                <div
                  key={sub.id}
                  className="flex items-center justify-between gap-3 rounded-md border border-gray-200 dark:border-gray-800 p-3"
                  data-testid={`row-push-${sub.id}`}
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-2 text-sm font-medium">
                      <span className="truncate">{sub.label || shortLabel(sub.userAgent)}</span>
                      {isCurrent && <Badge variant="secondary" className="text-xs">This device</Badge>}
                    </div>
                    <div className="text-xs text-gray-500">
                      Added {formatRelative(sub.createdAt, fmt)} · Last delivery {formatRelative(sub.lastSuccessAt, fmt)}
                      {sub.lastErrorAt && (
                        <span className="text-amber-600 dark:text-amber-400"> · Last error {formatRelative(sub.lastErrorAt, fmt)}</span>
                      )}
                    </div>
                  </div>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => handleRemove(sub)}
                    disabled={busy}
                    data-testid={`button-remove-push-${sub.id}`}
                  >
                    <Trash2 className="h-4 w-4" />
                  </Button>
                </div>
              );
            })
          )}
        </div>
      </CardContent>
    </Card>
  );
}
