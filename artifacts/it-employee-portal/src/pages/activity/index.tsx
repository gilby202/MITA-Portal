import { useListActivity } from "@workspace/api-client-react";
import { Card, CardContent } from "@/components/ui/card";

export default function Activity() {
  const { data: activity, isLoading } = useListActivity();

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <h1 className="text-2xl font-bold tracking-tight">Activity Log</h1>
      </div>

      <Card>
        <CardContent className="p-6">
          <div className="text-sm text-gray-500">Activity log placeholder...</div>
        </CardContent>
      </Card>
    </div>
  );
}