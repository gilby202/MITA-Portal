import { useState } from "react";
import {
  useListUsers,
  useCreateUser,
  useUpdateUser,
  useDeleteUser,
  useGetTimeClockSettings,
  useResetUserTempPassword,
  useInviteUser,
  getListUsersQueryKey,
  type PortalUser,
  UserRole,
} from "@workspace/api-client-react";
import { UserAvatar } from "@/components/user-avatar";
import { UserLink } from "@/components/user-link";
import { useQueryClient } from "@tanstack/react-query";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { useToast } from "@/hooks/use-toast";
import { Plus, Pencil, Trash2, Search, UserCircle2, KeyRound, Copy, Check, Eye, EyeOff, Mail, ShieldCheck, UserX } from "lucide-react";

const ROLES = Object.values(UserRole) as string[];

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

const ROLE_COLORS: Record<string, string> = {
  super_admin: "bg-purple-100 text-purple-800 border-purple-200",
  admin: "bg-blue-100 text-blue-800 border-blue-200",
  manager: "bg-indigo-100 text-indigo-800 border-indigo-200",
  technician: "bg-emerald-100 text-emerald-800 border-emerald-200",
  dispatcher: "bg-amber-100 text-amber-800 border-amber-200",
  sales: "bg-orange-100 text-orange-800 border-orange-200",
  billing: "bg-cyan-100 text-cyan-800 border-cyan-200",
  read_only: "bg-gray-100 text-gray-600 border-gray-200",
};

function RoleBadge({ role }: { role: string }) {
  return (
    <span className={`inline-flex items-center px-2 py-0.5 rounded text-xs font-medium border ${ROLE_COLORS[role] ?? "bg-gray-100 text-gray-700"}`}>
      {ROLE_LABELS[role] ?? role}
    </span>
  );
}

function AccountTypeBadge({ user }: { user: PortalUser }) {
  if (user.clerkId) {
    return (
      <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-xs font-medium border border-emerald-200 bg-emerald-50 text-emerald-700" title="SSO account linked">
        <ShieldCheck className="h-2.5 w-2.5" /> SSO
      </span>
    );
  }
  if (user.hasTempPassword) {
    return (
      <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-xs font-medium border border-amber-200 bg-amber-50 text-amber-700" title="Has a portal-only password, no SSO">
        <KeyRound className="h-2.5 w-2.5" /> Password
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-xs font-medium border border-gray-200 bg-gray-50 text-gray-500" title="No password or SSO — user cannot log in yet">
      <UserX className="h-2.5 w-2.5" /> Not joined
    </span>
  );
}

function OnlineDot({ isOnline, timeoutMinutes = 30 }: { isOnline: boolean; timeoutMinutes?: number }) {
  return (
    <span
      title={isOnline ? `Online (active within last ${timeoutMinutes} min)` : `Offline (no activity in ${timeoutMinutes}+ min)`}
      className={`inline-block w-2.5 h-2.5 rounded-full border-2 border-white flex-shrink-0 ${isOnline ? "bg-green-500" : "bg-gray-300"}`}
    />
  );
}

type FormData = {
  firstName: string;
  lastName: string;
  name: string;
  email: string;
  role: string;
  department: string;
  status: string;
  sendInvite: boolean;
};

const EMPTY_FORM: FormData = { firstName: "", lastName: "", name: "", email: "", role: "technician", department: "", status: "active", sendInvite: true };

function TempPasswordDialog({
  user,
  tempPassword,
  onClose,
  onReset,
  isResetting,
}: {
  user: PortalUser;
  tempPassword: string | null;
  onClose: () => void;
  onReset: () => void;
  isResetting: boolean;
}) {
  const [copied, setCopied] = useState(false);
  const [visible, setVisible] = useState(false);

  function copy() {
    if (!tempPassword) return;
    navigator.clipboard.writeText(tempPassword).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    });
  }

  return (
    <Dialog open onOpenChange={(v) => !v && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <KeyRound className="h-4 w-4 text-muted-foreground" />
            Temporary Password — {user.name}
          </DialogTitle>
          <DialogDescription>
            Generate a one-time temporary password for this user. Share it with them so they can log in to the portal. The password is cleared after first use.
          </DialogDescription>
        </DialogHeader>

        {tempPassword ? (
          <div className="space-y-3">
            <div className="rounded-lg border bg-muted/40 p-3">
              <p className="text-xs text-muted-foreground mb-1.5 font-medium uppercase tracking-wide">Temporary password</p>
              <div className="flex items-center gap-2">
                <code className="flex-1 font-mono text-sm tracking-wider select-all">
                  {visible ? tempPassword : "•".repeat(tempPassword.length)}
                </code>
                <Button size="icon" variant="ghost" className="h-7 w-7 flex-shrink-0" onClick={() => setVisible((v) => !v)} title={visible ? "Hide" : "Show"}>
                  {visible ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                </Button>
                <Button size="icon" variant="ghost" className="h-7 w-7 flex-shrink-0" onClick={copy} title="Copy to clipboard">
                  {copied ? <Check className="h-3.5 w-3.5 text-green-600" /> : <Copy className="h-3.5 w-3.5" />}
                </Button>
              </div>
            </div>
            <p className="text-xs text-muted-foreground">
              Login URL: <span className="font-medium">{window.location.origin}</span> · Email: <span className="font-medium">{user.email}</span>
            </p>
          </div>
        ) : (
          <div className="rounded-lg border border-dashed p-4 text-center text-sm text-muted-foreground">
            No temporary password is set for this user. Generate one below.
          </div>
        )}

        <DialogFooter className="gap-2 sm:gap-0">
          <Button variant="outline" onClick={onClose}>Close</Button>
          <Button onClick={onReset} disabled={isResetting}>
            <KeyRound className="mr-2 h-3.5 w-3.5" />
            {tempPassword ? "Reset Password" : "Generate Password"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function UsersCard({ currentUserId, currentUserRole }: { currentUserId: string; currentUserRole?: string }) {
  const { data: users = [], isLoading } = useListUsers();
  const { data: settings } = useGetTimeClockSettings();
  const timeoutMinutes = settings?.sessionTimeoutMinutes ?? 30;
  const createUser = useCreateUser();
  const updateUser = useUpdateUser();
  const deleteUser = useDeleteUser();
  const resetPassword = useResetUserTempPassword();
  const inviteUser = useInviteUser();
  const qc = useQueryClient();
  const { toast } = useToast();

  const [search, setSearch] = useState("");
  const [roleFilter, setRoleFilter] = useState("all");

  const [createOpen, setCreateOpen] = useState(false);
  const [editTarget, setEditTarget] = useState<PortalUser | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<PortalUser | null>(null);
  const [passwordTarget, setPasswordTarget] = useState<PortalUser | null>(null);
  const [generatedPassword, setGeneratedPassword] = useState<string | null>(null);

  const [form, setForm] = useState<FormData>(EMPTY_FORM);

  const canManagePasswords = currentUserRole === "super_admin" || currentUserRole === "admin";

  const filtered = users.filter((u) => {
    const matchSearch =
      !search ||
      u.name.toLowerCase().includes(search.toLowerCase()) ||
      u.email.toLowerCase().includes(search.toLowerCase()) ||
      u.department.toLowerCase().includes(search.toLowerCase());
    const matchRole = roleFilter === "all" || u.role === roleFilter;
    return matchSearch && matchRole;
  });

  const onlineCount = users.filter((u) => u.isOnline).length;

  function openCreate() {
    setForm(EMPTY_FORM);
    setCreateOpen(true);
  }

  function openEdit(u: PortalUser) {
    setForm({ firstName: "", lastName: "", name: u.name, email: u.email, role: u.role, department: u.department, status: u.status, sendInvite: false });
    setEditTarget(u);
  }

  function openPasswordDialog(u: PortalUser) {
    setPasswordTarget(u);
    setGeneratedPassword(null);
  }

  function setField(k: keyof FormData, v: string) {
    setForm((f) => ({ ...f, [k]: v }));
  }

  async function submitCreate() {
    if (!form.firstName.trim() || !form.lastName.trim() || !form.email.trim() || !form.department.trim()) {
      toast({ title: "All fields required", variant: "destructive" });
      return;
    }
    const fullName = `${form.firstName.trim()} ${form.lastName.trim()}`;
    let createdId: string | undefined;
    try {
      const created = await createUser.mutateAsync({ data: { name: fullName, email: form.email, role: form.role as never, department: form.department } });
      createdId = created.id;
      qc.invalidateQueries({ queryKey: getListUsersQueryKey() });
      setCreateOpen(false);
      toast({ title: "User created", description: `${fullName} has been added to the portal.` });
    } catch (err: any) {
      const msg = err?.data?.message ?? err?.message ?? "Failed to create user";
      toast({ title: "Could not create user", description: msg, variant: "destructive" });
      return;
    }
    if (form.sendInvite && createdId) {
      try {
        await inviteUser.mutateAsync({ id: createdId });
        toast({ title: "Invite sent", description: `An SSO invitation email was sent to ${form.email}.` });
      } catch (err: any) {
        const msg = err?.data?.message ?? err?.message ?? "Invitation failed";
        toast({ title: "User created, but invite failed", description: msg, variant: "destructive" });
      }
    }
  }

  async function sendInvite(u: PortalUser) {
    try {
      await inviteUser.mutateAsync({ id: u.id });
      toast({ title: "Invite sent", description: `An SSO invitation email was sent to ${u.email}.` });
    } catch (err: any) {
      const msg = err?.data?.message ?? err?.message ?? "Invitation failed";
      toast({ title: "Could not send invite", description: msg, variant: "destructive" });
    }
  }

  const isSelfEdit = editTarget?.id === currentUserId;

  async function submitEdit() {
    if (!editTarget) return;
    try {
      const data = isSelfEdit
        ? { email: form.email }
        : { name: form.name, email: form.email, role: form.role as never, department: form.department, status: form.status as never };
      await updateUser.mutateAsync({ id: editTarget.id, data });
      qc.invalidateQueries({ queryKey: getListUsersQueryKey() });
      setEditTarget(null);
      toast({ title: isSelfEdit ? "Email updated" : "User updated" });
    } catch (err: any) {
      const msg = err?.data?.message ?? err?.message ?? "Failed to update user";
      toast({ title: "Could not update user", description: msg, variant: "destructive" });
    }
  }

  async function submitDelete() {
    if (!deleteTarget) return;
    try {
      await deleteUser.mutateAsync({ id: deleteTarget.id });
      qc.invalidateQueries({ queryKey: getListUsersQueryKey() });
      setDeleteTarget(null);
      toast({ title: "User deleted", description: `${deleteTarget.name} has been removed.` });
    } catch (err: any) {
      const msg = err?.data?.message ?? err?.message ?? "Failed to delete user";
      toast({ title: "Could not delete user", description: msg, variant: "destructive" });
    }
  }

  async function handleResetPassword() {
    if (!passwordTarget) return;
    try {
      const result = await resetPassword.mutateAsync({ id: passwordTarget.id });
      setGeneratedPassword(result.tempPassword ?? null);
      qc.invalidateQueries({ queryKey: getListUsersQueryKey() });
      toast({ title: "Temporary password generated", description: `A new temp password was set for ${passwordTarget.name}.` });
    } catch (err: any) {
      const msg = err?.data?.message ?? err?.message ?? "Failed to reset password";
      toast({ title: "Could not reset password", description: msg, variant: "destructive" });
    }
  }

  return (
    <>
      <Card>
        <CardHeader className="pb-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <CardTitle className="flex items-center gap-2">
                <UserCircle2 className="h-5 w-5 text-muted-foreground" />
                User Management
              </CardTitle>
              <CardDescription className="mt-1">
                {users.length} employee{users.length !== 1 ? "s" : ""} · <span className="text-green-600 font-medium">{onlineCount} online</span>
              </CardDescription>
            </div>
            <Button onClick={openCreate} size="sm">
              <Plus className="mr-2 h-4 w-4" /> Add User
            </Button>
          </div>

          <div className="flex flex-col sm:flex-row gap-2 mt-3">
            <div className="relative flex-1">
              <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground pointer-events-none" />
              <Input
                placeholder="Search by name, email, or department…"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                className="pl-8"
              />
            </div>
            <Select value={roleFilter} onValueChange={setRoleFilter}>
              <SelectTrigger className="w-full sm:w-44">
                <SelectValue placeholder="All roles" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All roles</SelectItem>
                {ROLES.map((r) => (
                  <SelectItem key={r} value={r}>{ROLE_LABELS[r] ?? r}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </CardHeader>

        <CardContent className="p-0">
          {isLoading ? (
            <div className="p-6 text-sm text-muted-foreground">Loading users…</div>
          ) : filtered.length === 0 ? (
            <div className="p-6 text-sm text-muted-foreground">No users match your filter.</div>
          ) : (
            <div className="divide-y">
              {filtered.map((u) => (
                <div key={u.id} className="flex items-center gap-3 px-6 py-3 hover:bg-muted/40 transition-colors">
                  <div className="relative flex-shrink-0">
                    <UserLink
                      userId={u.id}
                      name={u.name}
                      avatarUrl={u.avatarUrl}
                      avatarOnly
                      avatarSize="md"
                      testIdSuffix={`admin-users-avatar-${u.id}`}
                    />
                    <span className="pointer-events-none absolute -bottom-0.5 -right-0.5">
                      <OnlineDot isOnline={u.isOnline} timeoutMinutes={timeoutMinutes} />
                    </span>
                  </div>

                  <div className="flex-1 min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <UserLink userId={u.id} name={u.name}>
                        <span className="font-medium text-sm truncate">{u.name}</span>
                      </UserLink>
                      <RoleBadge role={u.role} />
                      <AccountTypeBadge user={u} />
                      {u.id === currentUserId && (
                        <span className="text-xs text-muted-foreground font-medium">(You)</span>
                      )}
                      {u.status === "disabled" && (
                        <Badge variant="destructive" className="text-xs">Disabled</Badge>
                      )}
                    </div>
                    <div className="text-xs text-muted-foreground truncate">{u.email} · {u.department}</div>
                  </div>

                  <div className="flex items-center gap-1 flex-shrink-0">
                    {u.id === currentUserId ? (
                      <span className="inline-flex items-center h-7 px-2 text-xs text-muted-foreground border border-dashed rounded-md w-32 justify-center select-none" title="You cannot change your own role">
                        {ROLE_LABELS[u.role] ?? u.role}
                      </span>
                    ) : (
                      <Select
                        value={u.role}
                        onValueChange={async (newRole) => {
                          try {
                            await updateUser.mutateAsync({ id: u.id, data: { role: newRole as never } });
                            qc.invalidateQueries({ queryKey: getListUsersQueryKey() });
                            toast({ title: `${u.name}'s role updated to ${ROLE_LABELS[newRole] ?? newRole}` });
                          } catch (err: unknown) {
                            const apiMsg = (err as any)?.data?.message ?? (err as any)?.message;
                            toast({ title: apiMsg ?? "Failed to update role", variant: "destructive" });
                          }
                        }}
                      >
                        <SelectTrigger className="h-7 text-xs w-32 border-dashed">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          {ROLES.map((r) => (
                            <SelectItem key={r} value={r} className="text-xs">{ROLE_LABELS[r] ?? r}</SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    )}

                    {canManagePasswords && u.id !== currentUserId && (
                      <Button
                        size="icon"
                        variant="ghost"
                        className="h-7 w-7"
                        onClick={() => openPasswordDialog(u)}
                        title="Manage temporary password"
                      >
                        <KeyRound className="h-3.5 w-3.5" />
                      </Button>
                    )}
                    {currentUserRole === "super_admin" && u.id !== currentUserId && (
                      <Button
                        size="icon"
                        variant="ghost"
                        className={`h-7 w-7 ${u.clerkId ? "text-muted-foreground/30 cursor-not-allowed" : "text-blue-500 hover:text-blue-600"}`}
                        onClick={() => !u.clerkId && sendInvite(u)}
                        disabled={!!u.clerkId || inviteUser.isPending}
                        title={u.clerkId ? "Already using SSO — no invite needed" : "Send SSO invitation email"}
                      >
                        <Mail className="h-3.5 w-3.5" />
                      </Button>
                    )}

                    <Button size="icon" variant="ghost" className="h-7 w-7" onClick={() => openEdit(u)} title={u.id === currentUserId ? "Edit your email" : "Edit user"}>
                      <Pencil className="h-3.5 w-3.5" />
                    </Button>
                    <Button
                      size="icon"
                      variant="ghost"
                      className="h-7 w-7 text-destructive hover:text-destructive"
                      onClick={() => setDeleteTarget(u)}
                      disabled={u.id === currentUserId}
                      title={u.id === currentUserId ? "Cannot delete yourself" : "Delete user"}
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </Button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>

      <Dialog open={createOpen} onOpenChange={(v) => !v && setCreateOpen(false)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Add New User</DialogTitle>
            <DialogDescription>
              Create a portal account by entering the user's name, email, and role.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4 py-2">
            <UserFormFields form={form} setField={setField} showStatus={false} splitName />
            <div className="flex items-start gap-3 rounded-lg border bg-muted/30 px-3 py-2.5">
              <Checkbox
                id="send-invite"
                checked={form.sendInvite}
                onCheckedChange={(checked) => setForm((f) => ({ ...f, sendInvite: !!checked }))}
                className="mt-0.5"
              />
              <div className="space-y-0.5">
                <label htmlFor="send-invite" className="text-sm font-medium leading-none cursor-pointer">
                  Send invite email
                </label>
                <p className="text-xs text-muted-foreground">
                  Clerk will email this user a secure sign-up link. Once they sign up, their account links automatically.
                </p>
              </div>
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setCreateOpen(false)}>Cancel</Button>
            <Button onClick={submitCreate} disabled={createUser.isPending || inviteUser.isPending}>
              {form.sendInvite ? "Create & Send Invite" : "Create User"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={!!editTarget} onOpenChange={(v) => !v && setEditTarget(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{isSelfEdit ? "Update Your Email" : `Edit User — ${editTarget?.name}`}</DialogTitle>
            <DialogDescription>
              {isSelfEdit
                ? "Change the email address associated with your account."
                : "Update this user's profile, role, or status."}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4 py-2">
            {isSelfEdit ? (
              <>
                <p className="text-sm text-muted-foreground">You can update your own email address. Other profile fields can only be changed by another admin.</p>
                <div className="space-y-1.5">
                  <Label>Email</Label>
                  <Input type="email" value={form.email} onChange={(e) => setField("email", e.target.value)} placeholder="you@company.com" />
                </div>
              </>
            ) : (
              <UserFormFields form={form} setField={setField} showStatus={true} />
            )}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setEditTarget(null)}>Cancel</Button>
            <Button onClick={submitEdit} disabled={updateUser.isPending}>Save Changes</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <AlertDialog open={!!deleteTarget} onOpenChange={(v) => !v && setDeleteTarget(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete {deleteTarget?.name}?</AlertDialogTitle>
            <AlertDialogDescription>
              This will permanently remove <strong>{deleteTarget?.name}</strong> from the portal. This action cannot be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={submitDelete} className="bg-destructive text-destructive-foreground hover:bg-destructive/90">
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {passwordTarget && (
        <TempPasswordDialog
          user={passwordTarget}
          tempPassword={generatedPassword ?? (passwordTarget.hasTempPassword ? "••••••••••••" : null)}
          onClose={() => { setPasswordTarget(null); setGeneratedPassword(null); }}
          onReset={handleResetPassword}
          isResetting={resetPassword.isPending}
        />
      )}
    </>
  );
}

function UserFormFields({ form, setField, showStatus, splitName }: { form: FormData; setField: (k: keyof FormData, v: string) => void; showStatus: boolean; splitName?: boolean }) {
  return (
    <>
      {splitName ? (
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div className="space-y-1.5">
            <Label>First Name</Label>
            <Input value={form.firstName} onChange={(e) => setField("firstName", e.target.value)} placeholder="Jane" />
          </div>
          <div className="space-y-1.5">
            <Label>Last Name</Label>
            <Input value={form.lastName} onChange={(e) => setField("lastName", e.target.value)} placeholder="Smith" />
          </div>
        </div>
      ) : (
        <div className="space-y-1.5">
          <Label>Full Name</Label>
          <Input value={form.name} onChange={(e) => setField("name", e.target.value)} placeholder="Jane Smith" />
        </div>
      )}
      <div className="space-y-1.5">
        <Label>Email</Label>
        <Input type="email" value={form.email} onChange={(e) => setField("email", e.target.value)} placeholder="jane@company.com" />
      </div>
      <div className="grid grid-cols-2 gap-4">
        <div className="space-y-1.5">
          <Label>Department</Label>
          <Input value={form.department} onChange={(e) => setField("department", e.target.value)} placeholder="IT Support" />
        </div>
        <div className="space-y-1.5">
          <Label>Role</Label>
          <Select value={form.role} onValueChange={(v) => setField("role", v)}>
            <SelectTrigger><SelectValue /></SelectTrigger>
            <SelectContent>
              {ROLES.map((r) => (
                <SelectItem key={r} value={r}>{ROLE_LABELS[r] ?? r}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </div>
      {showStatus && (
        <div className="space-y-1.5">
          <Label>Status</Label>
          <Select value={form.status} onValueChange={(v) => setField("status", v)}>
            <SelectTrigger><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="active">Active</SelectItem>
              <SelectItem value="disabled">Disabled</SelectItem>
            </SelectContent>
          </Select>
        </div>
      )}
    </>
  );
}
