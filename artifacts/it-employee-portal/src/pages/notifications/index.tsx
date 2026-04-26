import { useListNotifications, useMarkNotificationRead, getListNotificationsQueryKey, getGetUnreadNotificationCountQueryKey, getGetDashboardQueryKey } from "@workspace/api-client-react";
import { useQueryClient } from "@tanstack/react-query";
import { Link, useLocation } from "wouter";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { CheckCircle2, Bell, AlertCircle, Info, Megaphone, Settings } from "lucide-react";
import { formatDistanceToNow } from "date-fns";

function hrefForNotification(entityType: string | null | undefined, entityId: string | null | undefined): string | null {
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

export default function Notifications() {
  const queryClient = useQueryClient();
  const [, setLocation] = useLocation();
  const { data: notifications, isLoading } = useListNotifications({ query: { refetchInterval: 15000 } });
  const markReadMutation = useMarkNotificationRead();

  const markRead = (id: string) =>
    markReadMutation.mutateAsync({ id }).then(() => {
      queryClient.invalidateQueries({ queryKey: getListNotificationsQueryKey() });
      queryClient.invalidateQueries({ queryKey: getGetUnreadNotificationCountQueryKey() });
      queryClient.invalidateQueries({ queryKey: getGetDashboardQueryKey() });
    });

  const handleClick = async (notif: { id: string; read: boolean; entityType?: string | null; entityId?: string | null }) => {
    const href = hrefForNotification(notif.entityType, notif.entityId);
    if (!notif.read) {
      try { await markRead(notif.id); } catch { /* still navigate */ }
    }
    if (href) setLocation(href);
  };

  return (
    <div className="space-y-6 max-w-4xl mx-auto">
      <div className="flex items-center justify-between gap-4">
        <h1 className="text-2xl font-bold tracking-tight">Notifications</h1>
        <Link href="/notifications/preferences">
          <Button variant="outline" size="sm" data-testid="link-notification-preferences">
            <Settings className="h-4 w-4 mr-2" /> Preferences
          </Button>
        </Link>
      </div>

      <Card>
        <CardContent className="p-0">
          {isLoading ? (
            <div className="p-6 text-center text-sm text-gray-500">Loading notifications...</div>
          ) : notifications?.length === 0 ? (
            <div className="p-12 text-center text-gray-500 flex flex-col items-center justify-center">
              <Bell className="h-10 w-10 mb-4 text-gray-300" />
              <p>You have no notifications.</p>
            </div>
          ) : (
            <div className="divide-y divide-gray-100 dark:divide-gray-800">
              {notifications?.map(notif => {
                const href = hrefForNotification(notif.entityType, notif.entityId);
                const linkable = Boolean(href);
                const RowTag = linkable ? "button" : "div";
                return (
                  <RowTag
                    key={notif.id}
                    type={linkable ? "button" : undefined}
                    onClick={linkable ? () => void handleClick(notif) : undefined}
                    aria-label={linkable ? `Open ${notif.title}` : undefined}
                    className={`w-full text-left p-4 flex items-start gap-4 transition-colors ${!notif.read ? 'bg-primary/5 dark:bg-primary/10' : ''} ${linkable ? 'hover:bg-gray-50 dark:hover:bg-gray-900/50 cursor-pointer focus:outline-none focus:ring-2 focus:ring-primary focus:ring-inset' : ''}`}
                  >
                    <div className="mt-1 shrink-0">
                      {notif.type === 'alert' ? <AlertCircle className="h-5 w-5 text-destructive" /> :
                       notif.type === 'success' ? <CheckCircle2 className="h-5 w-5 text-green-500" /> :
                       notif.type === 'announcement' ? <Megaphone className="h-5 w-5 text-primary" /> :
                       <Info className="h-5 w-5 text-primary" />}
                    </div>
                    <div className="flex-1 min-w-0">
                      <p className={`text-sm ${!notif.read ? 'font-semibold text-gray-900 dark:text-gray-100' : 'font-medium text-gray-700 dark:text-gray-300'}`}>
                        {notif.title}
                      </p>
                      <p className="text-sm text-gray-500 mt-1">{notif.body}</p>
                      <p className="text-xs text-gray-400 mt-2">
                        {formatDistanceToNow(new Date(notif.createdAt), { addSuffix: true })}
                      </p>
                    </div>
                    {!notif.read && (
                      <Button
                        variant="ghost"
                        size="sm"
                        className="shrink-0 h-8 text-xs"
                        onClick={(e) => { e.stopPropagation(); void markRead(notif.id); }}
                        disabled={markReadMutation.isPending}
                      >
                        Mark read
                      </Button>
                    )}
                  </RowTag>
                );
              })}
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
