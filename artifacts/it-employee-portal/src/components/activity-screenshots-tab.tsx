import { useEffect, useMemo, useState } from "react";
import {
  customFetch,
  useListUserActivityScreenshots,
  useListUserActivityEvents,
  getListUserActivityScreenshotsQueryKey,
  getListUserActivityEventsQueryKey,
  type ActivityScreenshot,
  type ActivityScreenshotEvent,
} from "@workspace/api-client-react";
import { useDateFormat } from "@/hooks/use-date-format";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Camera, Loader2 } from "lucide-react";

/**
 * Auth-aware <img>: bare <img src> can't carry the Clerk bearer token, so the
 * gated /activity-screenshots/:id/file route would always 401 from the
 * browser. We fetch the bytes through customFetch (which injects the bearer)
 * and render the resulting blob via an object URL. Revoked on unmount to
 * avoid leaking blob handles when the tab is open for a long time.
 */
export function ScreenshotImage({
  id,
  alt,
  className,
  thumb,
}: {
  id: string;
  alt: string;
  className?: string;
  /** When true, request the 240px JPEG thumbnail (cheap grid render). The
   *  lightbox/full view leaves this off so the full PNG streams. */
  thumb?: boolean;
}) {
  const [src, setSrc] = useState<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    let url: string | null = null;
    (async () => {
      try {
        const blob = await customFetch<Blob>(
          `/api/activity-screenshots/${id}/file${thumb ? "?thumb=1" : ""}`,
          { responseType: "blob" },
        );
        if (cancelled) return;
        url = URL.createObjectURL(blob);
        setSrc(url);
      } catch {
        // 404/403 etc. — leave src null so the muted background shows.
      }
    })();
    return () => {
      cancelled = true;
      if (url) URL.revokeObjectURL(url);
    };
  }, [id, thumb]);
  if (!src) return <div className={className} aria-label={alt} />;
  return <img src={src} alt={alt} loading="lazy" className={className} />;
}

/**
 * Admin-only viewer that lists screenshots captured for this user, grouped by
 * shift (time_entry_id). Below each shift's grid we show the per-shift event
 * timeline (clock_in/out, monitoring on/off, ack, etc.). Thumbnails go
 * through ScreenshotImage so each request carries the Clerk bearer and the
 * server's admin-only role check actually runs.
 *
 * Reused from BOTH the user-profile Screenshots tab and the Admin →
 * Screenshots tab. Keep the prop surface (`userId`) stable so both call sites
 * can swap userIds without internal coupling.
 */
export function ScreenshotsTab({ userId }: { userId: string }) {
  const { fmtDateTime } = useDateFormat();
  const today = useMemo(() => new Date().toISOString().slice(0, 10), []);
  const sevenDaysAgo = useMemo(
    () => new Date(Date.now() - 7 * 86_400_000).toISOString().slice(0, 10),
    [],
  );
  const [from, setFrom] = useState<string>(sevenDaysAgo);
  const [to, setTo] = useState<string>(today);
  const [lightbox, setLightbox] = useState<ActivityScreenshot | null>(null);
  // Cursor-pagination state: each "Load more" click pushes the next chunk
  // into the cumulative array. Reset whenever the date filter changes.
  const PAGE_SIZE = 60;
  const [extraScreens, setExtraScreens] = useState<ActivityScreenshot[]>([]);
  const [extraEvents, setExtraEvents] = useState<ActivityScreenshotEvent[]>([]);
  // Track the size of the LAST page fetched per resource, not the cumulative
  // total. We're "done" when the most recent page came up short (< PAGE_SIZE).
  // Initialized to null so the initial query's first-page length is what
  // drives the gate before any extra pages have been fetched.
  const [lastScreensPageSize, setLastScreensPageSize] = useState<number | null>(null);
  const [lastEventsPageSize, setLastEventsPageSize] = useState<number | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);

  // Symmetric local-day → instant conversion (mirrors ActivityTab) so a user
  // in PST viewing "today" doesn't get cut off at 4pm UTC midnight.
  const params = useMemo(() => {
    const localStart = (s: string) => {
      if (!s) return undefined;
      const [y, m, d] = s.split("-").map(Number);
      return new Date(y, m - 1, d, 0, 0, 0, 0).toISOString();
    };
    const localEnd = (s: string) => {
      if (!s) return undefined;
      const [y, m, d] = s.split("-").map(Number);
      return new Date(y, m - 1, d, 23, 59, 59, 999).toISOString();
    };
    return { from: localStart(from), to: localEnd(to), limit: PAGE_SIZE };
  }, [from, to]);

  // Reset accumulated pages whenever the date window changes — otherwise
  // pages from the previous filter would leak into the new one.
  useEffect(() => {
    setExtraScreens([]);
    setExtraEvents([]);
    setLastScreensPageSize(null);
    setLastEventsPageSize(null);
  }, [params.from, params.to]);

  const screenshotsQuery = useListUserActivityScreenshots(userId, params, {
    query: {
      queryKey: getListUserActivityScreenshotsQueryKey(userId, params),
      enabled: !!userId,
    },
  });
  const eventsQuery = useListUserActivityEvents(userId, params, {
    query: {
      queryKey: getListUserActivityEventsQueryKey(userId, params),
      enabled: !!userId,
    },
  });

  const firstPageScreens = screenshotsQuery.data ?? [];
  const firstPageEvents = eventsQuery.data ?? [];
  // Combine first page + any additional pages already loaded. The server
  // returns descending by capturedAt/occurredAt; we just concat.
  const screenshots = useMemo(
    () => [...firstPageScreens, ...extraScreens],
    [firstPageScreens, extraScreens],
  );
  const events = useMemo(
    () => [...firstPageEvents, ...extraEvents],
    [firstPageEvents, extraEvents],
  );

  // We have more to fetch IFF the most recent fetch returned a full page —
  // any short response means we hit the end of the result set. Crucially we
  // track the LAST PAGE'S size, not cumulative `extraScreens.length`, because
  // cumulative loops past PAGE_SIZE on every additional full page (so the
  // old `=== PAGE_SIZE` check would falsely return `hasMore = false` after
  // the second full page even when more rows existed on the server).
  const moreScreens =
    (lastScreensPageSize ?? firstPageScreens.length) === PAGE_SIZE;
  const moreEvents =
    (lastEventsPageSize ?? firstPageEvents.length) === PAGE_SIZE;
  const hasMore = moreScreens || moreEvents;

  const loadMore = async () => {
    if (loadingMore) return;
    setLoadingMore(true);
    try {
      const lastScreen = screenshots[screenshots.length - 1];
      const lastEvent = events[events.length - 1];
      const fetches: Array<Promise<void>> = [];
      if (moreScreens && lastScreen) {
        const qs = new URLSearchParams();
        if (params.from) qs.set("from", params.from);
        if (params.to) qs.set("to", params.to);
        qs.set("cursor", lastScreen.capturedAt);
        qs.set("limit", String(PAGE_SIZE));
        fetches.push(
          customFetch<ActivityScreenshot[]>(
            `/api/users/${userId}/activity-screenshots?${qs.toString()}`,
          ).then((rows) => {
            const page = rows ?? [];
            setExtraScreens((prev) => [...prev, ...page]);
            setLastScreensPageSize(page.length);
          }),
        );
      }
      if (moreEvents && lastEvent) {
        const qs = new URLSearchParams();
        if (params.from) qs.set("from", params.from);
        if (params.to) qs.set("to", params.to);
        qs.set("cursor", lastEvent.occurredAt);
        qs.set("limit", String(PAGE_SIZE));
        fetches.push(
          customFetch<ActivityScreenshotEvent[]>(
            `/api/users/${userId}/activity-events?${qs.toString()}`,
          ).then((rows) => {
            const page = rows ?? [];
            setExtraEvents((prev) => [...prev, ...page]);
            setLastEventsPageSize(page.length);
          }),
        );
      }
      await Promise.all(fetches);
    } finally {
      setLoadingMore(false);
    }
  };

  // Group both screenshots and events by their shift id so each shift section
  // can render its grid + event log without rescanning the full arrays.
  const byShift = useMemo(() => {
    const map = new Map<
      string,
      { screenshots: ActivityScreenshot[]; events: ActivityScreenshotEvent[]; firstAt: number }
    >();
    for (const s of screenshots) {
      const cur =
        map.get(s.timeEntryId) ?? {
          screenshots: [],
          events: [],
          firstAt: Number.POSITIVE_INFINITY,
        };
      cur.screenshots.push(s);
      cur.firstAt = Math.min(cur.firstAt, new Date(s.capturedAt).getTime());
      map.set(s.timeEntryId, cur);
    }
    for (const e of events) {
      const cur =
        map.get(e.timeEntryId) ?? {
          screenshots: [],
          events: [],
          firstAt: Number.POSITIVE_INFINITY,
        };
      cur.events.push(e);
      cur.firstAt = Math.min(cur.firstAt, new Date(e.occurredAt).getTime());
      map.set(e.timeEntryId, cur);
    }
    // Most-recent shift first.
    return [...map.entries()].sort((a, b) => b[1].firstAt - a[1].firstAt);
  }, [screenshots, events]);

  return (
    <Card data-testid="screenshots-tab">
      <CardHeader className="flex flex-row items-start justify-between gap-2 space-y-0">
        <div>
          <CardTitle className="text-base flex items-center gap-2">
            <Camera className="h-4 w-4" />
            Activity screenshots
          </CardTitle>
          <CardDescription>
            Periodic captures of this user's portal page while clocked in.
            Grouped by shift, most recent first.
          </CardDescription>
        </div>
        <div className="flex items-end gap-2">
          <div>
            <Label className="text-xs">From</Label>
            <Input
              type="date"
              value={from}
              onChange={(e) => setFrom(e.target.value)}
              data-testid="screenshots-from"
              className="h-8 w-36"
            />
          </div>
          <div>
            <Label className="text-xs">To</Label>
            <Input
              type="date"
              value={to}
              onChange={(e) => setTo(e.target.value)}
              data-testid="screenshots-to"
              className="h-8 w-36"
            />
          </div>
        </div>
      </CardHeader>
      <CardContent className="space-y-6">
        {screenshotsQuery.isLoading || eventsQuery.isLoading ? (
          <div className="flex items-center gap-2 text-sm text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" />
            Loading…
          </div>
        ) : byShift.length === 0 ? (
          <div className="rounded border border-dashed p-6 text-center text-sm text-muted-foreground">
            No screenshots or monitoring events recorded in this date range.
          </div>
        ) : (
          <>
          {byShift.map(([shiftId, group]) => (
            <div key={shiftId} className="space-y-3" data-testid={`shift-${shiftId}`}>
              <div className="flex items-center justify-between">
                <h4 className="text-sm font-semibold">
                  Shift {shiftId.slice(0, 8)}
                </h4>
                <span className="text-xs text-muted-foreground">
                  {group.screenshots.length} screenshot
                  {group.screenshots.length === 1 ? "" : "s"}
                </span>
              </div>
              {group.screenshots.length > 0 && (
                <div
                  className="grid gap-3"
                  style={{ gridTemplateColumns: "repeat(auto-fill, minmax(240px, 1fr))" }}
                >
                  {group.screenshots
                    .slice()
                    .sort(
                      (a, b) =>
                        new Date(a.capturedAt).getTime() -
                        new Date(b.capturedAt).getTime(),
                    )
                    .map((s) => (
                      <button
                        key={s.id}
                        type="button"
                        onClick={() => setLightbox(s)}
                        className="group overflow-hidden rounded border text-left hover-elevate"
                        data-testid={`screenshot-${s.id}`}
                      >
                        <ScreenshotImage
                          id={s.id}
                          thumb
                          alt={`Capture at ${s.capturedAt}`}
                          className="block h-40 w-full bg-muted object-cover"
                        />
                        <div className="flex items-center justify-between gap-2 px-2 py-1.5 text-xs">
                          <span className="truncate text-muted-foreground">
                            {s.routePath || "/"}
                          </span>
                          <span className="shrink-0 font-mono">
                            {fmtDateTime(s.capturedAt)}
                          </span>
                        </div>
                      </button>
                    ))}
                </div>
              )}
              {group.events.length > 0 && (
                <div className="rounded border bg-muted/30 px-3 py-2">
                  <div className="text-xs font-semibold mb-1.5">Events</div>
                  <ul className="space-y-1">
                    {group.events
                      .slice()
                      .sort(
                        (a, b) =>
                          new Date(a.occurredAt).getTime() -
                          new Date(b.occurredAt).getTime(),
                      )
                      .map((e) => (
                        <li
                          key={e.id}
                          className="flex items-center gap-2 text-xs"
                          data-testid={`event-${e.id}`}
                        >
                          <span className="font-mono text-muted-foreground shrink-0">
                            {fmtDateTime(e.occurredAt)}
                          </span>
                          <Badge variant="outline" className="font-mono text-[10px]">
                            {e.kind}
                          </Badge>
                          {e.detail && (
                            <span className="truncate text-muted-foreground">
                              {e.detail}
                            </span>
                          )}
                        </li>
                      ))}
                  </ul>
                </div>
              )}
            </div>
          ))}
          {hasMore && (
            <div className="flex justify-center">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={loadMore}
                disabled={loadingMore}
                data-testid="screenshots-load-more"
              >
                {loadingMore ? (
                  <>
                    <Loader2 className="mr-2 h-3 w-3 animate-spin" />
                    Loading…
                  </>
                ) : (
                  "Load more"
                )}
              </Button>
            </div>
          )}
          </>
        )}
      </CardContent>

      <Dialog open={!!lightbox} onOpenChange={(open) => !open && setLightbox(null)}>
        <DialogContent className="max-w-4xl">
          <DialogHeader>
            <DialogTitle className="text-sm font-mono">
              {lightbox ? fmtDateTime(lightbox.capturedAt) : ""}
            </DialogTitle>
            <DialogDescription>
              {lightbox?.routePath || "/"}
            </DialogDescription>
          </DialogHeader>
          {lightbox && (
            <ScreenshotImage
              id={lightbox.id}
              alt={`Capture at ${lightbox.capturedAt}`}
              className="max-h-[75vh] w-full rounded border bg-muted object-contain"
            />
          )}
        </DialogContent>
      </Dialog>
    </Card>
  );
}
