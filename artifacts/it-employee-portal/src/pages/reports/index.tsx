import { useGetReportsOverview } from "@workspace/api-client-react";
import { Card, CardContent } from "@/components/ui/card";

export default function Reports() {
  const { data: reports, isLoading } = useGetReportsOverview();

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <h1 className="text-2xl font-bold tracking-tight">Management Reports</h1>
      </div>

      <Card>
        <CardContent className="p-6">
          <div className="text-sm text-gray-500">Reports placeholder...</div>
        </CardContent>
      </Card>
    </div>
  );
}