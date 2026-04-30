import { useMemo } from "react";
import { useListActivity } from "@workspace/api-client-react";
import type { ActivityItem } from "@workspace/api-client-react";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { UserLink } from "@/components/user-link";
import { format, formatDistanceStrict, parseISO } from "date-fns";
import { LogIn, ShieldAlert } from "lucide-react";

interface ImpersonationSession {
  id: string;
  adminId: string;
  adminName: string;
  targetId: string;
  targetName: string;
  startedAt: string;
  endedAt: string | null;
  durationLabel: string | null;
}

function buildSessions(items: ActivityItem[]): ImpersonationSession[] {
  const starts = items.filter((i) => i.action === "impersonation_start");
  const ends = items.filter((i) => i.action === "impersonation_end");

  return starts.map((start) => {
    const targetName = extractTargetName(start.summary, start.actorName);

    const matchingEnd = ends
      .filter(
        (e) =>
          e.actorId === start.actorId &&
          e.entityId === start.entityId &&
          e.createdAt >= start.createdAt,
      )
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt))[0] ?? null;

    let durationLabel: string | null = null;
    if (matchingEnd) {
      try {
        durationLabel = formatDistanceStrict(
          parseISO(matchingEnd.createdAt),
          parseISO(start.createdAt),
        );
      } catch {
        durationLabel = null;
      }
    }

    return {
      id: start.id,
      adminId: start.actorId,
      adminName: start.actorName,
      targetId: start.entityId,
      targetName,
      startedAt: start.createdAt,
      endedAt: matchingEnd?.createdAt ?? null,
      durationLabel,
    };
  });
}

function extractTargetName(summary: string, adminName: string): string {
  const match = summary.match(/impersonating (.+)$/i);
  if (match) return match[1];
  return "Unknown";
}

function formatTs(iso: string): string {
  try {
    return format(parseISO(iso), "MMM d, yyyy HH:mm");
  } catch {
    return iso;
  }
}

export function ImpersonationLog() {
  const { data: items, isLoading, isError } = useListActivity({ limit: 500 });

  const sessions = useMemo(() => {
    if (!items) return [];
    return buildSessions(items).sort((a, b) =>
      b.startedAt.localeCompare(a.startedAt),
    );
  }, [items]);

  if (isLoading) {
    return (
      <div className="space-y-2">
        {[...Array(5)].map((_, i) => (
          <Skeleton key={i} className="h-12 w-full rounded-lg" />
        ))}
      </div>
    );
  }

  if (isError) {
    return (
      <p className="text-sm text-destructive">
        Failed to load impersonation log.
      </p>
    );
  }

  if (sessions.length === 0) {
    return (
      <Card>
        <CardContent className="flex flex-col items-center gap-2 py-12 text-center">
          <ShieldAlert className="h-8 w-8 text-muted-foreground/40" />
          <p className="text-sm text-muted-foreground">
            No impersonation sessions recorded yet.
          </p>
        </CardContent>
      </Card>
    );
  }

  return (
    <div className="rounded-md border overflow-hidden">
      <table className="w-full text-sm">
        <thead className="bg-muted/50">
          <tr>
            <th className="px-4 py-2.5 text-left font-medium text-muted-foreground">
              Started
            </th>
            <th className="px-4 py-2.5 text-left font-medium text-muted-foreground">
              Super Admin
            </th>
            <th className="px-4 py-2.5 text-left font-medium text-muted-foreground">
              Acting As
            </th>
            <th className="px-4 py-2.5 text-left font-medium text-muted-foreground">
              Duration
            </th>
            <th className="px-4 py-2.5 text-left font-medium text-muted-foreground">
              Session
            </th>
          </tr>
        </thead>
        <tbody className="divide-y">
          {sessions.map((session) => (
            <tr key={session.id} className="hover:bg-muted/30 transition-colors">
              <td className="px-4 py-3 font-mono text-xs text-muted-foreground whitespace-nowrap">
                {formatTs(session.startedAt)}
              </td>
              <td className="px-4 py-3">
                <div className="flex items-center gap-2">
                  <LogIn className="h-3.5 w-3.5 text-purple-500 shrink-0" />
                  <UserLink
                    userId={session.adminId}
                    name={session.adminName}
                  />
                </div>
              </td>
              <td className="px-4 py-3">
                <UserLink
                  userId={session.targetId}
                  name={session.targetName}
                />
              </td>
              <td className="px-4 py-3 text-muted-foreground">
                {session.durationLabel ?? (
                  <span className="text-xs italic">ongoing</span>
                )}
              </td>
              <td className="px-4 py-3">
                {session.endedAt ? (
                  <Badge variant="secondary" className="text-xs">
                    Completed
                  </Badge>
                ) : (
                  <Badge
                    variant="outline"
                    className="text-xs border-amber-500 text-amber-600"
                  >
                    Ongoing
                  </Badge>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
