import { useGetDashboard, useClockIn, useClockOut, useGetTimeClockStatus, getGetTimeClockStatusQueryKey, getGetDashboardQueryKey } from "@workspace/api-client-react";
import { useDateFormat } from "@/hooks/use-date-format";
import { useQueryClient } from "@tanstack/react-query";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { Clock, Play, Square, CheckCircle2, AlertCircle, Ticket, Calendar as CalendarIcon, Megaphone, Activity } from "lucide-react";
import { Link } from "wouter";

export default function Portal() {
  const { fmtDate } = useDateFormat();
  const queryClient = useQueryClient();
  const { data: dashboard, isLoading: dashboardLoading } = useGetDashboard();
  const { data: clockStatus, isLoading: clockLoading } = useGetTimeClockStatus();
  const clockInMutation = useClockIn();
  const clockOutMutation = useClockOut();

  const handleClockIn = () => {
    clockInMutation.mutate({ data: {} }, {
      onSuccess: (data) => {
        queryClient.setQueryData(getGetTimeClockStatusQueryKey(), data);
        queryClient.invalidateQueries({ queryKey: getGetDashboardQueryKey() });
      }
    });
  };

  const handleClockOut = () => {
    clockOutMutation.mutate({ data: {} }, {
      onSuccess: (data) => {
        queryClient.setQueryData(getGetTimeClockStatusQueryKey(), data);
        queryClient.invalidateQueries({ queryKey: getGetDashboardQueryKey() });
        // Server auto-stops any active ticket work sessions; refresh ticket lists AND per-ticket /work
        // endpoints so the header badge and any open ticket page update instantly.
        queryClient.invalidateQueries({
          predicate: (q) => {
            const k = q.queryKey?.[0];
            return typeof k === "string" && k.startsWith("/api/tickets");
          },
        });
      }
    });
  };

  if (dashboardLoading) {
    return (
      <div className="space-y-6">
        <h1 className="text-2xl font-bold tracking-tight">Dashboard</h1>
        <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
          {[1, 2, 3, 4].map(i => <Skeleton key={i} className="h-32 w-full rounded-xl" />)}
        </div>
        <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
          <Skeleton className="h-96 col-span-2 rounded-xl" />
          <Skeleton className="h-96 rounded-xl" />
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <h1 className="text-2xl font-bold tracking-tight text-gray-900 dark:text-white">Dashboard</h1>
        
        <div className="flex items-center gap-3">
          <div className="bg-white dark:bg-gray-800 rounded-lg shadow-sm border border-gray-200 dark:border-gray-700 p-1 flex items-center">
            <div className="px-3 py-1.5 flex items-center gap-2 border-r border-gray-100 dark:border-gray-700">
              <Clock className="h-4 w-4 text-gray-500" />
              <span className="text-sm font-medium">
                {clockLoading ? "..." : clockStatus?.isClockedIn ? "Clocked In" : "Clocked Out"}
              </span>
            </div>
            <div className="px-1">
              {!clockStatus?.isClockedIn ? (
                <Button size="sm" onClick={handleClockIn} disabled={clockInMutation.isPending} className="h-7 text-xs bg-green-600 hover:bg-green-700 text-white">
                  <Play className="h-3 w-3 mr-1" /> Clock In
                </Button>
              ) : (
                <Button size="sm" variant="destructive" onClick={handleClockOut} disabled={clockOutMutation.isPending} className="h-7 text-xs">
                  <Square className="h-3 w-3 mr-1" /> Clock Out
                </Button>
              )}
            </div>
          </div>
        </div>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        {dashboard?.metrics?.map((metric, i) => (
          <Card key={i}>
            <CardContent className="p-6">
              <div className="flex items-center justify-between space-y-0 pb-2">
                <p className="text-sm font-medium text-gray-500 dark:text-gray-400">{metric.label}</p>
                {metric.tone === 'positive' && <CheckCircle2 className="h-4 w-4 text-green-500" />}
                {metric.tone === 'negative' && <AlertCircle className="h-4 w-4 text-red-500" />}
                {metric.tone === 'neutral' && <Activity className="h-4 w-4 text-gray-400" />}
              </div>
              <div className="text-3xl font-bold">{metric.value}</div>
            </CardContent>
          </Card>
        ))}
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <div className="lg:col-span-2 space-y-6">
          <Card>
            <CardHeader className="flex flex-row items-center justify-between pb-2">
              <CardTitle className="text-lg font-semibold flex items-center gap-2">
                <Ticket className="h-5 w-5 text-primary" /> My Active Tickets
              </CardTitle>
              <Link href="/tickets" className="text-sm text-primary hover:underline">View all</Link>
            </CardHeader>
            <CardContent>
              {dashboard?.myTickets?.length === 0 ? (
                <div className="text-center py-6 text-gray-500">No active tickets assigned to you.</div>
              ) : (
                <div className="space-y-4">
                  {dashboard?.myTickets?.slice(0, 5).map(ticket => (
                    <div key={ticket.id} className="flex items-center justify-between p-3 rounded-lg border border-gray-100 dark:border-gray-800 hover:bg-gray-50 dark:hover:bg-gray-800/50 transition-colors">
                      <div className="min-w-0 flex-1">
                        <Link href={`/tickets/${ticket.id}`} className="font-medium text-sm hover:text-primary truncate block">
                          {ticket.title}
                        </Link>
                        <div className="flex items-center gap-2 mt-1 text-xs text-gray-500">
                          <span className="truncate">{ticket.clientName}</span>
                          <span>•</span>
                          <span>{ticket.status}</span>
                        </div>
                      </div>
                      <Badge variant={ticket.priority === 'Critical' || ticket.priority === 'High' ? 'destructive' : 'secondary'} className="ml-2 whitespace-nowrap">
                        {ticket.priority}
                      </Badge>
                    </div>
                  ))}
                </div>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="flex flex-row items-center justify-between pb-2">
              <CardTitle className="text-lg font-semibold flex items-center gap-2">
                <CheckSquare className="h-5 w-5 text-primary" /> My Tasks
              </CardTitle>
              <Link href="/tasks" className="text-sm text-primary hover:underline">View all</Link>
            </CardHeader>
            <CardContent>
              {dashboard?.myTasks?.length === 0 ? (
                <div className="text-center py-6 text-gray-500">No tasks assigned to you.</div>
              ) : (
                <div className="space-y-3">
                  {dashboard?.myTasks?.slice(0, 5).map(task => (
                    <div key={task.id} className="flex items-start gap-3 p-3 rounded-lg border border-gray-100 dark:border-gray-800 hover:bg-gray-50 dark:hover:bg-gray-800/50 transition-colors">
                      <div className="mt-0.5 h-4 w-4 rounded border border-gray-300 dark:border-gray-600 flex-shrink-0" />
                      <div className="min-w-0 flex-1">
                        <div className="font-medium text-sm truncate">{task.title}</div>
                        <div className="flex items-center gap-2 mt-1 text-xs text-gray-500">
                          {task.clientName && <span className="truncate">{task.clientName}</span>}
                          {task.clientName && <span>•</span>}
                          <span className="flex items-center gap-1">
                            <CalendarIcon className="h-3 w-3" /> 
                            {fmtDate(task.dueDate)}
                          </span>
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </CardContent>
          </Card>
        </div>

        <div className="space-y-6">
          <Card>
            <CardHeader className="pb-2">
              <CardTitle className="text-lg font-semibold flex items-center gap-2">
                <Megaphone className="h-5 w-5 text-primary" /> Announcements
              </CardTitle>
            </CardHeader>
            <CardContent>
              {dashboard?.announcements?.length === 0 ? (
                <div className="text-center py-6 text-gray-500">No recent announcements.</div>
              ) : (
                <div className="space-y-4">
                  {dashboard?.announcements?.slice(0, 3).map(ann => (
                    <div key={ann.id} className="border-b border-gray-100 dark:border-gray-800 pb-3 last:border-0 last:pb-0">
                      <div className="font-medium text-sm mb-1">{ann.title}</div>
                      <p className="text-xs text-gray-600 dark:text-gray-400 line-clamp-2">{ann.body}</p>
                      <div className="text-[10px] text-gray-500 mt-2">
                        {ann.publishedByName} • {fmtDate(ann.publishedAt)}
                      </div>
                    </div>
                  ))}
                  <Link href="/announcements" className="block text-center text-sm text-primary hover:underline mt-2">
                    View all announcements
                  </Link>
                </div>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="pb-2">
              <CardTitle className="text-lg font-semibold flex items-center gap-2">
                <ListChecks className="h-5 w-5 text-primary" /> Daily Checklist
              </CardTitle>
            </CardHeader>
            <CardContent>
              {dashboard?.checklist ? (
                <div className="space-y-3">
                  <div className="flex items-center justify-between text-sm mb-2">
                    <span className="text-gray-500">Progress</span>
                    <span className="font-medium">{dashboard.checklist.completionPercent}%</span>
                  </div>
                  <div className="w-full bg-gray-100 dark:bg-gray-800 rounded-full h-2">
                    <div 
                      className="bg-primary h-2 rounded-full transition-all duration-500" 
                      style={{ width: `${dashboard.checklist.completionPercent}%` }}
                    />
                  </div>
                  <Link href="/checklists" className="block w-full">
                    <Button variant="outline" className="w-full mt-4 text-sm">
                      Complete Checklist
                    </Button>
                  </Link>
                </div>
              ) : (
                <div className="text-center py-6 text-gray-500 text-sm">No checklist for today.</div>
              )}
            </CardContent>
          </Card>
        </div>
      </div>
    </div>
  );
}
import { CheckSquare, ListChecks } from "lucide-react";