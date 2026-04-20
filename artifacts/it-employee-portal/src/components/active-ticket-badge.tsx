import { useState, useRef, useEffect } from "react";
import { useListTickets } from "@workspace/api-client-react";
import { useLocation } from "wouter";
import { Ticket, ArrowRight, ChevronDown } from "lucide-react";

const MAX_VISIBLE = 2;

export function ActiveTicketBadge() {
  const [, setLocation] = useLocation();
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const { data: tickets } = useListTickets(
    { view: "working" },
    { query: { refetchInterval: 15_000, staleTime: 5_000 } }
  );

  useEffect(() => {
    if (!open) return;
    function handleClickOutside(e: MouseEvent) {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    }
    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, [open]);

  const active = tickets ?? [];
  if (active.length === 0) return null;

  const visible = active.slice(0, MAX_VISIBLE);
  const overflow = active.slice(MAX_VISIBLE);

  return (
    <div ref={containerRef} className="flex items-center gap-1.5 relative">
      {visible.map(t => (
        <button
          key={t.id}
          onClick={() => setLocation(`/tickets/${t.id}`)}
          className="flex items-center gap-2 px-3 py-1.5 rounded-full text-xs font-medium bg-blue-600 hover:bg-blue-700 text-white transition-colors shadow-sm group max-w-[220px]"
          title={`Active ticket: #${t.ticketNumber} · ${t.title}`}
        >
          <span className="relative flex h-2 w-2 shrink-0">
            <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-white opacity-75" />
            <span className="relative inline-flex rounded-full h-2 w-2 bg-white" />
          </span>
          <Ticket className="h-3.5 w-3.5 shrink-0" />
          <span className="truncate hidden sm:inline">
            #{t.ticketNumber ?? t.id.slice(-4)} · {t.title}
          </span>
          <span className="sm:hidden">#{t.ticketNumber}</span>
          <ArrowRight className="h-3.5 w-3.5 shrink-0 opacity-70 group-hover:translate-x-0.5 transition-transform" />
        </button>
      ))}

      {overflow.length > 0 && (
        <>
          <button
            onClick={() => setOpen(o => !o)}
            className="flex items-center gap-1 px-2.5 py-1.5 rounded-full text-xs font-medium bg-blue-100 text-blue-700 hover:bg-blue-200 dark:bg-blue-900/40 dark:text-blue-300 dark:hover:bg-blue-900/60 transition-colors shadow-sm"
            title={`${overflow.length} more active ticket${overflow.length > 1 ? "s" : ""}`}
            aria-haspopup="menu"
            aria-expanded={open}
          >
            +{overflow.length}
            <ChevronDown className={`h-3 w-3 transition-transform ${open ? "rotate-180" : ""}`} />
          </button>
          {open && (
            <div
              role="menu"
              className="absolute right-0 top-full mt-2 w-72 max-h-80 overflow-y-auto rounded-lg border border-gray-200 dark:border-gray-800 bg-white dark:bg-gray-950 shadow-lg z-50 py-1"
            >
              <div className="px-3 py-1.5 text-[10px] font-semibold uppercase tracking-wide text-gray-500 dark:text-gray-400 border-b border-gray-100 dark:border-gray-800">
                {active.length} Active Tickets
              </div>
              {overflow.map(t => (
                <button
                  key={t.id}
                  role="menuitem"
                  onClick={() => { setLocation(`/tickets/${t.id}`); setOpen(false); }}
                  className="w-full text-left px-3 py-2 hover:bg-gray-50 dark:hover:bg-gray-900 flex items-center gap-2 text-xs"
                >
                  <span className="relative flex h-2 w-2 shrink-0">
                    <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-blue-500 opacity-75" />
                    <span className="relative inline-flex rounded-full h-2 w-2 bg-blue-600" />
                  </span>
                  <Ticket className="h-3.5 w-3.5 shrink-0 text-blue-600 dark:text-blue-400" />
                  <span className="font-mono text-gray-500 dark:text-gray-400 shrink-0">#{t.ticketNumber}</span>
                  <span className="truncate text-gray-900 dark:text-gray-100">{t.title}</span>
                </button>
              ))}
            </div>
          )}
        </>
      )}
    </div>
  );
}
