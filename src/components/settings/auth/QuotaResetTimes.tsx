import { useTranslation } from "react-i18next";
import { cn } from "@/lib/utils";
import type { accountQuotaReset } from "./quotaReset";

export function QuotaResetTimes({
  reset,
  className,
}: {
  reset: ReturnType<typeof accountQuotaReset>;
  className?: string;
}) {
  const { t } = useTranslation();
  if (!reset) return null;

  return (
    <>
      <time className={cn("block", className)} dateTime={reset.dateTime}>
        {t("providerDiagnostics.resetsAt", { time: reset.text })}
      </time>
      {reset.additional && (
        <time className={cn("block", className)} dateTime={reset.dateTime}>
          {t("providerDiagnostics.resetsAtInTimeZone", {
            time: reset.additional.text,
            timeZone: reset.additional.timeZone,
          })}
        </time>
      )}
    </>
  );
}

function compactResetTime(date: Date, timeZone?: string) {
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

export function CompactQuotaResetTimes({
  reset,
}: {
  reset: NonNullable<ReturnType<typeof accountQuotaReset>>;
}) {
  const { t } = useTranslation();
  const date = reset.instant ? new Date(reset.instant) : null;
  const local = date ? compactResetTime(date) : reset.dateTime;
  const localLabel = t("providerDiagnostics.resetsAt", { time: reset.text });
  const additional =
    date && reset.additional
      ? {
          time: compactResetTime(date, reset.additional.timeZone),
          city: reset.additional.timeZone
            .replace(/^.*\//, "")
            .replace(/_/g, " "),
          label: t("providerDiagnostics.resetsAtInTimeZone", {
            time: reset.additional.text,
            timeZone: reset.additional.timeZone,
          }),
        }
      : null;
  const sameTime = additional !== null && additional.time === local;
  const title = sameTime ? `${localLabel} · ${additional.label}` : localLabel;

  return (
    <div className="auth-quota-times min-w-0 text-caption leading-tight tabular-nums text-fg-3">
      <time className="block" dateTime={reset.dateTime} title={title}>
        <span className="sr-only">{title}</span>
        <span aria-hidden="true">
          {t("providerDiagnostics.resetsAt", {
            time: local.replace(" ", "\u00a0"),
          })}
          {sameTime && ` · ${additional.city}`}
        </span>
      </time>
      {additional && !sameTime && (
        <time
          className="block"
          dateTime={reset.dateTime}
          title={additional.label}
        >
          <span className="sr-only">{additional.label}</span>
          <span aria-hidden="true">
            {additional.city} ·{" "}
            <span className="whitespace-nowrap">{additional.time}</span>
          </span>
        </time>
      )}
    </div>
  );
}
