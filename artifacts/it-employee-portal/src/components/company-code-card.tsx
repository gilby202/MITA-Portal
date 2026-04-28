import { useState } from "react";
import { Copy, Check, KeyRound } from "lucide-react";
import { useGetMyCompany } from "@workspace/api-client-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";

/**
 * Renders the current company's join code so the super_admin can copy
 * and share it with new team members. The /companies/me endpoint only
 * returns the `code` field for super_admins — for any other role, this
 * card simply doesn't render.
 */
export function CompanyCodeCard() {
  const { data, isLoading } = useGetMyCompany();
  const [copied, setCopied] = useState(false);

  if (isLoading) {
    return (
      <Card>
        <CardHeader>
          <CardTitle>Company code</CardTitle>
        </CardHeader>
        <CardContent>
          <Skeleton className="h-8 w-48" />
        </CardContent>
      </Card>
    );
  }

  if (!data?.code) return null;

  async function copyCode() {
    if (!data?.code) return;
    try {
      await navigator.clipboard.writeText(data.code);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      /* ignore */
    }
  }

  return (
    <Card>
      <CardHeader>
        <div className="flex items-center gap-2">
          <KeyRound className="h-5 w-5 text-primary" />
          <CardTitle>Company code</CardTitle>
        </div>
        <CardDescription>
          Share this code with team members so they can sign in to{" "}
          <span className="font-medium text-foreground">{data.name}</span>. Treat it
          like a password — anyone with the code can request access.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <div className="flex items-center gap-3">
          <code
            className="rounded-md border bg-muted px-3 py-2 font-mono text-base tracking-wider"
            data-testid="text-company-code"
          >
            {data.code}
          </code>
          <Button
            variant="outline"
            size="sm"
            onClick={copyCode}
            data-testid="button-copy-company-code"
          >
            {copied ? (
              <>
                <Check className="mr-2 h-4 w-4" /> Copied
              </>
            ) : (
              <>
                <Copy className="mr-2 h-4 w-4" /> Copy
              </>
            )}
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}
