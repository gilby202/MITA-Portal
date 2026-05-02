import { useState } from "react";
import { useLocation } from "wouter";
import { Bell, CheckCircle2, AlertCircle, Info, AtSign } from "lucide-react";
import { MentionText } from "@/components/mention-text";
import { formatDistanceToNow } from "date-fns";
import { useQueryClient } from "@tanstack/react-query";
import { useDateFormat } from "@/hooks/use-date-format";
import {
  useListNotifications,
  useMarkNotificationRead,
  useGetUnreadNotificationCount,
  getListNotificationsQueryKey,
  getGetUnreadNotificationCountQueryKey,
  getGetDashboardQueryKey,
} from "@workspace/api-client-react";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { useNotificationsRealtimeStatus } from "@/components/notifications-realtime-provider";
import { CollapsibleNotificationLegend } from "@/components/notification-legend";

function hrefForNotification(entityType?: string | null, entityId?: string | null): string | null {
  if (!entityType || !entityId) return null;
  switch (entityType) {
    case "ticket": return `/tickets/${entityId}`;
    case "task": return `/tasks`;
    case "announcement": return `/announcements`;
    case "client": return `/clients/${entityId}`;
    case "asset": return `/assets`;
    case "pto": return `/pto`;
    case "sop": return `/sops`;
    default: return null;
  }
}

function iconFor(type: string, category?: string) {
  if (category === "mention") return <AtSign className="h-4 w-4 text-primary" />;
  if (type === "alert") return <AlertCircle className="h-4 w-4 text-destructive" />;
  if (type === "success") return <CheckCircle2 className="h-4 w-4 text-green-500" />;
  return <Info className="h-4 w-4 text-primary" />;
}

export function NotificationsBell() {
  const { fmtDateTime } = useDateFormat();
  const [open, setOpen] = useState(false);
  const [, setLocation] = useLocation();
  const queryClient = useQueryClient();
  const { indicator: liveIndicator } = useNotificationsRealtimeStatus();

  const { data: unreadData } = useGetUnreadNotificationCount({
    query: {
      refetchOnWindowFocus: true,
      refetchOnMount: true,
      refetchInterval: 30_000,
      staleTime: 10_000,
    },
  });
  const unreadCount = unreadData?.count ?? 0;
  const unreadLabel = unreadCount > 99 ? "99+" : String(unreadCount);

  const { data: notifications, isLoading } = useListNotifications({
    query: { enabled: open },
  });
  const markReadMutation = useMarkNotificationRead();

  const invalidateAll = () => {
    queryClient.invalidateQueries({ queryKey: getListNotificationsQueryKey() });
    queryClient.invalidateQueries({ queryKey: getGetUnreadNotificationCountQueryKey() });
    queryClient.invalidateQueries({ queryKey: getGetDashboardQueryKey() });
  };

  const markRead = async (id: string) => {
    try {
      await markReadMutation.mutateAsync({ id });
    } finally {
      invalidateAll();
    }
  };

  const handleRowClick = async (notif: { id: string; read: boolean; entityType?: string | null; entityId?: string | null }) => {
    const href = hrefForNotification(notif.entityType, notif.entityId);
    if (!notif.read) {
      try { await markRead(notif.id); } catch { /* still navigate */ }
    }
    if (href) {
      setOpen(false);
      setLocation(href);
    }
  };

  const handleMarkAllRead = async () => {
    const unread = (notifications ?? []).filter(n => !n.read);
    if (unread.length === 0) return;
    await Promise.allSettled(unread.map(n => markReadMutation.mutateAsync({ id: n.id })));
    invalidateAll();
  };

  const recent = (notifications ?? []).slice(0, 8);

  const liveStatusLabel =
    liveIndicator === "stale"
      ? "Live updates paused — reconnecting"
      : liveIndicator === "recovered"
        ? "Live updates restored"
        : null;
  const bellAriaLabel = (() => {
    const base =
      unreadCount > 0 ? `Notifications, ${unreadCount} unread` : "Notifications";
    return liveStatusLabel ? `${base}. ${liveStatusLabel}` : base;
  })();

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          aria-label={bellAriaLabel}
          title={liveStatusLabel ?? undefined}
          data-testid="header-bell-trigger"
          className="relative"
        >
          <Bell className="h-5 w-5" />
          {unreadCount > 0 && (
            <span
              aria-hidden="true"
              data-testid="header-bell-badge"
              className="absolute -top-0.5 -right-0.5 min-w-[18px] h-[18px] px-1 rounded-full bg-red-600 text-white text-[10px] font-semibold leading-[18px] text-center ring-2 ring-white dark:ring-gray-950"
            >
              {unreadLabel}
            </span>
          )}
          {liveIndicator !== "none" && (
            <span
              aria-hidden="true"
              data-testid="header-bell-live-status"
              data-status={liveIndicator}
              className={`absolute -bottom-0.5 -right-0.5 h-2.5 w-2.5 rounded-full ring-2 ring-white dark:ring-gray-950 ${
                liveIndicator === "stale"
                  ? "bg-amber-500 animate-pulse"
                  : "bg-green-500"
              }`}
            />
          )}
          {liveStatusLabel && (
            <span role="status" aria-live="polite" className="sr-only">
              {liveStatusLabel}
            </span>
          )}
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        sideOffset={8}
        className="w-[360px] p-0"
        data-testid="header-bell-popover"
      >
        <div className="flex items-center justify-between px-4 py-3 border-b">
          <p className="text-sm font-semibold">Notifications</p>
          <button
            onClick={handleMarkAllRead}
            disabled={unreadCount === 0 || markReadMutation.isPending}
            className="text-xs text-primary hover:underline disabled:text-gray-400 disabled:no-underline disabled:cursor-not-allowed"
            data-testid="header-bell-mark-all"
          >
            Mark all read
          </button>
        </div>

        <div className="max-h-[420px] overflow-y-auto divide-y divide-gray-100 dark:divide-gray-800">
          {isLoading ? (
            <div className="p-6 text-center text-xs text-gray-500">Loading…</div>
          ) : recent.length === 0 ? (
            <div className="p-8 text-center text-gray-500 flex flex-col items-center justify-center">
              <Bell className="h-8 w-8 mb-3 text-gray-300" />
              <p className="text-sm">You have no notifications.</p>
            </div>
          ) : (
            recent.map(notif => {
              const href = hrefForNotification(notif.entityType, notif.entityId);
              const linkable = Boolean(href);
              return (
                <div
                  key={notif.id}
                  role={linkable ? "button" : undefined}
                  tabIndex={linkable ? 0 : undefined}
                  onClick={linkable ? () => void handleRowClick(notif) : undefined}
                  onKeyDown={linkable ? (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); void handleRowClick(notif); } } : undefined}
                  aria-label={linkable ? `Open ${notif.title}` : undefined}
                  className={`px-4 py-3 flex items-start gap-3 transition-colors ${!notif.read ? 'bg-primary/5 dark:bg-primary/10' : ''} ${linkable ? 'hover:bg-gray-50 dark:hover:bg-gray-900/50 cursor-pointer focus:outline-none focus:ring-2 focus:ring-primary focus:ring-inset' : ''}`}
                  data-testid="header-bell-row"
                >
                  <div className="mt-0.5 shrink-0">{iconFor(notif.type, notif.category ?? undefined)}</div>
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <p className={`text-sm truncate ${!notif.read ? 'font-semibold text-gray-900 dark:text-gray-100' : 'font-medium text-gray-700 dark:text-gray-300'}`}>
                        {notif.title}
                      </p>
                      {notif.category === "mention" && (
                        <span className="text-[9px] font-semibold uppercase tracking-wide rounded px-1.5 py-0.5 bg-primary/10 text-primary shrink-0">Mention</span>
                      )}
                    </div>
                    <p className="text-xs text-gray-500 mt-0.5 whitespace-pre-line line-clamp-2"><MentionText body={notif.body} /></p>
                    <p className="text-[11px] text-gray-400 mt-1" title={fmtDateTime(new Date(notif.createdAt))}>
                      {formatDistanceToNow(new Date(notif.createdAt), { addSuffix: true })}
                    </p>
                  </div>
                  {!notif.read && (
                    <span aria-hidden="true" className="mt-1 h-2 w-2 rounded-full bg-red-600 shrink-0" />
                  )}
                </div>
              );
            })
          )}
        </div>

        <div className="border-t px-4 py-2 space-y-2">
          <div className="text-center">
            <button
              onClick={() => { setOpen(false); setLocation("/notifications"); }}
              className="text-xs text-primary hover:underline"
              data-testid="header-bell-view-all"
            >
              View all notifications
            </button>
          </div>
          <CollapsibleNotificationLegend compact includeAnnouncement={false} />
        </div>
      </PopoverContent>
    </Popover>
  );
}
