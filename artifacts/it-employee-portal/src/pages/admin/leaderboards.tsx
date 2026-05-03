import { useEffect, useMemo, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  useGetLeaderboardSettings,
  useUpdateLeaderboardSettings,
  useListLeaderboardExclusions,
  useAddLeaderboardExclusion,
  useRemoveLeaderboardExclusion,
  useListUsers,
  useGetProfileSettings,
  useUpdateRoleProfilePermissions,
  getGetLeaderboardSettingsQueryKey,
  getListLeaderboardExclusionsQueryKey,
  getGetProfileSettingsQueryKey,
  type LeaderboardSettings,
  type LeaderboardCategoryMeta,
} from "@workspace/api-client-react";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useToast } from "@/hooks/use-toast";
import { UserLink } from "@/components/user-link";
import { Lock, Trash2, AlertTriangle } from "lucide-react";

const ROLE_LABELS: Record<string, string> = {
  super_admin: "Super Admin",
  admin: "Admin",
  manager: "Manager",
  technician: "Technician",
  dispatcher: "Dispatcher",
  sales: "Sales",
  billing: "Billing",
  read_only: "Read Only",
};

// Canonical role hierarchy used to keep the per-role table in a stable order.
// The server returns rolePerms as Object.values(...) of an unordered SQL result,
// so its order can shuffle after every upsert. Sorting here pins the rows.
const ROLE_ORDER = [
  "super_admin",
  "admin",
  "manager",
  "technician",
  "dispatcher",
  "sales",
  "billing",
  "read_only",
];
const roleRank = (r: string) => {
  const i = ROLE_ORDER.indexOf(r);
  return i === -1 ? ROLE_ORDER.length : i;
};

export default function AdminLeaderboards() {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const settingsQuery = useGetLeaderboardSettings();
  const exclusionsQuery = useListLeaderboardExclusions();
  const usersQuery = useListUsers();
  const profileSettingsQuery = useGetProfileSettings();
  const updateRolePerm = useUpdateRoleProfilePermissions({
    mutation: {
      onSuccess: (_data, vars) => {
        toast({ title: `Updated ${ROLE_LABELS[vars.role] ?? vars.role}` });
        queryClient.invalidateQueries({ queryKey: getGetProfileSettingsQueryKey() });
      },
      onError: (err) => {
        toast({ title: "Update failed", description: String(err), variant: "destructive" });
      },
    },
  });

  const [draft, setDraft] = useState<LeaderboardSettings | null>(null);
  const [picker, setPicker] = useState<string>("");
  const [reason, setReason] = useState("");

  useEffect(() => {
    if (settingsQuery.data?.settings && !draft) {
      setDraft(structuredClone(settingsQuery.data.settings));
    }
  }, [settingsQuery.data, draft]);

  const catalog: LeaderboardCategoryMeta[] = settingsQuery.data?.catalog ?? [];

  const dirty = useMemo(() => {
    if (!draft || !settingsQuery.data?.settings) return false;
    return JSON.stringify(draft) !== JSON.stringify(settingsQuery.data.settings);
  }, [draft, settingsQuery.data]);

  const saveSettings = useUpdateLeaderboardSettings({
    mutation: {
      onSuccess: () => {
        toast({ title: "Leaderboard settings saved" });
        queryClient.invalidateQueries({ queryKey: getGetLeaderboardSettingsQueryKey() });
      },
      onError: (err) => {
        toast({ title: "Save failed", description: String(err), variant: "destructive" });
      },
    },
  });

  const addExclusion = useAddLeaderboardExclusion({
    mutation: {
      onSuccess: () => {
        toast({ title: "User excluded" });
        setPicker("");
        setReason("");
        queryClient.invalidateQueries({ queryKey: getListLeaderboardExclusionsQueryKey() });
      },
      onError: (err) => {
        toast({ title: "Exclude failed", description: String(err), variant: "destructive" });
      },
    },
  });

  const removeExclusion = useRemoveLeaderboardExclusion({
    mutation: {
      onSuccess: () => {
        toast({ title: "Exclusion removed" });
        queryClient.invalidateQueries({ queryKey: getListLeaderboardExclusionsQueryKey() });
      },
      onError: (err) => {
        toast({ title: "Remove failed", description: String(err), variant: "destructive" });
      },
    },
  });

  const exclusions = Array.isArray(exclusionsQuery.data) ? exclusionsQuery.data : [];
  const excludedIds = new Set(exclusions.map((e) => e.userId));
  const allUsers = Array.isArray(usersQuery.data) ? usersQuery.data : [];
  const availableUsers = allUsers.filter((u) => !excludedIds.has(u.id));

  if (settingsQuery.error) {
    return (
      <div className="flex items-center gap-2 p-4 rounded-md border border-destructive/50 text-destructive text-sm">
        <AlertTriangle className="h-4 w-4" /> You don't have access to leaderboard admin settings.
      </div>
    );
  }

  if (settingsQuery.isLoading || !draft) {
    return <div className="text-sm text-muted-foreground">Loading…</div>;
  }

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader>
          <CardTitle>Leaderboard settings</CardTitle>
          <CardDescription>
            Master switch, per-category controls, and how managers see their team.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-6">
          <div className="flex items-center justify-between gap-4 py-2 border-b">
            <div>
              <Label className="text-base">Enable leaderboards</Label>
              <p className="text-sm text-muted-foreground">
                When off, the page is hidden from the sidebar and returns disabled state.
              </p>
            </div>
            <Switch
              checked={draft.enabled}
              onCheckedChange={(v) => setDraft({ ...draft, enabled: v })}
              data-testid="switch-leaderboards-enabled"
            />
          </div>

          {draft.enabled && (
          <div className="flex items-center justify-between gap-4 py-2 border-b">
            <div>
              <Label className="text-base">Limit managers to their team</Label>
              <p className="text-sm text-muted-foreground">
                When on, managers only see their direct reports in leaderboards.
              </p>
            </div>
            <Switch
              checked={draft.managerScopeOnlyTeam}
              onCheckedChange={(v) => setDraft({ ...draft, managerScopeOnlyTeam: v })}
              data-testid="switch-leaderboards-manager-team"
            />
          </div>
          )}

          {draft.enabled && (
          <div className="space-y-3">
            <Label className="text-base">Categories</Label>
            <div className="space-y-2">
              {catalog.map((cat) => {
                const cur = draft.categories[cat.key] ?? { enabled: true, sensitive: false };
                return (
                  <div
                    key={cat.key}
                    className="flex items-start justify-between gap-4 p-3 rounded-md border"
                    data-testid={`leaderboard-cat-row-${cat.key}`}
                  >
                    <div className="min-w-0">
                      <div className="font-medium text-sm">{cat.name}</div>
                      <div className="text-xs text-muted-foreground">{cat.description}</div>
                    </div>
                    <div className="flex items-center gap-6 shrink-0">
                      <label className="flex items-center gap-2 text-sm">
                        <Switch
                          checked={cur.enabled}
                          onCheckedChange={(v) =>
                            setDraft({
                              ...draft,
                              categories: { ...draft.categories, [cat.key]: { ...cur, enabled: v } },
                            })
                          }
                          data-testid={`switch-cat-enabled-${cat.key}`}
                        />
                        <span>Enabled</span>
                      </label>
                      <label
                        className="flex items-center gap-2 text-sm"
                        title="Hide from non-admins (e.g., revenue, satisfaction)"
                      >
                        <Switch
                          checked={cur.sensitive}
                          onCheckedChange={(v) =>
                            setDraft({
                              ...draft,
                              categories: { ...draft.categories, [cat.key]: { ...cur, sensitive: v } },
                            })
                          }
                          data-testid={`switch-cat-sensitive-${cat.key}`}
                        />
                        <span className="flex items-center gap-1"><Lock className="h-3 w-3" /> Sensitive</span>
                      </label>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
          )}

          <div className="flex justify-end gap-2">
            <Button
              variant="outline"
              disabled={!dirty}
              onClick={() => settingsQuery.data && setDraft(structuredClone(settingsQuery.data.settings))}
              data-testid="button-leaderboard-settings-reset"
            >
              Discard
            </Button>
            <Button
              disabled={!dirty || saveSettings.isPending}
              onClick={() => saveSettings.mutate({ data: draft })}
              data-testid="button-leaderboard-settings-save"
            >
              {saveSettings.isPending ? "Saving…" : "Save changes"}
            </Button>
          </div>
        </CardContent>
      </Card>

      {draft.enabled && (
      <>
      <Card>
        <CardHeader>
          <CardTitle>Per-role visibility</CardTitle>
          <CardDescription>
            Toggle whether each role's members can appear on leaderboards. This
            mirrors the "Appear on leaderboard" control from profile settings;
            changes here apply everywhere.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <div className="overflow-x-auto">
            <table className="min-w-full text-sm">
              <thead>
                <tr className="text-left text-muted-foreground border-b">
                  <th className="py-2 pr-3 font-medium">Role</th>
                  <th className="py-2 px-3 font-medium whitespace-nowrap">Appear on leaderboard</th>
                </tr>
              </thead>
              <tbody>
                {[...(profileSettingsQuery.data?.rolePerms ?? [])]
                  .sort((a, b) => roleRank(a.role) - roleRank(b.role))
                  .map((row) => (
                  <tr key={row.role} className="border-b last:border-0" data-testid={`leaderboard-role-row-${row.role}`}>
                    <td className="py-2 pr-3 font-medium">
                      <Badge variant="outline">{ROLE_LABELS[row.role] ?? row.role}</Badge>
                    </td>
                    <td className="py-2 px-3">
                      <Switch
                        checked={!!row.canAppearOnLeaderboard}
                        disabled={row.role === "super_admin" || updateRolePerm.isPending}
                        onCheckedChange={(checked) =>
                          updateRolePerm.mutate({
                            role: row.role,
                            data: { canAppearOnLeaderboard: checked },
                          })
                        }
                        data-testid={`switch-role-leaderboard-${row.role}`}
                      />
                    </td>
                  </tr>
                ))}
                {profileSettingsQuery.isLoading && (
                  <tr><td colSpan={2} className="py-3 text-muted-foreground">Loading…</td></tr>
                )}
              </tbody>
            </table>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Excluded users</CardTitle>
          <CardDescription>
            Users on this list never appear in any leaderboard, regardless of permissions.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-[1fr,1fr,auto] items-end">
            <div>
              <Label htmlFor="excl-user">User</Label>
              <Select value={picker} onValueChange={setPicker}>
                <SelectTrigger id="excl-user" data-testid="select-exclude-user">
                  <SelectValue placeholder="Select a user" />
                </SelectTrigger>
                <SelectContent>
                  {availableUsers.map((u) => (
                    <SelectItem key={u.id} value={u.id}>
                      {u.name} <span className="text-muted-foreground">— {u.role}</span>
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label htmlFor="excl-reason">Reason (optional)</Label>
              <Input
                id="excl-reason"
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                placeholder="Why excluded"
                data-testid="input-exclude-reason"
              />
            </div>
            <Button
              disabled={!picker || addExclusion.isPending}
              onClick={() => addExclusion.mutate({ data: { userId: picker, reason } })}
              data-testid="button-add-exclusion"
            >
              Exclude
            </Button>
          </div>

          {exclusions.length === 0 ? (
            <p className="text-sm text-muted-foreground py-4 text-center">No users excluded.</p>
          ) : (
            <div className="rounded-md border divide-y">
              {exclusions.map((e) => (
                <div key={e.userId} className="flex items-center gap-3 p-3" data-testid={`exclusion-row-${e.userId}`}>
                  <UserLink userId={e.userId} name={e.userName} showAvatar avatarSize="sm" className="flex-1 min-w-0">
                    <span className="flex flex-col min-w-0">
                      <span className="truncate font-medium text-sm">{e.userName}</span>
                      <span className="truncate text-xs text-muted-foreground capitalize">
                        {e.userRole.replace(/_/g, " ")}
                        {e.reason ? ` · ${e.reason}` : ""}
                      </span>
                    </span>
                  </UserLink>
                  <Button
                    variant="ghost"
                    size="icon"
                    onClick={() => removeExclusion.mutate({ userId: e.userId })}
                    title="Remove exclusion"
                    data-testid={`button-remove-exclusion-${e.userId}`}
                  >
                    <Trash2 className="h-4 w-4 text-destructive" />
                  </Button>
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>
      </>
      )}
    </div>
  );
}
