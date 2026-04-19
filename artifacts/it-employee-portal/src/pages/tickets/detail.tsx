import { useParams, Link } from "wouter";
import { useGetTicket } from "@workspace/api-client-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { ArrowLeft, Clock, MessageSquare, Paperclip, Activity } from "lucide-react";

export default function TicketDetail() {
  const { id } = useParams<{ id: string }>();
  const { data: ticket, isLoading } = useGetTicket(id || "");

  if (isLoading) return <div className="p-8"><Skeleton className="h-64 w-full" /></div>;
  if (!ticket) return <div>Ticket not found</div>;

  return (
    <div className="space-y-6 max-w-5xl mx-auto">
      <div>
        <Link href="/tickets" className="inline-flex items-center text-sm text-gray-500 hover:text-gray-900 dark:hover:text-gray-100 mb-4">
          <ArrowLeft className="mr-1 h-4 w-4" /> Back to tickets
        </Link>
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <h1 className="text-2xl font-bold tracking-tight text-gray-900 dark:text-white">
              {ticket.title}
            </h1>
            <div className="flex items-center gap-2 mt-2 text-sm text-gray-500">
              <span>Ticket #{ticket.id.slice(0,8)}</span>
              <span>•</span>
              <span className="font-medium text-gray-900 dark:text-gray-100">{ticket.clientName}</span>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <Badge variant="outline" className="text-sm px-3 py-1">{ticket.status}</Badge>
            <Badge variant={ticket.priority === 'Critical' || ticket.priority === 'High' ? 'destructive' : 'secondary'} className="text-sm px-3 py-1">
              {ticket.priority}
            </Badge>
          </div>
        </div>
      </div>
      
      {/* Detail placeholder for task constraints */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
        <div className="md:col-span-2 space-y-6">
          <div className="bg-white dark:bg-gray-950 rounded-xl border border-gray-200 dark:border-gray-800 p-6">
            <h3 className="font-semibold text-lg mb-4">Description</h3>
            <p className="text-gray-700 dark:text-gray-300 text-sm whitespace-pre-wrap">
              This is a placeholder for the ticket description.
            </p>
          </div>
        </div>
        <div className="space-y-6">
           <div className="bg-white dark:bg-gray-950 rounded-xl border border-gray-200 dark:border-gray-800 p-6">
             <h3 className="font-semibold mb-4 text-sm uppercase tracking-wider text-gray-500">Details</h3>
             <dl className="space-y-3 text-sm">
               <div className="flex justify-between">
                 <dt className="text-gray-500">Assigned To</dt>
                 <dd className="font-medium">{ticket.assignedToName || 'Unassigned'}</dd>
               </div>
               <div className="flex justify-between">
                 <dt className="text-gray-500">Category</dt>
                 <dd className="font-medium">{ticket.category}</dd>
               </div>
               <div className="flex justify-between">
                 <dt className="text-gray-500">Created By</dt>
                 <dd className="font-medium">{ticket.createdByName}</dd>
               </div>
             </dl>
           </div>
        </div>
      </div>
    </div>
  );
}