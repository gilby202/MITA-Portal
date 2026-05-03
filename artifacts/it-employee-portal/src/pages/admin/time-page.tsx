import { useGetSession } from "@workspace/api-client-react";
import { AdminTimesheetsCard } from "./timesheets";
import { TimeClockSettingsCard } from "./time-clock-settings";
import { PtoPolicyCard } from "./pto-policy";
import { AdminRoleGate, SectionHeader } from "./_shared";

export default function AdminTimePage() {
  const { data: session } = useGetSession();
  const role = session?.user.role ?? "";
  const isSuperAdmin = role === "super_admin";
  const isAdmin = role === "admin";

  return (
    <AdminRoleGate allow={["super_admin", "admin", "manager"]}>
      <div className="space-y-6">
        <div>
          <SectionHeader
            title="Timesheets"
            description={
              isSuperAdmin
                ? "Review and filter all employee clock-in/out records. Only super admins can edit entries."
                : "Filter and review employee clock-in/out records by date range and status."
            }
          />
          <AdminTimesheetsCard />
        </div>
        {isSuperAdmin && (
          <div>
            <SectionHeader
              title="Time Clock Settings"
              description="Configure activity check intervals, auto-clock-out rules, and the schedule reminder banner."
            />
            <TimeClockSettingsCard />
          </div>
        )}
        {(isSuperAdmin || isAdmin) && (
          <div>
            <SectionHeader
              title="Time Off Policy"
              description="Set notice period, max consecutive days, balance cap, team coverage limit, and blackout windows enforced when employees request PTO."
            />
            <PtoPolicyCard />
          </div>
        )}
      </div>
    </AdminRoleGate>
  );
}
