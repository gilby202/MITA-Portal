import { useGetSession, useListUsers } from "@workspace/api-client-react";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Plus } from "lucide-react";
import { BrandingUpload } from "@/components/branding-upload";

export default function Admin() {
  const { data: users, isLoading } = useListUsers();
  const { data: session } = useGetSession();
  const isSuperAdmin = session?.user.role === "super_admin";

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <h1 className="text-2xl font-bold tracking-tight">Admin & Users</h1>
        <Button>
          <Plus className="mr-2 h-4 w-4" /> Add User
        </Button>
      </div>

      {isSuperAdmin && <BrandingUpload />}

      <Card>
        <CardContent className="p-6">
          <div className="text-sm text-gray-500">
            {isLoading ? "Loading users..." : `${users?.length ?? 0} users in the directory.`}
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
