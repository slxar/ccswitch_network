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

function CompactExpiryTime({ value }: { value: string }) {
  const [calendarDate, clockTime] = value.split(" ");
  return (
    <>
      <span className="whitespace-nowrap">{calendarDate}</span>{" "}
      <span className="whitespace-nowrap">{clockTime}</span>
    </>
  );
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
  const [before, after] = t("authCenter.subscriptionActiveUntil", {
    date: compact,
  }).split(compact);
  const dateTime = date.toISOString();
  const local = formatLocalizedDateTime(date, locale);
  const additional =
    timeZone && isQuotaResetTimeZone(timeZone)
      ? {
          time: formatCompactDateTime(date, timeZone),
          city: timeZoneCity(timeZone),
          localized: formatLocalizedDateTime(date, locale, timeZone),
        }
      : null;
  const sameTime = additional !== null && additional.time === compact;
  const title = additional
    ? `${local}\n${additional.city} · ${additional.localized}`
    : local;

  return (
    <p className={className}>
      <time className="block tabular-nums" dateTime={dateTime} title={title}>
        {before}
        <CompactExpiryTime value={compact} />
        {after}
        {sameTime && ` · ${additional.city}`}
      </time>
      {additional && !sameTime && (
        <time
          className="block text-caption tabular-nums text-fg-3"
          dateTime={dateTime}
          title={`${additional.city} · ${additional.localized}`}
        >
          {additional.city} · <CompactExpiryTime value={additional.time} />
        </time>
      )}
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
