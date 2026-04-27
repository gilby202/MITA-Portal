import { Link, useLocation } from "wouter";
import { useUser, useClerk } from "@clerk/react";
import { 
  LayoutDashboard, 
  Ticket, 
  Users, 
  CheckSquare, 
  Megaphone, 
  FileText, 
  Monitor, 
  Bell, 
  Calendar,
  CalendarOff, 
  ListChecks, 
  Activity, 
  BarChart3, 
  ShieldAlert, 
  Search,
  Menu,
  LogOut,
  X,
  UserCheck,
  Volume2,
  VolumeX,
  Trophy,
} from "lucide-react";
import { useState, useEffect } from "react";
import {
  useNotificationSound,
  isNotificationSoundMuted,
  setNotificationSoundMuted,
} from "@/hooks/use-notification-sound";
import { Button } from "@/components/ui/button";
import { ThemeToggle } from "@/components/theme-toggle";
import { TimeClockWidget } from "@/components/time-clock-widget";
import { ActivityCheckModal } from "@/components/activity-check-modal";
import { ScheduleBanner } from "@/components/schedule-banner";
import { getGetSessionQueryKey, useGetBranding, useGetSession, useGetUnreadNotificationCount, setUnauthorizedHandler } from "@workspace/api-client-react";
import { ActiveTicketBadge } from "@/components/active-ticket-badge";
import { NotificationsBell } from "@/components/notifications-bell";
import { queryClient } from "@/lib/queryClient";
import { useInactivityLogout } from "@/hooks/use-inactivity-logout";
import { useLogout } from "@/hooks/use-logout";
import { useActivityTracker } from "@/hooks/use-activity-tracker";
import { useCanPermission } from "@/hooks/use-can-permission";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { UserAvatar } from "@/components/user-avatar";

const navigation = [
  { name: "Dashboard", href: "/portal", icon: LayoutDashboard },
  { name: "Tickets", href: "/tickets", icon: Ticket },
  { name: "Team", href: "/team", icon: UserCheck },
  { name: "Clients", href: "/clients", icon: Users },
  { name: "Tasks", href: "/tasks", icon: CheckSquare },
  { name: "Schedule", href: "/schedule", icon: Calendar },
  { name: "Announcements", href: "/announcements", icon: Megaphone },
  { name: "SOPs", href: "/sops", icon: FileText },
  { name: "Assets", href: "/assets", icon: Monitor },
  { name: "Notifications", href: "/notifications", icon: Bell },
  { name: "PTO", href: "/pto", icon: CalendarOff },
  { name: "Checklists", href: "/checklists", icon: ListChecks },
  { name: "Activity", href: "/activity", icon: Activity },
  { name: "Reports", href: "/reports", icon: BarChart3 },
];

// Permission-gated nav entries. Each item is shown only when the current user
// has the listed (feature, action) permission via the foundation permission
// system, so disabling the feature or removing a role's access also hides it
// from the sidebar.
const gatedNavigation = [
  { name: "Leaderboards", href: "/leaderboards", icon: Trophy, feature: "leaderboards", action: "view" },
] as const;

const ADMIN_LABEL: Record<string, string> = {
  super_admin: "Super Admin",
  admin: "Admin",
  manager: "Manager",
};

export function Layout({ children }: { children: React.ReactNode }) {
  const [location, setLocation] = useLocation();
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const { user } = useUser();
  const { signOut } = useClerk();
  const logout = useLogout();
  const { data: session } = useGetSession();
  const { data: branding } = useGetBranding();
  const { data: unreadData } = useGetUnreadNotificationCount({
    query: {
      refetchOnWindowFocus: true,
      refetchOnMount: true,
      refetchInterval: 30_000,
      staleTime: 10_000,
    },
  });
  const unreadCount = unreadData?.count ?? 0;
  const unreadLabel = unreadCount > 99 ? "99+" : String(unreadCount);

  useNotificationSound(unreadData?.count);
  const [soundMuted, setSoundMuted] = useState<boolean>(() => isNotificationSoundMuted());
  const toggleSound = () => {
    const next = !soundMuted;
    setSoundMuted(next);
    setNotificationSoundMuted(next);
  };

  useInactivityLogout();
  useActivityTracker();
  // Permission gates for nav items — keep at the top level so hook order is
  // stable across renders. Each gated nav entry below maps to one of these.
  const canViewLeaderboards = useCanPermission("leaderboards", "view");

  useEffect(() => {
    setUnauthorizedHandler(() => {
      signOut(() => setLocation("/"));
    });
    return () => setUnauthorizedHandler(null);
  }, [signOut, setLocation]);

  // Auto-close the mobile drawer when the viewport reaches the desktop
  // breakpoint, so the sidebarOpen state doesn't linger after a resize and
  // accidentally lock the body scroll on desktop.
  useEffect(() => {
    if (typeof window === "undefined" || !window.matchMedia) return;
    const mql = window.matchMedia("(min-width: 1024px)");
    const handler = (e: MediaQueryListEvent | MediaQueryList) => {
      if (e.matches) setSidebarOpen(false);
    };
    handler(mql);
    mql.addEventListener("change", handler);
    return () => mql.removeEventListener("change", handler);
  }, []);

  // Lock the page scroll while the mobile drawer is open so the page underneath
  // doesn't scroll behind the sheet on phones. Only apply below the desktop
  // breakpoint -- the auto-close effect above will close the drawer on lg+,
  // but this guard prevents any race where sidebarOpen briefly stays true.
  useEffect(() => {
    if (!sidebarOpen) return;
    if (typeof window !== "undefined" && window.matchMedia &&
        window.matchMedia("(min-width: 1024px)").matches) {
      return;
    }
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = prev;
    };
  }, [sidebarOpen]);

  const handleSignOut = () => {
    logout(() => setLocation("/"));
  };

  const handleDemoSwitch = (userId: string) => {
    window.localStorage.setItem("portalDemoUserId", userId);
    queryClient.invalidateQueries({ queryKey: getGetSessionQueryKey() });
    window.location.reload();
  };

  return (
    <div className="flex h-screen bg-gray-50 dark:bg-gray-900 overflow-hidden">
      {/* Mobile sidebar overlay */}
      {sidebarOpen && (
        <div 
          className="fixed inset-0 z-40 bg-black/50 lg:hidden"
          onClick={() => setSidebarOpen(false)}
        />
      )}

      {/* Sidebar */}
      <div 
        className={`fixed inset-y-0 left-0 z-50 w-64 bg-white dark:bg-gray-950 border-r border-gray-200 dark:border-gray-800 transform transition-transform duration-200 ease-in-out lg:translate-x-0 lg:static lg:h-screen flex flex-col ${
          sidebarOpen ? "translate-x-0" : "-translate-x-full"
        }`}
      >
        <div className="h-16 flex items-center justify-between px-4 border-b border-gray-200 dark:border-gray-800">
          <Link href="/portal" className="flex items-center gap-2 font-bold text-lg text-primary">
            {branding?.logoDataUrl ? (
              <img src={branding.logoDataUrl} alt="Logo" className="h-8 w-8 rounded object-contain bg-white" />
            ) : (
              <div className="w-8 h-8 rounded bg-primary flex items-center justify-center text-primary-foreground">
                IT
              </div>
            )}
            IT Portal
          </Link>
          <button 
            className="lg:hidden text-gray-500 hover:text-gray-700"
            onClick={() => setSidebarOpen(false)}
          >
            <X size={20} />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto py-4 px-3 space-y-1">
          {(() => {
            const role = session?.user.role ?? "";
            const adminLabel = ADMIN_LABEL[role];
            const gatedAllowed: Record<string, boolean> = {
              leaderboards: canViewLeaderboards,
            };
            const visibleGated = gatedNavigation
              .filter((item) => gatedAllowed[item.feature])
              .map(({ feature: _f, action: _a, ...rest }) => rest);
            const baseItems = [...navigation, ...visibleGated];
            const allItems = adminLabel
              ? [...baseItems, { name: adminLabel, href: "/admin", icon: ShieldAlert }]
              : baseItems;
            return allItems.map((item) => {
              const isActive = location === item.href || location.startsWith(item.href + "/");
              const isNotifications = item.href === "/notifications";
              const showBadge = isNotifications && unreadCount > 0;
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  aria-label={showBadge ? `${item.name}, ${unreadCount} unread` : undefined}
                  className={`flex items-center gap-3 px-3 py-2 rounded-md text-sm font-medium transition-colors ${
                    isActive
                      ? "bg-primary/10 text-primary"
                      : "text-gray-700 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-800 hover:text-gray-900 dark:hover:text-gray-100"
                  }`}
                  onClick={() => setSidebarOpen(false)}
                  data-testid={isNotifications ? "nav-notifications" : undefined}
                >
                  <span className="relative shrink-0">
                    <item.icon size={18} className={isActive ? "text-primary" : "text-gray-500 dark:text-gray-400"} />
                    {showBadge && (
                      <span
                        aria-hidden="true"
                        className="absolute -top-1.5 -right-1.5 min-w-[16px] h-4 px-1 rounded-full bg-red-600 text-white text-[10px] font-semibold leading-4 text-center ring-2 ring-white dark:ring-gray-950"
                        data-testid="badge-unread-icon"
                      >
                        {unreadLabel}
                      </span>
                    )}
                  </span>
                  <span className="flex-1">{item.name}</span>
                  {showBadge && (
                    <span
                      aria-hidden="true"
                      className="ml-auto inline-flex items-center justify-center min-w-[20px] h-5 px-1.5 rounded-full bg-red-600 text-white text-[11px] font-semibold"
                      data-testid="badge-unread-count"
                    >
                      {unreadLabel}
                    </span>
                  )}
                </Link>
              );
            });
          })()}
        </div>

        <div className="p-4 border-t border-gray-200 dark:border-gray-800">
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button className="flex items-center gap-3 w-full p-2 rounded-md hover:bg-gray-100 dark:hover:bg-gray-800 transition-colors text-left">
                <UserAvatar
                  name={session?.user.name || user?.fullName || "User"}
                  avatarUrl={session?.user.avatarUrl ?? user?.imageUrl}
                  size="sm"
                />
                <div className="flex-1 min-w-0">
                  <p className="text-sm font-medium text-gray-900 dark:text-gray-100 truncate">
                    {session?.user.name || user?.fullName || "User"}
                  </p>
                  <p className="text-xs text-gray-500 dark:text-gray-400 truncate capitalize">
                    {session?.user.role.replace("_", " ") || "Loading..."}
                  </p>
                </div>
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-56">
              <DropdownMenuLabel>My Account</DropdownMenuLabel>
              <DropdownMenuSeparator />
              <DropdownMenuItem className="cursor-pointer" onClick={() => setLocation("/portal")}>
                Dashboard
              </DropdownMenuItem>
              {session?.demoAccounts && session.demoAccounts.length > 0 && (
                <>
                  <DropdownMenuSeparator />
                  <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">Employee Accounts</DropdownMenuLabel>
                  {session.demoAccounts.map(account => (
                    <DropdownMenuItem key={account.id} className="cursor-pointer text-xs" onClick={() => handleDemoSwitch(account.id)}>
                      Switch to {account.name} ({account.role})
                    </DropdownMenuItem>
                  ))}
                </>
              )}
              <DropdownMenuSeparator />
              <DropdownMenuItem className="cursor-pointer text-red-600 focus:text-red-600" onClick={handleSignOut}>
                <LogOut className="mr-2 h-4 w-4" />
                Sign out
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>

      {/* Main content */}
      <div className="flex-1 flex flex-col min-w-0">
        <header className="h-16 flex items-center justify-between gap-2 px-3 sm:px-6 lg:px-8 bg-white dark:bg-gray-950 border-b border-gray-200 dark:border-gray-800">
          <div className="flex items-center gap-2 sm:gap-4 lg:hidden min-w-0">
            <button
              className="text-gray-500 hover:text-gray-700 shrink-0 p-1 -ml-1"
              onClick={() => setSidebarOpen(true)}
              aria-label="Open navigation menu"
            >
              <Menu size={24} />
            </button>
            {branding?.logoDataUrl && (
              <img src={branding.logoDataUrl} alt="Logo" className="h-7 w-7 rounded object-contain shrink-0" />
            )}
            <span className="font-bold text-base sm:text-lg text-primary truncate">IT Portal</span>
          </div>

          <div className="flex-1 lg:flex-none flex items-center justify-end lg:justify-center min-w-0">
            <ActiveTicketBadge />
          </div>

          <div className="flex items-center gap-1 sm:gap-3 shrink-0">
            <TimeClockWidget />
            <NotificationsBell />
            <Button
              variant="ghost"
              size="icon"
              onClick={toggleSound}
              aria-label={soundMuted ? "Unmute notification sounds" : "Mute notification sounds"}
              title={soundMuted ? "Unmute notification sounds" : "Mute notification sounds"}
              data-testid="button-toggle-notification-sound"
              className="hidden sm:inline-flex"
            >
              {soundMuted ? <VolumeX className="h-5 w-5" /> : <Volume2 className="h-5 w-5" />}
            </Button>
            <ThemeToggle />
            <Button variant="outline" size="sm" className="hidden md:flex" onClick={() => setLocation("/search")}>
              <Search className="mr-2 h-4 w-4" />
              Search...
              <kbd className="ml-2 pointer-events-none inline-flex h-5 select-none items-center gap-1 rounded border bg-muted px-1.5 font-mono text-[10px] font-medium text-muted-foreground opacity-100">
                <span className="text-xs">⌘</span>K
              </kbd>
            </Button>
            <Button variant="ghost" size="icon" className="md:hidden" onClick={() => setLocation("/search")} aria-label="Search">
              <Search className="h-5 w-5" />
            </Button>
          </div>
        </header>

        <ScheduleBanner />

        <main className="flex-1 overflow-y-auto bg-gray-50 dark:bg-gray-900 p-3 sm:p-6 lg:p-8">
          <div className="mx-auto w-full max-w-[1400px]">
            {children}
          </div>
        </main>
      </div>
      <ActivityCheckModal />
    </div>
  );
}
