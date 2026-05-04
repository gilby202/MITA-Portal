import { useGetSession } from "@workspace/api-client-react";
import { UsersCard } from "./users";
import { SchedulesCard } from "./schedules";
import { AdminRoleGate, SectionHeader } from "./_shared";

export default function AdminPeoplePage() {
  const { data: session } = useGetSession();
  const role = session?.user.role ?? "";
  const isSuperAdmin = role === "super_admin";
  const isAdmin = role === "admin";

  return (
    <AdminRoleGate allow={["super_admin", "admin", "manager"]}>
      <div className="space-y-6">
        {(isSuperAdmin || isAdmin) && (
          <div>
            <SectionHeader
              title="User Directory"
              description="Create, edit, promote, or deactivate employees. Role changes take effect immediately."
            />
            <UsersCard currentUserId={session?.user.id ?? ""} currentUserRole={role} />
          </div>
        )}
        <div>
          <SectionHeader
            title="Work Schedules"
            description={
              isSuperAdmin
                ? "Set expected working hours and days for each employee to drive schedule banners and attendance alerts."
                : "View and adjust expected working hours and days for each team member."
            }
          />
          <SchedulesCard />
        </div>
      </div>
    </AdminRoleGate>
  );
}
