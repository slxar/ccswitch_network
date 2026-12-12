import { skipToken, useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { subscriptionApi } from "@/lib/api/subscription";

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
  className,
}: {
  expiresAt: number | null | undefined;
  className?: string;
}) {
  const { t, i18n } = useTranslation();
  if (expiresAt == null) return null;
  const date = new Date(expiresAt);
  if (Number.isNaN(date.getTime())) return null;

  return (
    <p className={className}>
      <time dateTime={date.toISOString()}>
        {t("authCenter.subscriptionActiveUntil", {
          date: new Intl.DateTimeFormat(
            i18n.resolvedLanguage ?? i18n.language,
            {
              dateStyle: "medium",
            },
          ).format(date),
        })}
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
  return (
    <SubscriptionExpiryDate
      expiresAt={data}
      className="text-caption text-fg-2"
    />
  );
}
