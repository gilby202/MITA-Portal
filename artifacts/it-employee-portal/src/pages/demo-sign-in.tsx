import { useEffect, useMemo, useState } from "react";
import { useLocation } from "wouter";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { UserAvatar } from "@/components/user-avatar";
import { Search, AlertTriangle, ArrowRight } from "lucide-react";

const basePath = import.meta.env.BASE_URL.replace(/\/$/, "");

interface DemoUser {
  id: string;
  name: string;
  email: string;
  role: string;
  department: string | null;
  avatarUrl: string | null;
}

const ROLE_LABELS: Record<string, string> = {
  super_admin: "Super Admin",
  admin: "Admin",
  manager: "Manager",
  technician: "Technician",
  dispatcher: "Dispatcher",
  sales: "Sales",
  billing: "Billing",
  read_only: "Read-only",
};

const ROLE_COLORS: Record<string, string> = {
  super_admin: "bg-purple-100 text-purple-800 dark:bg-purple-900/40 dark:text-purple-200",
  admin: "bg-blue-100 text-blue-800 dark:bg-blue-900/40 dark:text-blue-200",
  manager: "bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-200",
  technician: "bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-200",
  dispatcher: "bg-cyan-100 text-cyan-800 dark:bg-cyan-900/40 dark:text-cyan-200",
  sales: "bg-pink-100 text-pink-800 dark:bg-pink-900/40 dark:text-pink-200",
  billing: "bg-orange-100 text-orange-800 dark:bg-orange-900/40 dark:text-orange-200",
  read_only: "bg-gray-100 text-gray-700 dark:bg-gray-800 dark:text-gray-200",
};

export default function DemoSignInPage() {
  const [, setLocation] = useLocation();
  const [users, setUsers] = useState<DemoUser[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [signingInId, setSigningInId] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch(`${basePath}/api/demo/users`, { credentials: "include" });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = (await res.json()) as DemoUser[];
        if (!cancelled) setUsers(data);
      } catch (err) {
        if (!cancelled) setError(err instanceof Error ? err.message : "Failed to load users");
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, []);

  const filtered = useMemo(() => {
    if (!users) return [];
    const q = search.trim().toLowerCase();
    if (!q) return users;
    return users.filter(
      (u) =>
        u.name.toLowerCase().includes(q) ||
        u.email.toLowerCase().includes(q) ||
        u.role.toLowerCase().includes(q) ||
        (u.department ?? "").toLowerCase().includes(q),
    );
  }, [users, search]);

  function pickUser(u: DemoUser) {
    setSigningInId(u.id);
    window.localStorage.setItem("portalDemoUserId", u.id);
    // Brief tick so the spinner renders before navigation, then go to portal.
    setTimeout(() => setLocation("/portal"), 50);
  }

  return (
    <div className="min-h-[100dvh] bg-gray-50 dark:bg-gray-950 flex items-center justify-center px-4 py-10">
      <div className="w-full max-w-3xl">
        <div className="text-center mb-8">
          <div className="mx-auto mb-4 h-12 w-12 rounded-xl bg-primary text-primary-foreground flex items-center justify-center font-bold text-lg">
            IT
          </div>
          <h1 className="text-2xl sm:text-3xl font-bold text-gray-900 dark:text-gray-100">
            Demo sign-in
          </h1>
          <p className="mt-2 text-sm text-gray-600 dark:text-gray-400">
            Pick any account below to instantly enter the portal — no password needed.
          </p>
        </div>

        <Card className="shadow-lg">
          <CardContent className="p-5 sm:p-6 space-y-4">
            <div className="relative">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-gray-400" />
              <Input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search by name, role, email, or department..."
                className="pl-9"
                autoFocus
              />
            </div>

            {loading && (
              <div className="space-y-2">
                {[1, 2, 3, 4].map((i) => (
                  <div key={i} className="flex items-center gap-3 p-3 rounded-md border">
                    <Skeleton className="h-10 w-10 rounded-full" />
                    <div className="flex-1 space-y-1.5">
                      <Skeleton className="h-4 w-40" />
                      <Skeleton className="h-3 w-24" />
                    </div>
                  </div>
                ))}
              </div>
            )}

            {error && !loading && (
              <div className="text-center py-8">
                <AlertTriangle className="mx-auto h-8 w-8 text-red-400 mb-2" />
                <p className="font-medium">Couldn't load demo users</p>
                <p className="text-sm text-gray-500 mt-1">{error}</p>
              </div>
            )}

            {!loading && !error && filtered.length === 0 && (
              <div className="text-center py-8 text-gray-500 text-sm">
                No demo users match "{search}".
              </div>
            )}

            {!loading && !error && filtered.length > 0 && (
              <ul className="divide-y divide-gray-100 dark:divide-gray-800 -mx-2">
                {filtered.map((u) => {
                  const busy = signingInId === u.id;
                  return (
                    <li key={u.id}>
                      <button
                        type="button"
                        disabled={!!signingInId}
                        onClick={() => pickUser(u)}
                        className="group w-full flex items-center gap-3 px-2 py-3 rounded-md text-left hover:bg-gray-50 dark:hover:bg-gray-900 focus:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50 disabled:cursor-wait transition-colors"
                      >
                        <UserAvatar
                          name={u.name}
                          avatarUrl={u.avatarUrl ?? undefined}
                          size="md"
                        />
                        <div className="flex-1 min-w-0">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="font-medium text-gray-900 dark:text-gray-100 truncate">
                              {u.name}
                            </span>
                            <Badge className={`${ROLE_COLORS[u.role] ?? ROLE_COLORS.read_only} text-[10px] font-medium border-0 hover:bg-current/0`}>
                              {ROLE_LABELS[u.role] ?? u.role}
                            </Badge>
                          </div>
                          <div className="text-xs text-gray-500 dark:text-gray-400 truncate">
                            {u.email}
                            {u.department ? ` · ${u.department}` : ""}
                          </div>
                        </div>
                        <span className="text-xs text-gray-400 dark:text-gray-500 group-hover:text-primary inline-flex items-center gap-1 shrink-0">
                          {busy ? "Signing in..." : "Sign in"}
                          <ArrowRight className="h-3.5 w-3.5" />
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </CardContent>
        </Card>

        <p className="mt-4 text-center text-xs text-gray-500">
          Demo mode — passwords disabled. Disable this screen by deploying the app to production.
        </p>
      </div>
    </div>
  );
}
