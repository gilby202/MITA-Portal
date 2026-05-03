import SlaLevelsAdmin from "./sla-levels";
import { TicketVisibilitySettingsCard } from "./ticket-visibility-settings";
import { AdminRoleGate } from "./_shared";

export default function AdminTicketsPage() {
  return (
    <AdminRoleGate allow={["super_admin"]}>
      <div className="space-y-6">
        <SlaLevelsAdmin />
        <div>
          <div className="mb-4">
            <h2 className="text-base font-semibold text-foreground">Visibility Settings</h2>
            <p className="text-sm text-muted-foreground">Control role-based access to tickets across the portal.</p>
          </div>
          <TicketVisibilitySettingsCard />
        </div>
      </div>
    </AdminRoleGate>
  );
}
