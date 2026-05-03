import { useMemo, useState } from "react";
import { Link } from "wouter";
import { useInfiniteQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { listActivity, clearActivityLog, useGetSession } from "@workspace/api-client-react";
import type { ActivityItem } from "@workspace/api-client-react";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import {
  Select,
  SelectTrigger,
  SelectValue,
  SelectContent,
  SelectItem,
} from "@/components/ui/select";
import { Popover, PopoverTrigger, PopoverContent } from "@/components/ui/popover";
import { Checkbox } from "@/components/ui/checkbox";
import { ScrollArea } from "@/components/ui/scroll-area";
import { ChevronDown } from "lucide-react";
import { UserAvatar } from "@/components/user-avatar";
import { UserLink } from "@/components/user-link";
import { MentionText } from "@/components/mention-text";
import { formatDistanceToNow, startOfDay, subDays, format as dfnsFormat } from "date-fns";
import { useDateFormat } from "@/hooks/use-date-format";
import { formatDateTime as fmtDateTimeRaw } from "@/lib/date-format";
import type { DateTimeFormatSettings } from "@workspace/api-client-react";
import {
  Activity as ActivityIcon,
  Ticket as TicketIcon,
  CheckSquare,
  Calendar,
  Clock,
  Lock,
  Megaphone,
  FileText,
  Users,
  ShieldAlert,
  LogIn,
  LogOut,
  CalendarOff,
  ListChecks,
  Settings,
  Plus,
  Pencil,
  Trash2,
  Search as SearchIcon,
  Filter as FilterIcon,
  Download,
  Upload,
  X,
} from "lucide-react";
import { useToast } from "@/hooks/use-toast";

type DateRangeKey = "today" | "7d" | "30d" | "all" | "custom";

const DATE_RANGE_LABELS: Record<DateRangeKey, string> = {
  today: "Today",
  "7d": "Last 7 days",
  "30d": "Last 30 days",
  all: "All time",
  custom: "Custom range",
};

const ACTION_LABELS: Record<string, string> = {
  login: "Signed in",
  logout: "Signed out",
  clock_in: "Clocked in",
  clock_out: "Clocked out",
  ticket_create: "Created ticket",
  ticket_update: "Updated ticket",
  ticket_delete: "Deleted ticket",
  ticket_comment: "Commented on ticket",
  ticket_visibility_change: "Changed ticket visibility",
  task_create: "Created task",
  task_update: "Updated task",
  task_delete: "Deleted task",
  client_create: "Created client",
  client_update: "Updated client",
  client_delete: "Deleted client",
  note_create: "Added client note",
  vault_access: "Accessed vault item",
  vault_view: "Revealed vault entry",
  vault_create: "Created vault entry",
  vault_update: "Updated vault entry",
  vault_delete: "Deleted vault entry",
  asset_create: "Created asset",
  asset_update: "Updated asset",
  asset_bulk_import: "Imported assets",
  asset_bulk_import_undo: "Undid asset import",
  pto_request: "Requested PTO",
  pto_decision: "Updated PTO request",
  schedule_update: "Updated schedule",
  announcement_create: "Posted announcement",
  announcement_update: "Updated announcement",
  sop_create: "Created SOP",
  sop_update: "Updated SOP",
  checklist_template_update: "Updated checklist template",
  checklist_complete: "Completed checklist item",
  user_create: "Added user",
  user_update: "Updated user",
  user_delete: "Removed user",
  settings_update: "Updated settings",
  permission_update: "Changed permissions",
  comment: "Commented",
};

function actionLabel(action: string): string {
  if (ACTION_LABELS[action]) return ACTION_LABELS[action];
  return action.replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
}

function entityLabel(entity: string): string {
  if (!entity) return "";
  return entity.replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
}

function iconForAction(action: string): React.ComponentType<{ className?: string }> {
  if (action.startsWith("login")) return LogIn;
  if (action.startsWith("logout")) return LogOut;
  if (action.startsWith("clock_")) return Clock;
  if (action.startsWith("ticket_create") || action === "ticket_comment") return Plus;
  if (action.startsWith("ticket_delete")) return Trash2;
  if (action.startsWith("ticket_")) return TicketIcon;
  if (action.startsWith("task_create")) return Plus;
  if (action.startsWith("task_delete")) return Trash2;
  if (action.startsWith("task_")) return CheckSquare;
  if (action.startsWith("client_") || action === "note_create") return Users;
  if (action.startsWith("vault_")) return Lock;
  if (action === "asset_bulk_import" || action === "asset_bulk_import_undo") return Upload;
  if (action.startsWith("asset_")) return Settings;
  if (action.startsWith("pto_")) return CalendarOff;
  if (action.startsWith("schedule_")) return Calendar;
  if (action.startsWith("announcement_")) return Megaphone;
  if (action.startsWith("sop_")) return FileText;
  if (action.startsWith("checklist_")) return ListChecks;
  if (action.startsWith("user_") || action.startsWith("permission_")) return ShieldAlert;
  if (action.startsWith("settings_")) return Settings;
  if (action === "comment") return Pencil;
  return ActivityIcon;
}

function colorForAction(action: string): string {
  if (action.includes("delete")) return "text-destructive bg-destructive/10";
  if (action.includes("create")) return "text-green-600 bg-green-100 dark:text-green-400 dark:bg-green-500/10";
  if (action.startsWith("clock_") || action.startsWith("login") || action.startsWith("logout")) return "text-blue-600 bg-blue-100 dark:text-blue-400 dark:bg-blue-500/10";
  if (action.startsWith("vault_") || action.startsWith("permission_") || action.startsWith("user_")) return "text-amber-600 bg-amber-100 dark:text-amber-400 dark:bg-amber-500/10";
  return "text-gray-600 bg-gray-100 dark:text-gray-300 dark:bg-gray-800";
}


function dateLowerBound(range: DateRangeKey): Date | null {
  const now = new Date();
  if (range === "today") return startOfDay(now);
  if (range === "7d") return startOfDay(subDays(now, 6));
  if (range === "30d") return startOfDay(subDays(now, 29));
  return null;
}

function parseLocalDateInput(value: string): Date | null {
  if (!value) return null;
  const [y, m, d] = value.split("-").map(Number);
  if (!y || !m || !d) return null;
  return new Date(y, m - 1, d, 0, 0, 0, 0);
}

/**
 * Neutralise CSV/Excel formula injection.
 *
 * If a cell starts (after optional whitespace) with one of the formula
 * trigger characters that Excel/Sheets/LibreOffice will evaluate, prefix
 * it with a single quote so the value is rendered literally instead of
 * being executed as a formula. This is the OWASP-recommended mitigation
 * for compliance/audit CSV exports — without it, a logged summary like
 * `=HYPERLINK("https://evil","click")` would phone home when an auditor
 * opens the file.
 *
 * Trigger set covers `= + - @` plus the less-known tab and CR variants.
 */
function neutralizeFormula(value: string): string {
  if (value.length === 0) return value;
  if (/^[\s]*[=+\-@\t\r]/.test(value)) return `'${value}`;
  return value;
}

function csvField(v: unknown): string {
  if (v === null || v === undefined) return "";
  const safe = neutralizeFormula(String(v));
  // RFC 4180: any field containing a quote, comma, CR, or LF must be
  // double-quoted, and embedded quotes are doubled.
  if (/[",\r\n]/.test(safe)) return `"${safe.replace(/"/g, '""')}"`;
  return safe;
}

/**
 * Build the CSV body for the activity export. Pure, side-effect free —
 * easy to reason about and trivial to unit-test.
 *
 * Header row is emitted verbatim — callers MUST pass trusted static
 * literals (e.g. column names defined in code). Data fields are passed
 * through `csvField` for both formula neutralisation and RFC 4180 quoting.
 * The result is prefixed with a UTF-8 BOM (so Excel detects the encoding)
 * and uses CRLF line endings (the RFC 4180 default).
 */
export function serializeActivityCsv(headers: string[], items: ActivityItem[], fmt?: DateTimeFormatSettings): string {
  const lines = [
    headers.join(","),
    ...items.map((i) =>
      [
        i.createdAt,
        fmt ? fmtDateTimeRaw(i.createdAt, fmt) : i.createdAt,
        i.actorName,
        i.action,
        i.entityType ?? "",
        i.entityId ?? "",
        i.summary ?? "",
      ]
        .map(csvField)
        .join(","),
    ),
  ];
  return "\uFEFF" + lines.join("\r\n") + "\r\n";
}

function entityHref(item: ActivityItem): string | null {
  if (!item.entityId) return null;
  switch (item.entityType) {
    case "ticket": return `/tickets/${item.entityId}`;
    case "client": return `/clients/${item.entityId}`;
    case "asset": return `/assets`;
    case "asset_import_batch": return `/assets?importBatch=${item.entityId}`;
    case "task": return `/tasks`;
    case "announcement": return `/announcements`;
    case "sop": return `/sops`;
    case "pto": return `/pto`;
    default: return null;
  }
}

export default function Activity() {
  const { fmt, fmtDayHeader, fmtDateTime } = useDateFormat();
  const { data: session } = useGetSession();
  const role = session?.user.role ?? "";
  const isPrivileged = role === "super_admin" || role === "admin" || role === "manager";
  const canClearLog = role === "super_admin";

  const PAGE_SIZE = 120;
  type ActivityCursor = { before: string; beforeId: string } | undefined;
  const {
    data: activity,
    isLoading,
    isError,
    error,
    refetch,
    fetchNextPage,
    hasNextPage,
    isFetchingNextPage,
  } = useInfiniteQuery({
    queryKey: ["/api/activity", { limit: PAGE_SIZE }],
    initialPageParam: undefined as ActivityCursor,
    queryFn: ({ pageParam, signal }) =>
      listActivity(
        { limit: PAGE_SIZE, ...(pageParam ? { before: pageParam.before, beforeId: pageParam.beforeId } : {}) },
        { signal },
      ),
    // We're at the end when the API returned fewer rows than we asked for.
    // The cursor must include the oldest item's id as a tiebreaker — without
    // it, any other rows that share the cursor's millisecond timestamp would
    // be silently skipped on the next page.
    getNextPageParam: (lastPage): ActivityCursor => {
      if (lastPage.length < PAGE_SIZE) return undefined;
      const last = lastPage[lastPage.length - 1];
      if (!last) return undefined;
      return { before: last.createdAt, beforeId: last.id };
    },
  });

  const [search, setSearch] = useState("");
  const [actionFilter, setActionFilter] = useState<string[]>([]);
  const [entityFilter, setEntityFilter] = useState<string>("all");
  const [actorFilter, setActorFilter] = useState<string>("all");
  const [dateRange, setDateRange] = useState<DateRangeKey>("7d");
  const [customFrom, setCustomFrom] = useState<string>("");
  const [customTo, setCustomTo] = useState<string>("");

  const items: ActivityItem[] = useMemo(
    () => activity?.pages.flat() ?? [],
    [activity],
  );

  const actionOptions = useMemo(() => Array.from(new Set(items.map(i => i.action))).sort(), [items]);
  const entityOptions = useMemo(() => Array.from(new Set(items.map(i => i.entityType).filter(Boolean))).sort(), [items]);
  const actorOptions = useMemo(() => {
    const map = new Map<string, string>();
    for (const i of items) map.set(i.actorId, i.actorName);
    return Array.from(map.entries()).sort((a, b) => a[1].localeCompare(b[1]));
  }, [items]);

  // The backend already scopes activity by role (managers/admins see all, others
  // see only their own). Show the actor filter when the dataset spans multiple
  // actors, regardless of viewer role.
  const showActorFilter = actorOptions.length > 1;

  const filtered = useMemo(() => {
    const lowerBound = dateRange === "custom" ? parseLocalDateInput(customFrom) : dateLowerBound(dateRange);
    const upperBoundRaw = dateRange === "custom" ? parseLocalDateInput(customTo) : null;
    const upperBound = upperBoundRaw ? new Date(upperBoundRaw.getTime() + 24 * 60 * 60 * 1000 - 1) : null;
    const q = search.trim().toLowerCase();
    return items.filter((i) => {
      if (actionFilter.length > 0 && !actionFilter.includes(i.action)) return false;
      if (entityFilter !== "all" && i.entityType !== entityFilter) return false;
      if (showActorFilter && actorFilter !== "all" && i.actorId !== actorFilter) return false;
      const created = new Date(i.createdAt);
      if (lowerBound && created < lowerBound) return false;
      if (upperBound && created > upperBound) return false;
      if (q) {
        const hay = `${i.summary} ${i.actorName} ${actionLabel(i.action)} ${entityLabel(i.entityType)}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [items, actionFilter, entityFilter, actorFilter, dateRange, customFrom, customTo, search, showActorFilter]);

  const grouped = useMemo(() => {
    const groups = new Map<string, { date: Date; items: ActivityItem[] }>();
    for (const i of filtered) {
      const localDay = startOfDay(new Date(i.createdAt));
      const key = dfnsFormat(localDay, "yyyy-MM-dd");
      const bucket = groups.get(key);
      if (bucket) {
        bucket.items.push(i);
      } else {
        groups.set(key, { date: localDay, items: [i] });
      }
    }
    return Array.from(groups.entries())
      .sort((a, b) => (a[0] < b[0] ? 1 : -1))
      .map(([key, { date, items: list }]) => ({
        key,
        date,
        items: list.slice().sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1)),
      }));
  }, [filtered]);

  const totalUnfiltered = items.length;
  const hasActiveFilters = search.trim() !== "" || actionFilter.length > 0 || entityFilter !== "all" || actorFilter !== "all" || dateRange !== "7d";

  const clearFilters = () => {
    setSearch("");
    setActionFilter([]);
    setEntityFilter("all");
    setActorFilter("all");
    setDateRange("7d");
  };

  const toggleAction = (action: string) => {
    setActionFilter((prev) =>
      prev.includes(action) ? prev.filter((a) => a !== action) : [...prev, action],
    );
  };

  const actionFilterLabel =
    actionFilter.length === 0
      ? "All actions"
      : actionFilter.length === 1
      ? actionLabel(actionFilter[0])
      : `${actionFilter.length} actions`;

  const { toast } = useToast();
  const qc = useQueryClient();
  const canExport = isPrivileged;
  const [clearOpen, setClearOpen] = useState(false);
  const [clearing, setClearing] = useState(false);

  const handleClearLog = async () => {
    setClearing(true);
    try {
      const result = await clearActivityLog();
      // Refetch from page 1 — the wipe + re-recorded clear entry replaces
      // every cached page.
      await qc.invalidateQueries({ queryKey: ["/api/activity", { limit: PAGE_SIZE }] });
      await refetch();
      toast({
        title: "Activity log cleared",
        description: `${result.deleted} event${result.deleted === 1 ? "" : "s"} removed. The clear action itself was recorded.`,
      });
      setClearOpen(false);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Unknown error";
      toast({ title: "Could not clear log", description: msg, variant: "destructive" });
    } finally {
      setClearing(false);
    }
  };
  // CSV is built client-side from the same `filtered` view the user sees on
  // screen, so every active filter (search, date, action, entity, actor) is
  // honoured naturally — the canonical "what auditors are looking at right
  // now" snapshot. If older events haven't been loaded yet we surface a
  // tooltip so the operator knows to "Load older events" first.
  const handleExportCsv = () => {
    if (filtered.length === 0) return;
    const headers = ["timestamp_iso", "timestamp_local", "actor", "action", "entity_type", "entity_id", "summary"];
    const csv = serializeActivityCsv(headers, filtered, fmt);
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `activity-log-${dfnsFormat(new Date(), "yyyy-MM-dd-HHmm")}.csv`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    toast({
      title: "Activity log exported",
      description: `${filtered.length} event${filtered.length === 1 ? "" : "s"} written to CSV.`,
    });
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Activity Log</h1>
          <p className="text-sm text-gray-500 mt-1">
            {isPrivileged
              ? "A live audit trail of actions across the portal."
              : "Your recent actions across the portal."}
          </p>
        </div>
        <div className="flex items-center gap-2">
          {canExport && (
            <TooltipProvider delayDuration={200}>
              <Tooltip>
                <TooltipTrigger asChild>
                  {/* span wrapper so the tooltip still fires when the button is disabled */}
                  <span className="inline-flex">
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={handleExportCsv}
                      disabled={isLoading || filtered.length === 0}
                      data-testid="activity-export-csv"
                      aria-label="Export activity log to CSV"
                    >
                      <Download className="h-4 w-4 mr-2" />
                      Export CSV
                    </Button>
                  </span>
                </TooltipTrigger>
                <TooltipContent side="bottom">
                  {filtered.length === 0
                    ? "Nothing to export with the current filters."
                    : hasNextPage
                    ? `Exports the ${filtered.length} event${filtered.length === 1 ? "" : "s"} currently shown. Load older events first to include them.`
                    : `Exports the ${filtered.length} event${filtered.length === 1 ? "" : "s"} matching your filters.`}
                </TooltipContent>
              </Tooltip>
            </TooltipProvider>
          )}
          {canClearLog && (
            <Button
              variant="outline"
              size="sm"
              onClick={() => setClearOpen(true)}
              disabled={isLoading || totalUnfiltered === 0}
              data-testid="activity-clear-log"
              aria-label="Clear activity log"
              className="text-red-600 hover:text-red-700 hover:bg-red-50 dark:hover:bg-red-950 border-red-200 dark:border-red-900"
            >
              <Trash2 className="h-4 w-4 mr-2" />
              Clear log
            </Button>
          )}
        </div>
      </div>

      {canClearLog && (
        <AlertDialog open={clearOpen} onOpenChange={setClearOpen}>
          <AlertDialogContent data-testid="activity-clear-log-dialog">
            <AlertDialogHeader>
              <AlertDialogTitle>Clear the entire activity log?</AlertDialogTitle>
              <AlertDialogDescription>
                This permanently deletes every audit event for your company.
                This cannot be undone. The clear action itself will be
                re-recorded so the wipe stays attributable.
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel disabled={clearing} data-testid="activity-clear-log-cancel">
                Cancel
              </AlertDialogCancel>
              <AlertDialogAction
                onClick={(e) => { e.preventDefault(); void handleClearLog(); }}
                disabled={clearing}
                data-testid="activity-clear-log-confirm"
                className="bg-red-600 text-white hover:bg-red-700 focus:ring-red-600"
              >
                {clearing ? "Clearing..." : "Yes, clear log"}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      )}

      <Card>
        <CardContent className="p-4">
          <div className="flex flex-col gap-3">
            <div className="flex flex-col lg:flex-row gap-3">
              <div className="relative flex-1">
                <SearchIcon className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-gray-400" />
                <Input
                  placeholder="Search summaries, actors, actions…"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  className="pl-9"
                  data-testid="activity-search"
                  aria-label="Search activity"
                />
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                <Select value={dateRange} onValueChange={(v) => setDateRange(v as DateRangeKey)}>
                  <SelectTrigger data-testid="activity-filter-date" className="w-full" aria-label="Filter by date range"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {(Object.keys(DATE_RANGE_LABELS) as DateRangeKey[]).map(k => (
                      <SelectItem key={k} value={k}>{DATE_RANGE_LABELS[k]}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <Popover>
                  <PopoverTrigger asChild>
                    <Button
                      type="button"
                      variant="outline"
                      data-testid="activity-filter-action"
                      aria-label="Filter by action"
                      className="w-full justify-between font-normal h-9"
                    >
                      <span className="truncate">{actionFilterLabel}</span>
                      <ChevronDown className="h-4 w-4 opacity-50 shrink-0 ml-2" />
                    </Button>
                  </PopoverTrigger>
                  <PopoverContent align="start" className="w-64 p-0">
                    <div className="flex items-center justify-between px-3 py-2 border-b">
                      <span className="text-xs font-medium text-gray-500">Actions</span>
                      {actionFilter.length > 0 && (
                        <Button
                          variant="ghost"
                          size="sm"
                          className="h-6 text-xs px-2"
                          onClick={() => setActionFilter([])}
                          data-testid="activity-filter-action-clear"
                        >
                          Clear
                        </Button>
                      )}
                    </div>
                    <ScrollArea className="max-h-72">
                      <div className="p-2">
                        {actionOptions.length === 0 ? (
                          <p className="text-xs text-gray-400 px-2 py-3 text-center">No actions available</p>
                        ) : actionOptions.map((a) => {
                          const checked = actionFilter.includes(a);
                          return (
                            <label
                              key={a}
                              className="flex items-center gap-2 px-2 py-1.5 rounded hover:bg-gray-100 dark:hover:bg-gray-800 cursor-pointer text-sm"
                              data-testid={`activity-filter-action-option-${a}`}
                            >
                              <Checkbox
                                checked={checked}
                                onCheckedChange={() => toggleAction(a)}
                              />
                              <span className="truncate">{actionLabel(a)}</span>
                            </label>
                          );
                        })}
                      </div>
                    </ScrollArea>
                  </PopoverContent>
                </Popover>
                <Select value={entityFilter} onValueChange={setEntityFilter}>
                  <SelectTrigger data-testid="activity-filter-entity" className="w-full" aria-label="Filter by entity type"><SelectValue placeholder="Entity" /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">All entities</SelectItem>
                    {entityOptions.map(e => (
                      <SelectItem key={e} value={e}>{entityLabel(e)}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                {showActorFilter && (
                  <Select value={actorFilter} onValueChange={setActorFilter}>
                    <SelectTrigger data-testid="activity-filter-actor" className="w-full" aria-label="Filter by actor"><SelectValue placeholder="Actor" /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="all">All actors</SelectItem>
                      {actorOptions.map(([id, name]) => (
                        <SelectItem key={id} value={id}>{name}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                )}
              </div>
            </div>
            {dateRange === "custom" && (
              <div className="flex items-center gap-2 flex-wrap">
                <label className="text-xs text-gray-500 flex items-center gap-1.5">
                  From
                  <Input
                    type="date"
                    value={customFrom}
                    onChange={(e) => setCustomFrom(e.target.value)}
                    className="h-9 w-40"
                    data-testid="activity-filter-date-from"
                    aria-label="Custom date range from"
                  />
                </label>
                <label className="text-xs text-gray-500 flex items-center gap-1.5">
                  To
                  <Input
                    type="date"
                    value={customTo}
                    onChange={(e) => setCustomTo(e.target.value)}
                    className="h-9 w-40"
                    data-testid="activity-filter-date-to"
                    aria-label="Custom date range to"
                  />
                </label>
              </div>
            )}
            {hasActiveFilters && (
              <div className="flex items-center justify-between text-xs text-gray-500">
                <div className="flex items-center gap-1">
                  <FilterIcon className="h-3.5 w-3.5" />
                  Showing {filtered.length} of {totalUnfiltered} events
                </div>
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-7 text-xs"
                  onClick={clearFilters}
                  data-testid="activity-clear-filters"
                >
                  <X className="h-3 w-3 mr-1" /> Clear filters
                </Button>
              </div>
            )}
          </div>
        </CardContent>
      </Card>

      {isLoading ? (
        <Card>
          <CardContent className="p-4 space-y-4">
            {Array.from({ length: 6 }).map((_, i) => (
              <div key={i} className="flex items-start gap-3">
                <Skeleton className="h-9 w-9 rounded-full" />
                <div className="flex-1 space-y-2">
                  <Skeleton className="h-4 w-2/3" />
                  <Skeleton className="h-3 w-1/3" />
                </div>
              </div>
            ))}
          </CardContent>
        </Card>
      ) : isError ? (
        <Card>
          <CardContent className="p-12 text-center">
            <ShieldAlert className="h-10 w-10 mx-auto text-destructive mb-4" />
            <p className="text-sm font-medium text-gray-900 dark:text-gray-100">Could not load activity</p>
            <p className="text-xs text-gray-500 mt-1">{(error as Error)?.message ?? "An unexpected error occurred."}</p>
            <Button variant="outline" size="sm" className="mt-4" onClick={() => refetch()}>Retry</Button>
          </CardContent>
        </Card>
      ) : filtered.length === 0 ? (
        <Card>
          <CardContent className="p-12 text-center text-gray-500 flex flex-col items-center justify-center">
            <ActivityIcon className="h-10 w-10 mb-4 text-gray-300" />
            <p className="text-sm">
              {totalUnfiltered === 0
                ? "No activity yet."
                : hasNextPage
                ? "No matches in the loaded events. Older events haven't been loaded yet."
                : "No activity matches these filters."}
            </p>
            <div className="flex items-center gap-2 mt-4 flex-wrap justify-center">
              {hasActiveFilters && totalUnfiltered > 0 && (
                <Button variant="outline" size="sm" onClick={clearFilters}>Clear filters</Button>
              )}
              {hasNextPage && (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => fetchNextPage()}
                  disabled={isFetchingNextPage}
                  data-testid="activity-load-more-empty"
                >
                  {isFetchingNextPage ? "Loading…" : "Load older events"}
                </Button>
              )}
            </div>
          </CardContent>
        </Card>
      ) : (
        <TooltipProvider delayDuration={200}>
          <div className="space-y-6">
            {grouped.map(group => (
              <div key={group.key}>
                <h2 className="text-xs font-semibold uppercase tracking-wide text-gray-500 mb-3">
                  {fmtDayHeader(group.date)}
                </h2>
                <Card>
                  <CardContent className="p-0">
                    <ul className="divide-y divide-gray-100 dark:divide-gray-800">
                      {group.items.map(item => {
                        const Icon = iconForAction(item.action);
                        const colorClass = colorForAction(item.action);
                        const href = entityHref(item);
                        const created = new Date(item.createdAt);
                        const row = (
                          <div className="p-4 flex items-start gap-3 transition-colors hover:bg-gray-50 dark:hover:bg-gray-900/40">
                            <div className={`shrink-0 mt-0.5 w-9 h-9 rounded-full flex items-center justify-center ${colorClass}`}>
                              <Icon className="h-4 w-4" />
                            </div>
                            <div className="flex-1 min-w-0">
                              <div className="flex items-center gap-2 flex-wrap">
                                <UserLink
                                  userId={item.actorId}
                                  name={item.actorName}
                                  avatarUrl={item.actorAvatarUrl}
                                  showAvatar
                                  avatarSize="xs"
                                  className="text-sm font-medium text-gray-900 dark:text-gray-100"
                                />
                                <Badge variant="secondary" className="text-[10px] uppercase tracking-wide">{actionLabel(item.action)}</Badge>
                                {item.entityType && (
                                  <Badge variant="outline" className="text-[10px] uppercase tracking-wide">{entityLabel(item.entityType)}</Badge>
                                )}
                              </div>
                              <p className="text-sm text-gray-600 dark:text-gray-300 mt-1 break-words"><MentionText body={item.summary} /></p>
                            </div>
                            <Tooltip>
                              <TooltipTrigger asChild>
                                <span className="shrink-0 text-xs text-gray-400 mt-1" data-testid="activity-row-time">
                                  {formatDistanceToNow(created, { addSuffix: true })}
                                </span>
                              </TooltipTrigger>
                              <TooltipContent>{fmtDateTime(created)}</TooltipContent>
                            </Tooltip>
                          </div>
                        );
                        return (
                          <li key={item.id} data-testid="activity-row">
                            {href ? (
                              <Link href={href} className="block focus:outline-none focus:ring-2 focus:ring-primary focus:ring-inset">
                                {row}
                              </Link>
                            ) : row}
                          </li>
                        );
                      })}
                    </ul>
                  </CardContent>
                </Card>
              </div>
            ))}
            <div className="flex flex-col items-center gap-2 pt-2">
              {hasNextPage ? (
                <Button
                  variant="outline"
                  onClick={() => fetchNextPage()}
                  disabled={isFetchingNextPage}
                  data-testid="activity-load-more"
                >
                  {isFetchingNextPage ? "Loading…" : "Load older events"}
                </Button>
              ) : (
                items.length > 0 && (
                  <p className="text-xs text-gray-400" data-testid="activity-end-of-history">
                    You've reached the end of the activity log.
                  </p>
                )
              )}
            </div>
          </div>
        </TooltipProvider>
      )}
    </div>
  );
}
