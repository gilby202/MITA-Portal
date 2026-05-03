import { useEffect, useState } from "react";
import { Link } from "wouter";
import { useGlobalSearch, getGlobalSearchQueryKey } from "@workspace/api-client-react";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Search as SearchIcon } from "lucide-react";

export default function Search() {
  // Pre-fill the input from `?q=…` so the header's "See all results" link
  // arrives on a populated search page instead of a blank one.
  const [query, setQuery] = useState(() => {
    if (typeof window === "undefined") return "";
    return new URLSearchParams(window.location.search).get("q") ?? "";
  });

  useEffect(() => {
    if (typeof window === "undefined") return;
    const url = new URL(window.location.href);
    if (query) url.searchParams.set("q", query);
    else url.searchParams.delete("q");
    window.history.replaceState({}, "", url.toString());
  }, [query]);

  const enabled = query.trim().length > 0;
  const { data, isLoading, isError } = useGlobalSearch(
    { q: query.trim() },
    {
      query: {
        queryKey: getGlobalSearchQueryKey({ q: query.trim() }),
        enabled,
      },
    },
  );

  const groups = data?.groups ?? [];
  const totalResults = groups.reduce((sum, g) => sum + g.results.length, 0);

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
            data-testid="input-search-page-query"
          />
        </div>
      </div>

      <Card>
        <CardContent className="p-6">
          {!enabled ? (
            <div className="text-sm text-gray-500 text-center py-8">Type to search…</div>
          ) : isLoading ? (
            <div className="text-sm text-gray-500 text-center py-8">Searching…</div>
          ) : isError ? (
            <div className="text-sm text-destructive text-center py-8">Couldn't load results.</div>
          ) : totalResults === 0 ? (
            <div className="text-sm text-gray-500 text-center py-8">No results found for "{query}"</div>
          ) : (
            <div className="space-y-6">
              {groups.map((g) => (
                <section key={g.type} data-testid={`search-page-group-${g.type}`}>
                  <h2 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground mb-2">
                    {g.label}
                    {g.total > g.results.length && (
                      <span className="ml-2 font-normal normal-case">
                        (+{g.total - g.results.length} more)
                      </span>
                    )}
                  </h2>
                  <ul className="divide-y rounded-md border bg-card">
                    {g.results.map((r) => (
                      <li key={`${g.type}-${r.id}`}>
                        <Link
                          href={r.url}
                          className="block px-3 py-2 hover:bg-accent"
                          data-testid={`search-page-result-${g.type}-${r.id}`}
                        >
                          <div className="font-medium">{r.title}</div>
                          {r.subtitle && (
                            <div className="text-xs text-muted-foreground">{r.subtitle}</div>
                          )}
                        </Link>
                      </li>
                    ))}
                  </ul>
                </section>
              ))}
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
