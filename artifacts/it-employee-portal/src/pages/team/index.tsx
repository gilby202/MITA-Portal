import { useQuery } from "@tanstack/react-query";
import { customFetch } from "@workspace/api-client-react";
import { Skeleton } from "@/components/ui/skeleton";
import { formatDistanceToNow } from "date-fns";
import { Users } from "lucide-react";

interface PresenceUser {
  id: string;
  name: string;
  role: string;
  department: string | null;
  lastSeenAt: string | null;
  isOnline: boolean;
}

const ROLE_LABELS: Record<string, string> = {
  super_admin: "Super Admin",
  admin: "Admin",
  manager: "Manager",
  technician: "Technician",
  dispatcher: "Dispatcher",
  billing: "Billing",
  readonly: "Read Only",
};

export default function Team() {
  const { data, isLoading } = useQuery<PresenceUser[]>({
    queryKey: ["/api/presence"],
    queryFn: async () => {
      const res = await customFetch("/api/presence");
      if (!res.ok) throw new Error("Failed to load presence");
      return res.json();
    },
    refetchInterval: 30_000,
  });

  const online = data?.filter(u => u.isOnline) ?? [];
  const offline = data?.filter(u => !u.isOnline) ?? [];

  return (
    <div className="max-w-3xl mx-auto space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-gray-900 dark:text-white flex items-center gap-2">
          <Users className="h-6 w-6" /> Team Status
        </h1>
        <p className="text-sm text-gray-500 mt-1">
          Live view of who is currently active. Online = active in the last 5 minutes.
        </p>
      </div>

      {isLoading ? (
        <div className="space-y-3">
          {Array.from({ length: 5 }).map((_, i) => (
            <Skeleton key={i} className="h-14 w-full rounded-xl" />
          ))}
        </div>
      ) : (
        <>
          <div className="bg-white dark:bg-gray-950 rounded-xl border border-gray-200 dark:border-gray-800 overflow-hidden">
            <div className="px-5 py-3 border-b border-gray-100 dark:border-gray-800 flex items-center gap-2">
              <span className="h-2.5 w-2.5 rounded-full bg-emerald-500 animate-pulse" />
              <span className="text-sm font-semibold text-gray-800 dark:text-gray-200">
                Online Now
                <span className="ml-2 text-xs font-normal text-emerald-600 dark:text-emerald-400">
                  {online.length} {online.length === 1 ? "person" : "people"}
                </span>
              </span>
            </div>
            {online.length === 0 ? (
              <div className="px-5 py-8 text-center text-sm text-gray-400">No one is currently online.</div>
            ) : (
              <div className="divide-y divide-gray-100 dark:divide-gray-800">
                {online.map(u => (
                  <div key={u.id} className="px-5 py-3 flex items-center gap-3">
                    <div className="relative shrink-0">
                      <div className="h-9 w-9 rounded-full bg-emerald-100 dark:bg-emerald-900/30 flex items-center justify-center text-sm font-semibold text-emerald-700 dark:text-emerald-400">
                        {u.name.slice(0, 2).toUpperCase()}
                      </div>
                      <span className="absolute -bottom-0.5 -right-0.5 h-3 w-3 rounded-full bg-emerald-500 border-2 border-white dark:border-gray-950" />
                    </div>
                    <div className="flex-1 min-w-0">
                      <p className="text-sm font-medium text-gray-900 dark:text-gray-100">{u.name}</p>
                      <p className="text-xs text-gray-500">
                        {ROLE_LABELS[u.role] ?? u.role}
                        {u.department && ` · ${u.department}`}
                      </p>
                    </div>
                    <span className="text-xs text-emerald-600 dark:text-emerald-400 font-medium whitespace-nowrap">
                      Active {u.lastSeenAt ? formatDistanceToNow(new Date(u.lastSeenAt), { addSuffix: true }) : ""}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>

          {offline.length > 0 && (
            <div className="bg-white dark:bg-gray-950 rounded-xl border border-gray-200 dark:border-gray-800 overflow-hidden">
              <div className="px-5 py-3 border-b border-gray-100 dark:border-gray-800 flex items-center gap-2">
                <span className="h-2.5 w-2.5 rounded-full bg-gray-300 dark:bg-gray-600" />
                <span className="text-sm font-semibold text-gray-800 dark:text-gray-200">
                  Offline
                  <span className="ml-2 text-xs font-normal text-gray-400">{offline.length}</span>
                </span>
              </div>
              <div className="divide-y divide-gray-100 dark:divide-gray-800">
                {offline.map(u => (
                  <div key={u.id} className="px-5 py-3 flex items-center gap-3">
                    <div className="relative shrink-0">
                      <div className="h-9 w-9 rounded-full bg-gray-100 dark:bg-gray-800 flex items-center justify-center text-sm font-semibold text-gray-500 dark:text-gray-400">
                        {u.name.slice(0, 2).toUpperCase()}
                      </div>
                      <span className="absolute -bottom-0.5 -right-0.5 h-3 w-3 rounded-full bg-gray-300 dark:bg-gray-600 border-2 border-white dark:border-gray-950" />
                    </div>
                    <div className="flex-1 min-w-0">
                      <p className="text-sm font-medium text-gray-500 dark:text-gray-400">{u.name}</p>
                      <p className="text-xs text-gray-400">
                        {ROLE_LABELS[u.role] ?? u.role}
                        {u.department && ` · ${u.department}`}
                      </p>
                    </div>
                    <span className="text-xs text-gray-400 whitespace-nowrap">
                      {u.lastSeenAt
                        ? `Last seen ${formatDistanceToNow(new Date(u.lastSeenAt), { addSuffix: true })}`
                        : "Never seen"}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}
