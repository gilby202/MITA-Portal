import { useCallback } from "react";
import { useDateTimeFormat } from "@/providers/date-time-format-provider";
import {
  formatDate,
  formatTime,
  formatDateTime,
  formatDayHeader,
  formatRelativeWithTooltip,
} from "@/lib/date-format";
import type { DateTimeFormatSettings } from "@workspace/api-client-react";

export function useDateFormat() {
  const fmt = useDateTimeFormat();

  const fmtDate = useCallback(
    (d: string | Date | null | undefined) => formatDate(d, fmt),
    [fmt],
  );
  const fmtTime = useCallback(
    (d: string | Date | null | undefined) => formatTime(d, fmt),
    [fmt],
  );
  const fmtDateTime = useCallback(
    (d: string | Date | null | undefined) => formatDateTime(d, fmt),
    [fmt],
  );
  const fmtDayHeader = useCallback(
    (d: Date) => formatDayHeader(d, fmt),
    [fmt],
  );
  const fmtRelative = useCallback(
    (d: string | Date | null | undefined) => formatRelativeWithTooltip(d, fmt),
    [fmt],
  );

  return { fmt, fmtDate, fmtTime, fmtDateTime, fmtDayHeader, fmtRelative };
}

export type { DateTimeFormatSettings };
