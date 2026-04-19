import { useGetSession } from "@workspace/api-client-react";
import { BrandingUpload } from "@/components/branding-upload";
import { TimeClockSettingsCard } from "./time-clock-settings";
import { SchedulesCard } from "./schedules";
import { AdminTimesheetsCard } from "./timesheets";
import { UsersCard } from "./users";

export default function Admin() {
  const { data: session } = useGetSession();
  const isSuperAdmin = session?.user.role === "super_admin";
  const isAdmin = isSuperAdmin || session?.user.role === "admin" || session?.user.role === "manager";

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <h1 className="text-2xl font-bold tracking-tight">Admin</h1>
      </div>

      {isSuperAdmin && <UsersCard currentUserId={session?.user.id ?? ""} />}
      {isSuperAdmin && <BrandingUpload />}
      {isSuperAdmin && <TimeClockSettingsCard />}
      {isAdmin && <SchedulesCard />}
      {isAdmin && <AdminTimesheetsCard />}
    </div>
  );
}
