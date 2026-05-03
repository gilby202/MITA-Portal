import { AdminProfileSettings } from "./profile-settings";
import { AdminRoleGate, SectionHeader } from "./_shared";

export default function AdminProfilesPage() {
  return (
    <AdminRoleGate allow={["super_admin", "admin"]}>
      <div className="space-y-6">
        <div>
          <SectionHeader
            title="Public profiles"
            description="Toggle public profiles globally, choose which stats appear, set per-role permissions, and add per-user overrides."
          />
          <AdminProfileSettings />
        </div>
      </div>
    </AdminRoleGate>
  );
}
