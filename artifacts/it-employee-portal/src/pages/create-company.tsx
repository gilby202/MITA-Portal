import { useEffect, useState } from "react";
import { useLocation, Link } from "wouter";
import { ArrowLeft, Copy, Check, Loader2, Sparkles, Building2 } from "lucide-react";
import {
  createCompany,
  claimCompany,
  lookupCompanyByCode,
} from "@workspace/api-client-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useToast } from "@/hooks/use-toast";

type SuccessState = { id: string; name: string; code: string };

function readCodeFromUrl(): string | null {
  if (typeof window === "undefined") return null;
  const params = new URLSearchParams(window.location.search);
  const raw = params.get("code");
  return raw ? raw.trim().toUpperCase() : null;
}

export default function CreateCompany() {
  const [, setLocation] = useLocation();
  const { toast } = useToast();
  const claimCode = readCodeFromUrl();
  const isClaim = !!claimCode;

  // For the claim flow we display the existing company name; we look it
  // up on mount so the page shows "Claim Clean Slate" rather than just
  // the bare code.
  const [claimedCompanyName, setClaimedCompanyName] = useState<string | null>(null);
  useEffect(() => {
    if (!claimCode) return;
    let cancelled = false;
    lookupCompanyByCode({ code: claimCode })
      .then((r) => {
        if (!cancelled) setClaimedCompanyName(r.name);
      })
      .catch(() => {
        if (!cancelled) {
          toast({
            title: "That code isn't valid anymore",
            description: "Returning to the home page.",
            variant: "destructive",
          });
          setLocation("/");
        }
      });
    return () => {
      cancelled = true;
    };
  }, [claimCode, setLocation, toast]);

  const [companyName, setCompanyName] = useState("");
  const [email, setEmail] = useState("");
  const [firstName, setFirstName] = useState("");
  const [lastName, setLastName] = useState("");
  const [position, setPosition] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [result, setResult] = useState<SuccessState | null>(null);
  const [copied, setCopied] = useState(false);

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    try {
      const created = isClaim
        ? await claimCompany({
            code: claimCode!,
            email,
            firstName,
            lastName,
            position: position || "Owner",
          })
        : await createCompany({
            name: companyName,
            email,
            firstName,
            lastName,
            position: position || "Owner",
          });
      setResult(created);
      try {
        window.localStorage.setItem("portalCompanyCode", created.code);
      } catch { /* ignore */ }
    } catch (err) {
      const message =
        err instanceof Error && err.message
          ? err.message
          : "Something went wrong. Please try again.";
      toast({ title: "Couldn't create your account", description: message, variant: "destructive" });
    } finally {
      setSubmitting(false);
    }
  }

  async function copyCode() {
    if (!result) return;
    try {
      await navigator.clipboard.writeText(result.code);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      /* ignore */
    }
  }

  if (result) {
    return (
      <div className="min-h-[100dvh] bg-gradient-to-b from-gray-50 to-white px-4 py-10">
        <div className="mx-auto max-w-lg space-y-6">
          <Card>
            <CardHeader>
              <div className="flex items-center gap-2">
                <Sparkles className="h-5 w-5 text-primary" />
                <CardTitle>You're all set, {firstName}</CardTitle>
              </div>
              <CardDescription>
                {isClaim
                  ? `You are now the owner of ${result.name}.`
                  : `Welcome to ${result.name}.`}{" "}
                Save your company code — your team will need it to sign in.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="rounded-md border border-dashed bg-muted/30 p-4 text-center">
                <div className="text-xs uppercase tracking-wider text-muted-foreground">
                  Your private company code
                </div>
                <div
                  className="mt-2 text-3xl font-mono font-semibold tracking-wider"
                  data-testid="text-company-code"
                >
                  {result.code}
                </div>
                <Button
                  variant="outline"
                  size="sm"
                  className="mt-3"
                  onClick={copyCode}
                  data-testid="button-copy-code"
                >
                  {copied ? (
                    <>
                      <Check className="mr-2 h-4 w-4" /> Copied
                    </>
                  ) : (
                    <>
                      <Copy className="mr-2 h-4 w-4" /> Copy code
                    </>
                  )}
                </Button>
              </div>
              <p className="text-sm text-muted-foreground">
                Keep this code somewhere safe. Anyone with the code can request
                access to your workspace.
              </p>
              <p className="text-sm text-muted-foreground">
                Next, create your sign-in: choose <strong>Sign up</strong> on the
                next screen and use the email <strong>{email}</strong>. Your
                workspace is already linked to that address.
              </p>
              <Button
                className="w-full"
                onClick={() =>
                  setLocation(`/sign-in?code=${encodeURIComponent(result.code)}`)
                }
                data-testid="button-continue-signin"
              >
                Continue to create your sign-in
              </Button>
            </CardContent>
          </Card>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-[100dvh] bg-gradient-to-b from-gray-50 to-white px-4 py-10">
      <div className="mx-auto max-w-lg space-y-6">
        <Link to="/">
          <Button variant="ghost" size="sm" data-testid="button-back-landing">
            <ArrowLeft className="mr-2 h-4 w-4" /> Back
          </Button>
        </Link>
        <Card>
          <CardHeader>
            <div className="flex items-center gap-2">
              <Building2 className="h-5 w-5 text-primary" />
              <CardTitle>
                {isClaim
                  ? `Claim ${claimedCompanyName ?? "this workspace"}`
                  : "Create your company"}
              </CardTitle>
            </div>
            <CardDescription>
              {isClaim
                ? "Become the first super admin. You can invite the rest of your team after signing in."
                : "Tell us a little about your company. You'll get a private code to share with your team."}
            </CardDescription>
          </CardHeader>
          <CardContent>
            <form onSubmit={onSubmit} className="space-y-4">
              {!isClaim && (
                <div>
                  <Label htmlFor="company-name">Company name</Label>
                  <Input
                    id="company-name"
                    value={companyName}
                    onChange={(e) => setCompanyName(e.target.value)}
                    required
                    maxLength={120}
                    placeholder="Acme Corp"
                    data-testid="input-company-name"
                  />
                </div>
              )}
              <div className="grid gap-4 sm:grid-cols-2">
                <div>
                  <Label htmlFor="first-name">First name</Label>
                  <Input
                    id="first-name"
                    value={firstName}
                    onChange={(e) => setFirstName(e.target.value)}
                    required
                    autoComplete="given-name"
                    data-testid="input-first-name"
                  />
                </div>
                <div>
                  <Label htmlFor="last-name">Last name</Label>
                  <Input
                    id="last-name"
                    value={lastName}
                    onChange={(e) => setLastName(e.target.value)}
                    required
                    autoComplete="family-name"
                    data-testid="input-last-name"
                  />
                </div>
              </div>
              <div>
                <Label htmlFor="email">Email</Label>
                <Input
                  id="email"
                  type="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  required
                  autoComplete="email"
                  placeholder="you@company.com"
                  data-testid="input-email"
                />
                <p className="mt-1 text-xs text-muted-foreground">
                  You'll use this email to sign in. We'll never share it.
                </p>
              </div>
              <div>
                <Label htmlFor="position">Your position (optional)</Label>
                <Input
                  id="position"
                  value={position}
                  onChange={(e) => setPosition(e.target.value)}
                  placeholder="Owner"
                  autoComplete="organization-title"
                  data-testid="input-position"
                />
              </div>
              <Button
                type="submit"
                className="w-full"
                disabled={
                  submitting ||
                  (!isClaim && !companyName.trim()) ||
                  !email.trim() ||
                  !firstName.trim() ||
                  !lastName.trim()
                }
                data-testid="button-submit"
              >
                {submitting ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : isClaim ? (
                  "Claim workspace"
                ) : (
                  "Create company"
                )}
              </Button>
            </form>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
