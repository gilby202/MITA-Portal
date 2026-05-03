import { ActivityMonitoringSettingsCard } from "./activity-monitoring-settings";
import { AdminScreenshotsBrowser } from "./screenshots-browser";
import { AdminRoleGate, SectionHeader } from "./_shared";

export default function AdminScreenshotsPage() {
  return (
    <AdminRoleGate allow={["super_admin", "admin"]}>
      <div className="space-y-6">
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
      </div>
    </AdminRoleGate>
  );
}
