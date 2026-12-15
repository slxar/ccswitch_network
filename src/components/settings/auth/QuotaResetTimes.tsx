import { useTranslation } from "react-i18next";
import { cn } from "@/lib/utils";
import { formatCompactDateTime, timeZoneCity } from "./dateTime";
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

export function CompactQuotaResetTimes({
  reset,
}: {
  reset: NonNullable<ReturnType<typeof accountQuotaReset>>;
}) {
  const { t } = useTranslation();
  const date = reset.instant ? new Date(reset.instant) : null;
  const local = date ? formatCompactDateTime(date) : reset.dateTime;
  const localLabel = t("providerDiagnostics.resetsAt", { time: reset.text });
  const additional =
    date && reset.additional
      ? {
          time: formatCompactDateTime(date, reset.additional.timeZone),
          city: timeZoneCity(reset.additional.timeZone),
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
