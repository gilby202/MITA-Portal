import { useEffect, useRef, useSyncExternalStore } from "react";
import { ClerkProvider, SignIn, SignUp, useClerk, useUser } from "@clerk/react";
import DemoSignIn from "@/pages/demo-sign-in";
import { Switch, Route, useLocation, Router as WouterRouter, Redirect } from "wouter";
import { QueryClientProvider, useQueryClient } from "@tanstack/react-query";
import { queryClient } from "@/lib/queryClient";
import { Toaster } from "@/components/ui/toaster";
import { ThemeProvider } from "@/components/theme-provider";

import { Layout } from "@/components/layout";
import { NotificationsRealtimeProvider } from "@/components/notifications-realtime-provider";
import Home from "@/pages/home";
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
import PublicProfilePage from "@/pages/users/profile";
import { useGetSession } from "@workspace/api-client-react";
import Search from "@/pages/search";
import NotFound from "@/pages/not-found";

const isDemoMode = import.meta.env.VITE_DEMO_MODE === "true";
const clerkPubKey = import.meta.env.VITE_CLERK_PUBLISHABLE_KEY;
const clerkProxyUrl = import.meta.env.VITE_CLERK_PROXY_URL;
const basePath = import.meta.env.BASE_URL.replace(/\/$/, "");

function stripBase(path: string): string {
  return basePath && path.startsWith(basePath)
    ? path.slice(basePath.length) || "/"
    : path;
}

if (!clerkPubKey && !isDemoMode) {
  throw new Error("Missing VITE_CLERK_PUBLISHABLE_KEY in .env file");
}

const clerkAppearance = {
  options: {
    logoPlacement: "inside" as const,
    logoLinkUrl: basePath || "/",
    logoImageUrl: `${window.location.origin}${basePath}/logo.svg`,
  },
  variables: {
    colorPrimary: "hsl(221, 83%, 53%)",
    colorBackground: "hsl(0, 0%, 100%)",
    colorInputBackground: "hsl(214, 32%, 91%)",
    colorText: "hsl(222, 47%, 11%)",
    colorTextSecondary: "hsl(215.4, 16.3%, 46.9%)",
    colorInputText: "hsl(222, 47%, 11%)",
    colorNeutral: "hsl(214, 32%, 91%)",
    borderRadius: "0.375rem",
    fontFamily: "'Inter', sans-serif",
    fontFamilyButtons: "'Inter', sans-serif",
    fontSize: "14px",
  },
  elements: {
    rootBox: "w-full",
    cardBox: "rounded-lg w-full overflow-hidden shadow-lg border border-gray-200",
    card: "!shadow-none !border-0 !bg-transparent !rounded-none",
    footer: "!shadow-none !border-0 !bg-transparent !rounded-none",
    headerTitle: { color: "hsl(222, 47%, 11%)" },
    headerSubtitle: { color: "hsl(215.4, 16.3%, 46.9%)" },
    socialButtonsBlockButtonText: { color: "hsl(222, 47%, 11%)" },
    formFieldLabel: { color: "hsl(222, 47%, 11%)" },
    footerActionLink: { color: "hsl(221, 83%, 53%)" },
    footerActionText: { color: "hsl(215.4, 16.3%, 46.9%)" },
    dividerText: { color: "hsl(215.4, 16.3%, 46.9%)" },
    identityPreviewEditButton: { color: "hsl(221, 83%, 53%)" },
    formFieldSuccessText: { color: "hsl(160, 60%, 45%)" },
    alertText: { color: "hsl(0, 84.2%, 60.2%)" },
    logoBox: "h-12 w-auto mx-auto mb-4",
    logoImage: "h-12 w-auto",
    socialButtonsBlockButton: "border border-gray-200 hover:bg-gray-50",
    formButtonPrimary: "bg-primary hover:bg-primary/90 text-white",
    formFieldInput: "border-gray-200 bg-white",
    footerAction: "bg-gray-50 py-4 px-6 border-t border-gray-200 text-center",
    dividerLine: "bg-gray-200",
    alert: "bg-red-50 border-red-200",
    otpCodeFieldInput: "border-gray-200 bg-white",
    formFieldRow: "mb-4",
    main: "p-6",
  },
};

function SignInPage() {
  if (isDemoMode) {
    // Demo mode: no Clerk UI, no passwords — pick a seeded portal user.
    return <DemoSignIn />;
  }
  return (
    <div className="flex min-h-[100dvh] items-center justify-center bg-gray-50 px-4">
      <SignIn
        routing="path"
        path={`${basePath}/sign-in`}
        signUpUrl={`${basePath}/sign-up`}
        fallbackRedirectUrl={`${basePath}/portal`}
        forceRedirectUrl={undefined}
      />
    </div>
  );
}

// Subscribe to localStorage changes for the demo user ID so auth state stays
// reactive across tabs and after picker selection.
// These helpers are only active when VITE_DEMO_MODE=true; in production they
// are no-ops so a crafted localStorage entry cannot bypass Clerk auth.
function subscribeDemoUser(callback: () => void) {
  if (!isDemoMode) return () => {};
  const handler = (e: StorageEvent) => {
    if (e.key === "portalDemoUserId" || e.key === null) callback();
  };
  window.addEventListener("storage", handler);
  return () => window.removeEventListener("storage", handler);
}
function getDemoUserId(): string | null {
  if (!isDemoMode) return null;
  try { return window.localStorage.getItem("portalDemoUserId"); } catch { return null; }
}
function useDemoUserId(): string | null {
  return useSyncExternalStore(subscribeDemoUser, getDemoUserId, () => null);
}

function SignUpPage() {
  // To update login providers, app branding, or OAuth settings use the Auth
  // pane in the workspace toolbar. More information can be found in the Replit docs.
  return (
    <div className="flex min-h-[100dvh] items-center justify-center bg-gray-50 px-4">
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
  const demoUserId = useDemoUserId();
  const [, setLocation] = useLocation();

  useEffect(() => {
    if ((isLoaded && isSignedIn) || demoUserId) {
      setLocation("/portal", { replace: true });
    }
  }, [isLoaded, isSignedIn, demoUserId, setLocation]);

  if (!isLoaded && !demoUserId) return null;
  if (isSignedIn || demoUserId) return null;

  // Demo mode: skip the marketing home and go straight to the user picker.
  return <Redirect to="/sign-in" />;
}

// Old `/profile` route is now an alias that resolves the current user and
// forwards to the unified `/users/:userId` profile page (which knows how to
// render the self-only Work tab and editing affordances).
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

function ProtectedRoute({ component: Component }: { component: React.ComponentType<any> }) {
  const { isLoaded, isSignedIn } = useUser();
  const demoUserId = useDemoUserId();

  if (!isLoaded && !demoUserId) return null;
  if (!isSignedIn && !demoUserId) return <Redirect to="/sign-in" />;

  return (
    <Layout>
      <Component />
    </Layout>
  );
}

function ClerkQueryClientCacheInvalidator() {
  const { addListener } = useClerk();
  const queryClient = useQueryClient();
  const prevUserIdRef = useRef<string | null | undefined>(undefined);

  useEffect(() => {
    const unsubscribe = addListener(({ user }) => {
      const userId = user?.id ?? null;
      const prevId = prevUserIdRef.current;

      if (prevId !== undefined && prevId !== userId) {
        queryClient.clear();
        // Only clear the demo user when a Clerk user freshly signs in
        // (transition from signed-out → signed-in). On page load the Clerk
        // listener fires with the already-signed-in user, but prevId is still
        // `undefined` so we skip this branch — preserving any demo account
        // the user intentionally switched to via the in-app switcher.
        if (!prevId && userId) {
          window.localStorage.removeItem("portalDemoUserId");
        }
      }

      prevUserIdRef.current = userId;
    });
    return unsubscribe;
  }, [addListener, queryClient]);

  return null;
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
      <QueryClientProvider client={queryClient}>
        <ClerkQueryClientCacheInvalidator />
        <NotificationsRealtimeProvider />
        <Switch>
          <Route path="/" component={HomeRedirect} />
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
          <Route path="/sops" component={() => <ProtectedRoute component={SOPs} />} />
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
          <Route path="/profile" component={() => <ProtectedRoute component={MyProfileRedirect} />} />
          <Route path="/users/:userId" component={() => <ProtectedRoute component={PublicProfilePage} />} />
          <Route path="/search" component={() => <ProtectedRoute component={Search} />} />

          <Route component={NotFound} />
        </Switch>
        <Toaster />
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
