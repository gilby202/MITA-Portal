import { useState } from "react";
import { AlertCircle, AtSign, Bell, CheckCircle2, ChevronDown, Info, Megaphone } from "lucide-react";

type LegendItem = {
  swatch: React.ReactNode;
  label: string;
  description: string;
};

function buildItems(opts: { includeAnnouncement: boolean }): LegendItem[] {
  const items: LegendItem[] = [
    {
      swatch: <AlertCircle className="h-4 w-4 text-destructive" aria-hidden="true" />,
      label: "Alert",
      description: "Something needs your attention",
    },
    {
      swatch: <CheckCircle2 className="h-4 w-4 text-green-500" aria-hidden="true" />,
      label: "Success",
      description: "An action completed successfully",
    },
    {
      swatch: <Info className="h-4 w-4 text-primary" aria-hidden="true" />,
      label: "Info",
      description: "General update or status",
    },
    {
      swatch: <AtSign className="h-4 w-4 text-primary" aria-hidden="true" />,
      label: "Mention",
      description: "You were @-mentioned",
    },
  ];
  if (opts.includeAnnouncement) {
    items.push({
      swatch: <Megaphone className="h-4 w-4 text-primary" aria-hidden="true" />,
      label: "Announcement",
      description: "Company-wide announcement",
    });
  }
  items.push(
    {
      swatch: (
        <span
          aria-hidden="true"
          className="inline-block h-2.5 w-2.5 rounded-full bg-red-600"
        />
      ),
      label: "Unread",
      description: "Red dot or tinted row means you have not opened it yet",
    },
    {
      swatch: (
        <span
          aria-hidden="true"
          className="inline-flex items-center justify-center min-w-[18px] h-[18px] px-1 rounded-full bg-red-600 text-white text-[10px] font-semibold leading-none"
        >
          3
        </span>
      ),
      label: "Bell badge",
      description: "Number of unread notifications",
    },
    {
      swatch: (
        <span
          aria-hidden="true"
          className="inline-block h-2.5 w-2.5 rounded-full bg-green-500"
        />
      ),
      label: "Live: connected",
      description: "Real-time updates are flowing",
    },
    {
      swatch: (
        <span
          aria-hidden="true"
          className="inline-block h-2.5 w-2.5 rounded-full bg-amber-500 animate-pulse"
        />
      ),
      label: "Live: reconnecting",
      description: "Real-time updates are paused while we reconnect",
    },
  );
  return items;
}

export interface NotificationLegendProps {
  compact?: boolean;
  includeAnnouncement?: boolean;
  className?: string;
}

export function NotificationLegend({
  compact = false,
  includeAnnouncement = true,
  className,
}: NotificationLegendProps) {
  const items = buildItems({ includeAnnouncement });

  if (compact) {
    return (
      <ul
        className={`grid grid-cols-2 gap-x-3 gap-y-1.5 text-[11px] text-gray-600 dark:text-gray-300 ${className ?? ""}`}
        data-testid="notification-legend-compact"
      >
        {items.map((it) => (
          <li key={it.label} className="flex items-center gap-1.5 min-w-0">
            <span className="shrink-0 inline-flex items-center justify-center w-4">
              {it.swatch}
            </span>
            <span className="truncate" title={it.description}>{it.label}</span>
          </li>
        ))}
      </ul>
    );
  }

  return (
    <ul
      className={`grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-2 text-sm ${className ?? ""}`}
      data-testid="notification-legend"
    >
      {items.map((it) => (
        <li key={it.label} className="flex items-start gap-2">
          <span className="shrink-0 mt-0.5 inline-flex items-center justify-center w-5">
            {it.swatch}
          </span>
          <span className="min-w-0">
            <span className="font-medium text-gray-900 dark:text-gray-100">{it.label}</span>
            <span className="text-gray-500 dark:text-gray-400"> — {it.description}</span>
          </span>
        </li>
      ))}
    </ul>
  );
}

export interface CollapsibleNotificationLegendProps {
  compact?: boolean;
  includeAnnouncement?: boolean;
  defaultOpen?: boolean;
}

export function CollapsibleNotificationLegend({
  compact = false,
  includeAnnouncement = true,
  defaultOpen = false,
}: CollapsibleNotificationLegendProps) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <div data-testid="notification-legend-collapsible">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="flex items-center gap-1 text-xs text-gray-500 hover:text-gray-700 dark:text-gray-400 dark:hover:text-gray-200"
        data-testid="notification-legend-toggle"
      >
        <Bell className="h-3.5 w-3.5" aria-hidden="true" />
        <span>{open ? "Hide legend" : "What do the colors mean?"}</span>
        <ChevronDown
          className={`h-3.5 w-3.5 transition-transform ${open ? "rotate-180" : ""}`}
          aria-hidden="true"
        />
      </button>
      {open && (
        <div className="mt-2">
          <NotificationLegend compact={compact} includeAnnouncement={includeAnnouncement} />
        </div>
      )}
    </div>
  );
}
