import { useListAnnouncements } from "@workspace/api-client-react";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Plus } from "lucide-react";

export default function Announcements() {
  const { data: announcements, isLoading } = useListAnnouncements();

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <h1 className="text-2xl font-bold tracking-tight">Announcements</h1>
        <Button>
          <Plus className="mr-2 h-4 w-4" /> New Announcement
        </Button>
      </div>

      <Card>
        <CardContent className="p-6">
          <div className="text-sm text-gray-500">Announcements list placeholder...</div>
        </CardContent>
      </Card>
    </div>
  );
}