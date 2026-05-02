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
  const [highlightedIndex, setHighlightedIndex] = useState(-1);
  const inputRef = useRef<HTMLInputElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLUListElement>(null);

  const filteredHistory = history.filter((e) =>
    code.length === 0 || e.code.startsWith(code),
  );
  const showDropdown = dropdownOpen && filteredHistory.length > 0;

  useEffect(() => {
    if (highlightedIndex >= filteredHistory.length) {
      setHighlightedIndex(filteredHistory.length - 1);
    }
  }, [filteredHistory.length, highlightedIndex]);

  useEffect(() => {
    if (!showDropdown || highlightedIndex < 0) return;
    const el = listRef.current?.children[highlightedIndex] as HTMLElement | undefined;
    el?.scrollIntoView({ block: "nearest" });
  }, [highlightedIndex, showDropdown]);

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
    <div
      className="min-h-[100dvh] bg-cover bg-center bg-no-repeat px-4 py-10"
      style={{ backgroundImage: `url('${import.meta.env.BASE_URL}bg-tech.png')` }}
    >
      {/* Subtle dark overlay for contrast */}
      <div className="fixed inset-0 bg-black/40 pointer-events-none" />

      <div className="relative mx-auto max-w-xl space-y-6">
        <div className="text-center pt-4">
          <h1 className="text-3xl font-bold tracking-tight text-white drop-shadow-lg">
            My IT Assistance Employee Portal
          </h1>
          <p className="mt-2 text-sm text-blue-200">
            Enter your company code to sign in, or create a new account.
          </p>
        </div>

        {/* Sign-in card */}
        <div className="relative z-10 rounded-xl border border-white/20 bg-white/10 backdrop-blur-md shadow-2xl p-6">
          <div className="flex items-center gap-2 mb-1">
            <KeyRound className="h-5 w-5 text-blue-300" />
            <h2 className="text-base font-semibold text-white">Sign in with a company code</h2>
          </div>
          <p className="text-sm text-blue-200 mb-4">
            Your administrator will share a 6-character code with you.
          </p>
          <form onSubmit={onFormSubmit} className="flex flex-col gap-3 sm:flex-row sm:items-end">
            <div className="flex-1 relative" ref={containerRef}>
              <Label htmlFor="company-code" className="text-white/90 mb-1 block text-sm">
                Company code
              </Label>
              <Input
                ref={inputRef}
                id="company-code"
                value={code}
                onChange={(e) => {
                  setCode(e.target.value.toUpperCase().replace(/[^A-HJ-KM-NP-Z2-9]/g, "").slice(0, 6));
                  if (codeError) setCodeError(false);
                  setDropdownOpen(true);
                  setHighlightedIndex(-1);
                }}
                onFocus={() => setDropdownOpen(true)}
                onKeyDown={(e) => {
                  if (e.key === "ArrowDown") {
                    if (filteredHistory.length === 0) return;
                    e.preventDefault();
                    if (!dropdownOpen) {
                      setDropdownOpen(true);
                      setHighlightedIndex(0);
                    } else {
                      setHighlightedIndex((i) =>
                        i < filteredHistory.length - 1 ? i + 1 : 0,
                      );
                    }
                  } else if (e.key === "ArrowUp") {
                    if (!showDropdown) return;
                    e.preventDefault();
                    setHighlightedIndex((i) =>
                      i <= 0 ? filteredHistory.length - 1 : i - 1,
                    );
                  } else if (e.key === "Enter") {
                    if (showDropdown && highlightedIndex >= 0) {
                      e.preventDefault();
                      const entry = filteredHistory[highlightedIndex];
                      if (entry) onSelectHistory(entry);
                    }
                  } else if (e.key === "Escape") {
                    if (dropdownOpen) {
                      e.preventDefault();
                      setDropdownOpen(false);
                      setHighlightedIndex(-1);
                    }
                  }
                }}
                role="combobox"
                aria-expanded={showDropdown}
                aria-controls="company-code-history"
                aria-autocomplete="list"
                aria-activedescendant={
                  showDropdown && highlightedIndex >= 0
                    ? `company-code-history-${highlightedIndex}`
                    : undefined
                }
                placeholder="e.g. MYTA3K"
                autoComplete="off"
                spellCheck={false}
                maxLength={6}
                data-testid="input-company-code"
                className={`bg-white text-gray-900 placeholder:text-gray-400 border-white/40 focus:border-blue-400 transition-colors ${codeError ? "border-red-400 focus-visible:ring-red-400" : ""} ${shaking ? "animate-shake" : ""}`}
              />

              {/* History dropdown */}
              {showDropdown && (
                <div className="absolute left-0 right-0 top-full mt-1 z-50 rounded-md border border-white/20 bg-slate-900/95 backdrop-blur-md shadow-2xl overflow-hidden">
                  <div className="px-3 py-1.5 border-b border-white/10 flex items-center gap-1.5">
                    <Clock className="h-3 w-3 text-blue-400" />
                    <span className="text-[11px] font-medium text-blue-300 uppercase tracking-wider">Recent</span>
                  </div>
                  <ul ref={listRef} role="listbox" id="company-code-history">
                    {filteredHistory.map((entry, index) => (
                      <li
                        key={entry.code}
                        id={`company-code-history-${index}`}
                        role="option"
                        aria-selected={index === highlightedIndex}
                      >
                        <button
                          type="button"
                          className={`w-full flex items-center gap-3 px-3 py-2.5 text-left transition-colors group ${index === highlightedIndex ? "bg-white/15" : "hover:bg-white/10"}`}
                          onPointerDown={(e) => e.preventDefault()}
                          onMouseEnter={() => setHighlightedIndex(index)}
                          onClick={() => onSelectHistory(entry)}
                        >
                          <code className="font-mono text-sm font-semibold text-blue-300 tracking-widest min-w-[56px]">
                            {entry.code}
                          </code>
                          <span className="flex-1 text-sm text-gray-300 truncate">
                            {entry.name}
                          </span>
                          <button
                            type="button"
                            className="opacity-0 group-hover:opacity-100 p-0.5 rounded hover:bg-white/20 transition-all shrink-0"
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
                <p className="mt-1.5 text-sm text-red-300">
                  Code not recognized — please check and try again.
                </p>
              )}
            </div>
            <Button
              type="submit"
              disabled={submitting || code.trim().length !== 6}
              className="bg-blue-600 hover:bg-blue-500 text-white border-0 shadow-lg"
              data-testid="button-submit-code"
            >
              {submitting ? <Loader2 className="h-4 w-4 animate-spin" /> : "Continue"}
            </Button>
          </form>
        </div>

        {/* Create company card */}
        <div className="rounded-xl border border-white/20 bg-white/10 backdrop-blur-md shadow-2xl p-6">
          <div className="flex items-center gap-2 mb-1">
            <Plus className="h-5 w-5 text-blue-300" />
            <h2 className="text-base font-semibold text-white">Create a new company account</h2>
          </div>
          <p className="text-sm text-blue-200 mb-4">
            Set up a brand-new workspace and become its administrator. You'll get a
            6-character join code to share with your team.
          </p>
          <Button
            className="w-full sm:w-auto bg-blue-600 hover:bg-blue-500 text-white border-0 shadow-lg"
            onClick={() => setLocation("/create-company")}
            data-testid="button-create-company"
          >
            Create company
          </Button>
        </div>
      </div>
    </div>
  );
}
