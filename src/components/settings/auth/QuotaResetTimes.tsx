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
