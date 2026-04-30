import { useState, useRef } from "react";
import { useLocation } from "wouter";
import { KeyRound, Plus, Loader2 } from "lucide-react";
import { lookupCompanyByCode } from "@workspace/api-client-react";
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
  const { toast } = useToast();
  const [code, setCode] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [shaking, setShaking] = useState(false);
  const [codeError, setCodeError] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  async function submitCode(e: React.FormEvent) {
    e.preventDefault();
    const trimmed = code.trim().toUpperCase();
    if (!trimmed) return;
    setSubmitting(true);
    setCodeError(false);
    try {
      const result = await lookupCompanyByCode({ code: trimmed });
      persistCompanyCode(trimmed);
      toast({ title: `Signing in to ${result.name}` });
      setLocation(`/sign-in?code=${encodeURIComponent(trimmed)}`);
    } catch {
      setCode("");
      setCodeError(true);
      setShaking(true);
      setTimeout(() => {
        setShaking(false);
        inputRef.current?.focus();
      }, 600);
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="min-h-[100dvh] bg-gradient-to-b from-gray-50 to-white px-4 py-10">
      <div className="mx-auto max-w-xl space-y-8">
        <div className="text-center">
          <h1 className="text-3xl font-semibold tracking-tight text-foreground">
            My IT Assistance Employee Portal
          </h1>
          <p className="mt-2 text-sm text-muted-foreground">
            Enter your company code to sign in, or create a new account.
          </p>
        </div>

        <Card>
          <CardHeader>
            <div className="flex items-center gap-2">
              <KeyRound className="h-5 w-5 text-primary" />
              <CardTitle>Sign in with a company code</CardTitle>
            </div>
            <CardDescription>
              Your administrator will share a 6-character code with you.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <form onSubmit={submitCode} className="flex flex-col gap-3 sm:flex-row sm:items-end">
              <div className="flex-1">
                <Label htmlFor="company-code">Company code</Label>
                <Input
                  ref={inputRef}
                  id="company-code"
                  value={code}
                  onChange={(e) => {
                    setCode(e.target.value.toUpperCase().replace(/[^A-HJ-KM-NP-Z2-9]/g, "").slice(0, 6));
                    if (codeError) setCodeError(false);
                  }}
                  placeholder="e.g. MYTA3K"
                  autoComplete="off"
                  spellCheck={false}
                  maxLength={6}
                  data-testid="input-company-code"
                  className={`transition-colors ${codeError ? "border-destructive focus-visible:ring-destructive" : ""} ${shaking ? "animate-shake" : ""}`}
                />
                {codeError && (
                  <p className="mt-1.5 text-sm text-destructive">
                    Code not recognized — please check and try again.
                  </p>
                )}
              </div>
              <Button
                type="submit"
                disabled={submitting || code.trim().length !== 6}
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
              Set up a brand-new workspace and become its administrator. You'll get a
              6-character join code to share with your team.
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
