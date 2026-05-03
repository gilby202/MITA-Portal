import AdminLeaderboards from "./leaderboards";
import { AdminRoleGate, SectionHeader } from "./_shared";

export default function AdminLeaderboardsPage() {
  return (
    <AdminRoleGate allow={["super_admin"]}>
      <div className="space-y-6">
        <div>
          <SectionHeader
            title="Leaderboards"
            description="Toggle the master switch, enable individual category cards, mark sensitive ones admin-only, and exclude specific users."
          />
          <AdminLeaderboards />
        </div>
      </div>
    </AdminRoleGate>
  );
}
