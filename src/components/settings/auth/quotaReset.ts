import { parseTimestampMs } from "@/components/quota/quotaRules";

export function accountQuotaReset(
  value: string | null | undefined,
  locale: string,
  now: number,
) {
  const dateTime = value?.trim();
  if (!dateTime) return null;
  const ms = parseTimestampMs(dateTime);
  if (ms === null) return null;

  // Older Copilot responses give a calendar date without a reset instant.
  if (/^\d{4}-\d{2}-\d{2}$/.test(dateTime)) {
    if (new Date(ms).toISOString().slice(0, 10) !== dateTime) return null;
    if (dateTime < new Date(now).toISOString().slice(0, 10)) return null;
    return { dateTime, text: dateTime, instant: null };
  }
  if (ms <= now || !/T.*(?:Z|[+-]\d{2}:?\d{2})$/i.test(dateTime)) return null;
  const text = new Date(ms).toLocaleString(locale, {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    second: "2-digit",
    timeZoneName: "short",
  });
  return { dateTime, text, instant: dateTime };
}
