import PermissionsAdmin from "./permissions";
import { AdminRoleGate } from "./_shared";

export default function AdminPermissionsPage() {
  return (
    <AdminRoleGate allow={["super_admin"]}>
      <PermissionsAdmin />
    </AdminRoleGate>
  );
}
