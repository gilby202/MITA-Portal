import { useState } from "react";
import { useDateFormat } from "@/hooks/use-date-format";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { customFetch, useGetSession } from "@workspace/api-client-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { ScrollArea } from "@/components/ui/scroll-area";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useToast } from "@/hooks/use-toast";
import {
  Award,
  Loader2,
  Plus,
  Pencil,
  Trash2,
  History,
  Medal,
  Crown,
  Zap,
  Flame,
  Star,
  ShieldCheck,
  Shield,
  Boxes,
  FileText,
  Wrench,
  KeyRound,
  Users as UsersIcon,
  X,
  Copy,
  FlaskConical,
  Sparkles,
  Check,
  XCircle,
  Trophy,
  Rocket,
  Target,
  ThumbsUp,
  Heart,
  Brain,
  Code2,
  Bug,
  Server,
  Headphones,
  Lightbulb,
  Clock,
  Calendar,
  CheckCircle2,
  TrendingUp,
  Briefcase,
  GraduationCap,
  HardDrive,
  Wifi,
  Lock,
  Cpu,
  LifeBuoy,
  HandHeart,
  Handshake,
  MessageSquare,
  Bell,
  ClipboardCheck,
  Gauge,
  Network,
  MonitorSmartphone,
  PartyPopper,
  Gem,
  Compass,
} from "lucide-react";

const BADGE_ICON_MAP: Record<string, React.ComponentType<{ className?: string }>> = {
  award: Award,
  medal: Medal,
  trophy: Trophy,
  crown: Crown,
  star: Star,
  gem: Gem,
  zap: Zap,
  flame: Flame,
  rocket: Rocket,
  target: Target,
  sparkles: Sparkles,
  "party-popper": PartyPopper,
  "thumbs-up": ThumbsUp,
  heart: Heart,
  "hand-heart": HandHeart,
  handshake: Handshake,
  "shield-check": ShieldCheck,
  shield: Shield,
  lock: Lock,
  "key-round": KeyRound,
  brain: Brain,
  lightbulb: Lightbulb,
  "graduation-cap": GraduationCap,
  compass: Compass,
  wrench: Wrench,
  "life-buoy": LifeBuoy,
  headphones: Headphones,
  "message-square": MessageSquare,
  bell: Bell,
  "clipboard-check": ClipboardCheck,
  "check-circle": CheckCircle2,
  gauge: Gauge,
  "trending-up": TrendingUp,
  clock: Clock,
  calendar: Calendar,
  briefcase: Briefcase,
  users: UsersIcon,
  code: Code2,
  bug: Bug,
  server: Server,
  "hard-drive": HardDrive,
  network: Network,
  wifi: Wifi,
  cpu: Cpu,
  monitor: MonitorSmartphone,
  boxes: Boxes,
  "file-text": FileText,
};

const BADGE_ICON_KEYS = Object.keys(BADGE_ICON_MAP);

function BadgeIcon({ icon, className }: { icon: string; className?: string }) {
  const Cmp = BADGE_ICON_MAP[icon] ?? Award;
  return <Cmp className={className} />;
}

type UserRow = {
  id: string;
  name: string;
  email: string;
  role: string;
  department: string | null;
};

type EarnedBadge = {
  id: string;
  badgeKey: string;
  name: string;
  description: string;
  icon: string;
  earnedAt: string;
  source: "auto" | "manual";
  reason: string;
  hidden: boolean;
};

const RULE_TYPES = [
  "manual",
  "tickets_closed_total",
  "tickets_closed_in_window",
  "tickets_opened_total",
  "fast_response",
  "perfect_week",
  "no_missed_clockouts_streak",
  "assets_assigned_total",
  "sop_edits_total",
  "recurring_tasks_completed_total",
  "vault_items_added_total",
  "comments_total",
] as const;

type RuleType = (typeof RULE_TYPES)[number];

type BadgeDef = {
  key: string;
  name: string;
  description: string;
  icon: string;
  category: string;
  ruleType: RuleType;
  ruleConfig: Record<string, unknown>;
  enabled: boolean;
  defaultPublic: boolean;
  builtIn: boolean;
  createdAt: string;
  updatedAt: string;
};

type AuditEntry = {
  id: string;
  badgeKey: string;
  badgeName: string;
  userId: string | null;
  userName: string | null;
  actorId: string | null;
  actorName: string | null;
  action: string;
  reason: string;
  metadata: Record<string, unknown>;
  createdAt: string;
};

const ACTION_VARIANTS: Record<string, "default" | "secondary" | "outline" | "destructive"> = {
  earned: "default",
  awarded: "default",
  revoked: "destructive",
  created: "secondary",
  updated: "outline",
  deleted: "destructive",
  enabled: "secondary",
  disabled: "outline",
  hidden: "outline",
  shown: "outline",
};

type EditState = {
  open: boolean;
  isNew: boolean;
  key: string;
  name: string;
  description: string;
  icon: string;
  category: string;
  ruleType: RuleType;
  ruleConfigText: string;
  enabled: boolean;
  defaultPublic: boolean;
  builtIn: boolean;
};

type BadgeTestResultRow = {
  userId: string;
  userName: string;
  userEmail: string;
  pass: boolean;
  current: number;
  target: number;
  label: string;
  error?: string;
};

type BadgeTestResponse = {
  manual: boolean;
  passCount: number;
  totalCount: number;
  results: BadgeTestResultRow[];
};

type BadgeSuggestResponse = {
  ok: boolean;
  explanation: string;
  suggestion?: {
    key: string;
    name: string;
    description: string;
    icon: string;
    category: string;
    ruleType: RuleType;
    ruleConfig: Record<string, unknown>;
  };
  raw?: string;
};

const EMPTY_EDIT: EditState = {
  open: false,
  isNew: true,
  key: "",
  name: "",
  description: "",
  icon: "award",
  category: "general",
  ruleType: "manual",
  ruleConfigText: "{}",
  enabled: true,
  defaultPublic: true,
  builtIn: false,
};

export function BadgesAdminCard() {
  const { fmtDate, fmtDateTime } = useDateFormat();
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const definitionsKey = ["badge-definitions-admin"];
  const auditKey = ["badge-audit"];

  const definitionsQuery = useQuery({
    queryKey: definitionsKey,
    queryFn: () => customFetch<BadgeDef[]>("/api/badges/definitions?includeDisabled=true"),
  });
  const auditQuery = useQuery({
    queryKey: auditKey,
    queryFn: () => customFetch<AuditEntry[]>("/api/badges/audit?limit=100"),
  });

  const [edit, setEdit] = useState<EditState>(EMPTY_EDIT);
  const [testResult, setTestResult] = useState<BadgeTestResponse | null>(null);
  const [aiPrompt, setAiPrompt] = useState<string>("");
  const [aiNote, setAiNote] = useState<string>("");
  const [testUserIds, setTestUserIds] = useState<string[]>([]);

  const save = useMutation({
    mutationFn: async (state: EditState) => {
      let parsedConfig: Record<string, unknown> = {};
      try {
        parsedConfig = state.ruleConfigText.trim() ? JSON.parse(state.ruleConfigText) : {};
      } catch {
        throw new Error("Rule config must be valid JSON");
      }
      const payload: Record<string, unknown> = {
        name: state.name.trim(),
        description: state.description,
        icon: state.icon || "award",
        category: state.category || "general",
        enabled: state.enabled,
        defaultPublic: state.defaultPublic,
      };
      payload["ruleType"] = state.ruleType;
      payload["ruleConfig"] = parsedConfig;
      if (state.isNew) {
        payload["key"] = state.key.trim();
        return customFetch<BadgeDef>("/api/badges/definitions", {
          method: "POST",
          body: JSON.stringify(payload),
        });
      }
      return customFetch<BadgeDef>(`/api/badges/definitions/${encodeURIComponent(state.key)}`, {
        method: "PATCH",
        body: JSON.stringify(payload),
      });
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: definitionsKey });
      queryClient.invalidateQueries({ queryKey: auditKey });
      toast({ title: "Badge saved" });
      setEdit(EMPTY_EDIT);
    },
    onError: (err: unknown) =>
      toast({
        title: "Couldn't save badge",
        description: err instanceof Error ? err.message : "Try again.",
        variant: "destructive",
      }),
  });

  const testRule = useMutation({
    mutationFn: async (state: EditState) => {
      let parsedConfig: Record<string, unknown> = {};
      try {
        parsedConfig = state.ruleConfigText.trim() ? JSON.parse(state.ruleConfigText) : {};
      } catch {
        throw new Error("Rule config must be valid JSON");
      }
      return customFetch<BadgeTestResponse>("/api/badges/test", {
        method: "POST",
        body: JSON.stringify({
          ruleType: state.ruleType,
          ruleConfig: parsedConfig,
          ...(testUserIds.length > 0 ? { userIds: testUserIds } : {}),
        }),
      });
    },
    onSuccess: (data) => setTestResult(data),
    onError: (err: unknown) =>
      toast({
        title: "Test failed",
        description: err instanceof Error ? err.message : "Try again.",
        variant: "destructive",
      }),
  });

  const testSavedDef = useMutation({
    mutationFn: async (def: BadgeDef) => {
      const r = await customFetch<BadgeTestResponse>(
        `/api/badges/definitions/${encodeURIComponent(def.key)}/test`,
        { method: "POST", body: JSON.stringify({}) },
      );
      return { def, r };
    },
    onSuccess: ({ def, r }) => {
      setTestUserIds([]);
      setEdit({
        open: true,
        isNew: false,
        key: def.key,
        name: def.name,
        description: def.description,
        icon: def.icon || "award",
        category: def.category || "general",
        ruleType: def.ruleType,
        ruleConfigText: JSON.stringify(def.ruleConfig ?? {}, null, 2),
        enabled: def.enabled,
        defaultPublic: def.defaultPublic,
        builtIn: def.builtIn,
      });
      setTestResult(r);
      setAiNote("");
    },
    onError: (err: unknown) =>
      toast({
        title: "Test failed",
        description: err instanceof Error ? err.message : "Try again.",
        variant: "destructive",
      }),
  });

  const aiSuggest = useMutation({
    mutationFn: async (prompt: string) => {
      let partialRuleConfig: Record<string, unknown> | undefined;
      try {
        partialRuleConfig = edit.ruleConfigText.trim()
          ? JSON.parse(edit.ruleConfigText)
          : undefined;
      } catch {
        partialRuleConfig = undefined;
      }
      const partial: Record<string, unknown> = {};
      if (edit.key.trim()) partial.key = edit.key.trim();
      if (edit.name.trim()) partial.name = edit.name.trim();
      if (edit.description.trim()) partial.description = edit.description.trim();
      if (edit.icon && edit.icon !== "award") partial.icon = edit.icon;
      if (edit.category && edit.category !== "general") partial.category = edit.category;
      if (edit.ruleType !== "manual") partial.ruleType = edit.ruleType;
      if (partialRuleConfig && Object.keys(partialRuleConfig).length > 0) {
        partial.ruleConfig = partialRuleConfig;
      }
      return customFetch<BadgeSuggestResponse>("/api/badges/suggest", {
        method: "POST",
        body: JSON.stringify({
          prompt,
          ...(Object.keys(partial).length > 0 ? { partial } : {}),
        }),
      });
    },
    onSuccess: (data) => {
      if (!data.ok || !data.suggestion) {
        setAiNote(data.explanation || "No matching rule type — try rephrasing.");
        return;
      }
      const s = data.suggestion;
      // Preserve admin-entered values; only fall back to the AI suggestion
      // when the field is empty / at its default.
      let nextState: EditState | null = null;
      setEdit((prev) => {
        let prevConfig: Record<string, unknown> | null = null;
        try {
          prevConfig = prev.ruleConfigText.trim()
            ? (JSON.parse(prev.ruleConfigText) as Record<string, unknown>)
            : null;
        } catch {
          prevConfig = null;
        }
        const adminSetRule =
          prev.ruleType !== "manual" &&
          prevConfig !== null &&
          Object.keys(prevConfig).length > 0;
        const next: EditState = {
          ...prev,
          key: prev.key.trim() ? prev.key : s.key,
          name: prev.name.trim() ? prev.name : s.name,
          description: prev.description.trim() ? prev.description : s.description,
          icon: prev.icon && prev.icon !== "award" ? prev.icon : s.icon || prev.icon,
          category:
            prev.category && prev.category !== "general"
              ? prev.category
              : s.category || prev.category,
          ruleType: adminSetRule ? prev.ruleType : s.ruleType,
          ruleConfigText: adminSetRule
            ? prev.ruleConfigText
            : JSON.stringify(s.ruleConfig ?? {}, null, 2),
        };
        nextState = next;
        return next;
      });
      setTestResult(null);
      setAiNote(data.explanation || "Filled in. Running test against real users…");
      // Auto-run the test panel against the freshly suggested rule so the
      // admin sees how the threshold lands without an extra click.
      if (nextState && (nextState as EditState).ruleType !== "manual") {
        testRule.mutate(nextState as EditState);
      }
    },
    onError: (err: unknown) =>
      toast({
        title: "AI assist failed",
        description: err instanceof Error ? err.message : "Try again.",
        variant: "destructive",
      }),
  });

  const remove = useMutation({
    mutationFn: async (key: string) =>
      customFetch<void>(`/api/badges/definitions/${encodeURIComponent(key)}`, { method: "DELETE" }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: definitionsKey });
      queryClient.invalidateQueries({ queryKey: auditKey });
      toast({ title: "Badge deleted" });
    },
    onError: (err: unknown) =>
      toast({
        title: "Couldn't delete",
        description: err instanceof Error ? err.message : "Try again.",
        variant: "destructive",
      }),
  });

  const [selectedUserId, setSelectedUserId] = useState<string>("");
  const [awardKey, setAwardKey] = useState<string>("");
  const [awardReason, setAwardReason] = useState<string>("");

  const usersQuery = useQuery({
    queryKey: ["badges-admin-users"],
    queryFn: () => customFetch<UserRow[]>("/api/admin/users"),
  });

  // /api/admin/users excludes Global Super Admins, so a GSA-super_admin viewing
  // this page wouldn't appear in their own picker and couldn't revoke badges
  // from themselves. Inject the signed-in user so they're always selectable.
  const { data: session } = useGetSession();
  const usersList: UserRow[] = (() => {
    const base = usersQuery.data ?? [];
    const me = session?.user;
    if (!me) return base;
    if (base.some((u) => u.id === me.id)) return base;
    const meRow: UserRow = {
      id: me.id,
      name: `${me.name} (you)`,
      email: me.email,
      role: me.role,
      department: me.department ?? null,
    };
    return [meRow, ...base];
  })();

  const userBadgesKey = ["badges-admin-user-badges", selectedUserId];
  const userHistoryKey = ["badges-admin-user-history", selectedUserId];

  const userBadgesQuery = useQuery({
    queryKey: userBadgesKey,
    queryFn: () => customFetch<EarnedBadge[]>(`/api/users/${selectedUserId}/badges`),
    enabled: !!selectedUserId,
  });

  const userHistoryQuery = useQuery({
    queryKey: userHistoryKey,
    queryFn: () => customFetch<AuditEntry[]>(`/api/users/${selectedUserId}/badges/history`),
    enabled: !!selectedUserId,
  });

  const invalidateUserBadgeViews = () => {
    queryClient.invalidateQueries({ queryKey: userBadgesKey });
    queryClient.invalidateQueries({ queryKey: userHistoryKey });
    queryClient.invalidateQueries({ queryKey: auditKey });
  };

  const awardForUser = useMutation({
    mutationFn: async () => {
      if (!selectedUserId || !awardKey) throw new Error("Pick a user and a badge");
      return customFetch<EarnedBadge>(
        `/api/users/${selectedUserId}/badges/${encodeURIComponent(awardKey)}/award`,
        { method: "POST", body: JSON.stringify({ reason: awardReason }) },
      );
    },
    onSuccess: () => {
      invalidateUserBadgeViews();
      setAwardReason("");
      toast({ title: "Badge awarded" });
    },
    onError: (err: unknown) =>
      toast({
        title: "Couldn't award badge",
        description: err instanceof Error ? err.message : "Try again.",
        variant: "destructive",
      }),
  });

  const revokeForUser = useMutation({
    mutationFn: async (badgeKey: string) => {
      const reason = window.prompt("Reason for revoking? (optional)") ?? "";
      return customFetch<void>(
        `/api/users/${selectedUserId}/badges/${encodeURIComponent(badgeKey)}/revoke`,
        { method: "POST", body: JSON.stringify({ reason }) },
      );
    },
    onSuccess: () => {
      invalidateUserBadgeViews();
      toast({ title: "Badge revoked" });
    },
    onError: (err: unknown) =>
      toast({
        title: "Couldn't revoke badge",
        description: err instanceof Error ? err.message : "Try again.",
        variant: "destructive",
      }),
  });

  const wipeHistoryForUser = useMutation({
    mutationFn: async () =>
      customFetch<{ removed: number }>(
        `/api/users/${selectedUserId}/badges/history`,
        { method: "DELETE" },
      ),
    onSuccess: (data) => {
      invalidateUserBadgeViews();
      toast({
        title: "Badge history wiped",
        description: `Removed ${data?.removed ?? 0} entries.`,
      });
    },
    onError: (err: unknown) =>
      toast({
        title: "Couldn't wipe history",
        description: err instanceof Error ? err.message : "Try again.",
        variant: "destructive",
      }),
  });

  const earnedKeysForUser = new Set((userBadgesQuery.data ?? []).map((b) => b.badgeKey));
  const enabledDefinitions = (definitionsQuery.data ?? []).filter((d) => d.enabled);
  const availableForUser = enabledDefinitions.filter((d) => !earnedKeysForUser.has(d.key));
  const selectedUser = usersList.find((u) => u.id === selectedUserId);

  const openEdit = (def?: BadgeDef) => {
    setTestResult(null);
    setAiPrompt("");
    setAiNote("");
    setTestUserIds([]);
    if (!def) {
      setEdit({ ...EMPTY_EDIT, open: true, isNew: true });
      return;
    }
    setEdit({
      open: true,
      isNew: false,
      key: def.key,
      name: def.name,
      description: def.description,
      icon: def.icon || "award",
      category: def.category || "general",
      ruleType: def.ruleType,
      ruleConfigText: JSON.stringify(def.ruleConfig ?? {}, null, 2),
      enabled: def.enabled,
      defaultPublic: def.defaultPublic,
      builtIn: def.builtIn,
    });
  };

  const openCopy = (def: BadgeDef) => {
    setTestResult(null);
    setAiPrompt("");
    setAiNote("");
    setTestUserIds([]);
    setEdit({
      open: true,
      isNew: true,
      key: "",
      name: `${def.name} (copy)`,
      description: def.description,
      icon: def.icon || "award",
      category: def.category || "general",
      ruleType: def.ruleType,
      ruleConfigText: JSON.stringify(def.ruleConfig ?? {}, null, 2),
      enabled: def.enabled,
      defaultPublic: def.defaultPublic,
      builtIn: false,
    });
  };

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader className="flex flex-row items-start justify-between gap-2">
          <div>
            <CardTitle className="text-base flex items-center gap-2">
              <Award className="h-4 w-4" /> Badge catalogue
            </CardTitle>
            <CardDescription>
              Built-in badges ship with the portal — you can rename, retheme, or disable them.
              Create your own to recognize team-specific achievements.
            </CardDescription>
          </div>
          <Button size="sm" onClick={() => openEdit()} data-testid="button-new-badge">
            <Plus className="h-3.5 w-3.5 mr-1.5" /> New badge
          </Button>
        </CardHeader>
        <CardContent>
          {definitionsQuery.isLoading ? (
            <div className="flex items-center gap-2 text-sm text-muted-foreground">
              <Loader2 className="h-4 w-4 animate-spin" /> Loading…
            </div>
          ) : (
            <ul className="divide-y" data-testid="list-badge-definitions">
              {(definitionsQuery.data ?? []).map((def) => (
                <li
                  key={def.key}
                  className="flex items-start justify-between gap-3 py-3"
                  data-testid={`row-badge-${def.key}`}
                >
                  <div className="h-9 w-9 rounded-full bg-primary/10 flex items-center justify-center shrink-0">
                    <BadgeIcon icon={def.icon || "award"} className="h-4 w-4 text-primary" />
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="font-medium text-sm">{def.name}</span>
                      <code className="text-[11px] text-muted-foreground">{def.key}</code>
                      {def.builtIn && (
                        <Badge variant="outline" className="text-[10px] px-1.5 py-0 h-4">
                          Built-in
                        </Badge>
                      )}
                      {!def.enabled && (
                        <Badge variant="secondary" className="text-[10px] px-1.5 py-0 h-4">
                          Disabled
                        </Badge>
                      )}
                      <Badge variant="outline" className="text-[10px] px-1.5 py-0 h-4">
                        {def.ruleType}
                      </Badge>
                    </div>
                    {def.description && (
                      <p className="text-xs text-muted-foreground mt-0.5 line-clamp-2">{def.description}</p>
                    )}
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => openEdit(def)}
                      data-testid={`button-edit-badge-${def.key}`}
                      title="Edit"
                    >
                      <Pencil className="h-3.5 w-3.5" />
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => testSavedDef.mutate(def)}
                      disabled={testSavedDef.isPending}
                      data-testid={`button-test-badge-${def.key}`}
                      title="Test rule against real users"
                    >
                      {testSavedDef.isPending && testSavedDef.variables?.key === def.key ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <FlaskConical className="h-3.5 w-3.5" />
                      )}
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => openCopy(def)}
                      data-testid={`button-copy-badge-${def.key}`}
                      title="Copy as new badge"
                    >
                      <Copy className="h-3.5 w-3.5" />
                    </Button>
                    {!def.builtIn && (
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => {
                          if (
                            confirm(
                              `Delete "${def.name}"? This will also remove every grant of this badge.`,
                            )
                          ) {
                            remove.mutate(def.key);
                          }
                        }}
                        data-testid={`button-delete-badge-${def.key}`}
                        title="Delete"
                      >
                        <Trash2 className="h-3.5 w-3.5 text-destructive" />
                      </Button>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base flex items-center gap-2">
            <UsersIcon className="h-4 w-4" /> Manage user badges
          </CardTitle>
          <CardDescription>
            Pick a user to award or revoke badges and review their badge history.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="flex flex-col sm:flex-row gap-3 sm:items-end">
            <div className="flex-1 min-w-0">
              <Label htmlFor="badge-user-picker" className="text-xs">User</Label>
              <Select
                value={selectedUserId}
                onValueChange={(v) => {
                  setSelectedUserId(v);
                  setAwardKey("");
                  setAwardReason("");
                }}
              >
                <SelectTrigger id="badge-user-picker" data-testid="select-badge-target-user">
                  <SelectValue placeholder={usersQuery.isLoading ? "Loading users…" : "Select a user…"} />
                </SelectTrigger>
                <SelectContent>
                  {usersList.map((u) => (
                    <SelectItem key={u.id} value={u.id} data-testid={`option-badge-user-${u.id}`}>
                      {u.name} <span className="text-muted-foreground">— {u.email}</span>
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            {selectedUserId && (
              <Button
                size="sm"
                variant="ghost"
                onClick={() => setSelectedUserId("")}
                data-testid="button-clear-badge-user"
              >
                <X className="h-3.5 w-3.5 mr-1.5" /> Clear
              </Button>
            )}
          </div>

          {selectedUserId ? (
            <>
              <div className="rounded-md border p-3 space-y-3">
                <div className="text-xs font-medium text-muted-foreground">
                  Award a badge to {selectedUser?.name ?? "this user"}
                </div>
                <div className="grid sm:grid-cols-[minmax(0,1fr)_minmax(0,2fr)_auto] gap-2 sm:items-end">
                  <div>
                    <Label htmlFor="award-badge-key" className="text-xs">Badge</Label>
                    <Select value={awardKey} onValueChange={setAwardKey}>
                      <SelectTrigger id="award-badge-key" data-testid="select-award-badge">
                        <SelectValue placeholder={availableForUser.length === 0 ? "All earned" : "Pick a badge…"} />
                      </SelectTrigger>
                      <SelectContent>
                        {availableForUser.map((d) => (
                          <SelectItem key={d.key} value={d.key} data-testid={`option-award-badge-${d.key}`}>
                            {d.name}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                  <div>
                    <Label htmlFor="award-badge-reason" className="text-xs">Reason (optional)</Label>
                    <Input
                      id="award-badge-reason"
                      value={awardReason}
                      onChange={(e) => setAwardReason(e.target.value)}
                      placeholder="Recognized for…"
                      data-testid="input-award-reason"
                    />
                  </div>
                  <Button
                    size="sm"
                    onClick={() => awardForUser.mutate()}
                    disabled={!awardKey || awardForUser.isPending}
                    data-testid="button-award-badge-to-user"
                  >
                    {awardForUser.isPending ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin mr-1.5" />
                    ) : (
                      <Plus className="h-3.5 w-3.5 mr-1.5" />
                    )}
                    Award
                  </Button>
                </div>
              </div>

              <div>
                <div className="text-xs font-medium text-muted-foreground mb-2">
                  Earned badges ({(userBadgesQuery.data ?? []).length})
                </div>
                {userBadgesQuery.isLoading ? (
                  <div className="flex items-center gap-2 text-sm text-muted-foreground">
                    <Loader2 className="h-4 w-4 animate-spin" /> Loading…
                  </div>
                ) : (userBadgesQuery.data ?? []).length === 0 ? (
                  <p className="text-sm text-muted-foreground" data-testid="text-user-no-badges">
                    No badges yet.
                  </p>
                ) : (
                  <ul className="grid sm:grid-cols-2 gap-2" data-testid="list-user-earned-badges">
                    {(userBadgesQuery.data ?? []).map((b) => (
                      <li
                        key={b.id}
                        className="flex items-center gap-2 rounded-md border p-2"
                        data-testid={`row-user-badge-${b.badgeKey}`}
                      >
                        <div className="h-8 w-8 rounded-full bg-primary/10 flex items-center justify-center shrink-0">
                          <BadgeIcon icon={b.icon || "award"} className="h-4 w-4 text-primary" />
                        </div>
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1.5">
                            <span className="text-sm font-medium truncate">{b.name}</span>
                            {b.source === "manual" && (
                              <Badge variant="secondary" className="text-[10px] px-1.5 py-0 h-4">Awarded</Badge>
                            )}
                            {b.hidden && (
                              <Badge variant="outline" className="text-[10px] px-1.5 py-0 h-4">Hidden</Badge>
                            )}
                          </div>
                          <div className="text-[11px] text-muted-foreground">
                            {fmtDate(b.earnedAt)}
                          </div>
                        </div>
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => revokeForUser.mutate(b.badgeKey)}
                          disabled={revokeForUser.isPending}
                          data-testid={`button-revoke-user-badge-${b.badgeKey}`}
                        >
                          <Trash2 className="h-3.5 w-3.5 text-destructive" />
                        </Button>
                      </li>
                    ))}
                  </ul>
                )}
              </div>

              <div>
                <div className="flex items-center justify-between gap-2 mb-2">
                  <div className="text-xs font-medium text-muted-foreground">
                    Badge history for {selectedUser?.name ?? "this user"}
                  </div>
                  {(userHistoryQuery.data ?? []).length > 0 && (
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      className="h-7 text-xs text-destructive hover:text-destructive"
                      disabled={wipeHistoryForUser.isPending}
                      onClick={() => {
                        const name = selectedUser?.name ?? "this user";
                        if (
                          window.confirm(
                            `Wipe ALL badge history for ${name}? This permanently deletes their audit trail (it does not revoke earned badges).`,
                          )
                        ) {
                          wipeHistoryForUser.mutate();
                        }
                      }}
                      data-testid="button-wipe-user-badge-history"
                    >
                      {wipeHistoryForUser.isPending ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Trash2 className="h-3.5 w-3.5 mr-1" />
                      )}
                      Wipe history
                    </Button>
                  )}
                </div>
                {userHistoryQuery.isLoading ? (
                  <div className="flex items-center gap-2 text-sm text-muted-foreground">
                    <Loader2 className="h-4 w-4 animate-spin" /> Loading…
                  </div>
                ) : (userHistoryQuery.data ?? []).length === 0 ? (
                  <p className="text-sm text-muted-foreground">No history yet.</p>
                ) : (
                  <ul
                    className="space-y-1.5 max-h-[280px] overflow-auto"
                    data-testid="list-user-badge-history"
                  >
                    {(userHistoryQuery.data ?? []).map((entry) => (
                      <li
                        key={entry.id}
                        className="text-xs flex items-center gap-2 flex-wrap"
                        data-testid={`row-user-history-${entry.id}`}
                      >
                        <Badge variant={ACTION_VARIANTS[entry.action] ?? "outline"} className="text-[10px]">
                          {entry.action}
                        </Badge>
                        <span className="font-medium">{entry.badgeName}</span>
                        {entry.actorName && (
                          <span className="text-muted-foreground">by {entry.actorName}</span>
                        )}
                        <span className="text-muted-foreground ml-auto">
                          {fmtDateTime(entry.createdAt)}
                        </span>
                        {entry.reason && (
                          <span className="basis-full text-muted-foreground italic pl-1">
                            "{entry.reason}"
                          </span>
                        )}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </>
          ) : (
            <p className="text-sm text-muted-foreground">
              Pick a user above to award, revoke, or review their badges.
            </p>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base flex items-center gap-2">
            <History className="h-4 w-4" /> Recent badge activity
          </CardTitle>
          <CardDescription>Auto-grants, manual awards, revokes, and catalogue changes.</CardDescription>
        </CardHeader>
        <CardContent>
          {auditQuery.isLoading ? (
            <div className="flex items-center gap-2 text-sm text-muted-foreground">
              <Loader2 className="h-4 w-4 animate-spin" /> Loading…
            </div>
          ) : (auditQuery.data ?? []).length === 0 ? (
            <p className="text-sm text-muted-foreground">No badge activity yet.</p>
          ) : (
            <ul className="space-y-2 max-h-[420px] overflow-auto" data-testid="list-badge-audit">
              {(auditQuery.data ?? []).map((entry) => (
                <li
                  key={entry.id}
                  className="text-xs flex items-center gap-2 flex-wrap"
                  data-testid={`row-audit-${entry.id}`}
                >
                  <Badge variant={ACTION_VARIANTS[entry.action] ?? "outline"} className="text-[10px]">
                    {entry.action}
                  </Badge>
                  <span className="font-medium">{entry.badgeName}</span>
                  {entry.userName && <span className="text-muted-foreground">→ {entry.userName}</span>}
                  {entry.actorName && (
                    <span className="text-muted-foreground">by {entry.actorName}</span>
                  )}
                  <span className="text-muted-foreground ml-auto">
                    {fmtDateTime(entry.createdAt)}
                  </span>
                  {entry.reason && (
                    <span className="basis-full text-muted-foreground italic pl-1">"{entry.reason}"</span>
                  )}
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>

      <Dialog open={edit.open} onOpenChange={(open) => setEdit((s) => ({ ...s, open }))}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>{edit.isNew ? "New badge" : `Edit ${edit.name}`}</DialogTitle>
            <DialogDescription>
              {edit.builtIn && !edit.isNew
                ? "This is a built-in badge — you can rename it, retheme it, retune the rule, toggle it on or off, or copy it into a new badge."
                : "Define when this badge should be auto-granted, or leave the rule type as 'manual' for awards-only badges."}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3 max-h-[70vh] overflow-y-auto pr-1">
            {edit.isNew && (
              <div className="rounded-md border border-dashed p-3 space-y-2 bg-muted/30">
                <Label htmlFor="badge-ai-prompt" className="flex items-center gap-1.5 text-sm">
                  <Sparkles className="h-3.5 w-3.5 text-primary" /> Help me build this
                </Label>
                <Textarea
                  id="badge-ai-prompt"
                  rows={2}
                  placeholder='e.g. "Reward people who close 25 tickets in a week" or "Anyone who logs in every workday"'
                  value={aiPrompt}
                  onChange={(e) => setAiPrompt(e.target.value)}
                  data-testid="input-badge-ai-prompt"
                />
                <div className="flex items-center justify-between gap-2">
                  <p className="text-[11px] text-muted-foreground flex-1">
                    Describe the achievement in plain English — we'll fill in the form using one of the supported rule types.
                  </p>
                  <Button
                    size="sm"
                    variant="secondary"
                    disabled={!aiPrompt.trim() || aiSuggest.isPending}
                    onClick={() => aiSuggest.mutate(aiPrompt.trim())}
                    data-testid="button-badge-ai-suggest"
                  >
                    {aiSuggest.isPending ? (
                      <Loader2 className="h-3.5 w-3.5 mr-1.5 animate-spin" />
                    ) : (
                      <Sparkles className="h-3.5 w-3.5 mr-1.5" />
                    )}
                    Suggest
                  </Button>
                </div>
                {aiNote && (
                  <p className="text-[11px] text-muted-foreground italic" data-testid="text-badge-ai-note">
                    {aiNote}
                  </p>
                )}
              </div>
            )}
            {edit.isNew && (
              <div>
                <Label htmlFor="badge-key">Key</Label>
                <Input
                  id="badge-key"
                  value={edit.key}
                  onChange={(e) =>
                    setEdit((s) => ({ ...s, key: e.target.value.toLowerCase() }))
                  }
                  placeholder="e.g. team-mvp"
                  data-testid="input-badge-key"
                />
                <p className="text-[11px] text-muted-foreground mt-1">
                  Lowercase letters, digits, and hyphens. Cannot be changed later.
                </p>
              </div>
            )}
            <div>
              <Label htmlFor="badge-name">Name</Label>
              <Input
                id="badge-name"
                value={edit.name}
                onChange={(e) => setEdit((s) => ({ ...s, name: e.target.value }))}
                data-testid="input-badge-name"
              />
            </div>
            <div>
              <Label htmlFor="badge-description">Description</Label>
              <Textarea
                id="badge-description"
                rows={2}
                value={edit.description}
                onChange={(e) => setEdit((s) => ({ ...s, description: e.target.value }))}
                data-testid="input-badge-description"
              />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <Label htmlFor="badge-icon">Icon</Label>
                <div
                  id="badge-icon"
                  className="mt-1 rounded-md border bg-background p-2 max-h-40 overflow-y-auto grid grid-cols-8 gap-1"
                  data-testid="input-badge-icon"
                >
                  {BADGE_ICON_KEYS.map((key) => {
                    const selected = (edit.icon || "award") === key;
                    return (
                      <button
                        key={key}
                        type="button"
                        title={key}
                        aria-label={`Icon: ${key}`}
                        aria-pressed={selected}
                        onClick={() => setEdit((s) => ({ ...s, icon: key }))}
                        className={
                          "flex items-center justify-center h-8 w-8 rounded border transition-colors " +
                          (selected
                            ? "border-primary bg-primary/10 text-primary"
                            : "border-transparent hover:bg-muted text-muted-foreground hover:text-foreground")
                        }
                        data-testid={`button-badge-icon-${key}`}
                      >
                        <BadgeIcon icon={key} className="h-4 w-4" />
                      </button>
                    );
                  })}
                </div>
                <p className="text-[11px] text-muted-foreground mt-1">
                  Selected: <span className="font-medium text-foreground">{edit.icon || "award"}</span>
                </p>
              </div>
              <div>
                <Label htmlFor="badge-category">Category</Label>
                <Input
                  id="badge-category"
                  value={edit.category}
                  onChange={(e) => setEdit((s) => ({ ...s, category: e.target.value }))}
                  placeholder="general"
                  data-testid="input-badge-category"
                />
              </div>
            </div>
            <div>
              <Label htmlFor="badge-rule-type">Rule type</Label>
              <Select
                value={edit.ruleType}
                onValueChange={(v) => setEdit((s) => ({ ...s, ruleType: v as RuleType }))}
              >
                <SelectTrigger id="badge-rule-type" data-testid="select-badge-rule-type">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {RULE_TYPES.map((rt) => (
                    <SelectItem key={rt} value={rt}>
                      {rt}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label htmlFor="badge-rule-config">Rule config (JSON)</Label>
              <Textarea
                id="badge-rule-config"
                rows={4}
                className="font-mono text-xs"
                value={edit.ruleConfigText}
                onChange={(e) => setEdit((s) => ({ ...s, ruleConfigText: e.target.value }))}
                data-testid="input-badge-rule-config"
              />
              <p className="text-[11px] text-muted-foreground mt-1">
                e.g. {`{ "count": 50 }`} for total-based rules, {`{ "count": 5, "windowDays": 7 }`}{" "}
                for window-based rules.
              </p>
            </div>
            <div className="flex items-center justify-between gap-3 pt-1">
              <div>
                <Label htmlFor="badge-enabled" className="font-normal">
                  Enabled
                </Label>
                <p className="text-[11px] text-muted-foreground">
                  Disabled badges stop auto-granting and can't be awarded.
                </p>
              </div>
              <Switch
                id="badge-enabled"
                checked={edit.enabled}
                onCheckedChange={(v) => setEdit((s) => ({ ...s, enabled: v }))}
                data-testid="switch-badge-enabled"
              />
            </div>
            <div className="flex items-center justify-between gap-3">
              <div>
                <Label htmlFor="badge-public" className="font-normal">
                  Show on public profile by default
                </Label>
                <p className="text-[11px] text-muted-foreground">
                  Users can still hide individual earned badges.
                </p>
              </div>
              <Switch
                id="badge-public"
                checked={edit.defaultPublic}
                onCheckedChange={(v) => setEdit((s) => ({ ...s, defaultPublic: v }))}
                data-testid="switch-badge-public"
              />
            </div>
            <div className="rounded-md border p-3 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 text-sm font-medium">
                  <FlaskConical className="h-3.5 w-3.5 text-primary" /> Test panel
                </div>
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => testRule.mutate(edit)}
                  disabled={testRule.isPending || edit.ruleType === "manual"}
                  data-testid="button-badge-run-test"
                >
                  {testRule.isPending ? (
                    <Loader2 className="h-3.5 w-3.5 mr-1.5 animate-spin" />
                  ) : (
                    <FlaskConical className="h-3.5 w-3.5 mr-1.5" />
                  )}
                  Run test
                </Button>
              </div>
              {edit.ruleType !== "manual" && (
                <div className="flex items-center gap-2 text-[11px]">
                  <span className="text-muted-foreground">Test against:</span>
                  <Popover>
                    <PopoverTrigger asChild>
                      <Button
                        size="sm"
                        variant="outline"
                        className="h-6 px-2 text-[11px]"
                        data-testid="button-badge-test-users"
                      >
                        {testUserIds.length === 0
                          ? "Auto (10 most active)"
                          : `${testUserIds.length} selected`}
                      </Button>
                    </PopoverTrigger>
                    <PopoverContent className="w-64 p-2" align="start">
                      <div className="flex items-center justify-between pb-1">
                        <span className="text-xs font-medium">Pick users</span>
                        {testUserIds.length > 0 && (
                          <Button
                            size="sm"
                            variant="ghost"
                            className="h-6 px-2 text-[11px]"
                            onClick={() => setTestUserIds([])}
                            data-testid="button-badge-test-users-clear"
                          >
                            Clear
                          </Button>
                        )}
                      </div>
                      <ScrollArea className="h-56">
                        <div className="space-y-1 pr-2">
                          {usersList.length === 0 ? (
                            <p className="text-xs text-muted-foreground px-1 py-2">
                              No users yet.
                            </p>
                          ) : (
                            usersList.map((u) => {
                              const checked = testUserIds.includes(u.id);
                              return (
                                <label
                                  key={u.id}
                                  className="flex items-center gap-2 text-xs px-1 py-1 rounded hover:bg-accent cursor-pointer"
                                  data-testid={`option-badge-test-user-${u.id}`}
                                >
                                  <Checkbox
                                    checked={checked}
                                    onCheckedChange={(v) => {
                                      setTestUserIds((prev) =>
                                        v === true
                                          ? Array.from(new Set([...prev, u.id]))
                                          : prev.filter((id) => id !== u.id),
                                      );
                                    }}
                                  />
                                  <span className="truncate">
                                    {u.name || u.email || u.id}
                                  </span>
                                </label>
                              );
                            })
                          )}
                        </div>
                      </ScrollArea>
                    </PopoverContent>
                  </Popover>
                  {testUserIds.length === 0 && (
                    <span className="text-muted-foreground">
                      (defaults to recently active)
                    </span>
                  )}
                </div>
              )}
              {edit.ruleType === "manual" ? (
                <p className="text-xs text-muted-foreground" data-testid="text-test-manual">
                  Cannot auto-test — manual badges are granted by admins only.
                </p>
              ) : !testResult ? (
                <p className="text-[11px] text-muted-foreground">
                  Evaluates the current rule against the selected users (or up to 10 recently active users).
                </p>
              ) : testResult.manual ? (
                <p className="text-xs text-muted-foreground" data-testid="text-test-manual">
                  Cannot auto-test — manual badges are granted by admins only.
                </p>
              ) : testResult.totalCount === 0 ? (
                <p className="text-xs text-muted-foreground" data-testid="text-test-empty">
                  No active users to test against yet.
                </p>
              ) : (
                <div className="space-y-2" data-testid="block-test-results">
                  <div className="text-xs text-muted-foreground">
                    {testResult.passCount} of {testResult.totalCount} would earn this now.
                  </div>
                  <ul className="space-y-1 max-h-48 overflow-y-auto">
                    {testResult.results.map((r) => {
                      const pct =
                        r.target > 0
                          ? Math.min(100, Math.round((r.current / r.target) * 100))
                          : r.pass
                          ? 100
                          : 0;
                      return (
                        <li
                          key={r.userId}
                          className="text-xs flex items-center gap-2 rounded border px-2 py-1.5"
                          data-testid={`row-test-${r.userId}`}
                        >
                          {r.pass ? (
                            <Badge variant="default" className="text-[10px] px-1.5 py-0 h-4">
                              <Check className="h-3 w-3 mr-0.5" /> Pass
                            </Badge>
                          ) : (
                            <Badge variant="outline" className="text-[10px] px-1.5 py-0 h-4">
                              <XCircle className="h-3 w-3 mr-0.5" /> Fail
                            </Badge>
                          )}
                          <span className="font-medium truncate min-w-0 flex-1">{r.userName}</span>
                          {r.error ? (
                            <span className="text-destructive truncate">{r.error}</span>
                          ) : (
                            <>
                              <span className="text-muted-foreground tabular-nums">
                                {r.current} / {r.target}
                              </span>
                              <div className="w-16 h-1.5 rounded bg-muted overflow-hidden">
                                <div
                                  className={`h-full ${r.pass ? "bg-primary" : "bg-muted-foreground/40"}`}
                                  style={{ width: `${pct}%` }}
                                />
                              </div>
                            </>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                  {testResult.results[0]?.label && (
                    <p className="text-[11px] text-muted-foreground italic">
                      {testResult.results[0].label}
                    </p>
                  )}
                </div>
              )}
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setEdit(EMPTY_EDIT)}>
              Cancel
            </Button>
            <Button
              onClick={() => save.mutate(edit)}
              disabled={save.isPending || !edit.name.trim() || (edit.isNew && !edit.key.trim())}
              data-testid="button-save-badge"
            >
              {save.isPending ? (
                <Loader2 className="h-3.5 w-3.5 mr-1.5 animate-spin" />
              ) : (
                <Award className="h-3.5 w-3.5 mr-1.5" />
              )}
              Save
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
