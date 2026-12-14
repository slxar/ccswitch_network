import { createContext } from "react";
import { parseTimestampMs } from "@/components/quota/quotaRules";

export const AuthQuotaResetTimeZoneContext = createContext<string | null>(null);

const RESET_DATE_TIME =
  /^(\d{4}-\d{2}-\d{2})(T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2}))?$/i;

export function isQuotaResetTimeZone(timeZone: string) {
  // Intl can also accept offsets such as +05:00. Store named zones.
  if (!/^[a-z][\w+-]*(?:\/[\w+-]+)*$/i.test(timeZone)) return false;
  try {
    new Intl.DateTimeFormat(undefined, { timeZone });
    return true;
  } catch {
    return false;
  }
}

export function accountQuotaReset(
  value: string | null | undefined,
  locale: string | undefined,
  now: number,
  timeZone?: string | null,
) {
  const dateTime = value?.trim() ?? "";
  const match = RESET_DATE_TIME.exec(dateTime);
  if (!match) return null;
  const [, calendarDate, clockTime] = match;
  const calendarMs = parseTimestampMs(calendarDate);
  if (
    calendarMs === null ||
    new Date(calendarMs).toISOString().slice(0, 10) !== calendarDate
  ) {
    return null;
  }

  // Older Copilot responses give a calendar date without a reset instant.
  if (!clockTime) {
    if (calendarDate < new Date(now).toISOString().slice(0, 10)) return null;
    return { dateTime: calendarDate, text: calendarDate, instant: null };
  }
  const ms = parseTimestampMs(dateTime);
  if (ms === null || ms <= now) return null;

  const date = new Date(ms);
  const options: Intl.DateTimeFormatOptions = {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    second: "2-digit",
    timeZoneName: "short",
  };
  const text = date.toLocaleString(locale, options);
  const additional =
    timeZone && isQuotaResetTimeZone(timeZone)
      ? {
          timeZone,
          text: date.toLocaleString(locale, { ...options, timeZone }),
        }
      : undefined;
  return { dateTime, text, instant: dateTime, additional };
}
