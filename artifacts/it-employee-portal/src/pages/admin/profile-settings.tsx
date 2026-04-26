import { useState, useEffect } from "react";
import {
  useGetProfileSettings,
  useUpdateProfileSettings,
  useUpdateRoleProfilePermissions,
  useUpdateUserProfileOverride,
  useListUsers,
  customFetch,
  type RoleProfilePermissions,
  type ProfileSettings,
  type UserProfileOverride,
  type ProfileAuditEntry,
} from "@workspace/api-client-react";
import { useQuery } from "@tanstack/react-query";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Switch } from "@/components/ui/switch";
import { Label } from "@/components/ui/label";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Badge } from "@/components/ui/badge";
import { useToast } from "@/hooks/use-toast";
import { Loader2, Save } from "lucide-react";
import { UserAvatar } from "@/components/user-avatar";

const STAT_LABELS: Record<string, string> = {
  ticketsClosed: "Tickets closed (lifetime)",
  activeTickets: "Active tickets",
  completedTickets: "Completed tickets",
  totalTimeWorked: "Total time worked",
  totalAssignedAssets: "Total assigned assets",
  avgResolutionTime: "Avg resolution time",
};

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

function GlobalSettingsCard({ settings }: { settings: ProfileSettings }) {
  const { toast } = useToast();
  const update = useUpdateProfileSettings();
  const [enabled, setEnabled] = useState(settings.enabled);
  const [statVisibility, setStatVisibility] = useState(settings.statVisibility);
  useEffect(() => {
    setEnabled(settings.enabled);
    setStatVisibility(settings.statVisibility);
  }, [settings]);
  const dirty = enabled !== settings.enabled || JSON.stringify(statVisibility) !== JSON.stringify(settings.statVisibility);

  return (
    <Card>
      <CardHeader>
        <CardTitle>Global profile settings</CardTitle>
        <CardDescription>
          Master toggle for public profiles and per-stat visibility controls. Hidden stats are still
          visible to admins, managers, and any role with "view hidden stats" permission.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-6">
        <div className="flex items-center justify-between rounded-lg border p-4">
          <div>
            <Label className="text-base">Public profiles enabled</Label>
            <p className="text-sm text-muted-foreground">When disabled, only admins/managers can view profiles.</p>
          </div>
          <Switch checked={enabled} onCheckedChange={setEnabled} data-testid="profile-master-toggle" />
        </div>

        <div className="space-y-2">
          <Label>Per-stat visibility on public profiles</Label>
          <div className="grid sm:grid-cols-2 gap-2">
            {Object.entries(STAT_LABELS).map(([key, label]) => (
              <label
                key={key}
                className="flex items-center justify-between rounded-md border p-3 cursor-pointer hover:bg-muted/40"
              >
                <span className="text-sm">{label}</span>
                <Switch
                  checked={statVisibility[key as keyof typeof statVisibility] !== false}
                  onCheckedChange={(v) => setStatVisibility((s) => ({ ...s, [key]: v }))}
                  data-testid={`stat-toggle-${key}`}
                />
              </label>
            ))}
          </div>
        </div>

        <div className="flex justify-end">
          <Button
            disabled={!dirty || update.isPending}
            onClick={async () => {
              await update.mutateAsync({ data: { enabled, statVisibility: statVisibility as unknown as Record<string, boolean> } });
              toast({ title: "Profile settings saved" });
            }}
            data-testid="save-profile-settings"
          >
            {update.isPending ? <Loader2 className="h-4 w-4 mr-2 animate-spin" /> : <Save className="h-4 w-4 mr-2" />}
            Save
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}

const PERM_KEYS: (keyof Omit<RoleProfilePermissions, "role">)[] = [
  "canEditOwn",
  "canViewHiddenStats",
  "canAppearOnLeaderboard",
  "canExportReport",
];

const PERM_LABELS: Record<string, string> = {
  canEditOwn: "Edit own profile",
  canViewHiddenStats: "View hidden stats",
  canAppearOnLeaderboard: "Appear on leaderboard",
  canExportReport: "Export profile report",
};

function RolePermsCard({ rolePerms }: { rolePerms: RoleProfilePermissions[] }) {
  const { toast } = useToast();
  const update = useUpdateRoleProfilePermissions();
  return (
    <Card>
      <CardHeader>
        <CardTitle>Per-role profile permissions</CardTitle>
        <CardDescription>
          Control what each role can do with profiles. Super Admin always has full access.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <div className="overflow-x-auto">
          <table className="min-w-full text-sm">
            <thead>
              <tr className="text-left text-muted-foreground border-b">
                <th className="py-2 pr-3 font-medium">Role</th>
                {PERM_KEYS.map((k) => (
                  <th key={k} className="py-2 px-3 font-medium whitespace-nowrap">
                    {PERM_LABELS[k]}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rolePerms.map((row) => (
                <tr key={row.role} className="border-b last:border-0">
                  <td className="py-2 pr-3 font-medium">
                    <Badge variant="outline">{ROLE_LABELS[row.role] ?? row.role}</Badge>
                  </td>
                  {PERM_KEYS.map((k) => (
                    <td key={k} className="py-2 px-3">
                      <Switch
                        checked={!!row[k]}
                        disabled={row.role === "super_admin" || update.isPending}
                        onCheckedChange={async (checked) => {
                          await update.mutateAsync({ role: row.role, data: { [k]: checked } });
                          toast({ title: `Updated ${ROLE_LABELS[row.role] ?? row.role}` });
                        }}
                        data-testid={`role-perm-${row.role}-${k}`}
                      />
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </CardContent>
    </Card>
  );
}

const HIDEABLE = ["jobTitle", "bio", "skills", "contactPhone", "contactLinks", "department", "email"] as const;
const HIDEABLE_LABEL: Record<string, string> = {
  jobTitle: "Job title",
  bio: "Bio",
  skills: "Skills",
  contactPhone: "Phone",
  contactLinks: "Links",
  department: "Department",
  email: "Email",
};

function PerUserOverrideCard() {
  const { toast } = useToast();
  const { data: users = [] } = useListUsers();
  const [userId, setUserId] = useState<string>("");
  const update = useUpdateUserProfileOverride();
  const { data: override, refetch } = useQuery<UserProfileOverride | null>({
    queryKey: ["/api/users", userId, "override"],
    queryFn: async () => {
      if (!userId) return null;
      try {
        const internal = await customFetch<{ publicEnabledOverride: boolean | null; fieldVisibility: Record<string, "visible" | "hidden">; adminNotes?: string }>(
          `/api/users/${userId}/profile/internal`,
        );
        return {
          publicEnabled: internal.publicEnabledOverride,
          fieldOverrides: {},
          adminNotes: internal.adminNotes ?? "",
        };
      } catch {
        return null;
      }
    },
    enabled: !!userId,
  });
  const [pubEnabled, setPubEnabled] = useState<"default" | "on" | "off">("default");
  const [fieldOverrides, setFieldOverrides] = useState<Record<string, "visible" | "hidden" | "default">>({});
  const [notes, setNotes] = useState("");

  useEffect(() => {
    if (!override) {
      setPubEnabled("default");
      setFieldOverrides({});
      setNotes("");
      return;
    }
    setPubEnabled(override.publicEnabled === null ? "default" : override.publicEnabled ? "on" : "off");
    const f: Record<string, "visible" | "hidden" | "default"> = {};
    for (const [k, v] of Object.entries(override.fieldOverrides ?? {})) f[k] = v;
    setFieldOverrides(f);
    setNotes(override.adminNotes ?? "");
  }, [override]);

  return (
    <Card>
      <CardHeader>
        <CardTitle>Per-user profile overrides</CardTitle>
        <CardDescription>
          Force-enable or disable a specific user's public profile, override individual field
          visibility, and leave private admin notes. All changes are recorded in the profile audit log.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="grid sm:grid-cols-[1fr_auto] gap-3 items-end">
          <div className="space-y-1">
            <Label>Select user</Label>
            <Select value={userId} onValueChange={setUserId}>
              <SelectTrigger data-testid="override-user-select">
                <SelectValue placeholder="Choose a user…" />
              </SelectTrigger>
              <SelectContent>
                {users.map((u) => (
                  <SelectItem key={u.id} value={u.id}>
                    <span className="inline-flex items-center gap-2">
                      <UserAvatar name={u.name} avatarUrl={u.avatarUrl ?? null} size="xs" />
                      {u.name} <span className="text-xs text-muted-foreground">({u.role})</span>
                    </span>
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </div>

        {userId && (
          <>
            <div className="space-y-1">
              <Label>Public profile override</Label>
              <Select value={pubEnabled} onValueChange={(v) => setPubEnabled(v as typeof pubEnabled)}>
                <SelectTrigger data-testid="override-public-enabled">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="default">Use global default</SelectItem>
                  <SelectItem value="on">Force visible</SelectItem>
                  <SelectItem value="off">Force hidden</SelectItem>
                </SelectContent>
              </Select>
            </div>

            <div className="space-y-1">
              <Label>Field-level overrides</Label>
              <div className="grid sm:grid-cols-2 gap-2">
                {HIDEABLE.map((f) => (
                  <div key={f} className="flex items-center justify-between rounded-md border p-2 text-sm">
                    <span>{HIDEABLE_LABEL[f]}</span>
                    <Select
                      value={fieldOverrides[f] ?? "default"}
                      onValueChange={(v) => setFieldOverrides((s) => ({ ...s, [f]: v as "visible" | "hidden" | "default" }))}
                    >
                      <SelectTrigger className="w-[120px] h-7 text-xs" data-testid={`override-field-${f}`}>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="default">Default</SelectItem>
                        <SelectItem value="visible">Force show</SelectItem>
                        <SelectItem value="hidden">Force hide</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                ))}
              </div>
            </div>

            <div className="space-y-1">
              <Label>Admin notes (private)</Label>
              <Textarea value={notes} onChange={(e) => setNotes(e.target.value)} rows={3} data-testid="override-admin-notes" />
            </div>

            <div className="flex justify-end">
              <Button
                disabled={update.isPending}
                onClick={async () => {
                  const cleanedOverrides: Record<string, "visible" | "hidden"> = {};
                  for (const [k, v] of Object.entries(fieldOverrides)) {
                    if (v === "visible" || v === "hidden") cleanedOverrides[k] = v;
                  }
                  await update.mutateAsync({
                    userId,
                    data: {
                      publicEnabled: pubEnabled === "default" ? null : pubEnabled === "on",
                      fieldOverrides: cleanedOverrides,
                      adminNotes: notes,
                    },
                  });
                  await refetch();
                  toast({ title: "Profile override saved" });
                }}
                data-testid="save-profile-override"
              >
                {update.isPending ? <Loader2 className="h-4 w-4 mr-2 animate-spin" /> : <Save className="h-4 w-4 mr-2" />}
                Save override
              </Button>
            </div>
          </>
        )}
      </CardContent>
    </Card>
  );
}

function GlobalAuditCard() {
  const { data: globalAudit } = useQuery<ProfileAuditEntry[]>({
    queryKey: ["/api/profile-audit/global"],
    queryFn: async () => {
      try {
        return await customFetch<ProfileAuditEntry[]>("/api/users/__global__/profile/audit");
      } catch {
        return [];
      }
    },
  });
  const items = globalAudit ?? [];
  return (
    <Card>
      <CardHeader>
        <CardTitle>Recent profile-system changes</CardTitle>
        <CardDescription>Global toggle + per-stat visibility changes across the portal.</CardDescription>
      </CardHeader>
      <CardContent>
        {items.length === 0 ? (
          <p className="text-sm text-muted-foreground">No changes recorded yet.</p>
        ) : (
          <ul className="space-y-2 text-sm">
            {items.slice(0, 20).map((it) => (
              <li key={it.id} className="border-b last:border-0 pb-2">
                <div>{it.summary}</div>
                <div className="text-xs text-muted-foreground">
                  {new Date(it.createdAt).toLocaleString()} • {it.actorName ?? it.actorId}
                </div>
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}

export function AdminProfileSettings() {
  const { data, isLoading } = useGetProfileSettings();
  if (isLoading || !data) {
    return (
      <div className="flex items-center gap-2 text-sm text-muted-foreground">
        <Loader2 className="h-4 w-4 animate-spin" /> Loading…
      </div>
    );
  }
  return (
    <div className="space-y-6">
      <GlobalSettingsCard settings={data.settings} />
      <RolePermsCard rolePerms={data.rolePerms} />
      <PerUserOverrideCard />
      <GlobalAuditCard />
    </div>
  );
}

export default AdminProfileSettings;
