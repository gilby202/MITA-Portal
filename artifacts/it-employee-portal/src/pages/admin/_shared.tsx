import { useGetSession } from "@workspace/api-client-react";
import { ShieldAlert } from "lucide-react";

export type AdminRole = "super_admin" | "admin" | "manager";

export function SectionHeader({ title, description }: { title: string; description: string }) {
  return (
    <div className="mb-4">
      <h2 className="text-base font-semibold text-foreground">{title}</h2>
      <p className="text-sm text-muted-foreground">{description}</p>
    </div>
  );
}

export function AdminRoleGate({
  allow,
  children,
}: {
  allow: AdminRole[];
  children: React.ReactNode;
}) {
  const { data: session, isLoading } = useGetSession();
  if (isLoading) return null;
  const role = (session?.user.role ?? "") as AdminRole;
  if (!allow.includes(role)) {
    return (
      <div
        className="flex flex-col items-center justify-center py-16 text-center"
        data-testid="admin-not-authorized"
      >
        <ShieldAlert className="h-10 w-10 text-muted-foreground mb-3" />
        <h2 className="text-lg font-semibold">Not authorized</h2>
        <p className="text-sm text-muted-foreground mt-1">
          You don't have access to this page.
        </p>
      </div>
    );
  }
  return <>{children}</>;
}
