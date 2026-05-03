import { useEffect, useMemo, useRef, useState } from "react";
import { useLocation } from "wouter";
import {
  Search as SearchIcon,
  User as UserIcon,
  Ticket as TicketIcon,
  Building2,
  Laptop,
  BookOpen,
  Megaphone,
  CheckSquare,
  Settings as SettingsIcon,
  Compass,
  X,
  type LucideIcon,
} from "lucide-react";
import { Command as CommandPrimitive } from "cmdk";
import {
  useGlobalSearch,
  getGlobalSearchQueryKey,
  type SearchResult,
  type SearchResultGroup,
  SearchResultType,
} from "@workspace/api-client-react";
import { cn } from "@/lib/utils";

type TypeStyle = {
  icon: LucideIcon;
  badgeClass: string;
  iconClass: string;
};

const TYPE_STYLES: Record<SearchResultType, TypeStyle> = {
  [SearchResultType.user]: {
    icon: UserIcon,
    badgeClass: "bg-blue-100 text-blue-700 dark:bg-blue-950/40 dark:text-blue-300",
    iconClass: "text-blue-600 dark:text-blue-400",
  },
  [SearchResultType.ticket]: {
    icon: TicketIcon,
    badgeClass: "bg-amber-100 text-amber-700 dark:bg-amber-950/40 dark:text-amber-300",
    iconClass: "text-amber-600 dark:text-amber-400",
  },
  [SearchResultType.client]: {
    icon: Building2,
    badgeClass: "bg-emerald-100 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300",
    iconClass: "text-emerald-600 dark:text-emerald-400",
  },
  [SearchResultType.device]: {
    icon: Laptop,
    badgeClass: "bg-violet-100 text-violet-700 dark:bg-violet-950/40 dark:text-violet-300",
    iconClass: "text-violet-600 dark:text-violet-400",
  },
  [SearchResultType.sop]: {
    icon: BookOpen,
    badgeClass: "bg-sky-100 text-sky-700 dark:bg-sky-950/40 dark:text-sky-300",
    iconClass: "text-sky-600 dark:text-sky-400",
  },
  [SearchResultType.announcement]: {
    icon: Megaphone,
    badgeClass: "bg-rose-100 text-rose-700 dark:bg-rose-950/40 dark:text-rose-300",
    iconClass: "text-rose-600 dark:text-rose-400",
  },
  [SearchResultType.task]: {
    icon: CheckSquare,
    badgeClass: "bg-teal-100 text-teal-700 dark:bg-teal-950/40 dark:text-teal-300",
    iconClass: "text-teal-600 dark:text-teal-400",
  },
  [SearchResultType.admin_setting]: {
    icon: SettingsIcon,
    badgeClass: "bg-slate-200 text-slate-700 dark:bg-slate-800 dark:text-slate-300",
    iconClass: "text-slate-600 dark:text-slate-400",
  },
  [SearchResultType.page]: {
    icon: Compass,
    badgeClass: "bg-indigo-100 text-indigo-700 dark:bg-indigo-950/40 dark:text-indigo-300",
    iconClass: "text-indigo-600 dark:text-indigo-400",
  },
};

// Debounce in a hook-friendly way. 150ms is short enough that the dropdown
// feels live, long enough to coalesce a flurry of keystrokes into a single
// /search request.
function useDebouncedValue<T>(value: T, delayMs: number): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setDebounced(value), delayMs);
    return () => clearTimeout(t);
  }, [value, delayMs]);
  return debounced;
}

export function GlobalSearch() {
  const [, setLocation] = useLocation();
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const [mobileExpanded, setMobileExpanded] = useState(false);

  const debouncedQuery = useDebouncedValue(query.trim(), 150);
  const enabled = debouncedQuery.length > 0;

  const containerRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const {
    data,
    isLoading,
    isFetching,
    isError,
  } = useGlobalSearch(
    { q: debouncedQuery },
    {
      query: {
        queryKey: getGlobalSearchQueryKey({ q: debouncedQuery }),
        enabled,
        staleTime: 30_000,
      },
    },
  );

  const groups: SearchResultGroup[] = useMemo(() => data?.groups ?? [], [data]);
  const flatResults: SearchResult[] = useMemo(
    () => groups.flatMap((g) => g.results),
    [groups],
  );

  // ⌘K / Ctrl+K focuses the search bar, mirroring the previous behaviour.
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      const isModK = (e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k";
      if (isModK) {
        e.preventDefault();
        setMobileExpanded(true);
        // Wait a tick so the input is mounted on mobile before focus.
        setTimeout(() => inputRef.current?.focus(), 0);
        setOpen(true);
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // Click-outside closes the dropdown without losing the query (so Cmd+K
  // re-opens it with the same context).
  useEffect(() => {
    if (!open) return;
    function onClick(e: MouseEvent) {
      const root = containerRef.current;
      if (!root) return;
      if (!root.contains(e.target as Node)) {
        setOpen(false);
        setMobileExpanded(false);
      }
    }
    window.addEventListener("mousedown", onClick);
    return () => window.removeEventListener("mousedown", onClick);
  }, [open]);

  function navigate(url: string) {
    setOpen(false);
    setMobileExpanded(false);
    setLocation(url);
  }

  function handleSeeAll() {
    if (!query.trim()) return;
    navigate(`/search?q=${encodeURIComponent(query.trim())}`);
  }

  // The cmdk `Command` does its own keyboard nav (↑/↓/Enter). We only need
  // to wire Esc → close and Enter-on-empty → /search page.
  function onInputKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.key === "Escape") {
      setOpen(false);
      setMobileExpanded(false);
      inputRef.current?.blur();
    } else if (e.key === "Enter" && flatResults.length === 0 && query.trim()) {
      e.preventDefault();
      handleSeeAll();
    }
  }

  const showDropdown = open && enabled;

  return (
    <>
      {/* Mobile trigger — collapses into an icon when not expanded. */}
      <button
        type="button"
        className={cn(
          "md:hidden inline-flex h-9 w-9 items-center justify-center rounded-md text-gray-600 hover:bg-gray-100 dark:text-gray-300 dark:hover:bg-gray-800",
          mobileExpanded && "hidden",
        )}
        aria-label="Open search"
        onClick={() => {
          setMobileExpanded(true);
          setOpen(true);
          setTimeout(() => inputRef.current?.focus(), 0);
        }}
        data-testid="button-open-mobile-search"
      >
        <SearchIcon className="h-5 w-5" />
      </button>

      <div
        ref={containerRef}
        className={cn(
          "relative",
          // Desktop: inline 320–420px. Mobile: hidden until expanded, then full width.
          mobileExpanded
            ? "fixed inset-x-2 top-2 z-50 md:static md:inset-auto md:top-auto md:z-auto"
            : "hidden md:block",
          "md:w-[22rem] lg:w-[26rem]",
        )}
      >
        <CommandPrimitive
          className="relative w-full overflow-visible bg-transparent"
          shouldFilter={false}
          loop
        >
          <div
            className={cn(
              "flex items-center gap-2 rounded-md border border-input bg-background px-3 h-9 shadow-sm",
              "focus-within:ring-2 focus-within:ring-ring focus-within:ring-offset-1",
            )}
          >
            <SearchIcon className="h-4 w-4 shrink-0 text-muted-foreground" />
            <CommandPrimitive.Input
              ref={inputRef}
              value={query}
              onValueChange={(v: string) => {
                setQuery(v);
                setOpen(true);
              }}
              onFocus={() => setOpen(true)}
              onKeyDown={onInputKeyDown}
              placeholder="Search tickets, people, devices…"
              className="flex-1 bg-transparent text-sm outline-none placeholder:text-muted-foreground"
              data-testid="input-global-search"
            />
            {query ? (
              <button
                type="button"
                onClick={() => {
                  setQuery("");
                  inputRef.current?.focus();
                }}
                className="text-muted-foreground hover:text-foreground"
                aria-label="Clear search"
                data-testid="button-clear-global-search"
              >
                <X className="h-4 w-4" />
              </button>
            ) : (
              <kbd className="pointer-events-none hidden md:inline-flex h-5 select-none items-center gap-1 rounded border bg-muted px-1.5 font-mono text-[10px] font-medium text-muted-foreground">
                <span className="text-xs">⌘</span>K
              </kbd>
            )}
            {mobileExpanded && (
              <button
                type="button"
                onClick={() => {
                  setMobileExpanded(false);
                  setOpen(false);
                }}
                className="md:hidden text-muted-foreground hover:text-foreground"
                aria-label="Close search"
                data-testid="button-close-mobile-search"
              >
                Cancel
              </button>
            )}
          </div>

          {showDropdown && (
            <div
              className="absolute left-0 right-0 mt-2 z-50 rounded-md border bg-popover text-popover-foreground shadow-lg"
              data-testid="dropdown-global-search"
            >
              <CommandPrimitive.List className="max-h-[60vh] overflow-y-auto p-1">
                {isLoading || (isFetching && groups.length === 0) ? (
                  <div className="py-6 text-center text-sm text-muted-foreground" data-testid="status-search-loading">
                    Searching…
                  </div>
                ) : isError ? (
                  <div className="py-6 text-center text-sm text-destructive" data-testid="status-search-error">
                    Couldn't load results. Try again.
                  </div>
                ) : groups.length === 0 ? (
                  <CommandPrimitive.Empty className="py-6 text-center text-sm text-muted-foreground" data-testid="status-search-empty">
                    No matches for "{debouncedQuery}"
                  </CommandPrimitive.Empty>
                ) : (
                  groups.map((group) => {
                    const style = TYPE_STYLES[group.type];
                    const Icon = style?.icon ?? SearchIcon;
                    const extra = Math.max(0, group.total - group.results.length);
                    return (
                      <CommandPrimitive.Group
                        key={group.type}
                        heading={
                          <span className="flex items-center gap-2 px-2 py-1.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                            <Icon className={cn("h-3.5 w-3.5", style?.iconClass)} />
                            {group.label}
                            {extra > 0 && (
                              <span className="ml-1 rounded-full bg-muted px-1.5 py-0.5 text-[10px] font-normal normal-case text-muted-foreground">
                                +{extra} more
                              </span>
                            )}
                          </span>
                        }
                      >
                        {group.results.map((r) => (
                          <CommandPrimitive.Item
                            key={`${group.type}-${r.id}`}
                            value={`${group.type}:${r.id}:${r.title}`}
                            onSelect={() => navigate(r.url)}
                            className={cn(
                              "flex cursor-pointer items-center gap-3 rounded-sm px-2 py-2 text-sm outline-none",
                              "data-[selected=true]:bg-accent data-[selected=true]:text-accent-foreground",
                            )}
                            data-testid={`result-${group.type}-${r.id}`}
                          >
                            <span
                              className={cn(
                                "inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md",
                                style?.badgeClass,
                              )}
                            >
                              <Icon className="h-4 w-4" />
                            </span>
                            <span className="flex flex-1 min-w-0 flex-col">
                              <span className="truncate font-medium">{r.title}</span>
                              {r.subtitle && (
                                <span className="truncate text-xs text-muted-foreground">
                                  {r.subtitle}
                                </span>
                              )}
                            </span>
                          </CommandPrimitive.Item>
                        ))}
                      </CommandPrimitive.Group>
                    );
                  })
                )}
              </CommandPrimitive.List>
              {enabled && (
                <button
                  type="button"
                  onClick={handleSeeAll}
                  className="block w-full border-t px-3 py-2 text-left text-xs font-medium text-primary hover:bg-accent"
                  data-testid="button-see-all-results"
                >
                  See all results for "{debouncedQuery}"
                </button>
              )}
            </div>
          )}
        </CommandPrimitive>
      </div>
    </>
  );
}
