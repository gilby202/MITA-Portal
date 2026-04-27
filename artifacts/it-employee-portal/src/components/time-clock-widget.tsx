import { useEffect, useMemo, useState } from "react";
import { Link } from "wouter";
import { Clock, Play, Square, User as UserIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useToast } from "@/hooks/use-toast";
import {
  useGetSession,
  useGetTimeClockStatus,
  useClockIn,
  useClockOut,
  getGetTimeClockStatusQueryKey,
  getListAdminTimesheetsQueryKey,
} from "@workspace/api-client-react";
const TIME_CLOCK_STATUS_KEY = getGetTimeClockStatusQueryKey();
import { useQueryClient } from "@tanstack/react-query";

function formatHMS(ms: number) {
  const total = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

export function TimeClockWidget() {
  const { data: session } = useGetSession();
  const profileHref = session?.user.id ? `/users/${session.user.id}` : "/profile";
  const { data: status } = useGetTimeClockStatus({ query: { queryKey: TIME_CLOCK_STATUS_KEY, refetchInterval: 30000 } });
  const clockIn = useClockIn();
  const clockOut = useClockOut();
  const qc = useQueryClient();
  const { toast } = useToast();
  const [, setTick] = useState(0);

  useEffect(() => {
    if (!status?.isClockedIn) return;
    const id = setInterval(() => setTick((t) => t + 1), 1000);
    return () => clearInterval(id);
  }, [status?.isClockedIn]);

  const elapsed = useMemo(() => {
    if (!status?.isClockedIn || !status.clockedInAt) return 0;
    return Date.now() - new Date(status.clockedInAt).getTime();
  }, [status?.isClockedIn, status?.clockedInAt, /* re-eval each tick */ Date.now()]);

  const refresh = () => {
    qc.invalidateQueries({ queryKey: getGetTimeClockStatusQueryKey() });
    // Also nudge the admin "Currently clocked in" panel so a manager who clocks
    // themselves in sees their row appear immediately instead of waiting for
    // the live-panel polling interval.
    qc.invalidateQueries({
      predicate: (q) => {
        const k = q.queryKey?.[0];
        return typeof k === "string" && k.startsWith(getListAdminTimesheetsQueryKey()[0] as string);
      },
    });
  };

  if (!status) {
    return (
      <div className="hidden md:flex items-center gap-2 text-xs text-gray-400">
        <Clock className="h-4 w-4" />
        Loading...
      </div>
    );
  }

  const handleIn = async () => {
    try {
      await clockIn.mutateAsync({ data: {} });
      refresh();
      toast({ title: "Clocked in", description: "Your shift timer is now running." });
    } catch {
      toast({ title: "Could not clock in", variant: "destructive" });
    }
  };
  const handleOut = async () => {
    try {
      await clockOut.mutateAsync({ data: {} });
      refresh();
      // Auto-stop on the server also stops any active ticket work sessions; refresh anything ticket-related
      // (lists AND per-ticket /work endpoints) so the header badge and any open ticket page update instantly.
      qc.invalidateQueries({
        predicate: (q) => {
          const k = q.queryKey?.[0];
          return typeof k === "string" && k.startsWith("/api/tickets");
        },
      });
      qc.invalidateQueries({ queryKey: ["/api/dashboard"] });
      toast({ title: "Clocked out", description: "Shift saved. Any active ticket timers were stopped." });
    } catch {
      toast({ title: "Could not clock out", variant: "destructive" });
    }
  };

  return (
    <div className="flex items-center gap-2">
      {status.isClockedIn ? (
        <>
          <div className="hidden sm:flex items-center gap-2 px-3 py-1.5 rounded-md bg-emerald-50 dark:bg-emerald-950 border border-emerald-200 dark:border-emerald-900">
            <span className="h-2 w-2 rounded-full bg-emerald-500 animate-pulse" />
            <span className="text-xs font-medium text-emerald-700 dark:text-emerald-300">Clocked in</span>
            <span className="font-mono text-sm tabular-nums text-emerald-900 dark:text-emerald-100" data-testid="text-elapsed">
              {formatHMS(elapsed)}
            </span>
          </div>
          <Button size="sm" variant="destructive" onClick={handleOut} disabled={clockOut.isPending} data-testid="button-clock-out">
            <Square className="mr-1.5 h-3.5 w-3.5" /> Clock Out
          </Button>
        </>
      ) : (
        <>
          <div className="hidden sm:flex items-center gap-2 px-3 py-1.5 rounded-md bg-gray-100 dark:bg-gray-800 border border-gray-200 dark:border-gray-700">
            <span className="h-2 w-2 rounded-full bg-gray-400" />
            <span className="text-xs font-medium text-gray-600 dark:text-gray-300">Clocked out</span>
          </div>
          <Button size="sm" onClick={handleIn} disabled={clockIn.isPending} data-testid="button-clock-in">
            <Play className="mr-1.5 h-3.5 w-3.5" /> Clock In
          </Button>
        </>
      )}
      <Link href={profileHref} className="ml-1 hidden sm:inline-flex items-center gap-1 text-xs text-gray-500 hover:text-gray-900 dark:hover:text-gray-100">
        <UserIcon className="h-4 w-4" />
        <span className="hidden lg:inline">Profile</span>
      </Link>
    </div>
  );
}
