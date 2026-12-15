import { useContext } from "react";
import { skipToken, useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { subscriptionApi } from "@/lib/api/subscription";
import {
  formatCompactDateTime,
  formatLocalizedDateTime,
  timeZoneCity,
} from "./dateTime";
import {
  AuthQuotaResetTimeZoneContext,
  isQuotaResetTimeZone,
} from "./quotaReset";

export function useChatGptSubscriptionExpiry(accountId: string | null) {
  return useQuery({
    queryKey: ["codex_oauth", "subscription-expiry", accountId],
    queryFn:
      accountId === null
        ? skipToken
        : () => subscriptionApi.getCodexOauthSubscriptionExpiry(accountId),
    staleTime: 10 * 60 * 1000,
    retry: false,
    refetchOnWindowFocus: false,
  });
}

export function SubscriptionExpiryDate({
  expiresAt,
  timeZone,
  className,
}: {
  expiresAt: number | null | undefined;
  timeZone?: string | null;
  className?: string;
}) {
  const { t, i18n } = useTranslation();
  if (expiresAt == null) return null;
  const date = new Date(expiresAt);
  if (Number.isNaN(date.getTime())) return null;

  const locale = i18n.resolvedLanguage ?? i18n.language;
  const compact = formatCompactDateTime(date);
  const [calendarDate, clockTime] = compact.split(" ");
  const [before, after] = t("authCenter.subscriptionActiveUntil", {
    date: compact,
  }).split(compact);
  const local = formatLocalizedDateTime(date, locale);
  const title =
    timeZone && isQuotaResetTimeZone(timeZone)
      ? `${local}\n${timeZoneCity(timeZone)} · ${formatLocalizedDateTime(date, locale, timeZone)}`
      : local;

  return (
    <p className={className}>
      <time
        className="tabular-nums"
        dateTime={date.toISOString()}
        title={title}
      >
        {before}
        <span className="whitespace-nowrap">{calendarDate}</span>{" "}
        <span className="whitespace-nowrap">{clockTime}</span>
        {after}
      </time>
    </p>
  );
}

export function ChatGptSubscriptionExpiry({
  accountId,
}: {
  accountId: string;
}) {
  const { data } = useChatGptSubscriptionExpiry(accountId);
  const timeZone = useContext(AuthQuotaResetTimeZoneContext);
  return (
    <SubscriptionExpiryDate
      expiresAt={data}
      timeZone={timeZone}
      className="text-caption text-fg-2"
    />
  );
}
