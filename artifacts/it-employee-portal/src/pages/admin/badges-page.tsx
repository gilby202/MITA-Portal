import { BadgesAdminCard } from "./badges";
import { AdminRoleGate, SectionHeader } from "./_shared";

export default function AdminBadgesPage() {
  return (
    <AdminRoleGate allow={["super_admin", "admin"]}>
      <div className="space-y-6">
        <div>
          <SectionHeader
            title="Badges & achievements"
            description="Manage the badge catalogue, watch real-time grant activity, and award one-off badges from any user's profile."
          />
          <BadgesAdminCard />
        </div>
      </div>
    </AdminRoleGate>
  );
}
