import { useListPtoRequests } from "@workspace/api-client-react";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Plus } from "lucide-react";

export default function PTO() {
  const { data: ptoRequests, isLoading } = useListPtoRequests();

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <h1 className="text-2xl font-bold tracking-tight">PTO & Leave</h1>
        <Button>
          <Plus className="mr-2 h-4 w-4" /> Request Time Off
        </Button>
      </div>

      <Card>
        <CardContent className="p-6">
          <div className="text-sm text-gray-500">PTO requests list placeholder...</div>
        </CardContent>
      </Card>
    </div>
  );
}