import { useGetSession } from "@workspace/api-client-react";
import { BrandingUpload } from "@/components/branding-upload";
import { CompanyCodeCard } from "@/components/company-code-card";
import { TimeClockSettingsCard } from "./time-clock-settings";
import { ActivityMonitoringSettingsCard } from "./activity-monitoring-settings";
import { SchedulesCard } from "./schedules";
import { AdminTimesheetsCard } from "./timesheets";
import { UsersCard } from "./users";
import SlaLevelsAdmin from "./sla-levels";
import { TicketVisibilitySettingsCard } from "./ticket-visibility-settings";
import PermissionsAdmin from "./permissions";
import { ChecklistTemplatesCard } from "./checklist-templates";
import { UserChecklistsCard } from "./user-checklists";
import { AdminProfileSettings } from "./profile-settings";
import { DateTimeFormatSettingsCard } from "./date-time-format-settings";
import { BadgesAdminCard } from "./badges";
import { NotificationSweepStatusCard } from "./notification-sweep-status";
import { PtoPolicyCard } from "./pto-policy";
import AdminLeaderboards from "./leaderboards";
import { ImpersonationLog } from "./impersonation-log";
import { AdminScreenshotsBrowser } from "./screenshots-browser";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Users, Clock, Settings, Shield, UserCog, Briefcase, Zap, LockKeyhole, ListChecks, IdCard, Award, Trophy, Activity, Eye, Camera } from "lucide-react";

const ROLE_META: Record<string, { title: string; subtitle: string; icon: React.ElementType; color: string }> = {
  super_admin: {
    title: "Super Admin",
    subtitle: "Full system control — manage users, configure time tracking, and customize the portal.",
    icon: Shield,
    color: "text-purple-600",
  },
  admin: {
    title: "Admin",
    subtitle: "Manage team schedules and review employee timesheets.",
    icon: UserCog,
    color: "text-blue-600",
  },
  manager: {
    title: "Manager",
    subtitle: "Oversee your team's schedules and time & attendance records.",
    icon: Briefcase,
    color: "text-indigo-600",
  },
};

function SectionHeader({ title, description }: { title: string; description: string }) {
  return (
    <div className="mb-4">
      <h2 className="text-base font-semibold text-foreground">{title}</h2>
      <p className="text-sm text-muted-foreground">{description}</p>
    </div>
  );
}

export default function Admin() {
  const { data: session } = useGetSession();
  const role = session?.user.role ?? "";
  const isSuperAdmin = role === "super_admin";
  const isAdmin = role === "admin";
  const isManager = role === "manager";
  // Gate the User Directory on the actual permission, not on a hardcoded
  // role check. This lets a manager (or any role) granted `manage_users`
  // through the per-tenant permissions matrix open the Users page —
  // server-side rank checks still restrict who they can manage.
  const sessionPerms = (session?.permissions ?? []) as string[];
  const canManageUsers = isSuperAdmin || sessionPerms.includes("manage_users");

  const meta = ROLE_META[role];
  if (!meta) return null;

  const Icon = meta.icon;

  return (
    <div className="space-y-6">
      <div className="flex items-start gap-4 pb-2 border-b">
        <div className={`mt-1 p-2 rounded-lg bg-muted ${meta.color}`}>
          <Icon className="h-5 w-5" />
        </div>
        <div>
          <h1 className="text-2xl font-bold tracking-tight">{meta.title}</h1>
          <p className="text-sm text-muted-foreground mt-0.5 max-w-xl">{meta.subtitle}</p>
        </div>
      </div>

      {isSuperAdmin && (
        <Tabs defaultValue="people">
          <TabsList className="mb-2">
            <TabsTrigger value="people">
              <Users className="h-4 w-4 mr-2" />
              People
            </TabsTrigger>
            <TabsTrigger value="time">
              <Clock className="h-4 w-4 mr-2" />
              Time & Attendance
            </TabsTrigger>
            <TabsTrigger value="screenshots">
              <Camera className="h-4 w-4 mr-2" />
              Screenshots
            </TabsTrigger>
            <TabsTrigger value="tickets">
              <Zap className="h-4 w-4 mr-2" />
              Tickets
            </TabsTrigger>
            <TabsTrigger value="permissions">
              <LockKeyhole className="h-4 w-4 mr-2" />
              Permissions
            </TabsTrigger>
            <TabsTrigger value="checklists">
              <ListChecks className="h-4 w-4 mr-2" />
              Checklists
            </TabsTrigger>
            <TabsTrigger value="profiles">
              <IdCard className="h-4 w-4 mr-2" />
              Profiles
            </TabsTrigger>
            <TabsTrigger value="badges">
              <Award className="h-4 w-4 mr-2" />
              Badges
            </TabsTrigger>
            <TabsTrigger value="leaderboards">
              <Trophy className="h-4 w-4 mr-2" />
              Leaderboards
            </TabsTrigger>
            <TabsTrigger value="impersonation">
              <Eye className="h-4 w-4 mr-2" />
              Impersonation Log
            </TabsTrigger>
            <TabsTrigger value="system">
              <Settings className="h-4 w-4 mr-2" />
              System
            </TabsTrigger>
          </TabsList>

          <TabsContent value="people" className="space-y-6 mt-4">
            <div>
              <SectionHeader
                title="User Directory"
                description="Create, edit, promote, or deactivate employees. Role changes take effect immediately."
              />
              <UsersCard currentUserId={session?.user.id ?? ""} currentUserRole={role} />
            </div>
            <div>
              <SectionHeader
                title="Work Schedules"
                description="Set expected working hours and days for each employee to drive schedule banners and attendance alerts."
              />
              <SchedulesCard />
            </div>
          </TabsContent>

          <TabsContent value="time" className="space-y-6 mt-4">
            <div>
              <SectionHeader
                title="Timesheets"
                description="Review and filter all employee clock-in/out records. Only super admins can edit entries."
              />
              <AdminTimesheetsCard />
            </div>
            <div>
              <SectionHeader
                title="Time Clock Settings"
                description="Configure activity check intervals, auto-clock-out rules, and the schedule reminder banner."
              />
              <TimeClockSettingsCard />
            </div>
            <div>
              <SectionHeader
                title="Time Off Policy"
                description="Set notice period, max consecutive days, balance cap, team coverage limit, and blackout windows enforced when employees request PTO."
              />
              <PtoPolicyCard />
            </div>
          </TabsContent>

          <TabsContent value="screenshots" className="space-y-6 mt-4">
            <div>
              <SectionHeader
                title="Activity Screenshots"
                description="Optional. When enabled, periodically captures the portal page each clocked-in employee is viewing for admin review."
              />
              <ActivityMonitoringSettingsCard />
            </div>
            <div>
              <SectionHeader
                title="Captured screenshots"
                description="Pick a team member to review their captured screenshots, monitoring events, and shift timeline."
              />
              <AdminScreenshotsBrowser />
            </div>
          </TabsContent>

          <TabsContent value="tickets" className="space-y-6 mt-4">
            <SlaLevelsAdmin />
            <div>
              <div className="mb-4">
                <h2 className="text-base font-semibold text-foreground">Visibility Settings</h2>
                <p className="text-sm text-muted-foreground">Control role-based access to tickets across the portal.</p>
              </div>
              <TicketVisibilitySettingsCard />
            </div>
          </TabsContent>

          <TabsContent value="permissions" className="mt-4">
            <PermissionsAdmin />
          </TabsContent>

          <TabsContent value="checklists" className="space-y-6 mt-4">
            <div>
              <SectionHeader
                title="Checklist Templates"
                description="Configure the daily checklist items shown to each role. Changes apply to checklists generated from now on."
              />
              <ChecklistTemplatesCard />
            </div>
            <div>
              <SectionHeader
                title="User Checklists"
                description="View any user's current checklist and add one-off items directly to their active list."
              />
              <UserChecklistsCard />
            </div>
          </TabsContent>

          <TabsContent value="profiles" className="space-y-6 mt-4">
            <div>
              <SectionHeader
                title="Public profiles"
                description="Toggle public profiles globally, choose which stats appear, set per-role permissions, and add per-user overrides."
              />
              <AdminProfileSettings />
            </div>
          </TabsContent>

          <TabsContent value="badges" className="space-y-6 mt-4">
            <div>
              <SectionHeader
                title="Badges & achievements"
                description="Manage the badge catalogue, watch real-time grant activity, and award one-off badges from any user's profile."
              />
              <BadgesAdminCard />
            </div>
          </TabsContent>

          <TabsContent value="leaderboards" className="space-y-6 mt-4">
            <div>
              <SectionHeader
                title="Leaderboards"
                description="Toggle the master switch, enable individual category cards, mark sensitive ones admin-only, and exclude specific users."
              />
              <AdminLeaderboards />
            </div>
          </TabsContent>

          <TabsContent value="impersonation" className="mt-4">
            <div>
              <SectionHeader
                title="Impersonation Log"
                description="A read-only audit trail of every session where a super admin has logged in as another employee. Sessions still in progress are shown as active."
              />
              <ImpersonationLog />
            </div>
          </TabsContent>

          <TabsContent value="system" className="space-y-6 mt-4">
            <div>
              <SectionHeader
                title="Date & Time Format"
                description="Set the global date format, time format, seconds display, and week start day for all users."
              />
              <DateTimeFormatSettingsCard />
            </div>
            <div>
              <SectionHeader
                title="Company code"
                description="Share this private code with new team members so they can sign in to your workspace."
              />
              <CompanyCodeCard />
            </div>
            <div>
              <SectionHeader
                title="Branding"
                description="Upload your company logo. It appears in the portal header for all users."
              />
              <BrandingUpload />
            </div>
            <div>
              <SectionHeader
                title="Background sweeps"
                description="Monitor the periodic job that emits time-based reminders (task due soon, task overdue, forgot to clock out)."
              />
              <NotificationSweepStatusCard />
            </div>
          </TabsContent>
        </Tabs>
      )}

      {(isAdmin || isManager) && (
        <Tabs defaultValue="people">
          <TabsList className="mb-2">
            <TabsTrigger value="people">
              <Users className="h-4 w-4 mr-2" />
              {isManager ? "Team" : "People"}
            </TabsTrigger>
            <TabsTrigger value="time">
              <Clock className="h-4 w-4 mr-2" />
              Time & Attendance
            </TabsTrigger>
            {isAdmin && (
              <TabsTrigger value="screenshots">
                <Camera className="h-4 w-4 mr-2" />
                Screenshots
              </TabsTrigger>
            )}
            <TabsTrigger value="checklists">
              <ListChecks className="h-4 w-4 mr-2" />
              Checklists
            </TabsTrigger>
            {isAdmin && (
              <TabsTrigger value="profiles">
                <IdCard className="h-4 w-4 mr-2" />
                Profiles
              </TabsTrigger>
            )}
            {isAdmin && (
              <TabsTrigger value="badges">
                <Award className="h-4 w-4 mr-2" />
                Badges
              </TabsTrigger>
            )}
            {isAdmin && (
              <TabsTrigger value="system">
                <Activity className="h-4 w-4 mr-2" />
                System
              </TabsTrigger>
            )}
          </TabsList>

          <TabsContent value="people" className="space-y-6 mt-4">
            {canManageUsers && (
              <div>
                <SectionHeader
                  title="User Directory"
                  description="Create, edit, promote, or deactivate employees. You can only assign roles below your own."
                />
                <UsersCard currentUserId={session?.user.id ?? ""} currentUserRole={role} />
              </div>
            )}
            <div>
              <SectionHeader
                title="Work Schedules"
                description="View and adjust expected working hours and days for each team member."
              />
              <SchedulesCard />
            </div>
          </TabsContent>

          <TabsContent value="time" className="space-y-6 mt-4">
            <div>
              <SectionHeader
                title="Timesheets"
                description="Filter and review employee clock-in/out records by date range and status."
              />
              <AdminTimesheetsCard />
            </div>
            {isAdmin && (
              <div>
                <SectionHeader
                  title="Time Off Policy"
                  description="Set notice period, max consecutive days, balance cap, team coverage limit, and blackout windows enforced when employees request PTO."
                />
                <PtoPolicyCard />
              </div>
            )}
          </TabsContent>

          {isAdmin && (
            <TabsContent value="screenshots" className="space-y-6 mt-4">
              <div>
                <SectionHeader
                  title="Activity Screenshots"
                  description="Optional. When enabled, periodically captures the portal page each clocked-in employee is viewing for admin review."
                />
                <ActivityMonitoringSettingsCard />
              </div>
              <div>
                <SectionHeader
                  title="Captured screenshots"
                  description="Pick a team member to review their captured screenshots, monitoring events, and shift timeline."
                />
                <AdminScreenshotsBrowser />
              </div>
            </TabsContent>
          )}

          <TabsContent value="checklists" className="space-y-6 mt-4">
            {isAdmin && (
              <div>
                <SectionHeader
                  title="Checklist Templates"
                  description="Configure the daily checklist items shown to each role. Changes apply to checklists generated from now on."
                />
                <ChecklistTemplatesCard />
              </div>
            )}
            <div>
              <SectionHeader
                title="User Checklists"
                description="View any user's current checklist and add one-off items directly to their active list."
              />
              <UserChecklistsCard />
            </div>
          </TabsContent>

          {isAdmin && (
            <TabsContent value="profiles" className="space-y-6 mt-4">
              <div>
                <SectionHeader
                  title="Public profiles"
                  description="Toggle public profiles globally, choose which stats appear, set per-role permissions, and add per-user overrides."
                />
                <AdminProfileSettings />
              </div>
            </TabsContent>
          )}

          {isAdmin && (
            <TabsContent value="badges" className="space-y-6 mt-4">
              <div>
                <SectionHeader
                  title="Badges & achievements"
                  description="Manage the badge catalogue, watch real-time grant activity, and award one-off badges from any user's profile."
                />
                <BadgesAdminCard />
              </div>
            </TabsContent>
          )}

          {isAdmin && (
            <TabsContent value="system" className="space-y-6 mt-4">
              <div>
                <SectionHeader
                  title="Date & Time Format"
                  description="Set the global date format, time format, seconds display, and week start day for all users."
                />
                <DateTimeFormatSettingsCard />
              </div>
              <div>
                <SectionHeader
                  title="Background sweeps"
                  description="Monitor the periodic job that emits time-based reminders (task due soon, task overdue, forgot to clock out)."
                />
                <NotificationSweepStatusCard />
              </div>
            </TabsContent>
          )}
        </Tabs>
      )}
    </div>
  );
}
