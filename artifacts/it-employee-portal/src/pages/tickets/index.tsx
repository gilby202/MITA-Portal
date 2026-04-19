import { useState } from "react";
import { useListTickets } from "@workspace/api-client-react";
import { Link } from "wouter";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import { Search, Plus, Filter, Clock } from "lucide-react";
import { formatDistanceToNow } from "date-fns";

export default function Tickets() {
  const [view, setView] = useState<"all" | "unassigned" | "mine" | "overdue" | "highPriority" | "recent">("all");
  const { data: tickets, isLoading } = useListTickets({ view });

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <h1 className="text-2xl font-bold tracking-tight">Tickets</h1>
        <Button>
          <Plus className="mr-2 h-4 w-4" /> New Ticket
        </Button>
      </div>

      <Card>
        <div className="p-4 border-b border-gray-200 dark:border-gray-800 flex flex-col sm:flex-row gap-4 justify-between bg-white dark:bg-gray-950 rounded-t-xl">
          <Tabs value={view} onValueChange={(v) => setView(v as any)} className="w-full sm:w-auto">
            <TabsList className="grid grid-cols-3 sm:flex sm:w-auto overflow-x-auto h-auto p-1">
              <TabsTrigger value="all" className="text-xs sm:text-sm">All</TabsTrigger>
              <TabsTrigger value="mine" className="text-xs sm:text-sm">Mine</TabsTrigger>
              <TabsTrigger value="unassigned" className="text-xs sm:text-sm">Unassigned</TabsTrigger>
              <TabsTrigger value="highPriority" className="text-xs sm:text-sm">High Pri</TabsTrigger>
              <TabsTrigger value="overdue" className="text-xs sm:text-sm">Overdue</TabsTrigger>
              <TabsTrigger value="recent" className="text-xs sm:text-sm">Recent</TabsTrigger>
            </TabsList>
          </Tabs>
          
          <div className="flex items-center gap-2 w-full sm:w-auto">
            <div className="relative flex-1 sm:w-64">
              <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-gray-500" />
              <Input placeholder="Search tickets..." className="pl-9 h-9" />
            </div>
            <Button variant="outline" size="icon" className="h-9 w-9 shrink-0">
              <Filter className="h-4 w-4" />
            </Button>
          </div>
        </div>

        <div className="p-0">
          {isLoading ? (
            <div className="divide-y divide-gray-100 dark:divide-gray-800">
              {[1, 2, 3, 4, 5].map(i => (
                <div key={i} className="p-4 flex items-center justify-between">
                  <div className="space-y-2 flex-1">
                    <Skeleton className="h-5 w-1/3" />
                    <Skeleton className="h-4 w-1/4" />
                  </div>
                  <Skeleton className="h-8 w-20" />
                </div>
              ))}
            </div>
          ) : tickets?.length === 0 ? (
            <div className="text-center py-12 text-gray-500">
              <p>No tickets found in this view.</p>
            </div>
          ) : (
            <div className="divide-y divide-gray-100 dark:divide-gray-800">
              {tickets?.map(ticket => (
                <Link key={ticket.id} href={`/tickets/${ticket.id}`}>
                  <div className="p-4 hover:bg-gray-50 dark:hover:bg-gray-900/50 transition-colors cursor-pointer group flex flex-col sm:flex-row sm:items-center gap-4">
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-2 mb-1.5">
                        <span className="text-sm font-medium text-gray-900 dark:text-gray-100 group-hover:text-primary transition-colors truncate">
                          {ticket.title}
                        </span>
                        <Badge variant={ticket.status === 'Closed' ? 'secondary' : ticket.status === 'New' ? 'default' : 'outline'} className="text-[10px] h-5">
                          {ticket.status}
                        </Badge>
                      </div>
                      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-gray-500">
                        <span className="font-medium text-gray-700 dark:text-gray-300">{ticket.clientName}</span>
                        <span>•</span>
                        <span>{ticket.category}</span>
                        <span>•</span>
                        <span>Assigned to: {ticket.assignedToName || 'Unassigned'}</span>
                        <span>•</span>
                        <span className="flex items-center gap-1">
                          <Clock className="h-3 w-3" />
                          Updated {formatDistanceToNow(new Date(ticket.updatedAt), { addSuffix: true })}
                        </span>
                      </div>
                    </div>
                    <div className="flex items-center gap-3 shrink-0">
                      <Badge variant={
                        ticket.priority === 'Critical' ? 'destructive' : 
                        ticket.priority === 'High' ? 'destructive' : 
                        ticket.priority === 'Medium' ? 'secondary' : 'outline'
                      }>
                        {ticket.priority}
                      </Badge>
                    </div>
                  </div>
                </Link>
              ))}
            </div>
          )}
        </div>
      </Card>
    </div>
  );
}