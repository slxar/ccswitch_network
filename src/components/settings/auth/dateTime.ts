export function formatCompactDateTime(date: Date, timeZone?: string) {
  const { year, month, day, hour, minute, second } = Object.fromEntries(
    new Intl.DateTimeFormat("en", {
      calendar: "iso8601",
      numberingSystem: "latn",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23",
      timeZone,
    })
      .formatToParts(date)
      .map(({ type, value }) => [type, value]),
  );
  return `${year.padStart(4, "0")}-${month}-${day} ${hour}:${minute}:${second}`;
}

export function formatLocalizedDateTime(
  date: Date,
  locale: string | undefined,
  timeZone?: string,
) {
  return date.toLocaleString(locale, {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    second: "2-digit",
    timeZoneName: "short",
    timeZone,
  });
}

export function timeZoneCity(timeZone: string) {
  return timeZone.replace(/^.*\//, "").replace(/_/g, " ");
}
