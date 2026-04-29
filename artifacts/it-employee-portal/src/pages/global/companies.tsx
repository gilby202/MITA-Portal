import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  useListGlobalCompanies,
  getListGlobalCompaniesQueryKey,
  useRegenerateCompanyCode,
  useUpdateCompanyStatus,
  GlobalCompany,
} from "@workspace/api-client-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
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
import { useToast } from "@/hooks/use-toast";
import { RefreshCw, Globe, Copy, ToggleLeft, ToggleRight, Eye } from "lucide-react";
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

export default function GlobalCompaniesPage() {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const { data, isLoading, error } = useListGlobalCompanies();
  const companies = data?.companies ?? [];

  const regenerateMutation = useRegenerateCompanyCode({
    mutation: {
      onSuccess: (result, _variables) => {
        toast({ title: `Code regenerated: ${result.code}` });
        queryClient.invalidateQueries({ queryKey: getListGlobalCompaniesQueryKey() });
        setConfirmRegen(null);
      },
      onError: () => toast({ title: "Failed to regenerate code", variant: "destructive" }),
    },
  });

  const statusMutation = useUpdateCompanyStatus({
    mutation: {
      onSuccess: (_r, variables) => {
        queryClient.invalidateQueries({ queryKey: getListGlobalCompaniesQueryKey() });
        setConfirmStatus(null);
      },
      onError: () => toast({ title: "Failed to update status", variant: "destructive" }),
    },
  });

  const [confirmRegen, setConfirmRegen] = useState<GlobalCompany | null>(null);
  const [confirmStatus, setConfirmStatus] = useState<GlobalCompany | null>(null);

  function viewCompany(company: GlobalCompany) {
    try {
      window.localStorage.setItem("portalCompanyCode", company.code);
    } catch { /* */ }
    window.location.href = "/portal";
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
      <div className="flex items-center gap-3">
        <Globe className="h-6 w-6 text-violet-600" />
        <div>
          <h1 className="text-2xl font-semibold">All Companies</h1>
          <p className="text-sm text-muted-foreground">
            Global Super Admin view — {companies.length} tenant{companies.length !== 1 ? "s" : ""}
          </p>
        </div>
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
              {companies.map((company) => (
                <TableRow key={company.id}>
                  <TableCell>
                    <div className="font-medium">{company.name}</div>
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
                    </div>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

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
    </div>
  );
}
