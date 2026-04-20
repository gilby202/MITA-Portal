import { useListTickets } from "@workspace/api-client-react";
import { useLocation } from "wouter";
import { Ticket, ArrowRight } from "lucide-react";

export function ActiveTicketBadge() {
  const [, setLocation] = useLocation();
  const { data: tickets } = useListTickets(
    { view: "mine" },
    { query: { refetchInterval: 60_000, staleTime: 30_000 } }
  );

  const activeTicket =
    tickets?.find((t) => t.hasActiveWork) ??
    tickets?.find((t) => t.status === "In Progress");
  if (!activeTicket) return null;

  return (
    <button
      onClick={() => setLocation(`/tickets/${activeTicket.id}`)}
      className="flex items-center gap-2 px-3 py-1.5 rounded-full text-xs font-medium bg-blue-600 hover:bg-blue-700 text-white transition-colors shadow-sm group max-w-[260px]"
      title={`Active ticket: #${activeTicket.ticketNumber} · ${activeTicket.title}`}
    >
      <span className="relative flex h-2 w-2 shrink-0">
        <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-white opacity-75" />
        <span className="relative inline-flex rounded-full h-2 w-2 bg-white" />
      </span>
      <Ticket className="h-3.5 w-3.5 shrink-0" />
      <span className="truncate hidden sm:inline">
        #{activeTicket.ticketNumber ?? activeTicket.id.slice(-4)} · {activeTicket.title}
      </span>
      <span className="sm:hidden">Active Ticket</span>
      <ArrowRight className="h-3.5 w-3.5 shrink-0 opacity-70 group-hover:translate-x-0.5 transition-transform" />
    </button>
  );
}
