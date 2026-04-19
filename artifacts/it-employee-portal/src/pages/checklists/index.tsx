import { useGetTodayChecklist } from "@workspace/api-client-react";
import { Card, CardContent } from "@/components/ui/card";

export default function Checklists() {
  const { data: checklist, isLoading } = useGetTodayChecklist();

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <h1 className="text-2xl font-bold tracking-tight">Daily Checklist</h1>
      </div>

      <Card>
        <CardContent className="p-6">
          <div className="text-sm text-gray-500">Checklist items placeholder...</div>
        </CardContent>
      </Card>
    </div>
  );
}