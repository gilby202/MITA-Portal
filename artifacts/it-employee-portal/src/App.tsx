import { useEffect, useState } from "react";
import { ShieldCheck, Lock } from "lucide-react";
import { ClerkProvider, SignIn, SignUp, useUser, useAuth } from "@clerk/react";
import { Switch, Route, useLocation, Router as WouterRouter, Redirect } from "wouter";
import { QueryClientProvider } from "@tanstack/react-query";
import { queryClient } from "@/lib/queryClient";
import { Toaster } from "@/components/ui/toaster";
import { ThemeProvider } from "@/components/theme-provider";

import { Layout } from "@/components/layout";
import { TempPasswordSignIn } from "@/components/temp-password-sign-in";
import { SetPasswordPage } from "@/components/set-password-page";
import { NotificationsRealtimeProvider } from "@/components/notifications-realtime-provider";
import { useActivityCapture } from "@/hooks/use-activity-capture";
import Portal from "@/pages/portal";
import Tickets from "@/pages/tickets";
import TicketDetail from "@/pages/tickets/detail";
import Clients from "@/pages/clients";
import ClientDetail from "@/pages/clients/detail";
import Tasks from "@/pages/tasks";
import Announcements from "@/pages/announcements";
import SOPs from "@/pages/sops";
import Assets from "@/pages/assets";
import Notifications from "@/pages/notifications";
import NotificationPreferences from "@/pages/notifications/preferences";
import PTO from "@/pages/pto";
import Schedule from "@/pages/schedule";
import Checklists from "@/pages/checklists";
import Activity from "@/pages/activity";
import Reports from "@/pages/reports";
import Team from "@/pages/team";
import Leaderboards from "@/pages/leaderboards";
import Admin from "@/pages/admin";
import AdminPeoplePage from "@/pages/admin/people-page";
import AdminTimePage from "@/pages/admin/time-page";
import AdminScreenshotsPage from "@/pages/admin/screenshots-page";
import AdminTicketsPage from "@/pages/admin/tickets-page";
import AdminPermissionsPage from "@/pages/admin/permissions-page";
import AdminChecklistsPage from "@/pages/admin/checklists-page";
import AdminProfilesPage from "@/pages/admin/profiles-page";
import AdminBadgesPage from "@/pages/admin/badges-page";
import AdminLeaderboardsPage from "@/pages/admin/leaderboards-page";
import AdminImpersonationPage from "@/pages/admin/impersonation-page";
import AdminSystemPage from "@/pages/admin/system-page";
import PublicProfilePage from "@/pages/users/profile";
import {
  useGetSession,
  setAuthTokenGetter,
  lookupCompanyByCode,
} from "@workspace/api-client-react";
import { DateTimeFormatProvider } from "@/providers/date-time-format-provider";
import Search from "@/pages/search";
import NotFound from "@/pages/not-found";
import Landing from "@/pages/landing";
import CreateCompany from "@/pages/create-company";
import GlobalCompaniesPage from "@/pages/global/companies";
import GlobalAuditPage from "@/pages/global/audit";
import { Button } from "@/components/ui/button";

const clerkPubKey = import.meta.env.VITE_CLERK_PUBLISHABLE_KEY;
const clerkProxyUrl = import.meta.env.VITE_CLERK_PROXY_URL;
const basePath = import.meta.env.BASE_URL.replace(/\/$/, "");

function stripBase(path: string): string {
  return basePath && path.startsWith(basePath)
    ? path.slice(basePath.length) || "/"
    : path;
}

if (!clerkPubKey) {
  throw new Error("Missing VITE_CLERK_PUBLISHABLE_KEY in .env file");
}

const clerkAppearance = {
  options: {
    logoPlacement: "inside" as const,
    logoLinkUrl: basePath || "/",
    logoImageUrl: `${window.location.origin}${basePath}/logo.svg`,
  },
  variables: {
    colorPrimary: "#3b82f6",
    colorBackground: "rgba(10, 18, 40, 0.82)",
    colorInputBackground: "rgba(255, 255, 255, 0.07)",
    colorText: "#f1f5f9",
    colorTextSecondary: "#94a3b8",
    colorInputText: "#f1f5f9",
    colorNeutral: "#334155",
    borderRadius: "0.5rem",
    fontFamily: "'Inter', sans-serif",
    fontFamilyButtons: "'Inter', sans-serif",
    fontSize: "14px",
  },
  elements: {
    rootBox: "w-full",
    cardBox: "rounded-xl w-full overflow-hidden shadow-2xl border border-white/10 backdrop-blur-md",
    card: "!shadow-none !border-0 !bg-transparent !rounded-none",
    footer: "!shadow-none !border-0 !bg-transparent !rounded-none",
    headerTitle: { color: "#f1f5f9" },
    headerSubtitle: { color: "#94a3b8" },
    socialButtonsBlockButtonText: { color: "#f1f5f9" },
    formFieldLabel: { color: "#cbd5e1" },
    footerActionLink: { color: "#60a5fa" },
    footerActionText: { color: "#94a3b8" },
    dividerText: { color: "#64748b" },
    identityPreviewEditButton: { color: "#60a5fa" },
    formFieldSuccessText: { color: "#34d399" },
    alertText: { color: "#fca5a5" },
    logoBox: "h-12 w-auto mx-auto mb-4",
    logoImage: "h-12 w-auto",
    socialButtonsBlockButton: "border border-white/10 bg-white/5 hover:bg-white/10",
    socialButtonsBlockButton__google: { display: "none" },
    formButtonPrimary: "bg-blue-600 hover:bg-blue-500 text-white",
    formFieldInput: "border border-white/15 bg-white/8 text-white placeholder:text-slate-500 focus:border-blue-400",
    footerAction: { display: "none" },
    dividerLine: { background: "rgba(255,255,255,0.1)" },
    dividerRow: { display: "none" },
    badge: { display: "none" },
    alert: { background: "rgba(127,29,29,0.35)", border: "1px solid rgba(239,68,68,0.2)" },
    otpCodeFieldInput: { borderColor: "rgba(255,255,255,0.15)", background: "rgba(255,255,255,0.07)", color: "#f1f5f9" },
    formFieldRow: "mb-4",
    main: "p-6",
  },
};

/**
 * Wires the Clerk session JWT into every API call made via customFetch.
 * In development, Clerk sets its __session cookie on its own domain (not
 * the app's domain), so the cookie is never sent to the API server.
 * Attaching the short-lived JWT as an Authorization: Bearer header is the
 * correct cross-origin solution — the backend clerkMiddleware validates it
 * using CLERK_SECRET_KEY regardless of environment.
 */
function ClerkTokenSetup() {
  const { getToken } = useAuth();
  useEffect(() => {
    setAuthTokenGetter(getToken);
    return () => { setAuthTokenGetter(null); };
  }, [getToken]);

  // Clerk renders a "Development mode" badge in dev key environments.
  // Hide it via a MutationObserver — walk up from the text node until we
  // reach an ancestor whose sibling elements contain actual form content,
  // then hide that ancestor (the badge container).
  useEffect(() => {
    function hideClerkDevBadge() {
      document.querySelectorAll<HTMLElement>("[class*='cl-']").forEach((el) => {
        if (el.textContent?.trim() !== "Development mode") return;
        // Walk up and hide the first ancestor that has no form-content siblings
        let node: HTMLElement | null = el;
        for (let i = 0; i < 8 && node && node !== document.body; i++) {
          const parent: HTMLElement | null = node.parentElement;
          if (!parent || parent === document.body) {
            node.style.setProperty("display", "none", "important");
            return;
          }
          // If this node has siblings containing inputs or buttons, we've
          // gone too high — hide the node itself at this level and stop.
          const siblings = Array.from(parent.children) as HTMLElement[];
          const hasSiblingContent = siblings.some(
            (s) => s !== node && (s.querySelector("input,button,form") !== null),
          );
          if (hasSiblingContent) {
            node.style.setProperty("display", "none", "important");
            return;
          }
          node = parent;
        }
        if (node && node !== document.body) {
          node.style.setProperty("display", "none", "important");
        }
      });
    }
    hideClerkDevBadge();
    const observer = new MutationObserver(hideClerkDevBadge);
    observer.observe(document.body, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, []);

  return null;
}

function SignInPage() {
  const [, setLocation] = useLocation();
  const [companyName, setCompanyName] = useState<string | null>(null);
  const [companyCode, setCompanyCode] = useState<string | null>(null);
  const [companyChecked, setCompanyChecked] = useState(false);

  // The pre-login flow always lands here with `?code=XXX`. Validate the
  // code (so we don't let the user sign in toward a tenant that doesn't
  // exist) and persist it to localStorage so customFetch attaches the
  // `X-Company-Code` header to every authed request.
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const urlCode = params.get("code")?.trim().toUpperCase() ?? "";
    const storedCode = (() => {
      try { return window.localStorage.getItem("portalCompanyCode"); } catch { return null; }
    })();
    const code = urlCode || storedCode;

    if (!code) {
      setLocation("/", { replace: true });
      return;
    }

    let cancelled = false;
    lookupCompanyByCode({ code })
      .then((r) => {
        if (cancelled) return;
        try { window.localStorage.setItem("portalCompanyCode", code); } catch { /* ignore */ }
        setCompanyName(r.name);
        setCompanyCode(code);
        setCompanyChecked(true);
      })
      .catch(() => {
        if (cancelled) return;
        try { window.localStorage.removeItem("portalCompanyCode"); } catch { /* ignore */ }
        setLocation("/", { replace: true });
      });
    return () => {
      cancelled = true;
    };
  }, [setLocation]);

  if (!companyChecked) return null;

  return (
    <div
      className="flex min-h-[100dvh] flex-col items-center justify-center gap-6 bg-cover bg-center bg-no-repeat px-4 py-8"
      style={{ backgroundImage: `url('${import.meta.env.BASE_URL}bg-tech.png')` }}
    >
      <div className="fixed inset-0 bg-black/40 pointer-events-none" />
      <div className="relative w-full max-w-md">
        <Button
          variant="ghost"
          size="sm"
          className="text-slate-300 hover:text-white hover:bg-slate-700"
          onClick={() => setLocation("/", { replace: true })}
        >
          ← Back
        </Button>
      </div>
      {companyName && (
        <div className="text-sm text-slate-300" data-testid="text-signing-into">
          Signing in to <span className="font-semibold text-white">{companyName}</span>
        </div>
      )}
      {/* Primary SSO section */}
      <div className="relative w-full max-w-md flex flex-col items-center">
        <SignIn
          routing="path"
          path={`${basePath}/sign-in`}
          signUpUrl={`${basePath}/sign-up`}
          fallbackRedirectUrl={`${basePath}/portal`}
          forceRedirectUrl={undefined}
        />
        {companyCode && (
          <div className="mt-3 flex items-center gap-1.5 text-xs text-slate-400">
            <ShieldCheck className="h-3.5 w-3.5 text-emerald-400 shrink-0" />
            <span>Recommended · Sign in with your company account or Google</span>
          </div>
        )}
      </div>

      {/* Secondary portal-only section */}
      {companyCode && (
        <div className="relative w-full max-w-md">
          <div className="flex items-center gap-3 mb-5">
            <div className="flex-1 h-px bg-white/10" />
            <div className="flex items-center gap-1.5 px-3 py-1 rounded-full border border-white/10 bg-white/5">
              <Lock className="h-3 w-3 text-slate-500" />
              <span className="text-xs text-slate-500 whitespace-nowrap">Portal-only access</span>
            </div>
            <div className="flex-1 h-px bg-white/10" />
          </div>
          <div className="rounded-xl bg-slate-900/70 backdrop-blur-sm border border-slate-700/70 p-5">
            <p className="text-xs font-semibold text-slate-400 uppercase tracking-wider mb-1">
              No SSO account?
            </p>
            <p className="text-sm text-slate-400 mb-4">
              Sign in with your email and password — for accounts without company SSO.
            </p>
            <TempPasswordSignIn
              companyCode={companyCode}
              onSuccess={() => {
                queryClient.clear();
                setLocation("/portal");
              }}
            />
          </div>
        </div>
      )}
    </div>
  );
}

function SignUpPage() {
  const [, setLocation] = useLocation();
  const [companyName, setCompanyName] = useState<string | null>(null);
  const [companyChecked, setCompanyChecked] = useState(false);

  // Sign-up is only reachable from the company-code flow OR from a Clerk
  // invitation link (which carries `__clerk_ticket` plus our own `code`).
  // Mirror SignInPage: validate the company code and persist it so customFetch
  // attaches `X-Company-Code` after the new account is created.
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const urlCode = params.get("code")?.trim().toUpperCase() ?? "";
    const storedCode = (() => {
      try { return window.localStorage.getItem("portalCompanyCode"); } catch { return null; }
    })();
    const code = urlCode || storedCode;

    if (!code) {
      setLocation("/", { replace: true });
      return;
    }

    let cancelled = false;
    lookupCompanyByCode({ code })
      .then((r) => {
        if (cancelled) return;
        try { window.localStorage.setItem("portalCompanyCode", code); } catch { /* ignore */ }
        setCompanyName(r.name);
        setCompanyChecked(true);
      })
      .catch(() => {
        if (cancelled) return;
        try { window.localStorage.removeItem("portalCompanyCode"); } catch { /* ignore */ }
        setLocation("/", { replace: true });
      });
    return () => {
      cancelled = true;
    };
  }, [setLocation]);

  if (!companyChecked) return null;

  return (
    <div
      className="flex min-h-[100dvh] flex-col items-center justify-center gap-6 bg-cover bg-center bg-no-repeat px-4 py-8"
      style={{ backgroundImage: `url('${import.meta.env.BASE_URL}bg-tech.png')` }}
    >
      <div className="fixed inset-0 bg-black/40 pointer-events-none" />
      <div className="relative w-full max-w-md">
        <Button
          variant="ghost"
          size="sm"
          className="text-slate-300 hover:text-white hover:bg-slate-700"
          onClick={() => setLocation("/", { replace: true })}
        >
          ← Back
        </Button>
      </div>
      {companyName && (
        <div className="text-sm text-slate-300" data-testid="text-signing-up-into">
          Creating your account in <span className="font-semibold text-white">{companyName}</span>
        </div>
      )}
      <SignUp
        routing="path"
        path={`${basePath}/sign-up`}
        signInUrl={`${basePath}/sign-in`}
        fallbackRedirectUrl={`${basePath}/portal`}
        forceRedirectUrl={undefined}
      />
    </div>
  );
}

function HomeRedirect() {
  const { isLoaded, isSignedIn } = useUser();
  // Only probe for a portal_session when Clerk is loaded and not signed in,
  // to avoid unnecessary 401s for Clerk-authenticated users.
  // Use isPending (not isLoading) so we hold the null render from the moment
  // `enabled` flips to true through the full first fetch, preventing a flash
  // of <Landing /> before the session check resolves.
  const { data: session, isPending: sessionPending } = useGetSession({
    query: { enabled: isLoaded && !isSignedIn },
  });
  const [, setLocation] = useLocation();

  useEffect(() => {
    if (isLoaded && isSignedIn) {
      setLocation("/portal", { replace: true });
    } else if (isLoaded && !isSignedIn && !sessionPending && session?.user) {
      setLocation("/portal", { replace: true });
    }
  }, [isLoaded, isSignedIn, sessionPending, session, setLocation]);

  if (!isLoaded || (!isSignedIn && sessionPending)) return null;
  if (isSignedIn || session?.user) return null;

  return <Landing />;
}

function MyProfileRedirect() {
  const { data: session, isLoading } = useGetSession();
  if (isLoading) {
    return (
      <div
        className="flex items-center justify-center py-16 text-sm text-muted-foreground"
        role="status"
        aria-live="polite"
        data-testid="status-profile-redirect-loading"
      >
        <span className="inline-block h-4 w-4 mr-2 rounded-full border-2 border-current border-t-transparent animate-spin" />
        Loading your profile…
      </div>
    );
  }
  if (!session?.user?.id) return <Redirect to="/sign-in" />;
  return <Redirect to={`/users/${session.user.id}`} />;
}

/**
 * Mounts the activity-screenshot capture loop. Lives inside ProtectedRoute
 * (i.e. only when signed in) so the queries it makes always have credentials
 * available. The visible indicator + acknowledgement modal are rendered
 * inline next to TimeClockWidget by `Layout` — that's where the spec wants
 * them so the user associates the badge with their active shift.
 */
function ActivityMonitoringMount() {
  useActivityCapture();
  return null;
}

function ProtectedRoute({ component: Component }: { component: React.ComponentType<any> }) {
  const { isLoaded, isSignedIn } = useUser();
  const { getToken } = useAuth();
  // Wait for Clerk to mint a JWT before mounting Layout. `useUser().isSignedIn`
  // can flip to `true` from a cached session before `getToken()` is able to
  // return a non-null bearer token. If we mount Layout too early, its first
  // wave of API calls fires without an Authorization header, the backend 401s,
  // and the unauthorized handler bounces the user back to the landing page.
  // Polling getToken() until it resolves to a token closes that race.
  const [tokenReady, setTokenReady] = useState(false);
  useEffect(() => {
    if (!isLoaded || !isSignedIn) {
      setTokenReady(false);
      return;
    }
    let cancelled = false;
    let attempts = 0;
    const tick = async () => {
      while (!cancelled && attempts < 40) {
        attempts += 1;
        try {
          const t = await getToken();
          if (!cancelled && t) {
            setTokenReady(true);
            return;
          }
        } catch {
          // ignore; will retry below
        }
        await new Promise((r) => setTimeout(r, 100));
      }
      if (!cancelled) {
        // Give up after ~4s; allow Layout to mount so the user at least sees
        // the UI rather than a blank screen indefinitely.
        setTokenReady(true);
      }
    };
    void tick();
    return () => {
      cancelled = true;
    };
  }, [isLoaded, isSignedIn, getToken]);

  // Only check the portal session when Clerk has loaded and says "not signed in".
  // Enabling this query for Clerk-authenticated users causes a race: the first
  // GET /api/session fires before the Clerk JWT is attached, returns 401, and the
  // module-level _unauthorizedHandler (set by Layout) signs the user back out.
  const { data: session, isPending: sessionPending } = useGetSession({
    query: { enabled: isLoaded && !isSignedIn },
  });

  if (!isLoaded) return null;
  if (isSignedIn) {
    if (!tokenReady) return null;
    return (
      <Layout>
        <Component />
        <ActivityMonitoringMount />
      </Layout>
    );
  }
  // Clerk not signed in — check for portal_session cookie auth (temp-password login).
  // Use isPending (not isLoading) to cover the brief window between the `enabled` flag
  // flipping true and the first fetch actually starting (where isLoading would be false
  // but data is still undefined, causing a spurious redirect to /sign-in).
  if (sessionPending) return null;
  if (!session?.user) return <Redirect to="/sign-in" />;

  // Force password-change screen before the user can access any protected page.
  if (session.user.mustChangePassword) return <SetPasswordPage />;

  return (
    <Layout>
      <Component />
      <ActivityMonitoringMount />
    </Layout>
  );
}

function ClerkProviderWithRoutes() {
  const [, setLocation] = useLocation();

  return (
    <ClerkProvider
      publishableKey={clerkPubKey}
      proxyUrl={clerkProxyUrl}
      appearance={clerkAppearance}
      signInFallbackRedirectUrl={`${basePath}/portal`}
      signUpFallbackRedirectUrl={`${basePath}/portal`}
      localization={{
        signIn: {
          start: {
            title: "IT Portal Login",
            subtitle: "Sign in to access your workspace",
          },
        },
      }}
      routerPush={(to) => setLocation(stripBase(to))}
      routerReplace={(to) => setLocation(stripBase(to), { replace: true })}
    >
      <ClerkTokenSetup />
      <QueryClientProvider client={queryClient}>
        <DateTimeFormatProvider>
        <NotificationsRealtimeProvider>
        <Switch>
          <Route path="/" component={HomeRedirect} />
          <Route path="/create-company" component={CreateCompany} />
          <Route path="/sign-in/*?" component={SignInPage} />
          <Route path="/sign-up/*?" component={SignUpPage} />

          {/* Protected Routes */}
          <Route path="/portal" component={() => <ProtectedRoute component={Portal} />} />
          <Route path="/tickets" component={() => <ProtectedRoute component={Tickets} />} />
          <Route path="/tickets/:id" component={() => <ProtectedRoute component={TicketDetail} />} />
          <Route path="/clients" component={() => <ProtectedRoute component={Clients} />} />
          <Route path="/clients/:id" component={() => <ProtectedRoute component={ClientDetail} />} />
          <Route path="/tasks" component={() => <ProtectedRoute component={Tasks} />} />
          <Route path="/announcements" component={() => <ProtectedRoute component={Announcements} />} />
          <Route path="/announcements/:id" component={() => <ProtectedRoute component={Announcements} />} />
          <Route path="/sops" component={() => <ProtectedRoute component={SOPs} />} />
          <Route path="/sops/:id" component={() => <ProtectedRoute component={SOPs} />} />
          <Route path="/assets" component={() => <ProtectedRoute component={Assets} />} />
          <Route path="/notifications" component={() => <ProtectedRoute component={Notifications} />} />
          <Route path="/notifications/preferences" component={() => <ProtectedRoute component={NotificationPreferences} />} />
          <Route path="/pto" component={() => <ProtectedRoute component={PTO} />} />
          <Route path="/schedule" component={() => <ProtectedRoute component={Schedule} />} />
          <Route path="/checklists" component={() => <ProtectedRoute component={Checklists} />} />
          <Route path="/activity" component={() => <ProtectedRoute component={Activity} />} />
          <Route path="/reports" component={() => <ProtectedRoute component={Reports} />} />
          <Route path="/team" component={() => <ProtectedRoute component={Team} />} />
          <Route path="/leaderboards" component={() => <ProtectedRoute component={Leaderboards} />} />
          <Route path="/admin" component={() => <ProtectedRoute component={Admin} />} />
          <Route path="/admin/people" component={() => <ProtectedRoute component={AdminPeoplePage} />} />
          <Route path="/admin/time" component={() => <ProtectedRoute component={AdminTimePage} />} />
          <Route path="/admin/screenshots" component={() => <ProtectedRoute component={AdminScreenshotsPage} />} />
          <Route path="/admin/tickets" component={() => <ProtectedRoute component={AdminTicketsPage} />} />
          <Route path="/admin/permissions" component={() => <ProtectedRoute component={AdminPermissionsPage} />} />
          <Route path="/admin/checklists" component={() => <ProtectedRoute component={AdminChecklistsPage} />} />
          <Route path="/admin/profiles" component={() => <ProtectedRoute component={AdminProfilesPage} />} />
          <Route path="/admin/badges" component={() => <ProtectedRoute component={AdminBadgesPage} />} />
          <Route path="/admin/leaderboards" component={() => <ProtectedRoute component={AdminLeaderboardsPage} />} />
          <Route path="/admin/impersonation" component={() => <ProtectedRoute component={AdminImpersonationPage} />} />
          <Route path="/admin/system" component={() => <ProtectedRoute component={AdminSystemPage} />} />
          <Route path="/profile" component={() => <ProtectedRoute component={MyProfileRedirect} />} />
          <Route path="/users/:userId" component={() => <ProtectedRoute component={PublicProfilePage} />} />
          <Route path="/search" component={() => <ProtectedRoute component={Search} />} />
          <Route path="/global/companies" component={() => <ProtectedRoute component={GlobalCompaniesPage} />} />
          <Route path="/global/audit" component={() => <ProtectedRoute component={GlobalAuditPage} />} />

          <Route component={NotFound} />
        </Switch>
        <Toaster />
        </NotificationsRealtimeProvider>
        </DateTimeFormatProvider>
      </QueryClientProvider>
    </ClerkProvider>
  );
}

function App() {
  return (
    <ThemeProvider>
      <WouterRouter base={basePath}>
        <ClerkProviderWithRoutes />
      </WouterRouter>
    </ThemeProvider>
  );
}

export default App;
