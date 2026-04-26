import { useGetUserPreview, getGetUserPreviewQueryKey } from "@workspace/api-client-react";
import { Link } from "wouter";
import { HoverCardContent } from "@/components/ui/hover-card";
import { UserAvatar } from "@/components/user-avatar";
import { Badge } from "@/components/ui/badge";
import { Loader2, ExternalLink, Briefcase, Clock } from "lucide-react";

const ROLE_LABELS: Record<string, string> = {
  super_admin: "Super Admin",
  admin: "Admin",
  manager: "Manager",
  technician: "Technician",
  dispatcher: "Dispatcher",
  sales: "Sales",
  billing: "Billing",
  read_only: "Read Only",
};

export function UserHoverCardBody({ userId }: { userId: string }) {
  const { data, isLoading, isError } = useGetUserPreview(userId, {
    query: { queryKey: getGetUserPreviewQueryKey(userId), staleTime: 60_000, retry: false },
  });
  return (
    <HoverCardContent className="w-80" align="start">
      {isLoading && (
        <div className="flex items-center gap-2 text-sm text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin" />
          Loading…
        </div>
      )}
      {isError && (
        <div className="text-sm text-muted-foreground">Could not load profile preview.</div>
      )}
      {data && (
        <div className="space-y-3">
          <div className="flex items-start gap-3">
            <div className="relative">
              <UserAvatar name={data.name} avatarUrl={data.avatarUrl ?? null} size="lg" />
              {data.isOnline && (
                <span
                  className="absolute -bottom-0.5 -right-0.5 h-3 w-3 rounded-full bg-emerald-500 ring-2 ring-background"
                  aria-label="Online"
                />
              )}
            </div>
            <div className="min-w-0 flex-1">
              <div className="font-semibold leading-tight truncate">{data.name}</div>
              {data.jobTitle && (
                <div className="text-xs text-muted-foreground truncate">{data.jobTitle}</div>
              )}
              <div className="mt-1 flex flex-wrap gap-1">
                <Badge variant="secondary" className="text-[10px] py-0 h-4">
                  {ROLE_LABELS[data.role] ?? data.role}
                </Badge>
                {data.department && (
                  <Badge variant="outline" className="text-[10px] py-0 h-4">
                    {data.department}
                  </Badge>
                )}
                {data.isClockedIn && (
                  <Badge className="text-[10px] py-0 h-4 bg-emerald-100 text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-300 border-transparent">
                    <Clock className="h-2.5 w-2.5 mr-0.5" />
                    On the clock
                  </Badge>
                )}
              </div>
            </div>
          </div>
          {(data.ticketsClosed != null || data.activeTickets != null) && (
            <div className="grid grid-cols-2 gap-2 text-xs border-t pt-2">
              {data.ticketsClosed != null && (
                <div>
                  <div className="text-muted-foreground">Tickets closed</div>
                  <div className="font-semibold flex items-center gap-1">
                    <Briefcase className="h-3 w-3 text-muted-foreground" />
                    {data.ticketsClosed}
                  </div>
                </div>
              )}
              {data.activeTickets != null && (
                <div>
                  <div className="text-muted-foreground">Active tickets</div>
                  <div className="font-semibold">{data.activeTickets}</div>
                </div>
              )}
            </div>
          )}
          {!data.profileVisible && (
            <div className="text-xs text-muted-foreground border-t pt-2">
              Public profile is hidden. Showing limited info.
            </div>
          )}
          <Link
            href={`/users/${data.id}`}
            className="text-xs text-primary hover:underline inline-flex items-center gap-1"
          >
            Open profile <ExternalLink className="h-3 w-3" />
          </Link>
        </div>
      )}
    </HoverCardContent>
  );
}
