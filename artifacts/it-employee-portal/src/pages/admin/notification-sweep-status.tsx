import {
  useGetNotificationSweepStatus,
  getGetNotificationSweepStatusQueryKey,
  useRunNotificationSweepNow,
  useGetSession,
} from "@workspace/api-client-react";
import { useQueryClient } from "@tanstack/react-query";
import { formatDistanceToNowStrict } from "date-fns";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  CardDescription,
} from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { useToast } from "@/hooks/use-toast";
import { useDateFormat } from "@/hooks/use-date-format";
import { formatDateTime as libFmtDateTime, DEFAULT_DATE_TIME_FORMAT } from "@/lib/date-format";
import type { DateTimeFormatSettings } from "@/lib/date-format";
import {
  AlertCircle,
  CheckCircle2,
  Clock,
  RefreshCw,
  Activity,
  AlertTriangle,
  Play,
  Loader2,
} from "lucide-react";

function formatRelative(iso: string | null): string {
  if (!iso) return "never";
  try {
    return `${formatDistanceToNowStrict(new Date(iso))} ago`;
  } catch {
    return "unknown";
  }
}

function formatAbsolute(iso: string | null, fmt: DateTimeFormatSettings = DEFAULT_DATE_TIME_FORMAT): string {
  if (!iso) return "—";
  try {
    return libFmtDateTime(iso, fmt);
  } catch {
    return iso;
  }
}

function formatDuration(ms: number | null): string {
  if (ms === null || ms === undefined) return "—";
  if (ms < 1000) return `${ms} ms`;
  return `${(ms / 1000).toFixed(2)} s`;
}

function formatInterval(ms: number): string {
  const minutes = Math.round(ms / 60000);
  return minutes === 1 ? "every minute" : `every ${minutes} minutes`;
}

export function NotificationSweepStatusCard() {
  const { fmt } = useDateFormat();
  const { data, isLoading, error } = useGetNotificationSweepStatus({
    query: { refetchInterval: 30_000 },
  });
  const { data: session } = useGetSession();
  const qc = useQueryClient();
  const { toast } = useToast();
  const isSuperAdmin = session?.user.role === "super_admin";

  const refresh = () =>
    qc.invalidateQueries({ queryKey: getGetNotificationSweepStatusQueryKey() });

  const runNow = useRunNotificationSweepNow({
    mutation: {
      onSuccess: (snapshot) => {
        // The endpoint returns the freshly-updated snapshot, so prime the
        // query cache with it directly. We still invalidate as a safety net so
        // any other listeners (e.g. another tab) refetch.
        qc.setQueryData(getGetNotificationSweepStatusQueryKey(), snapshot);
        qc.invalidateQueries({
          queryKey: getGetNotificationSweepStatusQueryKey(),
        });
        toast({
          title: "Notification sweep finished",
          description: `Sent ${snapshot.lastDueSoonCount} due-soon, ${snapshot.lastOverdueCount} overdue, ${snapshot.lastForgotClockOutCount} forgot-clock-out.`,
        });
      },
      onError: (err) => {
        toast({
          title: "Sweep failed",
          description:
            err instanceof Error ? err.message : "Could not run sweep.",
          variant: "destructive",
        });
      },
    },
  });

  if (isLoading) {
    return (
      <Card>
        <CardHeader>
          <CardTitle>Notification sweep</CardTitle>
          <CardDescription>Loading status…</CardDescription>
        </CardHeader>
      </Card>
    );
  }

  if (error || !data) {
    return (
      <Card>
        <CardHeader>
          <CardTitle>Notification sweep</CardTitle>
          <CardDescription>Could not load sweep status.</CardDescription>
        </CardHeader>
      </Card>
    );
  }

  const lastErrorIsCurrent =
    !!data.lastErrorAt &&
    (!data.lastSuccessAt ||
      new Date(data.lastErrorAt).getTime() >
        new Date(data.lastSuccessAt).getTime());

  return (
    <Card>
      <CardHeader>
        <div className="flex items-start justify-between gap-3">
          <div>
            <CardTitle className="flex items-center gap-2">
              <Activity className="h-4 w-4" />
              Notification sweep
              {lastErrorIsCurrent ? (
                <Badge variant="destructive" data-testid="badge-sweep-failing">
                  Failing
                </Badge>
              ) : data.lastSuccessAt ? (
                <Badge
                  variant="secondary"
                  className="bg-green-100 text-green-800 hover:bg-green-100"
                  data-testid="badge-sweep-healthy"
                >
                  Healthy
                </Badge>
              ) : (
                <Badge variant="secondary" data-testid="badge-sweep-pending">
                  Pending
                </Badge>
              )}
            </CardTitle>
            <CardDescription>
              Background job that emits "task due soon", "task overdue", and
              "forgot to clock out" reminders. Runs{" "}
              {formatInterval(data.intervalMs)}.
            </CardDescription>
          </div>
          <div className="flex items-center gap-2">
            {isSuperAdmin && (
              <Button
                variant="default"
                size="sm"
                onClick={() => runNow.mutate()}
                disabled={runNow.isPending}
                data-testid="button-run-sweep-now"
              >
                {runNow.isPending ? (
                  <Loader2 className="h-3.5 w-3.5 mr-1.5 animate-spin" />
                ) : (
                  <Play className="h-3.5 w-3.5 mr-1.5" />
                )}
                {runNow.isPending ? "Running…" : "Run now"}
              </Button>
            )}
            <Button
              variant="outline"
              size="sm"
              onClick={refresh}
              data-testid="button-refresh-sweep-status"
            >
              <RefreshCw className="h-3.5 w-3.5 mr-1.5" />
              Refresh
            </Button>
          </div>
        </div>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <div className="rounded-md border p-3" data-testid="block-last-run">
            <div className="text-xs text-muted-foreground flex items-center gap-1.5">
              <Clock className="h-3.5 w-3.5" />
              Last run
            </div>
            <div className="text-sm font-semibold mt-1">
              {formatRelative(data.lastRunAt)}
            </div>
            <div className="text-[11px] text-muted-foreground mt-0.5">
              {formatAbsolute(data.lastRunAt, fmt)}
            </div>
          </div>
          <div
            className="rounded-md border p-3"
            data-testid="block-last-success"
          >
            <div className="text-xs text-muted-foreground flex items-center gap-1.5">
              <CheckCircle2 className="h-3.5 w-3.5" />
              Last success
            </div>
            <div className="text-sm font-semibold mt-1">
              {formatRelative(data.lastSuccessAt)}
            </div>
            <div className="text-[11px] text-muted-foreground mt-0.5">
              took {formatDuration(data.lastDurationMs)}
            </div>
          </div>
          <div className="rounded-md border p-3" data-testid="block-totals">
            <div className="text-xs text-muted-foreground">
              Lifetime totals
            </div>
            <div className="text-sm font-semibold mt-1">
              {data.totalRuns.toLocaleString()} runs
            </div>
            <div className="text-[11px] text-muted-foreground mt-0.5">
              {data.totalFailures.toLocaleString()} failures
            </div>
          </div>
        </div>

        <div>
          <div className="text-xs font-medium text-muted-foreground mb-2">
            Notifications sent on the most recent run
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
            <div
              className="rounded-md border p-3"
              data-testid="block-due-soon"
            >
              <div className="text-xs text-muted-foreground">Task due soon</div>
              <div className="text-2xl font-semibold tabular-nums">
                {data.lastDueSoonCount}
              </div>
              <div className="text-[11px] text-muted-foreground mt-0.5">
                {data.lifetimeDueSoonCount.toLocaleString()} all-time
              </div>
            </div>
            <div className="rounded-md border p-3" data-testid="block-overdue">
              <div className="text-xs text-muted-foreground">Task overdue</div>
              <div className="text-2xl font-semibold tabular-nums">
                {data.lastOverdueCount}
              </div>
              <div className="text-[11px] text-muted-foreground mt-0.5">
                {data.lifetimeOverdueCount.toLocaleString()} all-time
              </div>
            </div>
            <div
              className="rounded-md border p-3"
              data-testid="block-forgot-clock-out"
            >
              <div className="text-xs text-muted-foreground">
                Forgot to clock out
              </div>
              <div className="text-2xl font-semibold tabular-nums">
                {data.lastForgotClockOutCount}
              </div>
              <div className="text-[11px] text-muted-foreground mt-0.5">
                {data.lifetimeForgotClockOutCount.toLocaleString()} all-time
              </div>
            </div>
          </div>
        </div>

        {data.lastErrorAt && (
          <Alert
            variant={lastErrorIsCurrent ? "destructive" : "default"}
            data-testid="alert-last-error"
          >
            {lastErrorIsCurrent ? (
              <AlertCircle className="h-4 w-4" />
            ) : (
              <AlertTriangle className="h-4 w-4" />
            )}
            <AlertTitle>
              {lastErrorIsCurrent
                ? "Sweep is failing"
                : "Last failure (since recovered)"}
            </AlertTitle>
            <AlertDescription>
              <div className="text-xs mt-1">
                {formatRelative(data.lastErrorAt)} ·{" "}
                {formatAbsolute(data.lastErrorAt, fmt)}
              </div>
              {data.lastErrorMessage && (
                <pre className="mt-2 text-xs whitespace-pre-wrap break-words font-mono bg-muted/50 rounded p-2 max-h-32 overflow-auto">
                  {data.lastErrorMessage}
                </pre>
              )}
            </AlertDescription>
          </Alert>
        )}
      </CardContent>
    </Card>
  );
}
