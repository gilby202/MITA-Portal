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
  Menu,
  LogOut,
  X,
  UserCheck,
  Volume2,
  VolumeX,
  Trophy,
  UserCog,
  ArrowLeftRight,
  Globe,
  ClipboardList,
  Building2,
  ChevronDown,
  Clock,
  Camera,
  Zap,
  LockKeyhole,
  IdCard,
  Award,
  Eye,
  Settings,
  KeyRound,
  type LucideIcon,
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
import { ActivityMonitoringIndicator } from "@/components/activity-monitoring-indicator";
import { ActivityCheckModal } from "@/components/activity-check-modal";
import { ScheduleBanner } from "@/components/schedule-banner";
import { SetPermanentPasswordDialog } from "@/components/set-permanent-password-dialog";
import {
  useGetBranding,
  useGetMyCompany,
  useGetSession,
  useGetUnreadNotificationCount,
  setUnauthorizedHandler,
  useListUsers,
  useStartImpersonation,
  useStopImpersonation,
  getGetSessionQueryKey,
} from "@workspace/api-client-react";
import { ActiveTicketBadge } from "@/components/active-ticket-badge";
import { NotificationsBell } from "@/components/notifications-bell";
import { GlobalSearch } from "@/components/global-search";
import { useInactivityLogout } from "@/hooks/use-inactivity-logout";
import { useLogout } from "@/hooks/use-logout";
import { useActivityTracker } from "@/hooks/use-activity-tracker";
import { useCanPermission } from "@/hooks/use-can-permission";
import { useQueryClient } from "@tanstack/react-query";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { UserAvatar } from "@/components/user-avatar";
import { logoHeaderClass, logoSidebarClass } from "@/lib/logo-size";

type NavChild = {
  name: string;
  href: string;
  icon: LucideIcon;
  testId?: string;
};

type NavGroup = {
  id: string;
  label: string;
  children: NavChild[];
  tone?: "default" | "purple";
};

function SidebarGroup({
  group,
  expanded,
  onToggle,
  children,
}: {
  group: NavGroup;
  expanded: boolean;
  onToggle: () => void;
  children: React.ReactNode;
}) {
  const panelId = `sidebar-group-${group.id}`;
  const isPurple = group.tone === "purple";
  const headerToneClass = isPurple
    ? "text-violet-600 dark:text-violet-400 hover:text-violet-700 dark:hover:text-violet-300"
    : "text-gray-500 dark:text-gray-400 hover:text-gray-700 dark:hover:text-gray-200";
  return (
    <div className="pt-2 first:pt-0">
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={expanded}
        aria-controls={panelId}
        className={`w-full flex items-center justify-between px-3 py-1.5 text-[10px] font-semibold uppercase tracking-wider rounded-md ${headerToneClass}`}
        data-testid={`sidebar-group-toggle-${group.id}`}
      >
        <span>{group.label}</span>
        <ChevronDown
          size={14}
          className={`transition-transform ${expanded ? "" : "-rotate-90"}`}
          aria-hidden="true"
        />
      </button>
      {expanded && (
        <div id={panelId} className="space-y-1 mt-1">
          {children}
        </div>
      )}
    </div>
  );
}

export function Layout({ children }: { children: React.ReactNode }) {
  const [location, setLocation] = useLocation();
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [setPasswordOpen, setSetPasswordOpen] = useState(false);
  const { user, isSignedIn } = useUser();
  const { signOut } = useClerk();
  const logout = useLogout();
  const { data: session } = useGetSession();
  const { data: branding } = useGetBranding();
  const { data: myCompany } = useGetMyCompany();
  const companyName = myCompany?.name ?? null;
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
      // If Clerk says we're signed in but the backend returned 401, this is
      // most likely a startup race (the bearer token wasn't ready yet) or a
      // real backend lookup miss — NOT a session expiration. Aggressively
      // signing out here causes a redirect loop where the user can never
      // reach the portal. Let the user stay on the page so the failing query
      // can retry once getToken() is available, and so we can surface the
      // real error instead of bouncing back to the landing page.
      if (isSignedIn) return;
      signOut(() => setLocation("/"));
    });
    return () => setUnauthorizedHandler(null);
  }, [signOut, setLocation, isSignedIn]);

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

  const queryClient = useQueryClient();
  const isSuperAdmin = session?.user.role === "super_admin";
  const isImpersonating = Boolean(session?.impersonatedBy);
  const isGSA = Boolean(session?.user.globalSuperAdmin);
  const gsaViewingCompany = session?.gsaViewingCompany ?? null;

  // Per-user persistence of which sidebar groups are expanded. Defaults to
  // expanded on first load; the active route's group is auto-expanded
  // regardless of stored state (handled at render time).
  const userId = session?.user.id ?? null;
  const groupsStorageKey = userId ? `sidebar-groups:${userId}` : null;
  const [openGroups, setOpenGroups] = useState<Record<string, boolean>>({});
  useEffect(() => {
    if (!groupsStorageKey || typeof window === "undefined") {
      setOpenGroups({});
      return;
    }
    try {
      const raw = window.localStorage.getItem(groupsStorageKey);
      setOpenGroups(raw ? (JSON.parse(raw) as Record<string, boolean>) : {});
    } catch {
      setOpenGroups({});
    }
  }, [groupsStorageKey]);
  const toggleGroup = (id: string, isOpen: boolean) => {
    setOpenGroups((prev) => {
      const next = { ...prev, [id]: !isOpen };
      if (groupsStorageKey && typeof window !== "undefined") {
        try {
          window.localStorage.setItem(groupsStorageKey, JSON.stringify(next));
        } catch {
          /* ignore quota/disabled storage */
        }
      }
      return next;
    });
  };

  // Only fetch the user list when the real super admin is NOT impersonating
  // (during impersonation req.portalUser = target user whose role may block /admin/users).
  const { data: allUsers } = useListUsers({
    query: { enabled: isSuperAdmin && !isImpersonating, staleTime: 60_000 },
  });

  const startImpersonation = useStartImpersonation();
  const stopImpersonation = useStopImpersonation();

  const handleImpersonate = (userId: string) => {
    startImpersonation.mutate({ userId }, {
      onSuccess: () => {
        queryClient.invalidateQueries({ queryKey: getGetSessionQueryKey() });
        window.location.reload();
      },
    });
  };

  const handleExitImpersonation = () => {
    stopImpersonation.mutate(undefined, {
      onSuccess: () => {
        queryClient.invalidateQueries({ queryKey: getGetSessionQueryKey() });
        window.location.reload();
      },
    });
  };

  const handleSignOut = () => {
    logout(() => setLocation("/"));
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
          <Link href="/portal" className="flex items-center gap-2 font-bold text-lg text-primary min-w-0">
            {branding?.logoDataUrl ? (
              <img src={branding.logoDataUrl} alt="Logo" className={`${logoSidebarClass(branding?.logoSize)} rounded object-contain bg-white shrink-0`} />
            ) : (
              <div className={`${logoSidebarClass(branding?.logoSize)} rounded bg-primary flex items-center justify-center text-primary-foreground shrink-0`}>
                IT
              </div>
            )}
            <div className="flex flex-col min-w-0">
              <span className="leading-tight" title={branding?.portalTitle ?? "IT Portal"}>{branding?.portalTitle ?? "IT Portal"}</span>
              {companyName && (
                <span
                  className="text-[11px] font-normal text-muted-foreground truncate"
                  data-testid="text-company-name-sidebar"
                  title={companyName}
                >
                  {companyName}
                </span>
              )}
            </div>
          </Link>
          <button 
            className="lg:hidden text-gray-500 hover:text-gray-700"
            onClick={() => setSidebarOpen(false)}
          >
            <X size={20} />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto py-4 px-3">
          {(() => {
            const role = session?.user.role ?? "";
            const isChildVisible = (href: string): boolean => {
              switch (href) {
                case "/leaderboards":
                  return canViewLeaderboards;
                case "/global/companies":
                case "/global/audit":
                  return isGSA;
                default:
                  return true;
              }
            };
            const isSuper = role === "super_admin";
            const isAdminRole = role === "admin";
            const isManagerRole = role === "manager";
            const adminChildren: NavChild[] = (() => {
              if (isSuper) {
                return [
                  { name: "People", href: "/admin/people", icon: Users },
                  { name: "Time & Attendance", href: "/admin/time", icon: Clock },
                  { name: "Screenshots", href: "/admin/screenshots", icon: Camera },
                  { name: "Tickets", href: "/admin/tickets", icon: Zap },
                  { name: "Permissions", href: "/admin/permissions", icon: LockKeyhole },
                  { name: "Checklists", href: "/admin/checklists", icon: ListChecks },
                  { name: "Profiles", href: "/admin/profiles", icon: IdCard },
                  { name: "Badges", href: "/admin/badges", icon: Award },
                  { name: "Leaderboards", href: "/admin/leaderboards", icon: Trophy },
                  { name: "Impersonation Log", href: "/admin/impersonation", icon: Eye },
                  { name: "System", href: "/admin/system", icon: Settings },
                ];
              }
              if (isAdminRole) {
                return [
                  { name: "People", href: "/admin/people", icon: Users },
                  { name: "Time & Attendance", href: "/admin/time", icon: Clock },
                  { name: "Screenshots", href: "/admin/screenshots", icon: Camera },
                  { name: "Checklists", href: "/admin/checklists", icon: ListChecks },
                  { name: "Profiles", href: "/admin/profiles", icon: IdCard },
                  { name: "Badges", href: "/admin/badges", icon: Award },
                  { name: "System", href: "/admin/system", icon: Settings },
                ];
              }
              if (isManagerRole) {
                return [
                  { name: "Team", href: "/admin/people", icon: Users },
                  { name: "Time & Attendance", href: "/admin/time", icon: Clock },
                  { name: "Checklists", href: "/admin/checklists", icon: ListChecks },
                ];
              }
              return [];
            })();
            const groups: NavGroup[] = [
              {
                id: "workspace",
                label: "Workspace",
                children: [
                  { name: "Dashboard", href: "/portal", icon: LayoutDashboard },
                  { name: "Activity", href: "/activity", icon: Activity },
                  { name: "Notifications", href: "/notifications", icon: Bell, testId: "nav-notifications" },
                ],
              },
              {
                id: "people",
                label: "People",
                children: [
                  { name: "Team", href: "/team", icon: UserCheck },
                  { name: "Clients", href: "/clients", icon: Users },
                ],
              },
              {
                id: "work",
                label: "Work",
                children: [
                  { name: "Tickets", href: "/tickets", icon: Ticket },
                  { name: "Tasks", href: "/tasks", icon: CheckSquare },
                  { name: "Checklists", href: "/checklists", icon: ListChecks },
                  { name: "Schedule", href: "/schedule", icon: Calendar },
                  { name: "PTO", href: "/pto", icon: CalendarOff },
                ],
              },
              {
                id: "knowledge",
                label: "Knowledge",
                children: [
                  { name: "SOPs", href: "/sops", icon: FileText },
                  { name: "Announcements", href: "/announcements", icon: Megaphone },
                ],
              },
              {
                id: "operations",
                label: "Operations",
                children: [
                  { name: "Assets", href: "/assets", icon: Monitor },
                  { name: "Reports", href: "/reports", icon: BarChart3 },
                  { name: "Leaderboards", href: "/leaderboards", icon: Trophy },
                ],
              },
              {
                id: "admin",
                label: "Admin",
                children: adminChildren,
              },
              {
                id: "global-admin",
                label: "Global Admin",
                tone: "purple",
                children: [
                  { name: "Companies", href: "/global/companies", icon: Building2 },
                  { name: "Audit Log", href: "/global/audit", icon: ClipboardList },
                ],
              },
            ];
            const isItemActive = (href: string) =>
              location === href || location.startsWith(href + "/");
            const renderChild = (item: NavChild, groupTone: NavGroup["tone"]) => {
              const isActive = isItemActive(item.href);
              const isNotifications = item.href === "/notifications";
              const showBadge = isNotifications && unreadCount > 0;
              const isPurpleItem = groupTone === "purple";
              const linkClass = isPurpleItem
                ? isActive
                  ? "bg-violet-500/10 text-violet-700 dark:text-violet-300"
                  : "text-violet-700 dark:text-violet-300 hover:bg-violet-500/10 hover:text-violet-800 dark:hover:text-violet-200"
                : isActive
                  ? "bg-primary/10 text-primary"
                  : "text-gray-700 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-800 hover:text-gray-900 dark:hover:text-gray-100";
              const iconClass = isPurpleItem
                ? isActive
                  ? "text-violet-700 dark:text-violet-300"
                  : "text-violet-500 dark:text-violet-400"
                : isActive
                  ? "text-primary"
                  : "text-gray-500 dark:text-gray-400";
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  aria-label={showBadge ? `${item.name}, ${unreadCount} unread` : undefined}
                  className={`flex items-center gap-3 px-3 py-2 rounded-md text-sm font-medium transition-colors ${linkClass}`}
                  onClick={() => setSidebarOpen(false)}
                  data-testid={item.testId}
                >
                  <span className="relative shrink-0">
                    <item.icon size={18} className={iconClass} />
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
            };
            return groups.map((group) => {
              const visibleChildren = group.children.filter((c) => isChildVisible(c.href));
              if (visibleChildren.length === 0) return null;
              // Single-child groups render as a flat link instead of a
              // collapsible — there's nothing to collapse, and the group label
              // would just duplicate the child's name.
              if (visibleChildren.length === 1) {
                return (
                  <div key={group.id} className="pt-2 first:pt-0">
                    {renderChild(visibleChildren[0]!, group.tone)}
                  </div>
                );
              }
              const groupHasActive = visibleChildren.some((c) => isItemActive(c.href));
              const stored = openGroups[group.id];
              const expanded = (stored ?? true) || groupHasActive;
              return (
                <SidebarGroup
                  key={group.id}
                  group={group}
                  expanded={expanded}
                  onToggle={() => toggleGroup(group.id, expanded)}
                >
                  {visibleChildren.map((item) => renderChild(item, group.tone))}
                </SidebarGroup>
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
                  <p className="text-xs truncate capitalize text-violet-600 dark:text-violet-400 font-medium">
                    {isGSA && gsaViewingCompany
                      ? "My IT Assistance Support"
                      : session?.user.role.replace("_", " ") || "Loading..."}
                  </p>
                </div>
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-64">
              <DropdownMenuLabel>My Account</DropdownMenuLabel>
              <DropdownMenuSeparator />
              <DropdownMenuItem className="cursor-pointer" onClick={() => setLocation("/portal")}>
                Dashboard
              </DropdownMenuItem>

              {/* Exit impersonation — shown when actively impersonating someone */}
              {isImpersonating && (
                <>
                  <DropdownMenuSeparator />
                  <DropdownMenuLabel className="text-amber-700 dark:text-amber-400 text-xs font-semibold">
                    Acting as {session?.user.name}
                  </DropdownMenuLabel>
                  <DropdownMenuItem
                    className="cursor-pointer text-amber-700 dark:text-amber-400 focus:text-amber-700 focus:bg-amber-50"
                    onClick={handleExitImpersonation}
                  >
                    <ArrowLeftRight className="mr-2 h-4 w-4" />
                    Exit — return to {session?.impersonatedBy}
                  </DropdownMenuItem>
                </>
              )}

              {/* Employee / support accounts switcher — for real super_admin (not already impersonating) */}
              {isSuperAdmin && !isImpersonating && allUsers && (
                (() => {
                  const switchable = allUsers.filter(
                    (u) => u.id !== session?.user.id && u.status === "active",
                  );
                  if (switchable.length === 0) return null;
                  const sectionLabel =
                    isGSA && gsaViewingCompany
                      ? `Support — ${gsaViewingCompany.name}`
                      : "Employee Accounts";
                  return (
                    <>
                      <DropdownMenuSeparator />
                      <DropdownMenuLabel
                        className={`text-xs font-semibold flex items-center gap-1 ${
                          isGSA && gsaViewingCompany
                            ? "text-violet-600 dark:text-violet-400"
                            : "text-gray-500"
                        }`}
                      >
                        <UserCog className="h-3 w-3" />
                        {sectionLabel}
                      </DropdownMenuLabel>
                      {switchable.map((u) => (
                        <DropdownMenuItem
                          key={u.id}
                          className="cursor-pointer"
                          onClick={() => handleImpersonate(u.id)}
                        >
                          <UserCog className="mr-2 h-4 w-4 text-gray-400" />
                          <span className="truncate">{u.name}</span>
                          <span className="ml-auto text-xs text-gray-400 capitalize shrink-0">
                            {u.role.replace("_", " ")}
                          </span>
                        </DropdownMenuItem>
                      ))}
                    </>
                  );
                })()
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
              <img src={branding.logoDataUrl} alt="Logo" className={`${logoHeaderClass(branding?.logoSize)} rounded object-contain shrink-0`} />
            )}
            <div className="flex flex-col min-w-0">
              <span className="font-bold text-base sm:text-lg text-primary leading-tight truncate" title={branding?.portalTitle ?? "IT Portal"}>{branding?.portalTitle ?? "IT Portal"}</span>
              {companyName && (
                <span
                  className="text-[10px] text-muted-foreground truncate"
                  data-testid="text-company-name-mobile"
                  title={companyName}
                >
                  {companyName}
                </span>
              )}
            </div>
          </div>

          <div className="flex-1 lg:flex-none flex items-center justify-end lg:justify-center min-w-0">
            <ActiveTicketBadge />
          </div>

          <div className="flex items-center gap-1 sm:gap-3 shrink-0">
            <TimeClockWidget />
            <ActivityMonitoringIndicator />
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
            <GlobalSearch />
          </div>
        </header>

        <ScheduleBanner />

        {/* Support mode banner — shown when My IT Assistance is supporting another company */}
        {isGSA && gsaViewingCompany && (
          <div className="flex items-center justify-between gap-3 px-4 py-2 bg-violet-50 border-b border-violet-200 dark:bg-violet-950/30 dark:border-violet-800 shrink-0">
            <div className="flex items-center gap-2 text-violet-800 dark:text-violet-300 text-sm font-medium min-w-0">
              <Globe className="h-4 w-4 shrink-0" />
              <span className="truncate">
                <strong>My IT Assistance Support</strong>
                {" · "}Supporting <strong>{gsaViewingCompany.name}</strong>
              </span>
            </div>
            <button
              onClick={() => {
                try { window.localStorage.removeItem("portalCompanyCode"); } catch { /* */ }
                window.location.href = "/";
              }}
              className="shrink-0 text-xs font-semibold px-3 py-1 rounded-md bg-violet-200 hover:bg-violet-300 dark:bg-violet-800 dark:hover:bg-violet-700 text-violet-900 dark:text-violet-100 transition-colors"
            >
              Exit
            </button>
          </div>
        )}

        {/* Impersonation banner — amber sticky bar visible on every page while acting as another user */}
        {isImpersonating && (
          <div className="flex items-center justify-between gap-3 px-4 py-2 bg-amber-50 border-b border-amber-200 dark:bg-amber-950/30 dark:border-amber-800 shrink-0">
            <div className="flex items-center gap-2 text-amber-800 dark:text-amber-300 text-sm font-medium min-w-0">
              <UserCog className="h-4 w-4 shrink-0" />
              <span className="truncate">
                {gsaViewingCompany
                  ? <>
                      <span className="text-violet-700 dark:text-violet-300 font-semibold">Support Mode</span>
                      {" · "}Acting as <strong>{session?.user.name}</strong>
                      {session?.user.role && (
                        <span className="ml-1 font-normal opacity-75 capitalize">
                          ({session.user.role.replace("_", " ")})
                        </span>
                      )}
                      {" · "}<span className="opacity-75">My IT Assistance · {gsaViewingCompany.name}</span>
                    </>
                  : <>
                      Acting as <strong>{session?.user.name}</strong>
                      {session?.user.role && (
                        <span className="ml-1 font-normal opacity-75 capitalize">
                          ({session.user.role.replace("_", " ")})
                        </span>
                      )}
                      {" · "}<span className="opacity-75">Logged in as {session?.impersonatedBy}</span>
                    </>
                }
              </span>
            </div>
            <button
              onClick={handleExitImpersonation}
              className="shrink-0 text-xs font-semibold px-3 py-1 rounded-md bg-amber-200 hover:bg-amber-300 dark:bg-amber-800 dark:hover:bg-amber-700 text-amber-900 dark:text-amber-100 transition-colors"
            >
              Exit
            </button>
          </div>
        )}

        {/* Temporary-access banner — shown when the user is signed in via temp
            password (portal_session cookie) rather than a full Clerk account. */}
        {!user && session?.user && (
          <div
            className="flex items-center justify-between gap-3 px-4 py-2 bg-blue-50 border-b border-blue-200 dark:bg-blue-950/30 dark:border-blue-800 shrink-0"
            data-testid="banner-temp-access"
          >
            <div className="flex items-center gap-2 text-blue-800 dark:text-blue-300 text-sm font-medium min-w-0">
              <KeyRound className="h-4 w-4 shrink-0" />
              <span className="truncate">
                You&apos;re signed in with a <strong>temporary password</strong>. Set up permanent access to keep using the portal.
              </span>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <button
                onClick={() => setSetPasswordOpen(true)}
                className="text-xs font-semibold px-3 py-1 rounded-md bg-blue-200 hover:bg-blue-300 dark:bg-blue-800 dark:hover:bg-blue-700 text-blue-900 dark:text-blue-100 transition-colors whitespace-nowrap"
                data-testid="button-temp-access-set-password"
              >
                Set password
              </button>
              <button
                onClick={() => {
                  const code = (() => {
                    try { return window.localStorage.getItem("portalCompanyCode") ?? ""; } catch { return ""; }
                  })();
                  const url = code ? `/sign-in?code=${encodeURIComponent(code)}` : "/sign-in";
                  setLocation(url);
                }}
                className="text-xs font-semibold px-3 py-1 rounded-md bg-blue-100 hover:bg-blue-200 dark:bg-blue-900 dark:hover:bg-blue-800 text-blue-900 dark:text-blue-100 transition-colors whitespace-nowrap"
                data-testid="button-temp-access-link-account"
              >
                Link SSO account
              </button>
            </div>
          </div>
        )}

        <SetPermanentPasswordDialog
          open={setPasswordOpen}
          onOpenChange={setSetPasswordOpen}
        />

        <main className="flex-1 min-w-0 overflow-y-auto overflow-x-hidden bg-gray-50 dark:bg-gray-900 p-3 sm:p-6 lg:p-8">
          <div className="mx-auto w-full min-w-0 max-w-[1400px]">
            {children}
          </div>
        </main>
      </div>
      <ActivityCheckModal />
    </div>
  );
}
