import { useGetSession } from "@workspace/api-client-react";
import { ChecklistTemplatesCard } from "./checklist-templates";
import { UserChecklistsCard } from "./user-checklists";
import { AdminRoleGate, SectionHeader } from "./_shared";

export default function AdminChecklistsPage() {
  const { data: session } = useGetSession();
  const role = session?.user.role ?? "";
  const showTemplates = role === "super_admin" || role === "admin";

  return (
    <AdminRoleGate allow={["super_admin", "admin", "manager"]}>
      <div className="space-y-6">
        {showTemplates && (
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
      </div>
    </AdminRoleGate>
  );
}
