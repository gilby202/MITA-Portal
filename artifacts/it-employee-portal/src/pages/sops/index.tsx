import { useListSops } from "@workspace/api-client-react";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Search } from "lucide-react";

export default function SOPs() {
  const { data: sops, isLoading } = useListSops();

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <h1 className="text-2xl font-bold tracking-tight">SOP Library</h1>
      </div>

      <div className="relative flex-1 max-w-md">
        <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-gray-500" />
        <Input placeholder="Search SOPs..." className="pl-9 bg-white" />
      </div>

      <Card>
        <CardContent className="p-6">
          <div className="text-sm text-gray-500">SOP list placeholder...</div>
        </CardContent>
      </Card>
    </div>
  );
}