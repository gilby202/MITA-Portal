import { createContext, useContext } from "react";
import { useGetDateTimeFormat } from "@workspace/api-client-react";
import type { DateTimeFormatSettings } from "@workspace/api-client-react";
import { DEFAULT_DATE_TIME_FORMAT } from "@/lib/date-format";

const DateTimeFormatContext = createContext<DateTimeFormatSettings>(DEFAULT_DATE_TIME_FORMAT);

export function DateTimeFormatProvider({ children }: { children: React.ReactNode }) {
  const { data } = useGetDateTimeFormat({
    query: {
      staleTime: 60_000,
      refetchInterval: 5 * 60_000,
      retry: false,
    },
  });

  const fmt = data ?? DEFAULT_DATE_TIME_FORMAT;

  return (
    <DateTimeFormatContext.Provider value={fmt}>
      {children}
    </DateTimeFormatContext.Provider>
  );
}

export function useDateTimeFormat(): DateTimeFormatSettings {
  return useContext(DateTimeFormatContext);
}
