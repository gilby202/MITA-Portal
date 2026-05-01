import { useQuery } from "@tanstack/react-query";
import { customFetch, useGetTimeClockSettings } from "@workspace/api-client-react";
import { Skeleton } from "@/components/ui/skeleton";
import { Users, Clock, MousePointer, Timer, Briefcase, ShieldCheck } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { UserAvatar } from "@/components/user-avatar";
import { UserLink } from "@/components/user-link";
import { useDateFormat } from "@/hooks/use-date-format";

interface PresenceUser {
  id: string;
  name: string;
  role: string;
  department: string | null;
  avatarUrl: string | null;
  lastSeenAt: string | null;
  lastActivityAt: string | null;
  lastLoginAt: string | null;
  isOnline: boolean;
  isClockedIn: boolean;
  clockedInAt: string | null;
  isPlatformSupport?: boolean;
}

const ROLE_LABELS: Record<string, string> = {
  super_admin: "Super Admin",
  admin: "Admin",
  manager: "Manager",
  technician: "Technician",
  dispatcher: "Dispatcher",
  billing: "Billing",
  sales: "Sales",
  read_only: "Read Only",
  readonly: "Read Only",
};

type ActivityStatus = "active" | "idle" | "inactive" | "offline";

function getStatus(user: PresenceUser, idleMs: number, inactiveMs: number): ActivityStatus {
  if (!user.isOnline) return "offline";
  if (!user.lastActivityAt) return "idle";
  const sinceActivity = Date.now() - new Date(user.lastActivityAt).getTime();
  if (sinceActivity < idleMs) return "active";
  if (sinceActivity < inactiveMs) return "idle";
  return "inactive";
}

function formatDuration(ms: number): string {
  if (ms < 0) ms = 0;
  const totalSec = Math.floor(ms / 1000);
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  if (h > 0) return `${h}h ${String(m).padStart(2, "0")}m ${String(s).padStart(2, "0")}s`;
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

function useTick(intervalMs = 1000) {
  const [, setTick] = useState(0);
  useEffect(() => {
    const t = setInterval(() => setTick(n => n + 1), intervalMs);
    return () => clearInterval(t);
  }, [intervalMs]);
}

const STATUS_CONFIG: Record<ActivityStatus, { label: string; dot: string; badge: string }> = {
  active:   { label: "Active",    dot: "bg-emerald-500",                    badge: "bg-emerald-100 text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-400 border-emerald-200" },
  idle:     { label: "Idle",      dot: "bg-amber-400",                      badge: "bg-amber-100 text-amber-700 dark:bg-amber-900/40 dark:text-amber-400 border-amber-200" },
  inactive: { label: "Inactive",  dot: "bg-orange-500",                     badge: "bg-orange-100 text-orange-700 dark:bg-orange-900/40 dark:text-orange-400 border-orange-200" },
  offline:  { label: "Offline",   dot: "bg-gray-300 dark:bg-gray-600",      badge: "bg-gray-100 text-gray-500 dark:bg-gray-800 dark:text-gray-400 border-gray-200" },
};

function UserRow({ user, idleMs, inactiveMs, sessionTimeoutMs, showTimers }: {
  user: PresenceUser;
  idleMs: number;
  inactiveMs: number;
  sessionTimeoutMs: number;
  showTimers: boolean;
}) {
  useTick();
  const { fmtDateTime } = useDateFormat();
  const now = Date.now();
  const status = getStatus(user, idleMs, inactiveMs);
  const cfg = STATUS_CONFIG[status];

  const sessionMs = user.lastLoginAt ? now - new Date(user.lastLoginAt).getTime() : null;
  const inactivityMs = user.lastActivityAt ? now - new Date(user.lastActivityAt).getTime() : null;
  const countdownMs = inactivityMs !== null ? Math.max(0, sessionTimeoutMs - inactivityMs) : null;
  const clockedMs = user.isClockedIn && user.clockedInAt ? now - new Date(user.clockedInAt).getTime() : null;

  const statusColors: Record<ActivityStatus, string> = {
    active:   "bg-emerald-100 text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-400",
    idle:     "bg-amber-100 text-amber-700 dark:bg-amber-900/30 dark:text-amber-400",
    inactive: "bg-orange-100 text-orange-700 dark:bg-orange-900/30 dark:text-orange-400",
    offline:  "bg-gray-100 text-gray-500 dark:bg-gray-800 dark:text-gray-400",
  };

  return (
    <div className="px-5 py-4 flex items-start gap-3 hover:bg-gray-50 dark:hover:bg-gray-900/50 transition-colors">
      <div className="relative shrink-0 mt-0.5">
        <UserLink
          userId={user.id}
          name={user.name}
          avatarUrl={user.avatarUrl}
          avatarOnly
          avatarSize="lg"
          avatarColorClass={!user.avatarUrl ? statusColors[status] : undefined}
          testIdSuffix={`team-avatar-${user.id}`}
        />
        <span className={`pointer-events-none absolute -bottom-0.5 -right-0.5 h-3 w-3 rounded-full border-2 border-white dark:border-gray-950 ${cfg.dot} ${status === "active" ? "animate-pulse" : ""}`} />
      </div>

      <div className="flex-1 min-w-0">
        <div className="flex items-center gap-2 flex-wrap">
          <UserLink userId={user.id} name={user.name}>
            <p className={`text-sm font-semibold ${status === "offline" ? "text-gray-400 dark:text-gray-500" : "text-gray-900 dark:text-gray-100"}`}>
              {user.name}
            </p>
          </UserLink>
          <span className={`text-[10px] font-semibold px-2 py-0.5 rounded-full border ${cfg.badge}`}>
            {cfg.label}
          </span>
          {user.isClockedIn ? (
            <span className="inline-flex items-center gap-1 text-[10px] font-semibold px-2 py-0.5 rounded-full border bg-emerald-100 text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-400 border-emerald-200">
              <span className="h-1.5 w-1.5 rounded-full bg-emerald-500 animate-pulse" />
              Clocked in
            </span>
          ) : (
            <span className="inline-flex items-center gap-1 text-[10px] font-semibold px-2 py-0.5 rounded-full border bg-gray-100 text-gray-500 dark:bg-gray-800 dark:text-gray-400 border-gray-200">
              <span className="h-1.5 w-1.5 rounded-full bg-gray-400" />
              Clocked out
            </span>
          )}
        </div>
        <p className="text-xs text-gray-500 dark:text-gray-400 mt-0.5">
          {ROLE_LABELS[user.role] ?? user.role}
          {user.department && ` · ${user.department}`}
        </p>

        {clockedMs !== null && (
          <div className="mt-1.5">
            <span className="inline-flex items-center gap-1 text-[11px] font-mono bg-emerald-100 dark:bg-emerald-900/30 text-emerald-700 dark:text-emerald-400 px-1.5 py-0.5 rounded">
              <Briefcase className="h-2.5 w-2.5" />
              On the clock {formatDuration(clockedMs)}
            </span>
          </div>
        )}

        {user.isOnline && (
          <div className="mt-1.5 flex flex-wrap gap-x-3 gap-y-1">
            {sessionMs !== null && (
              <span className="inline-flex items-center gap-1 text-[11px] font-mono bg-gray-100 dark:bg-gray-800 text-gray-600 dark:text-gray-300 px-1.5 py-0.5 rounded">
                <Clock className="h-2.5 w-2.5 text-gray-400" />
                {formatDuration(sessionMs)}
              </span>
            )}
            {inactivityMs !== null && (
              <span className={`inline-flex items-center gap-1 text-[11px] font-mono px-1.5 py-0.5 rounded ${
                status === "active"
                  ? "bg-emerald-100 dark:bg-emerald-900/30 text-emerald-700 dark:text-emerald-400"
                  : status === "idle"
                  ? "bg-amber-100 dark:bg-amber-900/30 text-amber-700 dark:text-amber-400"
                  : "bg-orange-100 dark:bg-orange-900/30 text-orange-700 dark:text-orange-400"
              }`}>
                <MousePointer className="h-2.5 w-2.5" />
                {status === "active" ? "Active" : `Idle ${formatDuration(inactivityMs)}`}
              </span>
            )}
            {showTimers && countdownMs !== null && status !== "active" && countdownMs > 0 && (
              <span className="inline-flex items-center gap-1 text-[11px] font-mono bg-red-100 dark:bg-red-900/30 text-red-600 dark:text-red-400 px-1.5 py-0.5 rounded">
                <Timer className="h-2.5 w-2.5" />
                {formatDuration(countdownMs)}
              </span>
            )}
          </div>
        )}

        {!user.isOnline && user.lastSeenAt && (
          <p className="text-xs text-gray-400 mt-1">
            Last seen {fmtDateTime(user.lastSeenAt)}
          </p>
        )}
      </div>
    </div>
  );
}

function SupportRow({ user }: { user: PresenceUser }) {
  useTick();
  const { fmtDateTime } = useDateFormat();
  const now = Date.now();
  const seenMs = user.lastSeenAt ? now - new Date(user.lastSeenAt).getTime() : null;

  return (
    <div className="px-5 py-4 flex items-start gap-3 bg-violet-50/50 dark:bg-violet-950/20 hover:bg-violet-50 dark:hover:bg-violet-950/30 transition-colors">
      <div className="relative shrink-0 mt-0.5">
        <div className="w-10 h-10 rounded-full bg-violet-100 dark:bg-violet-900/40 flex items-center justify-center ring-2 ring-violet-300 dark:ring-violet-700">
          <ShieldCheck className="h-5 w-5 text-violet-600 dark:text-violet-400" />
        </div>
        {user.isOnline && (
          <span className="pointer-events-none absolute -bottom-0.5 -right-0.5 h-3 w-3 rounded-full border-2 border-white dark:border-gray-950 bg-violet-500 animate-pulse" />
        )}
      </div>

      <div className="flex-1 min-w-0">
        <div className="flex items-center gap-2 flex-wrap">
          <p className="text-sm font-semibold text-violet-900 dark:text-violet-100">
            {user.name}
          </p>
          {user.isOnline ? (
            <span className="text-[10px] font-semibold px-2 py-0.5 rounded-full border bg-violet-100 text-violet-700 dark:bg-violet-900/40 dark:text-violet-300 border-violet-300 dark:border-violet-700 flex items-center gap-1">
              <span className="h-1.5 w-1.5 rounded-full bg-violet-500 animate-pulse" />
              Online
            </span>
          ) : (
            <span className="text-[10px] font-semibold px-2 py-0.5 rounded-full border bg-gray-100 text-gray-500 dark:bg-gray-800 dark:text-gray-400 border-gray-200">
              Offline
            </span>
          )}
        </div>
        <p className="text-xs text-violet-600 dark:text-violet-400 mt-0.5 font-medium">
          My IT Assistance · Global Admin Support
        </p>
        {user.isOnline && seenMs !== null && (
          <div className="mt-1.5">
            <span className="inline-flex items-center gap-1 text-[11px] font-mono bg-violet-100 dark:bg-violet-900/30 text-violet-700 dark:text-violet-400 px-1.5 py-0.5 rounded">
              <Clock className="h-2.5 w-2.5" />
              Active {formatDuration(seenMs)} ago
            </span>
          </div>
        )}
        {!user.isOnline && user.lastSeenAt && (
          <p className="text-xs text-gray-400 mt-1">
            Last seen {fmtDateTime(user.lastSeenAt)}
          </p>
        )}
      </div>
    </div>
  );
}

function SectionHeader({ dot, label, count, violet }: { dot: string; label: string; count: number; violet?: boolean }) {
  return (
    <div className={`px-5 py-3 border-b flex items-center gap-2 ${violet ? "border-violet-200 dark:border-violet-800 bg-violet-50/60 dark:bg-violet-950/30" : "border-gray-100 dark:border-gray-800"}`}>
      <span className={`h-2.5 w-2.5 rounded-full ${dot}`} />
      <span className={`text-sm font-semibold ${violet ? "text-violet-800 dark:text-violet-200" : "text-gray-800 dark:text-gray-200"}`}>
        {label}
        <span className={`ml-2 text-xs font-normal ${violet ? "text-violet-400" : "text-gray-400"}`}>{count}</span>
      </span>
      {violet && (
        <ShieldCheck className="h-3.5 w-3.5 text-violet-500 dark:text-violet-400 ml-auto" />
      )}
    </div>
  );
}

export default function Team() {
  const { data, isLoading } = useQuery<PresenceUser[]>({
    queryKey: ["/api/presence"],
    queryFn: () => customFetch<PresenceUser[]>("/api/presence"),
    refetchInterval: 30_000,
  });

  const { data: settings } = useGetTimeClockSettings();

  const idleMs = ((settings?.idleThresholdMinutes ?? 3)) * 60 * 1000;
  const inactiveMs = (settings?.inactiveThresholdMinutes ?? 10) * 60 * 1000;
  const sessionTimeoutMs = (settings?.sessionTimeoutMinutes ?? 30) * 60 * 1000;
  const showTimers = settings?.showActivityTimers ?? true;

  useTick(1000);

  const teamUsers = data?.filter(u => !u.isPlatformSupport) ?? [];
  const supportUsers = data?.filter(u => u.isPlatformSupport) ?? [];

  const online = teamUsers.filter(u => u.isOnline);
  const offline = teamUsers.filter(u => !u.isOnline);

  const supportOnline = supportUsers.filter(u => u.isOnline);
  const supportOffline = supportUsers.filter(u => !u.isOnline);

  const byStatus = (users: PresenceUser[]) => {
    const order: ActivityStatus[] = ["active", "idle", "inactive"];
    return [...users].sort((a, b) => {
      const ai = order.indexOf(getStatus(a, idleMs, inactiveMs));
      const bi = order.indexOf(getStatus(b, idleMs, inactiveMs));
      return ai - bi;
    });
  };

  const sortedOnline = byStatus(online);

  const activeCnt = sortedOnline.filter(u => getStatus(u, idleMs, inactiveMs) === "active").length;
  const idleCnt = sortedOnline.filter(u => getStatus(u, idleMs, inactiveMs) === "idle").length;
  const inactiveCnt = sortedOnline.filter(u => getStatus(u, idleMs, inactiveMs) === "inactive").length;

  return (
    <div className="max-w-3xl mx-auto space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-gray-900 dark:text-white flex items-center gap-2">
          <Users className="h-6 w-6" /> Team Status
        </h1>
        <p className="text-sm text-gray-500 mt-1">
          Live session and activity timers for all team members. Updates every 30 seconds.
        </p>
      </div>

      {online.length > 0 && (
        <div className="flex gap-3 flex-wrap">
          <div className="rounded-lg border border-emerald-200 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-900/20 px-4 py-2 text-center min-w-[80px]">
            <p className="text-xl font-bold text-emerald-600 dark:text-emerald-400">{activeCnt}</p>
            <p className="text-xs text-emerald-600/70 dark:text-emerald-400/70 font-medium">Active</p>
          </div>
          <div className="rounded-lg border border-amber-200 dark:border-amber-800 bg-amber-50 dark:bg-amber-900/20 px-4 py-2 text-center min-w-[80px]">
            <p className="text-xl font-bold text-amber-600 dark:text-amber-400">{idleCnt}</p>
            <p className="text-xs text-amber-600/70 dark:text-amber-400/70 font-medium">Idle</p>
          </div>
          <div className="rounded-lg border border-orange-200 dark:border-orange-800 bg-orange-50 dark:bg-orange-900/20 px-4 py-2 text-center min-w-[80px]">
            <p className="text-xl font-bold text-orange-600 dark:text-orange-400">{inactiveCnt}</p>
            <p className="text-xs text-orange-600/70 dark:text-orange-400/70 font-medium">Inactive</p>
          </div>
          <div className="rounded-lg border border-gray-200 dark:border-gray-700 bg-gray-50 dark:bg-gray-800/40 px-4 py-2 text-center min-w-[80px]">
            <p className="text-xl font-bold text-gray-600 dark:text-gray-300">{offline.length}</p>
            <p className="text-xs text-gray-500 dark:text-gray-400 font-medium">Offline</p>
          </div>
          {supportOnline.length > 0 && (
            <div className="rounded-lg border border-violet-200 dark:border-violet-800 bg-violet-50 dark:bg-violet-900/20 px-4 py-2 text-center min-w-[80px]">
              <p className="text-xl font-bold text-violet-600 dark:text-violet-400">{supportOnline.length}</p>
              <p className="text-xs text-violet-600/70 dark:text-violet-400/70 font-medium">Support</p>
            </div>
          )}
        </div>
      )}

      {isLoading ? (
        <div className="space-y-3">
          {Array.from({ length: 5 }).map((_, i) => (
            <Skeleton key={i} className="h-20 w-full rounded-xl" />
          ))}
        </div>
      ) : (
        <>
          {/* My IT Assistance Support section — shown when GSA is actively viewing */}
          {supportUsers.length > 0 && (
            <div className="bg-white dark:bg-gray-950 rounded-xl border border-violet-200 dark:border-violet-800 overflow-hidden">
              <SectionHeader
                dot="bg-violet-500 animate-pulse"
                label="My IT Assistance Support"
                count={supportUsers.length}
                violet
              />
              <div className="divide-y divide-violet-100 dark:divide-violet-900/30">
                {[...supportOnline, ...supportOffline].map(u => (
                  <SupportRow key={u.id} user={u} />
                ))}
              </div>
            </div>
          )}

          <div className="bg-white dark:bg-gray-950 rounded-xl border border-gray-200 dark:border-gray-800 overflow-hidden">
            <SectionHeader
              dot="bg-emerald-500 animate-pulse"
              label="Online"
              count={online.length}
            />
            {online.length === 0 ? (
              <div className="px-5 py-8 text-center text-sm text-gray-400">No one is currently online.</div>
            ) : (
              <div className="divide-y divide-gray-100 dark:divide-gray-800">
                {sortedOnline.map(u => (
                  <UserRow
                    key={u.id}
                    user={u}
                    idleMs={idleMs}
                    inactiveMs={inactiveMs}
                    sessionTimeoutMs={sessionTimeoutMs}
                    showTimers={showTimers}
                  />
                ))}
              </div>
            )}
          </div>

          {offline.length > 0 && (
            <div className="bg-white dark:bg-gray-950 rounded-xl border border-gray-200 dark:border-gray-800 overflow-hidden">
              <SectionHeader
                dot="bg-gray-300 dark:bg-gray-600"
                label="Offline"
                count={offline.length}
              />
              <div className="divide-y divide-gray-100 dark:divide-gray-800">
                {offline.map(u => (
                  <UserRow
                    key={u.id}
                    user={u}
                    idleMs={idleMs}
                    inactiveMs={inactiveMs}
                    sessionTimeoutMs={sessionTimeoutMs}
                    showTimers={showTimers}
                  />
                ))}
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}
