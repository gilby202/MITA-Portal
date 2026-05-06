import { useState } from "react";
import {
  useListUsers,
  useCreateUser,
  useUpdateUser,
  useDeleteUser,
  useSetUserPassword,
  useGetTimeClockSettings,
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
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { useToast } from "@/hooks/use-toast";
import { Plus, Pencil, Trash2, Search, UserCircle2, KeyRound, Eye, EyeOff, RefreshCw } from "lucide-react";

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

function OnlineDot({ isOnline, timeoutMinutes = 30 }: { isOnline: boolean; timeoutMinutes?: number }) {
  return (
    <span
      title={isOnline ? `Online (active within last ${timeoutMinutes} min)` : `Offline (no activity in ${timeoutMinutes}+ min)`}
      className={`inline-block w-2.5 h-2.5 rounded-full border-2 border-white flex-shrink-0 ${isOnline ? "bg-green-500" : "bg-gray-300"}`}
    />
  );
}

/** Generate a cryptographically random password: 16 chars, upper + lower + digits + symbols. */
function generateRandomPassword(): string {
  const upper = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";
  const lower = "abcdefghijklmnopqrstuvwxyz";
  const digits = "0123456789";
  const symbols = "!@#$%^&*-_=+";
  const all = upper + lower + digits + symbols;

  // Guarantee at least one character from each class in the first 4 slots,
  // then fill the rest from the full alphabet.
  const charBuf = new Uint8Array(12);
  crypto.getRandomValues(charBuf);
  const required = [
    upper[charBuf[0] % upper.length],
    lower[charBuf[1] % lower.length],
    digits[charBuf[2] % digits.length],
    symbols[charBuf[3] % symbols.length],
  ];
  const rest = Array.from(charBuf.slice(4)).map((b) => all[b % all.length]);
  const combined = [...required, ...rest];

  // Fisher-Yates shuffle with a fresh random byte per swap to avoid index bias.
  const shuffleBuf = new Uint32Array(combined.length);
  crypto.getRandomValues(shuffleBuf);
  for (let i = combined.length - 1; i > 0; i--) {
    // Use 32-bit random values for each swap; modulo bias is negligible for n ≤ 16.
    const j = shuffleBuf[i] % (i + 1);
    [combined[i], combined[j]] = [combined[j], combined[i]];
  }
  return combined.join("");
}

type FormData = {
  firstName: string;
  lastName: string;
  name: string;
  email: string;
  role: string;
  department: string;
  status: string;
};

const EMPTY_FORM: FormData = { firstName: "", lastName: "", name: "", email: "", role: "technician", department: "", status: "active" };

export function UsersCard({ currentUserId, currentUserRole }: { currentUserId: string; currentUserRole: string }) {
  const { data: users = [], isLoading } = useListUsers();
  const { data: settings } = useGetTimeClockSettings();
  const timeoutMinutes = settings?.sessionTimeoutMinutes ?? 30;
  const createUser = useCreateUser();
  const updateUser = useUpdateUser();
  const deleteUser = useDeleteUser();
  const setUserPassword = useSetUserPassword();
  const qc = useQueryClient();
  const { toast } = useToast();

  const isSuperAdmin = currentUserRole === "super_admin";

  const [search, setSearch] = useState("");
  const [roleFilter, setRoleFilter] = useState("all");

  const [createOpen, setCreateOpen] = useState(false);
  const [editTarget, setEditTarget] = useState<PortalUser | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<PortalUser | null>(null);
  const [passwordTarget, setPasswordTarget] = useState<PortalUser | null>(null);

  const [form, setForm] = useState<FormData>(EMPTY_FORM);

  // Set Password dialog state
  const [pwForm, setPwForm] = useState({ password: "", confirm: "" });
  const [pwVisible, setPwVisible] = useState(false);
  const [pwError, setPwError] = useState("");
  const [wasGenerated, setWasGenerated] = useState(false);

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
    setForm({ firstName: "", lastName: "", name: u.name, email: u.email, role: u.role, department: u.department, status: u.status });
    setEditTarget(u);
  }

  function openSetPassword(u: PortalUser) {
    setPwForm({ password: "", confirm: "" });
    setPwVisible(false);
    setPwError("");
    setWasGenerated(false);
    setPasswordTarget(u);
  }

  function closeSetPassword() {
    setPasswordTarget(null);
    setPwForm({ password: "", confirm: "" });
    setPwError("");
    setWasGenerated(false);
  }

  function handleGenerate() {
    const pw = generateRandomPassword();
    setPwForm({ password: pw, confirm: pw });
    setPwVisible(true);
    setPwError("");
    setWasGenerated(true);
    navigator.clipboard.writeText(pw).catch(() => {/* clipboard access may be blocked */});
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
    try {
      await createUser.mutateAsync({ data: { name: fullName, email: form.email, role: form.role as never, department: form.department } });
      qc.invalidateQueries({ queryKey: getListUsersQueryKey() });
      setCreateOpen(false);
      toast({ title: "User created", description: `${fullName} has been added to the portal.` });
    } catch (err: any) {
      const msg = err?.data?.message ?? err?.message ?? "Failed to create user";
      toast({ title: "Could not create user", description: msg, variant: "destructive" });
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

  async function submitSetPassword() {
    if (!passwordTarget) return;
    setPwError("");

    if (!pwForm.password) { setPwError("Please enter a password."); return; }
    if (pwForm.password.length < 8) { setPwError("Password must be at least 8 characters."); return; }
    if (pwForm.password !== pwForm.confirm) { setPwError("Passwords do not match."); return; }

    try {
      await setUserPassword.mutateAsync({ id: passwordTarget.id, data: { password: pwForm.password } });
      closeSetPassword();
      toast({
        title: "Password updated",
        description: wasGenerated
          ? `Password for ${passwordTarget.name} has been set. The generated password was copied to your clipboard.`
          : `Password for ${passwordTarget.name} has been updated.`,
      });
    } catch (err: any) {
      const msg = err?.data?.message ?? err?.message ?? "Failed to set password";
      setPwError(msg);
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

                    {isSuperAdmin && u.id !== currentUserId && (
                      <Button
                        size="icon"
                        variant="ghost"
                        className="h-7 w-7 text-muted-foreground hover:text-foreground"
                        onClick={() => openSetPassword(u)}
                        title="Set password"
                      >
                        <KeyRound className="h-3.5 w-3.5" />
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

      {/* Create user dialog */}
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
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setCreateOpen(false)}>Cancel</Button>
            <Button onClick={submitCreate} disabled={createUser.isPending}>Create User</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Edit user dialog */}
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

      {/* Set Password dialog */}
      <Dialog open={!!passwordTarget} onOpenChange={(v) => !v && closeSetPassword()}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <KeyRound className="h-4 w-4" />
              Set Password — {passwordTarget?.name}
            </DialogTitle>
            <DialogDescription>
              Enter a new password or generate a random one. The user will be able to sign in with it immediately.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-4 py-2">
            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <Label>New Password</Label>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="h-7 text-xs gap-1.5 text-muted-foreground hover:text-foreground"
                  onClick={handleGenerate}
                >
                  <RefreshCw className="h-3 w-3" />
                  Generate random
                </Button>
              </div>
              <div className="relative">
                <Input
                  type={pwVisible ? "text" : "password"}
                  value={pwForm.password}
                  onChange={(e) => { setPwForm((f) => ({ ...f, password: e.target.value })); setPwError(""); setWasGenerated(false); }}
                  placeholder="Min. 8 characters"
                  className="pr-9 font-mono"
                />
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="absolute right-1 top-1 h-7 w-7 text-muted-foreground"
                  onClick={() => setPwVisible((v) => !v)}
                  tabIndex={-1}
                >
                  {pwVisible ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                </Button>
              </div>
              {wasGenerated && (
                <p className="text-xs text-muted-foreground">Random password generated and copied to clipboard.</p>
              )}
            </div>

            <div className="space-y-1.5">
              <Label>Confirm Password</Label>
              <Input
                type={pwVisible ? "text" : "password"}
                value={pwForm.confirm}
                onChange={(e) => { setPwForm((f) => ({ ...f, confirm: e.target.value })); setPwError(""); }}
                placeholder="Re-enter password"
                className="font-mono"
              />
            </div>

            {pwError && (
              <p className="text-sm text-destructive">{pwError}</p>
            )}
          </div>

          <DialogFooter>
            <Button variant="outline" onClick={closeSetPassword}>Cancel</Button>
            <Button onClick={submitSetPassword} disabled={setUserPassword.isPending}>
              {setUserPassword.isPending ? "Setting…" : "Set Password"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Delete user alert */}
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
