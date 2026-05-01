import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  useListGlobalCompanies,
  getListGlobalCompaniesQueryKey,
  useRegenerateCompanyCode,
  useUpdateCompanyStatus,
  useCreateCompany,
  useWipeCompany,
  useDeleteCompany,
  useGetSession,
  useListGlobalAudit,
  useRetryClerkCleanup,
  GlobalCompany,
} from "@workspace/api-client-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog";
import { useToast } from "@/hooks/use-toast";
import { useDateFormat } from "@/hooks/use-date-format";
import { RefreshCw, Globe, Copy, ToggleLeft, ToggleRight, Eye, Plus, CheckCircle2, Loader2, Eraser, Trash2, Lock, Download, History, ClipboardList, AlertTriangle, UserMinus, RotateCcw } from "lucide-react";
import { format } from "date-fns";

function copyToClipboard(text: string) {
  navigator.clipboard.writeText(text).catch(() => undefined);
}

function formatCompanyDate(value: string | null | undefined) {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  return format(date, "MMM d, yyyy");
}

const emptyForm = { name: "", email: "", firstName: "", lastName: "", position: "" };
const PROTECTED_ID = "co-demo";

const AUDIT_ACTION_COLORS: Record<string, string> = {
  regenerate_code: "bg-amber-100 text-amber-800 border-amber-200",
  deactivate: "bg-red-100 text-red-800 border-red-200",
  activate: "bg-green-100 text-green-800 border-green-200",
  wipe_company: "bg-orange-100 text-orange-800 border-orange-200",
  delete_company: "bg-red-100 text-red-800 border-red-200",
  retry_clerk_cleanup: "bg-blue-100 text-blue-800 border-blue-200",
};

const CLERK_CLEANUP_ACTIONS = new Set(["wipe_company", "delete_company", "retry_clerk_cleanup"]);

interface ClerkCleanupDetailsProps {
  metadata: Record<string, unknown> | undefined;
  entryId: string;
}

function ClerkCleanupDetails({ metadata, entryId }: ClerkCleanupDetailsProps) {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const retryMutation = useRetryClerkCleanup({
    mutation: {
      onSuccess: (result) => {
        queryClient.invalidateQueries({ queryKey: ["/api/global/audit"] });
        const removed = result.removed;
        const failed = result.failed;
        const clerkSummary = removed === 1 ? "1 Clerk account removed." : `${removed} Clerk accounts removed.`;
        if (failed > 0) {
          toast({
            title: "Clerk cleanup partially succeeded",
            description: `${clerkSummary} ${failed} account${failed === 1 ? "" : "s"} still failed — manual cleanup may be needed.`,
            variant: "destructive",
          });
        } else {
          toast({ title: "Clerk cleanup succeeded", description: clerkSummary });
        }
      },
      onError: () => {
        toast({ title: "Clerk cleanup retry failed", variant: "destructive" });
      },
    },
  });

  if (!metadata) return null;

  const removed = typeof metadata.clerkAccountsRemoved === "number" ? metadata.clerkAccountsRemoved : null;
  const failed = typeof metadata.clerkAccountsFailed === "number" ? metadata.clerkAccountsFailed : null;
  const hasFailedIds = Array.isArray(metadata.failedClerkIds) && (metadata.failedClerkIds as unknown[]).length > 0;

  if (removed === null && failed === null) return null;

  const canRetry = failed !== null && failed > 0 && hasFailedIds;

  return (
    <div className="flex items-center gap-2 mt-1 flex-wrap">
      {removed !== null && (
        <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
          <UserMinus className="h-3 w-3" />
          {removed} Clerk account{removed !== 1 ? "s" : ""} removed
        </span>
      )}
      {failed !== null && failed > 0 && (
        <span className="inline-flex items-center gap-1 text-xs font-medium text-amber-700 bg-amber-50 border border-amber-200 rounded px-1.5 py-0.5">
          <AlertTriangle className="h-3 w-3" />
          {failed} account{failed !== 1 ? "s" : ""} failed to remove
        </span>
      )}
      {failed !== null && failed > 0 && !hasFailedIds && (
        <span className="text-xs text-muted-foreground italic">
          Manual cleanup required — retry unavailable for older entries
        </span>
      )}
      {canRetry && (
        <Button
          variant="outline"
          size="sm"
          className="h-6 px-2 text-xs gap-1"
          disabled={retryMutation.isPending}
          onClick={() => retryMutation.mutate({ entryId })}
        >
          <RotateCcw className={`h-3 w-3 ${retryMutation.isPending ? "animate-spin" : ""}`} />
          {retryMutation.isPending ? "Retrying…" : "Retry Clerk cleanup"}
        </Button>
      )}
    </div>
  );
}

export default function GlobalCompaniesPage() {
  const { toast } = useToast();
  const { fmtDateTime } = useDateFormat();
  const queryClient = useQueryClient();
  const { data, isLoading, error } = useListGlobalCompanies();
  const { data: session } = useGetSession();
  const { data: auditData } = useListGlobalAudit();
  const companies = data?.companies ?? [];
  const allAuditEntries = auditData?.entries ?? [];
  // The GSA may be cross-company viewing: disable destructive actions on the
  // company they are currently supporting to prevent accidental self-wipe.
  const gsaViewingId = session?.gsaViewingCompany?.id ?? null;

  const [historyCompany, setHistoryCompany] = useState<GlobalCompany | null>(null);
  const [confirmRegen, setConfirmRegen] = useState<GlobalCompany | null>(null);
  const [confirmStatus, setConfirmStatus] = useState<GlobalCompany | null>(null);
  const [confirmWipe, setConfirmWipe] = useState<GlobalCompany | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<GlobalCompany | null>(null);
  const [deleteNameInput, setDeleteNameInput] = useState("");
  const [createOpen, setCreateOpen] = useState(false);
  const [form, setForm] = useState(emptyForm);
  const [createdCode, setCreatedCode] = useState<{ name: string; code: string } | null>(null);
  const [exportingId, setExportingId] = useState<string | null>(null);
  const [exportedIds, setExportedIds] = useState<Set<string>>(new Set());

  const regenerateMutation = useRegenerateCompanyCode({
    mutation: {
      onSuccess: (result) => {
        toast({ title: `Code regenerated: ${result.code}` });
        queryClient.invalidateQueries({ queryKey: getListGlobalCompaniesQueryKey() });
        setConfirmRegen(null);
      },
      onError: () => toast({ title: "Failed to regenerate code", variant: "destructive" }),
    },
  });

  const statusMutation = useUpdateCompanyStatus({
    mutation: {
      onSuccess: () => {
        queryClient.invalidateQueries({ queryKey: getListGlobalCompaniesQueryKey() });
        setConfirmStatus(null);
      },
      onError: () => toast({ title: "Failed to update status", variant: "destructive" }),
    },
  });

  const createMutation = useCreateCompany({
    mutation: {
      onSuccess: (result) => {
        queryClient.invalidateQueries({ queryKey: getListGlobalCompaniesQueryKey() });
        setCreateOpen(false);
        setForm(emptyForm);
        setCreatedCode({ name: result.name, code: result.code });
      },
      onError: (err: unknown) => {
        const msg =
          err instanceof Error ? err.message : "Failed to create company";
        toast({ title: msg, variant: "destructive" });
      },
    },
  });

  const wipeMutation = useWipeCompany({
    mutation: {
      onSuccess: (result) => {
        const clerkSummary = result.clerkAccountsRemoved === 1
          ? "1 Clerk account removed."
          : `${result.clerkAccountsRemoved} Clerk accounts removed.`;
        toast({
          title: `${result.name} wiped — all data erased, company record kept.`,
          description: clerkSummary,
        });
        if (result.clerkAccountsFailed > 0) {
          toast({
            title: "Some Clerk accounts could not be removed",
            description: `${result.clerkAccountsFailed} Clerk account${result.clerkAccountsFailed === 1 ? "" : "s"} failed to delete — manual cleanup may be needed.`,
            variant: "destructive",
          });
        }
        queryClient.invalidateQueries({ queryKey: getListGlobalCompaniesQueryKey() });
        setConfirmWipe(null);
      },
      onError: (err: unknown) => {
        const msg = err instanceof Error ? err.message : "Failed to wipe company";
        toast({ title: msg, variant: "destructive" });
      },
    },
  });

  const deleteMutation = useDeleteCompany({
    mutation: {
      onSuccess: (result) => {
        const clerkSummary = result.clerkAccountsRemoved === 1
          ? "1 Clerk account removed."
          : `${result.clerkAccountsRemoved} Clerk accounts removed.`;
        toast({
          title: `${result.name} permanently deleted.`,
          description: clerkSummary,
        });
        if (result.clerkAccountsFailed > 0) {
          toast({
            title: "Some Clerk accounts could not be removed",
            description: `${result.clerkAccountsFailed} Clerk account${result.clerkAccountsFailed === 1 ? "" : "s"} failed to delete — manual cleanup may be needed.`,
            variant: "destructive",
          });
        }
        queryClient.invalidateQueries({ queryKey: getListGlobalCompaniesQueryKey() });
        setConfirmDelete(null);
        setDeleteNameInput("");
      },
      onError: (err: unknown) => {
        const msg = err instanceof Error ? err.message : "Failed to delete company";
        toast({ title: msg, variant: "destructive" });
      },
    },
  });

  function viewCompany(company: GlobalCompany) {
    try {
      window.localStorage.setItem("portalCompanyCode", company.code);
    } catch { /* */ }
    window.location.href = "/portal";
  }

  function handleCreateSubmit(e: React.FormEvent) {
    e.preventDefault();
    createMutation.mutate({
      data: {
        name: form.name.trim(),
        email: form.email.trim(),
        firstName: form.firstName.trim(),
        lastName: form.lastName.trim(),
        position: form.position.trim() || "Owner",
      },
    });
  }

  function openDeleteDialog(company: GlobalCompany) {
    setDeleteNameInput("");
    setConfirmDelete(company);
  }

  async function handleExport(company: GlobalCompany) {
    if (exportingId) return;
    setExportingId(company.id);
    try {
      const res = await fetch(`/api/global/companies/${company.id}/export`, {
        credentials: "include",
      });
      if (!res.ok) {
        throw new Error(`Export failed: ${res.status}`);
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      const disposition = res.headers.get("content-disposition") ?? "";
      const match = disposition.match(/filename="([^"]+)"/);
      a.download = match?.[1] ?? `${company.name}_export.zip`;
      a.href = url;
      a.click();
      URL.revokeObjectURL(url);
      setExportedIds((prev) => new Set(prev).add(company.id));
      toast({ title: `Export downloaded for ${company.name}` });
    } catch {
      toast({ title: "Export failed — please try again before proceeding", variant: "destructive" });
    } finally {
      setExportingId(null);
    }
  }

  if (isLoading) {
    return (
      <div className="p-6 flex items-center gap-2 text-muted-foreground">
        <RefreshCw className="h-4 w-4 animate-spin" />
        Loading companies…
      </div>
    );
  }

  if (error) {
    return (
      <div className="p-6 text-destructive">
        Failed to load companies. You must be a Global Super Admin.
      </div>
    );
  }

  return (
    <div className="p-6 max-w-6xl mx-auto space-y-6">
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <Globe className="h-6 w-6 text-violet-600" />
          <div>
            <h1 className="text-2xl font-semibold">All Companies</h1>
            <p className="text-sm text-muted-foreground">
              Global Super Admin view — {companies.length} tenant{companies.length !== 1 ? "s" : ""}
            </p>
          </div>
        </div>
        <Button onClick={() => setCreateOpen(true)} className="gap-2">
          <Plus className="h-4 w-4" />
          Create company
        </Button>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Tenant Directory</CardTitle>
          <CardDescription>
            Manage company codes, active status, and view any company's data.
          </CardDescription>
        </CardHeader>
        <CardContent className="p-0">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Company</TableHead>
                <TableHead>Code</TableHead>
                <TableHead>Status</TableHead>
                <TableHead className="text-right">Users</TableHead>
                <TableHead>Created</TableHead>
                <TableHead className="text-right">Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {companies.map((company) => {
                const isDemoCompany = company.id === PROTECTED_ID;
                // The company the GSA is actively cross-company viewing — hide
                // wipe/delete entirely to prevent accidental self-wipe mid-session.
                const isActivelyViewing = company.id === gsaViewingId;
                const isProtected = isDemoCompany;
                return (
                  <TableRow key={company.id}>
                    <TableCell>
                      <div className="font-medium flex items-center gap-1.5">
                        {company.name}
                        {isProtected && (
                          <span title="Primary company — protected">
                            <Lock className="h-3 w-3 text-muted-foreground" />
                          </span>
                        )}
                      </div>
                      {company.ownerName && (
                        <div className="text-xs text-muted-foreground">{company.ownerName}</div>
                      )}
                    </TableCell>
                    <TableCell>
                      <div className="flex items-center gap-1.5">
                        <code className="font-mono text-sm font-semibold tracking-widest bg-muted px-2 py-0.5 rounded">
                          {company.code}
                        </code>
                        <button
                          onClick={() => {
                            copyToClipboard(company.code);
                            toast({ title: "Code copied!" });
                          }}
                          className="text-muted-foreground hover:text-foreground transition-colors"
                          title="Copy code"
                        >
                          <Copy className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </TableCell>
                    <TableCell>
                      <Badge
                        variant={company.isActive ? "default" : "secondary"}
                        className={company.isActive ? "bg-green-100 text-green-800 border-green-200 dark:bg-green-950/50 dark:text-green-300" : ""}
                      >
                        {company.isActive ? "Active" : "Inactive"}
                      </Badge>
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {company.userCount}
                    </TableCell>
                    <TableCell className="text-sm text-muted-foreground">
                      {formatCompanyDate(company.createdAt)}
                    </TableCell>
                    <TableCell className="text-right">
                      <div className="flex items-center justify-end gap-1.5">
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => setHistoryCompany(company)}
                          title="View action history"
                        >
                          <History className="h-3.5 w-3.5" />
                        </Button>
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => viewCompany(company)}
                          title="View this company's data"
                        >
                          <Eye className="h-3.5 w-3.5" />
                        </Button>
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => setConfirmRegen(company)}
                          title="Regenerate join code"
                        >
                          <RefreshCw className="h-3.5 w-3.5" />
                        </Button>
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => setConfirmStatus(company)}
                          title={company.isActive ? "Deactivate" : "Activate"}
                        >
                          {company.isActive ? (
                            <ToggleRight className="h-3.5 w-3.5 text-green-600" />
                          ) : (
                            <ToggleLeft className="h-3.5 w-3.5 text-gray-400" />
                          )}
                        </Button>
                        {!isActivelyViewing && (
                          <>
                            <Button
                              size="sm"
                              variant="outline"
                              onClick={() => !isProtected && setConfirmWipe(company)}
                              disabled={isProtected}
                              title={isProtected ? "Primary company cannot be wiped" : "Wipe all data (keep company record)"}
                              className={isProtected ? "opacity-40 cursor-not-allowed" : "hover:border-amber-500 hover:text-amber-600"}
                            >
                              <Eraser className="h-3.5 w-3.5" />
                            </Button>
                            <Button
                              size="sm"
                              variant="outline"
                              onClick={() => !isProtected && openDeleteDialog(company)}
                              disabled={isProtected}
                              title={isProtected ? "Primary company cannot be deleted" : "Permanently delete company and all data"}
                              className={isProtected ? "opacity-40 cursor-not-allowed" : "hover:border-destructive hover:text-destructive"}
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </Button>
                          </>
                        )}
                      </div>
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      {/* Create company dialog */}
      <Dialog open={createOpen} onOpenChange={(open) => { if (!createMutation.isPending) { setCreateOpen(open); if (!open) setForm(emptyForm); } }}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Create new company</DialogTitle>
            <DialogDescription>
              Set up a new tenant. The owner will receive a join code to share with their team.
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleCreateSubmit} className="space-y-4 pt-2">
            <div className="space-y-1.5">
              <Label htmlFor="create-name">Company name</Label>
              <Input
                id="create-name"
                value={form.name}
                onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
                placeholder="Acme IT Solutions"
                required
              />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label htmlFor="create-first">First name</Label>
                <Input
                  id="create-first"
                  value={form.firstName}
                  onChange={(e) => setForm((f) => ({ ...f, firstName: e.target.value }))}
                  placeholder="Jane"
                  required
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="create-last">Last name</Label>
                <Input
                  id="create-last"
                  value={form.lastName}
                  onChange={(e) => setForm((f) => ({ ...f, lastName: e.target.value }))}
                  placeholder="Smith"
                  required
                />
              </div>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="create-email">Owner email</Label>
              <Input
                id="create-email"
                type="email"
                value={form.email}
                onChange={(e) => setForm((f) => ({ ...f, email: e.target.value }))}
                placeholder="jane@acmeit.com"
                required
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="create-position">Position <span className="text-muted-foreground">(optional)</span></Label>
              <Input
                id="create-position"
                value={form.position}
                onChange={(e) => setForm((f) => ({ ...f, position: e.target.value }))}
                placeholder="Owner"
              />
            </div>
            <DialogFooter className="pt-2">
              <Button
                type="button"
                variant="outline"
                onClick={() => { setCreateOpen(false); setForm(emptyForm); }}
                disabled={createMutation.isPending}
              >
                Cancel
              </Button>
              <Button type="submit" disabled={createMutation.isPending}>
                {createMutation.isPending ? (
                  <><Loader2 className="h-4 w-4 animate-spin mr-2" />Creating…</>
                ) : "Create company"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Created — show the code once dialog */}
      <Dialog open={!!createdCode} onOpenChange={(open) => { if (!open) setCreatedCode(null); }}>
        <DialogContent className="sm:max-w-sm">
          <DialogHeader>
            <div className="flex items-center gap-2">
              <CheckCircle2 className="h-5 w-5 text-green-600" />
              <DialogTitle>Company created</DialogTitle>
            </div>
            <DialogDescription>
              <strong>{createdCode?.name}</strong> is ready. Share this join code with the owner — it won't be shown again.
            </DialogDescription>
          </DialogHeader>
          <div className="flex items-center justify-center gap-3 py-4">
            <code className="font-mono text-3xl font-bold tracking-widest bg-muted px-4 py-2 rounded-lg">
              {createdCode?.code}
            </code>
            <button
              onClick={() => {
                if (createdCode) {
                  copyToClipboard(createdCode.code);
                  toast({ title: "Code copied!" });
                }
              }}
              className="text-muted-foreground hover:text-foreground transition-colors"
              title="Copy code"
            >
              <Copy className="h-5 w-5" />
            </button>
          </div>
          <DialogFooter className="flex-col sm:flex-row gap-2">
            <Button variant="outline" onClick={() => setCreatedCode(null)} className="sm:flex-none">
              Done
            </Button>
            <Button
              onClick={() => {
                if (createdCode) {
                  try { window.localStorage.setItem("portalCompanyCode", createdCode.code); } catch { /* */ }
                  window.location.href = "/portal";
                }
              }}
              className="sm:flex-1"
            >
              <Eye className="h-4 w-4 mr-2" />
              View this company
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Regenerate code confirmation dialog */}
      <AlertDialog open={!!confirmRegen} onOpenChange={(open) => !open && setConfirmRegen(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Regenerate company code?</AlertDialogTitle>
            <AlertDialogDescription>
              This will create a new 6-character code for <strong>{confirmRegen?.name}</strong>.
              The old code <strong>{confirmRegen?.code}</strong> will stop working immediately.
              All existing users will need the new code to sign in fresh.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                if (confirmRegen) {
                  regenerateMutation.mutate({ id: confirmRegen.id });
                }
              }}
              className="bg-destructive hover:bg-destructive/90"
            >
              Regenerate code
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Toggle status confirmation dialog */}
      <AlertDialog open={!!confirmStatus} onOpenChange={(open) => !open && setConfirmStatus(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {confirmStatus?.isActive ? "Deactivate" : "Activate"} company?
            </AlertDialogTitle>
            <AlertDialogDescription>
              {confirmStatus?.isActive
                ? `This will prevent all users at ${confirmStatus.name} from signing in.`
                : `This will allow users at ${confirmStatus?.name} to sign in again.`}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                if (confirmStatus) {
                  statusMutation.mutate({
                    id: confirmStatus.id,
                    data: { isActive: !confirmStatus.isActive },
                  });
                }
              }}
            >
              {confirmStatus?.isActive ? "Deactivate" : "Activate"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Wipe company confirmation dialog */}
      <AlertDialog open={!!confirmWipe} onOpenChange={(open) => { if (!wipeMutation.isPending) { if (!open) setConfirmWipe(null); } }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle className="flex items-center gap-2">
              <Eraser className="h-5 w-5 text-amber-500" />
              Wipe company data?
            </AlertDialogTitle>
            <AlertDialogDescription asChild>
              <div className="space-y-2 text-sm">
                <p>
                  This will permanently erase <strong>all data</strong> belonging to{" "}
                  <strong>{confirmWipe?.name}</strong> — including users, tickets, assets,
                  clients, SOPs, time entries, and everything else.
                </p>
                <p>
                  The company record and join code will be preserved so it can be re-onboarded.
                  Default settings (SLA levels, PTO policy, etc.) will be re-seeded.
                </p>
                <p className="font-semibold text-amber-700 dark:text-amber-400">
                  This cannot be undone.
                </p>
              </div>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter className="flex-col-reverse sm:flex-row sm:justify-between sm:items-center gap-2">
            <Button
              variant="outline"
              size="sm"
              className="gap-1.5"
              disabled={!!exportingId || wipeMutation.isPending}
              onClick={() => confirmWipe && handleExport(confirmWipe)}
            >
              {exportingId === confirmWipe?.id ? (
                <><Loader2 className="h-3.5 w-3.5 animate-spin" />Exporting…</>
              ) : confirmWipe && exportedIds.has(confirmWipe.id) ? (
                <><CheckCircle2 className="h-3.5 w-3.5 text-green-600" />Export again</>
              ) : (
                <><Download className="h-3.5 w-3.5" />Export data first</>
              )}
            </Button>
            <div className="flex gap-2 justify-end">
              <AlertDialogCancel disabled={wipeMutation.isPending}>Cancel</AlertDialogCancel>
              <AlertDialogAction
                onClick={() => {
                  if (confirmWipe) {
                    wipeMutation.mutate({ id: confirmWipe.id });
                  }
                }}
                disabled={wipeMutation.isPending || !confirmWipe || !exportedIds.has(confirmWipe.id)}
                className="bg-amber-600 hover:bg-amber-700 text-white"
              >
                {wipeMutation.isPending ? (
                  <><Loader2 className="h-4 w-4 animate-spin mr-2" />Wiping…</>
                ) : "Yes, wipe all data"}
              </AlertDialogAction>
            </div>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Per-company audit history dialog */}
      <Dialog open={!!historyCompany} onOpenChange={(open) => { if (!open) setHistoryCompany(null); }}>
        <DialogContent className="sm:max-w-2xl max-h-[80vh] flex flex-col">
          <DialogHeader>
            <div className="flex items-center gap-2">
              <ClipboardList className="h-5 w-5 text-violet-600" />
              <DialogTitle>Action History — {historyCompany?.name}</DialogTitle>
            </div>
            <DialogDescription>
              All Global Admin actions recorded for this company.
            </DialogDescription>
          </DialogHeader>
          <div className="overflow-y-auto flex-1 divide-y divide-border -mx-6 px-6">
            {(() => {
              const companyEntries = allAuditEntries.filter(
                (e) => e.targetId === historyCompany?.id
              );
              if (companyEntries.length === 0) {
                return (
                  <p className="py-8 text-center text-muted-foreground text-sm">
                    No actions recorded for this company yet.
                  </p>
                );
              }
              return companyEntries.map((entry) => (
                <div key={entry.id} className="py-3 flex items-start gap-4">
                  <div className="shrink-0 pt-0.5">
                    <Badge
                      variant="outline"
                      className={`text-xs font-mono ${AUDIT_ACTION_COLORS[entry.action] ?? "bg-muted text-muted-foreground"}`}
                    >
                      {entry.action.replace(/_/g, " ")}
                    </Badge>
                  </div>
                  <div className="flex-1 min-w-0">
                    <p className="text-sm">{entry.summary}</p>
                    <p className="text-xs text-muted-foreground mt-0.5">
                      By <span className="font-medium">{entry.actorName}</span>
                    </p>
                    {CLERK_CLEANUP_ACTIONS.has(entry.action) && (
                      <ClerkCleanupDetails
                        metadata={entry.metadata}
                        entryId={entry.id}
                      />
                    )}
                  </div>
                  <div className="shrink-0 text-xs text-muted-foreground tabular-nums">
                    {fmtDateTime(entry.createdAt)}
                  </div>
                </div>
              ));
            })()}
          </div>
          <DialogFooter className="pt-2">
            <Button variant="outline" onClick={() => setHistoryCompany(null)}>
              Close
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Delete company confirmation dialog — requires typing the company name */}
      <Dialog
        open={!!confirmDelete}
        onOpenChange={(open) => {
          if (!deleteMutation.isPending) {
            if (!open) { setConfirmDelete(null); setDeleteNameInput(""); }
          }
        }}
      >
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <div className="flex items-center gap-2">
              <Trash2 className="h-5 w-5 text-destructive" />
              <DialogTitle>Permanently delete company?</DialogTitle>
            </div>
            <DialogDescription asChild>
              <div className="space-y-2 text-sm pt-1">
                <p>
                  This will permanently delete <strong>{confirmDelete?.name}</strong> and{" "}
                  <strong>all of its data</strong> — users, tickets, assets, clients, SOPs,
                  time entries, and everything else. The company record itself will also be removed.
                </p>
                <p className="font-semibold text-destructive">
                  This cannot be undone.
                </p>
              </div>
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-2 py-2">
            <Label htmlFor="delete-confirm-name" className="text-sm">
              Type <span className="font-mono font-semibold">{confirmDelete?.name}</span> to confirm
            </Label>
            <Input
              id="delete-confirm-name"
              value={deleteNameInput}
              onChange={(e) => setDeleteNameInput(e.target.value)}
              placeholder={confirmDelete?.name ?? ""}
              autoComplete="off"
            />
          </div>
          <DialogFooter className="flex-col-reverse sm:flex-row sm:justify-between sm:items-center gap-2">
            <Button
              variant="outline"
              size="sm"
              className="gap-1.5"
              disabled={!!exportingId || deleteMutation.isPending}
              onClick={() => confirmDelete && handleExport(confirmDelete)}
            >
              {exportingId === confirmDelete?.id ? (
                <><Loader2 className="h-3.5 w-3.5 animate-spin" />Exporting…</>
              ) : confirmDelete && exportedIds.has(confirmDelete.id) ? (
                <><CheckCircle2 className="h-3.5 w-3.5 text-green-600" />Export again</>
              ) : (
                <><Download className="h-3.5 w-3.5" />Export data first</>
              )}
            </Button>
            <div className="flex gap-2 justify-end">
              <Button
                variant="outline"
                onClick={() => { setConfirmDelete(null); setDeleteNameInput(""); }}
                disabled={deleteMutation.isPending}
              >
                Cancel
              </Button>
              <Button
                variant="destructive"
                onClick={() => {
                  if (confirmDelete) {
                    deleteMutation.mutate({ id: confirmDelete.id });
                  }
                }}
                disabled={
                  deleteMutation.isPending ||
                  deleteNameInput !== confirmDelete?.name ||
                  !confirmDelete ||
                  !exportedIds.has(confirmDelete.id)
                }
              >
                {deleteMutation.isPending ? (
                  <><Loader2 className="h-4 w-4 animate-spin mr-2" />Deleting…</>
                ) : "Delete permanently"}
              </Button>
            </div>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
