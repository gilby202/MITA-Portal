import { format, formatDistanceToNow, isToday, isYesterday } from "date-fns";
import type { DateTimeFormatSettings } from "@workspace/api-client-react";
export type { DateTimeFormatSettings };

export const DEFAULT_DATE_TIME_FORMAT: DateTimeFormatSettings = {
  datePattern: "MM/dd/yyyy",
  timeFormat: "12h",
  showSeconds: false,
  weekStartDay: 0,
};

function toDate(d: string | Date | null | undefined): Date | null {
  if (!d) return null;
  // Guard against Date instances that are themselves Invalid (NaN time).
  // date-fns' format() throws RangeError("Invalid time value") on these,
  // which crashes the React tree. Returning null here funnels them into
  // the "—" fallback path the formatXxx helpers already use.
  if (d instanceof Date) return isNaN(d.getTime()) ? null : d;
  const parsed = new Date(d);
  return isNaN(parsed.getTime()) ? null : parsed;
}

function getTimePattern(fmt: DateTimeFormatSettings): string {
  const base = fmt.timeFormat === "24h" ? "HH:mm" : "h:mm";
  const secs = fmt.showSeconds ? ":ss" : "";
  const ampm = fmt.timeFormat === "12h" ? " a" : "";
  return base + secs + ampm;
}

export function formatDate(
  d: string | Date | null | undefined,
  fmt: DateTimeFormatSettings = DEFAULT_DATE_TIME_FORMAT,
): string {
  const date = toDate(d);
  if (!date) return "—";
  return format(date, fmt.datePattern);
}

export function formatTime(
  d: string | Date | null | undefined,
  fmt: DateTimeFormatSettings = DEFAULT_DATE_TIME_FORMAT,
): string {
  const date = toDate(d);
  if (!date) return "—";
  return format(date, getTimePattern(fmt));
}

export function formatDateTime(
  d: string | Date | null | undefined,
  fmt: DateTimeFormatSettings = DEFAULT_DATE_TIME_FORMAT,
): string {
  const date = toDate(d);
  if (!date) return "—";
  return format(date, `${fmt.datePattern} ${getTimePattern(fmt)}`);
}

export function formatDayHeader(
  date: Date,
  fmt: DateTimeFormatSettings = DEFAULT_DATE_TIME_FORMAT,
): string {
  if (isToday(date)) return "Today";
  if (isYesterday(date)) return "Yesterday";
  return format(date, fmt.datePattern);
}

export function formatRelativeWithTooltip(
  d: string | Date | null | undefined,
  fmt: DateTimeFormatSettings = DEFAULT_DATE_TIME_FORMAT,
): { relative: string; absolute: string } {
  const date = toDate(d);
  if (!date) return { relative: "—", absolute: "—" };
  return {
    relative: formatDistanceToNow(date, { addSuffix: true }),
    absolute: formatDateTime(date, fmt),
  };
}

export function getWeekStart(
  reference: Date,
  fmt: DateTimeFormatSettings = DEFAULT_DATE_TIME_FORMAT,
): Date {
  const d = new Date(reference);
  const day = d.getDay();
  const startDay = fmt.weekStartDay;
  const diff = (day - startDay + 7) % 7;
  d.setDate(d.getDate() - diff);
  d.setHours(0, 0, 0, 0);
  return d;
}
