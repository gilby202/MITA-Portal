import { useState, useMemo, useEffect, Fragment } from "react";
import {
  useListFeatures,
  useGetRolePermissions,
  useUpdateRolePermissions,
  useGetUserPermissionOverrides,
  useUpdateUserPermissionOverrides,
  useListUsers,
} from "@workspace/api-client-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { Save, Shield, User, ChevronDown, Info } from "lucide-react";
import { useQueryClient } from "@tanstack/react-query";
import {
  ACTIONS,
  ACTION_DESCRIPTIONS,
  type Action,
  isNaCell,
  naReason,
} from "@/lib/permissions-matrix";

const ROLES = [
  "admin",
  "manager",
  "technician",
  "dispatcher",
  "sales",
  "billing",
  "read_only",
] as const;

type Role = typeof ROLES[number];

const ACTION_COLORS: Record<string, string> = {
  view: "text-blue-600",
  add: "text-green-600",
  edit: "text-yellow-600",
  delete: "text-red-600",
  assign: "text-purple-600",
  export: "text-cyan-600",
  approve: "text-orange-600",
  manage: "text-indigo-600",
};

const LEGEND_OPEN_KEY = "permissions.actionKey.open";

function ActionKey() {
  // Open by default the first time, then remember per browser.
  const [open, setOpen] = useState<boolean>(() => {
    if (typeof window === "undefined") return true;
    const stored = window.localStorage.getItem(LEGEND_OPEN_KEY);
    return stored === null ? true : stored === "1";
  });
  useEffect(() => {
    if (typeof window !== "undefined") {
      window.localStorage.setItem(LEGEND_OPEN_KEY, open ? "1" : "0");
    }
  }, [open]);

  return (
    <div className="rounded-xl border bg-white dark:bg-gray-950">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="w-full flex items-center justify-between px-4 py-2.5 text-left"
        aria-expanded={open}
      >
        <span className="flex items-center gap-2 text-sm font-semibold">
          <Info className="h-4 w-4 text-blue-600" />
          Action key
          <span className="text-xs font-normal text-muted-foreground">
            What each column means
          </span>
        </span>
        <ChevronDown
          className={`h-4 w-4 text-muted-foreground transition-transform ${open ? "rotate-180" : ""}`}
        />
      </button>
      {open && (
        <dl className="grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-2 px-4 pb-4 text-sm">
          {ACTIONS.map((action) => (
            <div key={action} className="flex gap-2">
              <dt className={`font-semibold capitalize shrink-0 w-20 ${ACTION_COLORS[action] ?? ""}`}>
                {action}
              </dt>
              <dd className="text-muted-foreground">{ACTION_DESCRIPTIONS[action]}</dd>
            </div>
          ))}
          <p className="sm:col-span-2 text-xs text-muted-foreground pt-1 border-t mt-1">
            Cells marked <span className="inline-block px-1 rounded bg-gray-100 dark:bg-gray-800 text-gray-400">×</span> don't apply to that feature and can't be toggled.
          </p>
        </dl>
      )}
    </div>
  );
}

function NaCell({ featureKey, action }: { featureKey: string; action: string }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span
          aria-disabled
          className="inline-flex items-center justify-center w-6 h-6 rounded text-gray-300 dark:text-gray-600 select-none cursor-not-allowed"
        >
          ×
        </span>
      </TooltipTrigger>
      <TooltipContent>{naReason(featureKey, action)}</TooltipContent>
    </Tooltip>
  );
}

function RolePermissionsMatrix({ role }: { role: Role }) {
  const qc = useQueryClient();
  const { data: features } = useListFeatures();
  const { data: perms, isLoading } = useGetRolePermissions(role);
  const updatePerms = useUpdateRolePermissions();

  const [dirty, setDirty] = useState<Record<string, Record<string, boolean>>>({});
  const [saved, setSaved] = useState(false);

  const permMap = useMemo(() => {
    const map: Record<string, Record<string, boolean>> = {};
    if (perms) {
      for (const p of perms) {
        if (!map[p.featureKey]) map[p.featureKey] = {};
        map[p.featureKey][p.action] = p.allowed;
      }
    }
    return map;
  }, [perms]);

  function isAllowed(featureKey: string, action: string): boolean {
    if (dirty[featureKey]?.[action] !== undefined) return dirty[featureKey][action];
    return permMap[featureKey]?.[action] ?? false;
  }

  function toggle(featureKey: string, action: string) {
    if (isNaCell(featureKey, action)) return;
    const current = isAllowed(featureKey, action);
    setDirty((d) => ({
      ...d,
      [featureKey]: { ...(d[featureKey] ?? {}), [action]: !current },
    }));
    setSaved(false);
  }

  async function handleSave() {
    if (!features) return;
    const entries: { featureKey: string; action: string; allowed: boolean }[] = [];
    for (const f of features) {
      for (const action of ACTIONS) {
        // N/A cells aren't enforced anywhere in the app — never write them.
        if (isNaCell(f.key, action)) continue;
        entries.push({ featureKey: f.key, action, allowed: isAllowed(f.key, action) });
      }
    }
    await updatePerms.mutateAsync({ role, data: entries });
    qc.invalidateQueries({ queryKey: ["getRolePermissions", role] });
    setDirty({});
    setSaved(true);
    setTimeout(() => setSaved(false), 2000);
  }

  const hasDirty = Object.keys(dirty).length > 0;

  if (isLoading || !features) {
    return <div className="h-64 flex items-center justify-center text-muted-foreground text-sm">Loading permissions...</div>;
  }

  const byCategory = features.reduce<Record<string, typeof features>>((acc, f) => {
    if (!acc[f.category]) acc[f.category] = [];
    acc[f.category].push(f);
    return acc;
  }, {});

  return (
    <div className="space-y-4">
      <div className="flex flex-col sm:flex-row sm:justify-between sm:items-center gap-2">
        <p className="text-sm text-muted-foreground">
          Configure which actions each role can perform for each feature.
          <span className="ml-1 font-medium text-foreground">super_admin always has full access.</span>
        </p>
        <Button
          size="sm"
          onClick={handleSave}
          disabled={!hasDirty || updatePerms.isPending}
          variant={saved ? "outline" : "default"}
          className="self-start sm:self-auto shrink-0"
        >
          <Save className="mr-1.5 h-4 w-4" />
          {saved ? "Saved!" : "Save Changes"}
        </Button>
      </div>

      <div className="overflow-x-auto rounded-xl border bg-white dark:bg-gray-950">
        <table className="min-w-full text-sm">
          <thead>
            <tr className="border-b bg-gray-50 dark:bg-gray-900">
              <th className="text-left px-4 py-3 font-semibold text-muted-foreground w-48">Feature</th>
              {ACTIONS.map((action) => (
                <th key={action} className={`text-center px-2 py-3 font-semibold capitalize w-20 ${ACTION_COLORS[action]}`}>
                  {action}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {Object.entries(byCategory).map(([category, feats]) => (
              <Fragment key={category}>
                <tr className="bg-gray-50/50 dark:bg-gray-900/50 border-b border-t">
                  <td colSpan={9} className="px-4 py-2">
                    <span className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">{category}</span>
                  </td>
                </tr>
                {feats.map((f) => (
                  <tr key={f.key} className="border-b last:border-0 hover:bg-gray-50/50 dark:hover:bg-gray-900/30">
                    <td className="px-4 py-2.5">
                      <p className="font-medium text-sm">{f.name}</p>
                      <p className="text-xs text-muted-foreground">{f.description}</p>
                    </td>
                    {ACTIONS.map((action) => {
                      if (isNaCell(f.key, action)) {
                        return (
                          <td key={action} className="text-center px-2 py-2.5">
                            <NaCell featureKey={f.key} action={action} />
                          </td>
                        );
                      }
                      const allowed = isAllowed(f.key, action);
                      const isDirtyCell = dirty[f.key]?.[action] !== undefined;
                      return (
                        <td key={action} className="text-center px-2 py-2.5">
                          <button
                            onClick={() => toggle(f.key, action)}
                            className={`w-6 h-6 rounded transition-all ${
                              allowed
                                ? isDirtyCell
                                  ? "bg-primary ring-2 ring-primary/40"
                                  : "bg-primary"
                                : isDirtyCell
                                ? "bg-red-100 ring-2 ring-red-200 border border-red-300"
                                : "bg-gray-100 dark:bg-gray-800 border border-gray-200 dark:border-gray-700"
                            }`}
                          >
                            {allowed && (
                              <span className="text-white text-xs font-bold">✓</span>
                            )}
                          </button>
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </Fragment>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function UserOverrides() {
  const { data: users } = useListUsers();
  const qc = useQueryClient();
  const [selectedUserId, setSelectedUserId] = useState<string>("");
  const { data: features } = useListFeatures();
  const { data: overrides } = useGetUserPermissionOverrides(selectedUserId || "_", {
    query: { enabled: !!selectedUserId },
  });
  const updateOverrides = useUpdateUserPermissionOverrides();

  const [dirty, setDirty] = useState<Record<string, Record<string, boolean | null>>>({});
  const [saved, setSaved] = useState(false);

  const overrideMap = useMemo(() => {
    const map: Record<string, Record<string, boolean>> = {};
    if (overrides) {
      for (const o of overrides) {
        if (!map[o.featureKey]) map[o.featureKey] = {};
        map[o.featureKey][o.action] = o.allowed;
      }
    }
    return map;
  }, [overrides]);

  function getOverride(featureKey: string, action: string): boolean | null {
    const d = dirty[featureKey]?.[action];
    if (d !== undefined) return d;
    if (overrideMap[featureKey]?.[action] !== undefined) return overrideMap[featureKey][action];
    return null;
  }

  function toggle(featureKey: string, action: string, currentVal: boolean | null) {
    if (isNaCell(featureKey, action)) return;
    const next: boolean | null = currentVal === null ? true : currentVal === true ? false : null;
    setDirty((d) => ({
      ...d,
      [featureKey]: { ...(d[featureKey] ?? {}), [action]: next },
    }));
    setSaved(false);
  }

  async function handleSave() {
    if (!features || !selectedUserId) return;
    const entries: { featureKey: string; action: string; allowed: boolean }[] = [];
    for (const f of features) {
      for (const action of ACTIONS) {
        if (isNaCell(f.key, action)) continue;
        const val = getOverride(f.key, action);
        if (val !== null) {
          entries.push({ featureKey: f.key, action, allowed: val });
        }
      }
    }
    await updateOverrides.mutateAsync({ userId: selectedUserId, data: entries });
    qc.invalidateQueries({ queryKey: ["getUserPermissionOverrides", selectedUserId] });
    setDirty({});
    setSaved(true);
    setTimeout(() => setSaved(false), 2000);
  }

  const hasDirty = Object.keys(dirty).length > 0;
  const byCategory = features?.reduce<Record<string, typeof features>>((acc, f) => {
    if (!acc[f.category]) acc[f.category] = [];
    acc[f.category].push(f);
    return acc;
  }, {}) ?? {};

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-4 flex-wrap">
        <div className="space-y-1">
          <p className="text-sm font-medium">Select User</p>
          <Select value={selectedUserId} onValueChange={(v) => { setSelectedUserId(v); setDirty({}); }}>
            <SelectTrigger className="w-64">
              <SelectValue placeholder="Choose a user..." />
            </SelectTrigger>
            <SelectContent>
              {users?.filter((u) => u.role !== "super_admin").map((u) => (
                <SelectItem key={u.id} value={u.id}>
                  {u.name} ({u.role})
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        {selectedUserId && (
          <Button
            size="sm"
            onClick={handleSave}
            disabled={!hasDirty || updateOverrides.isPending}
            variant={saved ? "outline" : "default"}
            className="mt-5"
          >
            <Save className="mr-1.5 h-4 w-4" />
            {saved ? "Saved!" : "Save Overrides"}
          </Button>
        )}
      </div>

      {!selectedUserId ? (
        <div className="text-center py-12 text-muted-foreground">
          <User className="h-10 w-10 mx-auto mb-3 opacity-30" />
          <p className="font-medium">Select a user to manage their permission overrides</p>
          <p className="text-sm">Overrides take priority over role-based permissions</p>
        </div>
      ) : !features ? (
        <div className="h-32 flex items-center justify-center text-muted-foreground text-sm">Loading...</div>
      ) : (
        <div className="overflow-x-auto rounded-xl border bg-white dark:bg-gray-950">
          <div className="px-4 py-2 bg-blue-50 dark:bg-blue-950/30 border-b text-xs text-blue-700 dark:text-blue-400">
            <strong>Legend:</strong> Green = Override Allow · Red = Override Deny · Gray = Use role default
          </div>
          <table className="min-w-full text-sm">
            <thead>
              <tr className="border-b bg-gray-50 dark:bg-gray-900">
                <th className="text-left px-4 py-3 font-semibold text-muted-foreground w-48">Feature</th>
                {ACTIONS.map((action) => (
                  <th key={action} className={`text-center px-2 py-3 font-semibold capitalize w-20 ${ACTION_COLORS[action]}`}>
                    {action}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {Object.entries(byCategory).map(([category, feats]) => (
                <Fragment key={category}>
                  <tr className="bg-gray-50/50 dark:bg-gray-900/50 border-b border-t">
                    <td colSpan={9} className="px-4 py-2">
                      <span className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">{category}</span>
                    </td>
                  </tr>
                  {feats.map((f) => (
                    <tr key={f.key} className="border-b last:border-0 hover:bg-gray-50/50 dark:hover:bg-gray-900/30">
                      <td className="px-4 py-2.5">
                        <p className="font-medium text-sm">{f.name}</p>
                        <p className="text-xs text-muted-foreground">{f.description}</p>
                      </td>
                      {ACTIONS.map((action) => {
                        if (isNaCell(f.key, action)) {
                          return (
                            <td key={action} className="text-center px-2 py-2.5">
                              <NaCell featureKey={f.key} action={action} />
                            </td>
                          );
                        }
                        const val = getOverride(f.key, action);
                        const isDirtyCell = dirty[f.key]?.[action] !== undefined;
                        return (
                          <td key={action} className="text-center px-2 py-2.5">
                            <button
                              onClick={() => toggle(f.key, action, val)}
                              className={`w-6 h-6 rounded border transition-all ${
                                val === null
                                  ? "bg-gray-100 dark:bg-gray-800 border-gray-200 dark:border-gray-700 text-gray-300"
                                  : val === true
                                  ? isDirtyCell
                                    ? "bg-green-500 border-green-400 ring-2 ring-green-200"
                                    : "bg-green-500 border-green-400"
                                  : isDirtyCell
                                  ? "bg-red-500 border-red-400 ring-2 ring-red-200"
                                  : "bg-red-500 border-red-400"
                              }`}
                              title={val === null ? "No override (use role default)" : val ? "Override: Allow" : "Override: Deny"}
                            >
                              {val === true && <span className="text-white text-xs font-bold">✓</span>}
                              {val === false && <span className="text-white text-xs font-bold">✗</span>}
                            </button>
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </Fragment>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

export default function PermissionsAdmin() {
  const [selectedRole, setSelectedRole] = useState<Role>("admin");

  return (
    <TooltipProvider delayDuration={150}>
      <div className="space-y-6">
        <div>
          <h2 className="text-base font-semibold">Permissions Matrix</h2>
          <p className="text-sm text-muted-foreground">
            Define what each role can do across all portal features, then apply per-user overrides as needed.
          </p>
        </div>

        <Tabs defaultValue="roles">
          <TabsList className="bg-white dark:bg-gray-950 border mb-4">
            <TabsTrigger value="roles">
              <Shield className="mr-1.5 h-4 w-4" />
              Role Permissions
            </TabsTrigger>
            <TabsTrigger value="users">
              <User className="mr-1.5 h-4 w-4" />
              User Overrides
            </TabsTrigger>
          </TabsList>

          <TabsContent value="roles" className="space-y-4">
            <ActionKey />
            <div className="flex items-center gap-3 flex-wrap">
              {ROLES.map((r) => (
                <button
                  key={r}
                  onClick={() => setSelectedRole(r)}
                  className={`px-3 py-1.5 rounded-lg text-sm font-medium border transition-colors capitalize ${
                    selectedRole === r
                      ? "bg-primary text-primary-foreground border-primary"
                      : "bg-white dark:bg-gray-950 border-gray-200 dark:border-gray-800 hover:border-primary/50"
                  }`}
                >
                  {r.replace(/_/g, " ")}
                </button>
              ))}
            </div>
            <RolePermissionsMatrix key={selectedRole} role={selectedRole} />
          </TabsContent>

          <TabsContent value="users" className="space-y-4">
            <ActionKey />
            <UserOverrides />
          </TabsContent>
        </Tabs>
      </div>
    </TooltipProvider>
  );
}
