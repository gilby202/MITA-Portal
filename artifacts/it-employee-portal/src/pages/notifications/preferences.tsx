import { useEffect, useMemo, useRef, useState } from "react";
import { Link } from "wouter";
import {
  useGetNotificationPreferences,
  useUpdateNotificationPreferences,
  getGetNotificationPreferencesQueryKey,
} from "@workspace/api-client-react";
import type {
  NotificationPreferences as NotificationPreferencesDTO,
  NotificationCategoryPreference,
  QuietHours,
} from "@workspace/api-client-react";
import { useQueryClient } from "@tanstack/react-query";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Switch } from "@/components/ui/switch";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Badge } from "@/components/ui/badge";
import { Bell, BellOff, Check, ChevronLeft, Loader2, Lock } from "lucide-react";
import { useToast } from "@/hooks/use-toast";
import { PushSubscriptionsCard } from "@/components/push-subscriptions-card";

const GROUP_LABELS: Record<string, string> = {
  tickets: "Tickets",
  tasks: "Tasks",
  announcements: "Announcements",
  sops: "SOPs",
  mentions: "Mentions",
  system: "System",
};

const CHANNEL_LABELS: { key: keyof NotificationCategoryPreference["channels"]; label: string }[] = [
  { key: "in_app", label: "In-app" },
  { key: "email", label: "Email" },
  { key: "push", label: "Browser push" },
];

function getTimezones(): string[] {
  const intlAny = Intl as unknown as { supportedValuesOf?: (k: string) => string[] };
  if (typeof intlAny.supportedValuesOf === "function") {
    try {
      const list = intlAny.supportedValuesOf("timeZone");
      if (Array.isArray(list) && list.length > 0) return list;
    } catch {
      /* fall through */
    }
  }
  return [
    "UTC",
    "America/Los_Angeles",
    "America/Denver",
    "America/Chicago",
    "America/New_York",
    "Europe/London",
    "Europe/Berlin",
    "Asia/Tokyo",
    "Asia/Singapore",
    "Australia/Sydney",
  ];
}

function localTimezoneGuess(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
}

const HHMM_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;

type SaveStatus = "idle" | "saving" | "saved" | "error";

export default function NotificationPreferencesPage() {
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const { data, isLoading, isError } = useGetNotificationPreferences();
  const updateMutation = useUpdateNotificationPreferences();

  // Local mirror of the server state. We update it optimistically on every
  // interaction and revert if the server rejects the change.
  const [state, setState] = useState<NotificationPreferencesDTO | null>(null);
  const [saveStatus, setSaveStatus] = useState<SaveStatus>("idle");
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const savedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    // Sync to the latest server data the first time it loads, and again any
    // time it changes from elsewhere (e.g. invalidation after our own PUT).
    if (data) setState(structuredClone(data));
  }, [data]);

  useEffect(() => () => {
    if (debounceRef.current) clearTimeout(debounceRef.current);
    if (savedTimerRef.current) clearTimeout(savedTimerRef.current);
  }, []);

  const grouped = useMemo(() => {
    if (!state) return [] as { group: string; label: string; items: NotificationCategoryPreference[] }[];
    const map = new Map<string, NotificationCategoryPreference[]>();
    for (const cat of state.categories) {
      const arr = map.get(cat.group) ?? [];
      arr.push(cat);
      map.set(cat.group, arr);
    }
    const order = ["tickets", "tasks", "announcements", "sops", "mentions", "system"];
    return order
      .filter((g) => map.has(g))
      .map((g) => ({ group: g, label: GROUP_LABELS[g] ?? g, items: map.get(g)! }));
  }, [state]);

  const timezones = useMemo(() => getTimezones(), []);

  // Surface fetch failures before the "loading" state so an initial failure
  // (which leaves `state` null) doesn't show a perpetual spinner.
  if (isError) {
    return (
      <div className="max-w-4xl mx-auto p-6 text-sm text-destructive">Could not load notification preferences.</div>
    );
  }
  if (isLoading || !state) {
    return (
      <div className="max-w-4xl mx-auto p-6 text-sm text-gray-500">Loading preferences…</div>
    );
  }

  /**
   * Persist `next` to the server. `delayMs` lets time-input edits coalesce so
   * we don't fire a PUT on every keystroke. Toggles pass `delayMs=0`.
   *
   * On error we revert local state to the server snapshot (`data`) so the UI
   * never lies about what's stored.
   */
  const persist = (next: NotificationPreferencesDTO, delayMs: number) => {
    if (debounceRef.current) clearTimeout(debounceRef.current);
    debounceRef.current = setTimeout(async () => {
      setSaveStatus("saving");
      try {
        await updateMutation.mutateAsync({
          data: {
            categories: next.categories.map((c) => ({ key: c.key, channels: c.channels })),
            quietHours: next.quietHours,
          },
        });
        await queryClient.invalidateQueries({ queryKey: getGetNotificationPreferencesQueryKey() });
        setSaveStatus("saved");
        toast({ title: "Preferences saved", duration: 1500 });
        if (savedTimerRef.current) clearTimeout(savedTimerRef.current);
        savedTimerRef.current = setTimeout(() => setSaveStatus("idle"), 1500);
      } catch (err) {
        setSaveStatus("error");
        toast({
          variant: "destructive",
          title: "Could not save preferences",
          description: err instanceof Error ? err.message : "Unknown error",
        });
        // Revert to server-known state.
        if (data) setState(structuredClone(data));
      }
    }, delayMs);
  };

  const apply = (mutator: (s: NotificationPreferencesDTO) => NotificationPreferencesDTO, delayMs = 0) => {
    setState((prev) => {
      if (!prev) return prev;
      const next = mutator(structuredClone(prev));
      persist(next, delayMs);
      return next;
    });
  };

  const setCategoryChannel = (
    categoryKey: string,
    channel: keyof NotificationCategoryPreference["channels"],
    enabled: boolean,
  ) => {
    apply((s) => ({
      ...s,
      categories: s.categories.map((c) =>
        c.key === categoryKey ? { ...c, channels: { ...c.channels, [channel]: enabled } } : c,
      ),
    }));
  };

  const setQuietHoursPatch = (patch: Partial<QuietHours>, delayMs = 0) => {
    apply((s) => ({ ...s, quietHours: { ...s.quietHours, ...patch } }), delayMs);
  };

  const muteAllNonCritical = (mute: boolean) => {
    apply((s) => ({
      ...s,
      categories: s.categories.map((c) =>
        c.critical
          ? c
          : { ...c, channels: { in_app: !mute, email: !mute, push: !mute } },
      ),
    }));
  };

  const startValid = HHMM_RE.test(state.quietHours.start);
  const endValid = HHMM_RE.test(state.quietHours.end);

  return (
    <div className="space-y-6 max-w-4xl mx-auto">
      <div className="flex items-center justify-between gap-4">
        <div>
          <Link href="/notifications" className="inline-flex items-center text-sm text-gray-500 hover:text-gray-900 dark:hover:text-gray-200">
            <ChevronLeft className="h-4 w-4 mr-1" /> Back to notifications
          </Link>
          <h1 className="text-2xl font-bold tracking-tight mt-2">Notification preferences</h1>
          <p className="text-sm text-gray-500 mt-1">
            Changes save automatically. Critical account alerts are always on.
          </p>
        </div>
        <div className="flex items-center gap-3">
          <SaveStatusIndicator status={saveStatus} />
          <Button variant="outline" size="sm" onClick={() => muteAllNonCritical(true)} data-testid="button-mute-all">
            <BellOff className="h-4 w-4 mr-2" /> Mute all
          </Button>
          <Button variant="outline" size="sm" onClick={() => muteAllNonCritical(false)} data-testid="button-unmute-all">
            <Bell className="h-4 w-4 mr-2" /> Unmute all
          </Button>
        </div>
      </div>

      <PushSubscriptionsCard />

      <Card>
        <CardHeader>
          <CardTitle>Quiet hours</CardTitle>
          <CardDescription>
            During quiet hours, in-app alerts still appear in your inbox so nothing is lost,
            but emails and browser push are skipped.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="flex items-center justify-between">
            <Label htmlFor="quiet-enabled" className="text-sm font-medium">Enable quiet hours</Label>
            <Switch
              id="quiet-enabled"
              checked={state.quietHours.enabled}
              onCheckedChange={(v) => setQuietHoursPatch({ enabled: !!v })}
              data-testid="switch-quiet-enabled"
            />
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div className="space-y-1">
              <Label htmlFor="quiet-start" className="text-xs">Start</Label>
              <Input
                id="quiet-start"
                type="time"
                value={state.quietHours.start}
                onChange={(e) => {
                  const v = e.target.value;
                  // Only persist if we still have a syntactically valid time.
                  setQuietHoursPatch({ start: v }, HHMM_RE.test(v) ? 400 : 99999);
                }}
                disabled={!state.quietHours.enabled}
                aria-invalid={!startValid}
                data-testid="input-quiet-start"
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor="quiet-end" className="text-xs">End</Label>
              <Input
                id="quiet-end"
                type="time"
                value={state.quietHours.end}
                onChange={(e) => {
                  const v = e.target.value;
                  setQuietHoursPatch({ end: v }, HHMM_RE.test(v) ? 400 : 99999);
                }}
                disabled={!state.quietHours.enabled}
                aria-invalid={!endValid}
                data-testid="input-quiet-end"
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor="quiet-tz" className="text-xs">Timezone</Label>
              <Select
                value={state.quietHours.timezone || localTimezoneGuess()}
                onValueChange={(v) => setQuietHoursPatch({ timezone: v })}
                disabled={!state.quietHours.enabled}
              >
                <SelectTrigger id="quiet-tz" data-testid="select-quiet-tz">
                  <SelectValue placeholder="Choose timezone" />
                </SelectTrigger>
                <SelectContent className="max-h-72">
                  {timezones.map((tz) => (
                    <SelectItem key={tz} value={tz}>{tz}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>
        </CardContent>
      </Card>

      {grouped.map(({ group, label, items }) => (
        <Card key={group}>
          <CardHeader>
            <CardTitle>{label}</CardTitle>
          </CardHeader>
          <CardContent className="p-0">
            <div className="divide-y divide-gray-100 dark:divide-gray-800">
              <div className="hidden md:grid grid-cols-12 gap-2 px-4 py-2 text-xs font-medium text-gray-500 uppercase">
                <div className="col-span-6">Notification</div>
                {CHANNEL_LABELS.map((c) => (
                  <div key={c.key} className="col-span-2 text-center">{c.label}</div>
                ))}
              </div>
              {items.map((cat) => (
                <div key={cat.key} className="grid grid-cols-1 md:grid-cols-12 gap-2 px-4 py-3 items-center">
                  <div className="md:col-span-6">
                    <div className="flex items-center gap-2">
                      <span className="text-sm font-medium">{cat.label}</span>
                      {cat.critical && (
                        <Badge variant="secondary" className="text-xs">
                          <Lock className="h-3 w-3 mr-1" /> Always on
                        </Badge>
                      )}
                    </div>
                    <p className="text-xs text-gray-500 mt-1">{cat.description}</p>
                  </div>
                  {CHANNEL_LABELS.map((c) => (
                    <div key={c.key} className="md:col-span-2 flex md:justify-center items-center gap-2">
                      <span className="md:hidden text-xs text-gray-500 w-24">{c.label}</span>
                      <Switch
                        checked={cat.channels[c.key]}
                        disabled={cat.critical}
                        onCheckedChange={(v) => setCategoryChannel(cat.key, c.key, !!v)}
                        data-testid={`switch-${cat.key}-${c.key}`}
                        aria-label={`${cat.label} via ${c.label}`}
                      />
                    </div>
                  ))}
                </div>
              ))}
            </div>
          </CardContent>
        </Card>
      ))}
    </div>
  );
}

function SaveStatusIndicator({ status }: { status: SaveStatus }) {
  if (status === "saving") {
    return (
      <span className="inline-flex items-center text-xs text-gray-500" data-testid="text-save-status">
        <Loader2 className="h-3 w-3 mr-1 animate-spin" /> Saving…
      </span>
    );
  }
  if (status === "saved") {
    return (
      <span className="inline-flex items-center text-xs text-emerald-600 dark:text-emerald-400" data-testid="text-save-status">
        <Check className="h-3 w-3 mr-1" /> Saved
      </span>
    );
  }
  if (status === "error") {
    return (
      <span className="inline-flex items-center text-xs text-destructive" data-testid="text-save-status">
        Save failed
      </span>
    );
  }
  return <span className="text-xs text-transparent select-none" data-testid="text-save-status">·</span>;
}
