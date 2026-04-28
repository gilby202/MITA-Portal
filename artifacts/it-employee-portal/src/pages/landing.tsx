import { useState } from "react";
import { useLocation } from "wouter";
import { Building2, Sparkles, Plus, KeyRound, Loader2 } from "lucide-react";
import {
  useListPublicCompanies,
  lookupCompanyByCode,
  type PublicCompany,
} from "@workspace/api-client-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useToast } from "@/hooks/use-toast";

function persistCompanyCode(code: string) {
  try {
    window.localStorage.setItem("portalCompanyCode", code);
  } catch {
    /* ignore — sandboxed iframe etc. */
  }
}

export default function Landing() {
  const [, setLocation] = useLocation();
  const { data, isLoading } = useListPublicCompanies();
  const { toast } = useToast();
  const [code, setCode] = useState("");
  const [submitting, setSubmitting] = useState(false);

  const demo = data?.companies.find((c) => c.id === "co-demo");
  const cleanSlate = data?.companies.find((c) => c.id === "co-clean");

  function pickDemo(company: PublicCompany) {
    persistCompanyCode(company.code);
    setLocation(`/sign-in?code=${encodeURIComponent(company.code)}`);
  }

  function pickCleanSlate(company: PublicCompany) {
    // Once Clean Slate has a super_admin, it behaves like any normal
    // tenant — clicking it should sign the user in (with the prefilled
    // code) instead of trying to claim it again.
    if (company.claimed) {
      persistCompanyCode(company.code);
      setLocation(`/sign-in?code=${encodeURIComponent(company.code)}`);
      return;
    }
    // Don't persist yet — the user has to claim it (create the first
    // super_admin) before any session header makes sense.
    setLocation(`/create-company?code=${encodeURIComponent(company.code)}`);
  }

  async function submitCode(e: React.FormEvent) {
    e.preventDefault();
    const trimmed = code.trim().toUpperCase();
    if (!trimmed) return;
    setSubmitting(true);
    try {
      const result = await lookupCompanyByCode({ code: trimmed });
      persistCompanyCode(trimmed);
      toast({ title: `Signing in to ${result.name}` });
      setLocation(`/sign-in?code=${encodeURIComponent(trimmed)}`);
    } catch (err) {
      const message =
        err instanceof Error && err.message
          ? err.message
          : "We couldn't find that code.";
      toast({ title: "Code not recognized", description: message, variant: "destructive" });
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="min-h-[100dvh] bg-gradient-to-b from-gray-50 to-white px-4 py-10">
      <div className="mx-auto max-w-3xl space-y-8">
        <div className="text-center">
          <h1 className="text-3xl font-semibold tracking-tight text-foreground">
            My IT Assistance Employee Portal
          </h1>
          <p className="mt-2 text-sm text-muted-foreground">
            Choose a workspace to continue.
          </p>
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          <Card
            className="cursor-pointer transition hover:border-primary hover:shadow-md"
            onClick={() => demo && pickDemo(demo)}
            data-testid="card-demo"
          >
            <CardHeader>
              <div className="flex items-center gap-2">
                <Sparkles className="h-5 w-5 text-primary" />
                <CardTitle>Try the Demo</CardTitle>
              </div>
              <CardDescription>
                Pre-populated workspace with sample tickets, clients, and users.
              </CardDescription>
            </CardHeader>
            <CardContent>
              <Button
                className="w-full"
                disabled={!demo || isLoading}
                onClick={(e) => {
                  e.stopPropagation();
                  if (demo) pickDemo(demo);
                }}
                data-testid="button-demo"
              >
                {isLoading ? <Loader2 className="h-4 w-4 animate-spin" /> : "Sign in to Demo"}
              </Button>
            </CardContent>
          </Card>

          <Card
            className="cursor-pointer transition hover:border-primary hover:shadow-md"
            onClick={() => cleanSlate && pickCleanSlate(cleanSlate)}
            data-testid="card-clean-slate"
          >
            <CardHeader>
              <div className="flex items-center gap-2">
                <Building2 className="h-5 w-5 text-primary" />
                <CardTitle>Start with Clean Slate</CardTitle>
              </div>
              <CardDescription>
                An empty workspace — claim it as the first super admin.
              </CardDescription>
            </CardHeader>
            <CardContent>
              <Button
                variant="outline"
                className="w-full"
                disabled={!cleanSlate || isLoading}
                onClick={(e) => {
                  e.stopPropagation();
                  if (cleanSlate) pickCleanSlate(cleanSlate);
                }}
                data-testid="button-clean-slate"
              >
                {isLoading ? <Loader2 className="h-4 w-4 animate-spin" /> : "Claim Clean Slate"}
              </Button>
            </CardContent>
          </Card>
        </div>

        <Card>
          <CardHeader>
            <div className="flex items-center gap-2">
              <KeyRound className="h-5 w-5 text-primary" />
              <CardTitle>Sign in with a company code</CardTitle>
            </div>
            <CardDescription>
              Already have a workspace? Enter the code your administrator shared.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <form onSubmit={submitCode} className="flex flex-col gap-3 sm:flex-row sm:items-end">
              <div className="flex-1">
                <Label htmlFor="company-code">Company code</Label>
                <Input
                  id="company-code"
                  value={code}
                  onChange={(e) => setCode(e.target.value)}
                  placeholder="e.g. ABCD1234"
                  autoComplete="off"
                  spellCheck={false}
                  data-testid="input-company-code"
                />
              </div>
              <Button
                type="submit"
                disabled={submitting || code.trim().length < 4}
                data-testid="button-submit-code"
              >
                {submitting ? <Loader2 className="h-4 w-4 animate-spin" /> : "Continue"}
              </Button>
            </form>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <div className="flex items-center gap-2">
              <Plus className="h-5 w-5 text-primary" />
              <CardTitle>Create a new company account</CardTitle>
            </div>
            <CardDescription>
              Set up a brand-new workspace and become its super admin. You'll get a
              private join code to share with your team.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <Button
              variant="default"
              className="w-full sm:w-auto"
              onClick={() => setLocation("/create-company")}
              data-testid="button-create-company"
            >
              Create company
            </Button>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
