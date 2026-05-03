import { Redirect } from "wouter";
import { useGetSession } from "@workspace/api-client-react";

export default function Admin() {
  const { data: session, isLoading } = useGetSession();
  if (isLoading) return null;
  const role = session?.user.role ?? "";
  if (role === "super_admin" || role === "admin" || role === "manager") {
    return <Redirect to="/admin/people" />;
  }
  return <Redirect to="/portal" />;
}
