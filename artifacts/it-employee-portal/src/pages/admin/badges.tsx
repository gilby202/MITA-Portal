import { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { customFetch } from "@workspace/api-client-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Badge } from "@/components/ui/badge";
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
import { Award, Loader2, Plus, Pencil, Trash2, History } from "lucide-react";

const RULE_TYPES = [
  "manual",
  "tickets_closed_total",
  "tickets_closed_in_window",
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
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const definitionsKey = ["badge-definitions-admin"];
  const auditKey = ["badge-audit"];

  const definitionsQuery = useQuery({
    queryKey: definitionsKey,
    queryFn: () => customFetch<BadgeDef[]>("/badges/definitions?includeDisabled=true"),
  });
  const auditQuery = useQuery({
    queryKey: auditKey,
    queryFn: () => customFetch<AuditEntry[]>("/badges/audit?limit=100"),
  });

  const [edit, setEdit] = useState<EditState>(EMPTY_EDIT);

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
      // Only send rule fields when editing a non-built-in or creating new.
      if (!state.builtIn || state.isNew) {
        payload["ruleType"] = state.ruleType;
        payload["ruleConfig"] = parsedConfig;
      }
      if (state.isNew) {
        payload["key"] = state.key.trim();
        return customFetch<BadgeDef>("/badges/definitions", {
          method: "POST",
          body: JSON.stringify(payload),
        });
      }
      return customFetch<BadgeDef>(`/badges/definitions/${encodeURIComponent(state.key)}`, {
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

  const remove = useMutation({
    mutationFn: async (key: string) =>
      customFetch<void>(`/badges/definitions/${encodeURIComponent(key)}`, { method: "DELETE" }),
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

  const openEdit = (def?: BadgeDef) => {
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
                    >
                      <Pencil className="h-3.5 w-3.5" />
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
                    {new Date(entry.createdAt).toLocaleString()}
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
                ? "This is a built-in badge. You can update labels and toggle it on or off, but the rule is fixed."
                : "Define when this badge should be auto-granted, or leave the rule type as 'manual' for awards-only badges."}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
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
                <Input
                  id="badge-icon"
                  value={edit.icon}
                  onChange={(e) => setEdit((s) => ({ ...s, icon: e.target.value }))}
                  placeholder="award"
                  data-testid="input-badge-icon"
                />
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
                disabled={edit.builtIn && !edit.isNew}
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
                disabled={edit.builtIn && !edit.isNew}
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
