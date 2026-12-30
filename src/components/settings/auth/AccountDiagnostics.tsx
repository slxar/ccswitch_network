import { QuotaOperations } from "@/components/usage/OperationStats";
import { invoke } from "@tauri-apps/api/core";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Loader2, Play, RefreshCw } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { useNow } from "@/components/quota/QuotaLines";
import { hasLiveQuotaLine } from "@/components/quota/quotaRules";
import { useSettingsQuery } from "@/lib/query/queries";
import {
  DiagnosticModelTest,
  useCodexDiagnosticModels,
} from "@/components/providers/ProviderDiagnostics";
import { extractErrorMessage } from "@/utils/errorUtils";
import {
  readAccountDiagnostics,
  type AccountDiagnosticsData,
  type DiagnosticAccount,
} from "./accountDiagnosticsData";
import {
  SubscriptionExpiryDate,
  useChatGptSubscriptionExpiry,
} from "./ChatGptSubscriptionExpiry";
import { accountQuotaReset } from "./quotaReset";
import { QuotaResetTimes } from "./QuotaResetTimes";

export type AccountDiagnosticView = "test" | "usage";

export function AccountDiagnosticsItems({
  onSelect,
}: {
  onSelect: (view: AccountDiagnosticView) => void;
}) {
  const { t } = useTranslation();
  return (
    <>
      <DropdownMenuItem onSelect={() => onSelect("test")}>
        {t("providerDiagnostics.testAccount")}
      </DropdownMenuItem>
      <DropdownMenuItem onSelect={() => onSelect("usage")}>
        {t("providerDiagnostics.usageDetails")}
      </DropdownMenuItem>
    </>
  );
}

interface Props {
  account: DiagnosticAccount;
  login: string;
  view: AccountDiagnosticView;
  onClose: () => void;
  restoreFocus: () => void;
}

function useAccountDiagnosticReader(account: DiagnosticAccount) {
  const { t, i18n } = useTranslation();
  const { data: settings } = useSettingsQuery();
  const display = settings?.quotaDisplay === "used" ? "used" : "left";
  const locale = i18n.resolvedLanguage ?? i18n.language;
  return {
    locale,
    display,
    timeZone: settings?.quotaResetTimeZone,
    read: () => readAccountDiagnostics(account, { t, locale, display }),
  };
}

function ChatGptTest({ id }: { id: string }) {
  const models = useCodexDiagnosticModels(id);
  return (
    <DiagnosticModelTest
      models={models.data?.map(({ id: modelId }) => modelId) ?? []}
      runModel={(model) =>
        invoke("test_chatgpt_account_model", { accountId: id, model })
      }
    />
  );
}

function ConnectionTest({ account }: { account: DiagnosticAccount }) {
  const { t } = useTranslation();
  const { read } = useAccountDiagnosticReader(account);
  const test = useMutation({
    mutationFn: async () => {
      const start = performance.now();
      const result = await read();
      return { ...result, elapsed: Math.round(performance.now() - start) };
    },
  });
  const outcome = test.data?.outcome;
  const failed = test.isError || outcome === "failed";
  const label = failed
    ? t("providerDiagnostics.failed")
    : outcome === "verified"
      ? t("providerDiagnostics.connectionVerified")
      : outcome === "local"
        ? t("providerDiagnostics.localAccountCheck")
        : t("providerDiagnostics.accountCheckUnavailable");
  const note = test.isError
    ? extractErrorMessage(test.error)
    : (test.data?.note ??
      (test.data?.state?.kind === "failed"
        ? test.data.state.reason
        : undefined));

  return (
    <>
      <div className="space-y-3 px-6 py-4 text-body">
        <p className="text-fg-2">
          {t(
            account.target === "qoder_oauth"
              ? "providerDiagnostics.localAccountCheckHint"
              : "providerDiagnostics.connectionCheckHint",
          )}
        </p>
        <div role="status" className="space-y-1">
          {test.isPending ? (
            <p>{t("providerDiagnostics.testing")}</p>
          ) : test.data || test.isError ? (
            <>
              <p className={failed ? "text-danger-text" : undefined}>{label}</p>
              {note && <p className="break-words text-fg-2">{note}</p>}
              {test.data && (
                <p className="text-caption text-fg-2">
                  {t("providerDiagnostics.elapsed", {
                    count: test.data.elapsed,
                  })}
                </p>
              )}
            </>
          ) : null}
        </div>
      </div>
      <DialogFooter>
        <CloseButton />
        <Button disabled={test.isPending} onClick={() => test.mutate()}>
          {test.isPending ? (
            <Loader2 className="h-4 w-4 animate-spin" />
          ) : (
            <Play className="h-4 w-4" />
          )}
          {t("providerDiagnostics.runTest")}
        </Button>
      </DialogFooter>
    </>
  );
}

function AccountQuotaDetails({
  account,
  refresh,
  data,
  timeZone,
}: {
  account: DiagnosticAccount;
  refresh: number;
  data: AccountDiagnosticsData;
  timeZone?: string | null;
}) {
  const { t, i18n } = useTranslation();
  const date = (time: string | number) =>
    new Date(time).toLocaleString(i18n.resolvedLanguage);
  const state = data.state;
  const now = useNow(
    state?.kind === "rows" &&
      state.rows.some(({ line }) => hasLiveQuotaLine(line)),
  );
  const notice =
    data.note ?? (state?.kind === "failed" ? state.reason : undefined);

  return (
    <>
      {notice && <p className="break-words text-fg-2">{notice}</p>}
      {data.saved && state?.kind === "rows" && (
        <p className="text-caption text-fg-2">
          {t("providerDiagnostics.savedUsage")}
        </p>
      )}
      {state?.kind === "rows" && state.rows.length > 0 ? (
        <dl className="divide-y divide-border">
          {state.rows.map(({ label, line }) => {
            const reset = accountQuotaReset(
              line.resetsAt,
              i18n.resolvedLanguage,
              now,
              timeZone,
            );
            return (
              <div key={line.key} className="space-y-1 py-2">
                <div className="flex items-baseline justify-between gap-3">
                  <dt className="font-medium">{label}</dt>
                  <dd className="text-end tabular-nums">
                    {line.value || line.text}
                  </dd>
                </div>
                {line.detail && (
                  <dd className="text-caption text-fg-2">{line.detail}</dd>
                )}
                {reset && (
                  <dd className="text-caption text-fg-2">
                    <QuotaResetTimes reset={reset} />
                  </dd>
                )}
                {"id" in account && line.tierName && reset?.instant && (
                  <dd>
                    <QuotaOperations
                      scope={{
                        kind: "account",
                        target: account.target,
                        id: account.id,
                      }}
                      name={line.tierName}
                      reset={reset.instant}
                      pace={line.paceWindow}
                      utilization={
                        data.tiers?.find((tier) => tier.name === line.tierName)
                          ?.utilization
                      }
                      queriedAt={data.queriedAt}
                      now={now}
                      refresh={refresh}
                    />
                  </dd>
                )}
                {line.breakdown && (
                  <dd>
                    <ul className="space-y-1 pt-1 text-caption text-fg-2">
                      {[
                        ...line.breakdown.items,
                        ...(line.breakdown.footer ?? []),
                      ].map((item) => (
                        <li
                          key={item.key}
                          className="flex justify-between gap-3"
                        >
                          <span>{item.label}</span>
                          <span>{item.value}</span>
                        </li>
                      ))}
                    </ul>
                  </dd>
                )}
              </div>
            );
          })}
        </dl>
      ) : (
        <p className="text-fg-2">
          {state?.kind === "note"
            ? state.text
            : t("providerDiagnostics.noAccountUsage")}
        </p>
      )}
      {data.queriedAt != null && (
        <p className="text-caption text-fg-2">
          {t("providerDiagnostics.asOf", { time: date(data.queriedAt) })}
        </p>
      )}
    </>
  );
}

function AccountUsage({ account }: { account: DiagnosticAccount }) {
  const { t } = useTranslation();
  const { read, locale, display, timeZone } =
    useAccountDiagnosticReader(account);
  const chatGptAccountId = account.target === "codex_oauth" ? account.id : null;
  const expiry = useChatGptSubscriptionExpiry(chatGptAccountId);
  const usage = useQuery({
    queryKey: ["account-diagnostics", account, locale, display],
    queryFn: read,
    retry: false,
    refetchOnWindowFocus: false,
  });
  return (
    <>
      <div className="min-h-0 space-y-3 overflow-auto px-6 py-4 text-body">
        <SubscriptionExpiryDate
          expiresAt={expiry.data}
          timeZone={timeZone}
          className="text-fg-2"
        />
        {usage.isPending && <p role="status">{t("common.loading")}</p>}
        {usage.isError && (
          <p role="alert" className="break-words text-danger-text">
            {extractErrorMessage(usage.error)}
          </p>
        )}
        {usage.data && (
          <AccountQuotaDetails
            account={account}
            refresh={usage.dataUpdatedAt}
            data={usage.data}
            timeZone={timeZone}
          />
        )}
      </div>
      <DialogFooter>
        <CloseButton />
        <Button
          variant="outline"
          disabled={usage.isFetching || expiry.isFetching}
          onClick={() => {
            void usage.refetch();
            if (chatGptAccountId !== null) void expiry.refetch();
          }}
        >
          <RefreshCw
            className={
              usage.isFetching || expiry.isFetching
                ? "h-4 w-4 animate-spin"
                : "h-4 w-4"
            }
          />
          {t("common.refresh")}
        </Button>
      </DialogFooter>
    </>
  );
}

function CloseButton() {
  const { t } = useTranslation();
  return (
    <DialogClose asChild>
      <Button type="button" variant="neutral">
        {t("common.close")}
      </Button>
    </DialogClose>
  );
}

export function AccountDiagnostics({
  account,
  login,
  view,
  onClose,
  restoreFocus,
}: Props) {
  const { t } = useTranslation();
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent
        zIndex="top"
        className="w-[calc(100%_-_1.5rem)]"
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          restoreFocus();
        }}
      >
        <DialogHeader>
          <DialogTitle>
            {t(
              view === "test"
                ? "providerDiagnostics.testAccount"
                : "providerDiagnostics.usageDetails",
            )}
          </DialogTitle>
          <DialogDescription className="break-words">{login}</DialogDescription>
        </DialogHeader>
        {view === "usage" ? (
          <AccountUsage account={account} />
        ) : account.target === "codex_oauth" ? (
          <ChatGptTest id={account.id} />
        ) : (
          <ConnectionTest account={account} />
        )}
      </DialogContent>
    </Dialog>
  );
}
