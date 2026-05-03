import { useGetSession } from "@workspace/api-client-react";
import { BrandingUpload } from "@/components/branding-upload";
import { CompanyCodeCard } from "@/components/company-code-card";
import { DateTimeFormatSettingsCard } from "./date-time-format-settings";
import { NotificationSweepStatusCard } from "./notification-sweep-status";
import { AdminRoleGate, SectionHeader } from "./_shared";

export default function AdminSystemPage() {
  const { data: session } = useGetSession();
  const isSuperAdmin = session?.user.role === "super_admin";

  return (
    <AdminRoleGate allow={["super_admin", "admin"]}>
      <div className="space-y-6">
        <div>
          <SectionHeader
            title="Date & Time Format"
            description="Set the global date format, time format, seconds display, and week start day for all users."
          />
          <DateTimeFormatSettingsCard />
        </div>
        {isSuperAdmin && (
          <>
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
          </>
        )}
        <div>
          <SectionHeader
            title="Background sweeps"
            description="Monitor the periodic job that emits time-based reminders (task due soon, task overdue, forgot to clock out)."
          />
          <NotificationSweepStatusCard />
        </div>
      </div>
    </AdminRoleGate>
  );
}
