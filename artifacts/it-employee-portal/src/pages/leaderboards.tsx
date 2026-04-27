import { useMemo, useState } from "react";
import {
  useGetLeaderboards,
  useGetSession,
  type LeaderboardCategory,
  type LeaderboardEntry,
  type GetLeaderboardsPeriod,
} from "@workspace/api-client-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { UserLink } from "@/components/user-link";
import { Trophy, Medal, Lock, AlertTriangle, ShieldAlert } from "lucide-react";
import { useCanPermissionState } from "@/hooks/use-can-permission";

const PERIOD_OPTIONS: { value: GetLeaderboardsPeriod; label: string }[] = [
  { value: "daily", label: "Today" },
  { value: "weekly", label: "Past week" },
  { value: "monthly", label: "Past month" },
  { value: "quarterly", label: "Past quarter" },
  { value: "yearly", label: "Past year" },
  { value: "custom", label: "Custom range" },
];

const ROLE_OPTIONS = [
  "super_admin",
  "admin",
  "manager",
  "technician",
  "dispatcher",
  "sales",
  "billing",
  "read_only",
] as const;

function formatValue(value: number, unit: string): string {
  if (unit === "h") return `${value}h`;
  if (unit === "%") return `${value > 0 ? "+" : ""}${value}%`;
  return `${value} ${unit}`;
}

function rankBadge(rank: number) {
  if (rank === 1) return "bg-yellow-100 text-yellow-800 dark:bg-yellow-950 dark:text-yellow-300";
  if (rank === 2) return "bg-gray-100 text-gray-800 dark:bg-gray-800 dark:text-gray-200";
  if (rank === 3) return "bg-orange-100 text-orange-800 dark:bg-orange-950 dark:text-orange-300";
  return "bg-muted text-muted-foreground";
}

function CategoryCard({ category }: { category: LeaderboardCategory }) {
  return (
    <Card data-testid={`leaderboard-card-${category.key}`}>
      <CardHeader>
        <div className="flex items-start justify-between gap-2">
          <div>
            <CardTitle className="text-base flex items-center gap-2">
              <Trophy className="h-4 w-4 text-primary" />
              {category.name}
            </CardTitle>
            <CardDescription>{category.description}</CardDescription>
          </div>
          {category.sensitive && (
            <span
              className="inline-flex items-center gap-1 text-xs px-2 py-0.5 rounded-full bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300"
              title="Marked sensitive — only admins see this category"
            >
              <Lock className="h-3 w-3" /> Sensitive
            </span>
          )}
        </div>
      </CardHeader>
      <CardContent>
        {category.noData ? (
          <p className="text-sm text-muted-foreground py-4 text-center">No data for this period.</p>
        ) : (
          <ol className="space-y-2">
            {category.entries.map((entry: LeaderboardEntry) => (
              <li
                key={entry.userId}
                className="flex items-center gap-3 py-1.5"
                data-testid={`leaderboard-row-${category.key}-${entry.rank}`}
              >
                <span
                  className={`inline-flex items-center justify-center w-6 h-6 rounded-full text-xs font-bold ${rankBadge(entry.rank)}`}
                >
                  {entry.rank <= 3 ? <Medal className="h-3.5 w-3.5" /> : entry.rank}
                </span>
                <UserLink
                  userId={entry.userId}
                  name={entry.userName}
                  avatarUrl={entry.avatarUrl ?? null}
                  showAvatar
                  avatarSize="sm"
                  testIdSuffix={`leaderboard-${category.key}-${entry.userId}`}
                  className="flex-1 min-w-0"
                >
                  <span className="flex flex-col min-w-0">
                    <span className="truncate font-medium text-sm">{entry.userName}</span>
                    <span className="truncate text-xs text-muted-foreground capitalize">
                      {entry.role.replace(/_/g, " ")}
                      {entry.department ? ` · ${entry.department}` : ""}
                    </span>
                  </span>
                </UserLink>
                <span className="text-sm font-semibold tabular-nums shrink-0">
                  {formatValue(entry.value, category.unit)}
                </span>
              </li>
            ))}
          </ol>
        )}
      </CardContent>
    </Card>
  );
}

export default function Leaderboards() {
  const { data: session } = useGetSession();
  const [period, setPeriod] = useState<GetLeaderboardsPeriod>("monthly");
  const [role, setRole] = useState<string>("__all__");
  const [department, setDepartment] = useState("");
  const [team, setTeam] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");

  const params = useMemo(() => {
    const p: Record<string, string> = { period };
    if (role && role !== "__all__") p.role = role;
    if (department.trim()) p.department = department.trim();
    if (team.trim()) p.team = team.trim();
    if (period === "custom") {
      if (from) p.from = new Date(from).toISOString();
      if (to) p.to = new Date(to).toISOString();
    }
    return p;
  }, [period, role, department, team, from, to]);

  const { data, isLoading, error } = useGetLeaderboards(params);

  const isManager = session?.user.role === "manager";

  return (
    <div className="space-y-6">
      <div className="flex items-start gap-4 pb-2 border-b">
        <div className="mt-1 p-2 rounded-lg bg-muted text-yellow-600">
          <Trophy className="h-5 w-5" />
        </div>
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Leaderboards</h1>
          <p className="text-sm text-muted-foreground mt-0.5 max-w-2xl">
            See who's leading on tickets, hours, response time, and more. Click any name to open
            their profile.
            {data?.scope.managerOnlyTeam && isManager && (
              <span className="block mt-1 text-xs">
                Showing only your direct reports — admins can switch this in settings.
              </span>
            )}
          </p>
        </div>
      </div>

      <Card>
        <CardContent className="pt-6">
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <div>
              <Label htmlFor="period">Period</Label>
              <Select value={period} onValueChange={(v) => setPeriod(v as GetLeaderboardsPeriod)}>
                <SelectTrigger id="period" data-testid="select-leaderboard-period">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {PERIOD_OPTIONS.map((p) => (
                    <SelectItem key={p.value} value={p.value}>{p.label}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label htmlFor="role">Role</Label>
              <Select value={role} onValueChange={setRole}>
                <SelectTrigger id="role" data-testid="select-leaderboard-role">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="__all__">All roles</SelectItem>
                  {ROLE_OPTIONS.map((r) => (
                    <SelectItem key={r} value={r} className="capitalize">{r.replace(/_/g, " ")}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label htmlFor="department">Department</Label>
              <Input
                id="department"
                value={department}
                onChange={(e) => setDepartment(e.target.value)}
                placeholder="e.g. Operations"
                data-testid="input-leaderboard-department"
              />
            </div>
            <div>
              <Label htmlFor="team">Team (manager ID)</Label>
              <Input
                id="team"
                value={team}
                onChange={(e) => setTeam(e.target.value)}
                placeholder="Manager's user ID"
                data-testid="input-leaderboard-team"
              />
            </div>
          </div>
          {period === "custom" && (
            <div className="grid gap-4 sm:grid-cols-2 mt-4">
              <div>
                <Label htmlFor="from">From</Label>
                <Input id="from" type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
              </div>
              <div>
                <Label htmlFor="to">To</Label>
                <Input id="to" type="date" value={to} onChange={(e) => setTo(e.target.value)} />
              </div>
            </div>
          )}
        </CardContent>
      </Card>

      {error && (
        <div className="flex items-center gap-2 p-4 rounded-md border border-destructive/50 text-destructive text-sm">
          <AlertTriangle className="h-4 w-4" /> Failed to load leaderboards.
        </div>
      )}

      {isLoading && (
        <div className="text-sm text-muted-foreground">Loading…</div>
      )}

      {data && !data.enabled && (
        <Card>
          <CardContent className="pt-6 text-center text-sm text-muted-foreground">
            Leaderboards are currently disabled. Ask an admin to enable them in the admin panel.
          </CardContent>
        </Card>
      )}

      {data && data.enabled && data.categories.length === 0 && (
        <Card>
          <CardContent className="pt-6 text-center text-sm text-muted-foreground">
            No leaderboards are enabled. Enable categories in the admin panel.
          </CardContent>
        </Card>
      )}

      {data && data.enabled && data.categories.length > 0 && (
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          {data.categories.map((cat) => (
            <CategoryCard key={cat.key} category={cat} />
          ))}
        </div>
      )}
    </div>
  );
}
