import { useState, useRef, useEffect, useCallback } from "react";
import { useLocation } from "wouter";
import { KeyRound, Plus, Loader2, Clock, X } from "lucide-react";
import { lookupCompanyByCode } from "@workspace/api-client-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useToast } from "@/hooks/use-toast";

const HISTORY_KEY = "portalCodeHistory";
const MAX_HISTORY = 8;

interface CodeEntry {
  code: string;
  name: string;
  usedAt: string;
}

function loadHistory(): CodeEntry[] {
  try {
    const raw = window.localStorage.getItem(HISTORY_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (e): e is CodeEntry =>
        typeof e?.code === "string" && typeof e?.name === "string",
    );
  } catch {
    return [];
  }
}

function saveToHistory(code: string, name: string) {
  try {
    const existing = loadHistory().filter((e) => e.code !== code);
    const updated: CodeEntry[] = [
      { code, name, usedAt: new Date().toISOString() },
      ...existing,
    ].slice(0, MAX_HISTORY);
    window.localStorage.setItem(HISTORY_KEY, JSON.stringify(updated));
    window.localStorage.setItem("portalCompanyCode", code);
  } catch {
    /* sandboxed iframe */
  }
}

function removeFromHistory(code: string) {
  try {
    const updated = loadHistory().filter((e) => e.code !== code);
    window.localStorage.setItem(HISTORY_KEY, JSON.stringify(updated));
  } catch {
    /* ignore */
  }
}

export default function Landing() {
  const [, setLocation] = useLocation();
  const { toast } = useToast();
  const [code, setCode] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [shaking, setShaking] = useState(false);
  const [codeError, setCodeError] = useState(false);
  const [history, setHistory] = useState<CodeEntry[]>(loadHistory);
  const [dropdownOpen, setDropdownOpen] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);

  const filteredHistory = history.filter((e) =>
    code.length === 0 || e.code.startsWith(code),
  );
  const showDropdown = dropdownOpen && filteredHistory.length > 0;

  useEffect(() => {
    function onPointerDown(e: PointerEvent) {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setDropdownOpen(false);
      }
    }
    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
  }, []);

  const doSubmit = useCallback(
    async (submitCode: string) => {
      const trimmed = submitCode.trim().toUpperCase();
      if (!trimmed || trimmed.length !== 6) return;
      setSubmitting(true);
      setCodeError(false);
      setDropdownOpen(false);
      try {
        const result = await lookupCompanyByCode({ code: trimmed });
        saveToHistory(trimmed, result.name);
        setHistory(loadHistory());
        toast({ title: `Signing in to ${result.name}` });
        setLocation(`/sign-in?code=${encodeURIComponent(trimmed)}`);
      } catch {
        setCode("");
        setCodeError(true);
        setShaking(true);
        // Remove invalid code from history if it was saved
        removeFromHistory(trimmed);
        setHistory(loadHistory());
        setTimeout(() => {
          setShaking(false);
          inputRef.current?.focus();
        }, 600);
      } finally {
        setSubmitting(false);
      }
    },
    [toast, setLocation],
  );

  async function onFormSubmit(e: React.FormEvent) {
    e.preventDefault();
    await doSubmit(code);
  }

  function onSelectHistory(entry: CodeEntry) {
    setCode(entry.code);
    setDropdownOpen(false);
    void doSubmit(entry.code);
  }

  function onDeleteHistory(e: React.MouseEvent, entry: CodeEntry) {
    e.stopPropagation();
    removeFromHistory(entry.code);
    setHistory(loadHistory());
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
            <form onSubmit={onFormSubmit} className="flex flex-col gap-3 sm:flex-row sm:items-end">
              <div className="flex-1 relative" ref={containerRef}>
                <Label htmlFor="company-code">Company code</Label>
                <Input
                  ref={inputRef}
                  id="company-code"
                  value={code}
                  onChange={(e) => {
                    setCode(e.target.value.toUpperCase().replace(/[^A-HJ-KM-NP-Z2-9]/g, "").slice(0, 6));
                    if (codeError) setCodeError(false);
                    setDropdownOpen(true);
                  }}
                  onFocus={() => setDropdownOpen(true)}
                  placeholder="e.g. MYTA3K"
                  autoComplete="off"
                  spellCheck={false}
                  maxLength={6}
                  data-testid="input-company-code"
                  className={`transition-colors ${codeError ? "border-destructive focus-visible:ring-destructive" : ""} ${shaking ? "animate-shake" : ""}`}
                />

                {/* History dropdown */}
                {showDropdown && (
                  <div className="absolute left-0 right-0 top-full mt-1 z-50 rounded-md border border-gray-200 bg-white shadow-lg dark:bg-gray-900 dark:border-gray-700 overflow-hidden">
                    <div className="px-3 py-1.5 border-b border-gray-100 dark:border-gray-800 flex items-center gap-1.5">
                      <Clock className="h-3 w-3 text-gray-400" />
                      <span className="text-[11px] font-medium text-gray-400 uppercase tracking-wider">Recent</span>
                    </div>
                    <ul>
                      {filteredHistory.map((entry) => (
                        <li key={entry.code}>
                          <button
                            type="button"
                            className="w-full flex items-center gap-3 px-3 py-2.5 text-left hover:bg-gray-50 dark:hover:bg-gray-800 transition-colors group"
                            onPointerDown={(e) => e.preventDefault()}
                            onClick={() => onSelectHistory(entry)}
                          >
                            <code className="font-mono text-sm font-semibold text-gray-900 dark:text-gray-100 tracking-widest min-w-[56px]">
                              {entry.code}
                            </code>
                            <span className="flex-1 text-sm text-gray-500 dark:text-gray-400 truncate">
                              {entry.name}
                            </span>
                            <button
                              type="button"
                              className="opacity-0 group-hover:opacity-100 p-0.5 rounded hover:bg-gray-200 dark:hover:bg-gray-700 transition-all shrink-0"
                              aria-label={`Remove ${entry.code}`}
                              onPointerDown={(e) => e.stopPropagation()}
                              onClick={(e) => onDeleteHistory(e, entry)}
                            >
                              <X className="h-3 w-3 text-gray-400" />
                            </button>
                          </button>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}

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
