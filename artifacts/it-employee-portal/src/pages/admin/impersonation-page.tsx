import { ImpersonationLog } from "./impersonation-log";
import { AdminRoleGate, SectionHeader } from "./_shared";

export default function AdminImpersonationPage() {
  return (
    <AdminRoleGate allow={["super_admin"]}>
      <div>
        <SectionHeader
          title="Impersonation Log"
          description="A read-only audit trail of every session where a super admin has logged in as another employee. Sessions still in progress are shown as active."
        />
        <ImpersonationLog />
      </div>
    </AdminRoleGate>
  );
}
