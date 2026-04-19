import { useGlobalSearch, getGlobalSearchQueryKey } from "@workspace/api-client-react";
import { useState } from "react";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Search as SearchIcon } from "lucide-react";

export default function Search() {
  const [query, setQuery] = useState("");
  const { data: results, isLoading } = useGlobalSearch({ q: query }, { query: { queryKey: getGlobalSearchQueryKey({ q: query }), enabled: query.length > 2 } });

  return (
    <div className="space-y-6 max-w-4xl mx-auto">
      <div className="flex flex-col gap-4">
        <h1 className="text-2xl font-bold tracking-tight">Global Search</h1>
        <div className="relative">
          <SearchIcon className="absolute left-3 top-3 h-5 w-5 text-gray-500" />
          <Input 
            placeholder="Search tickets, clients, tasks, assets..." 
            className="pl-10 h-12 text-base bg-white" 
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            autoFocus
          />
        </div>
      </div>

      <Card>
        <CardContent className="p-6">
          {query.length <= 2 ? (
            <div className="text-sm text-gray-500 text-center py-8">Type at least 3 characters to search...</div>
          ) : isLoading ? (
            <div className="text-sm text-gray-500 text-center py-8">Searching...</div>
          ) : results?.length === 0 ? (
            <div className="text-sm text-gray-500 text-center py-8">No results found for "{query}"</div>
          ) : (
            <div className="text-sm text-gray-500">Search results placeholder...</div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}