import { useId, useMemo, useState } from "react";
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
import { QuotaOperations } from "@/components/usage/OperationStats";
import { tierLabel } from "@/components/SubscriptionQuotaFooter";
import { Input } from "@/components/ui/input";
import { useNow } from "@/components/quota/QuotaLines";
import { hasLiveQuotaLine } from "@/components/quota/quotaRules";
import { accountQuotaReset } from "@/components/settings/auth/quotaReset";
import { QuotaResetTimes } from "@/components/settings/auth/QuotaResetTimes";
import { useMoneyFormat } from "@/hooks/useMoneyFormat";
import type { AppId } from "@/lib/api";
import { streamCheckProvider } from "@/lib/api/connectivity-check";
import { fetchCodexOauthModels } from "@/lib/api/model-fetch";
import { useSettingsQuery } from "@/lib/query/queries";
import {
  useCodexOauthQuota,
  useSubscriptionQuota,
} from "@/lib/query/subscription";
import type { Provider } from "@/types";
import type { UsageSummary } from "@/types/usage";
import { extractCodexModelName } from "@/utils/codexConfigUtils";
import { extractErrorMessage } from "@/utils/errorUtils";
import { resolveManagedAccountId } from "@/lib/authBinding";
import { resolveCodexOfficialIdentity } from "@/utils/providerCapabilities";

export type ProviderDiagnosticView = "test" | "usage";

interface Props {
  appId: AppId;
  provider: Provider;
  view: ProviderDiagnosticView;
  canCheckEndpoint: boolean;
  isCurrent: boolean;
  onClose: () => void;
  restoreFocus: () => void;
}

export interface DiagnosticTestResult {
  success: boolean;
  message: string;
  elapsedMs?: number | null;
  httpStatus?: number | null;
}

interface UsageWindows {
  fiveHours: UsageSummary;
  sevenDays: UsageSummary;
  asOf: number;
}

export function getConfiguredTestModels(provider: Provider) {
  const config = provider.settingsConfig;
  const env = config.env as Record<string, unknown> | undefined;
  const modelIds = [
    extractCodexModelName(
      typeof config.config === "string" ? config.config : undefined,
    ),
    env?.ANTHROPIC_MODEL,
    env?.ANTHROPIC_DEFAULT_SONNET_MODEL,
    env?.ANTHROPIC_DEFAULT_HAIKU_MODEL,
    env?.GEMINI_MODEL,
    config.model,
    config.modelId,
  ];
  if (Array.isArray(config.models)) {
    for (const model of config.models) {
      modelIds.push(typeof model === "string" ? model : model?.id);
    }
  } else if (config.models && typeof config.models === "object") {
    modelIds.push(...Object.keys(config.models));
  }
  return [
    ...new Set(
      modelIds.filter(
        (id): id is string => typeof id === "string" && id.trim() !== "",
      ),
    ),
  ];
}

function ModelTest({ appId, provider, canCheckEndpoint }: Props) {
  const models = useMemo(() => getConfiguredTestModels(provider), [provider]);
  const accountId = resolveManagedAccountId(
    provider.meta,
    "codex_oauth",
  )?.trim();
  const accountModels = useCodexDiagnosticModels(accountId, false, {
    app: appId,
    providerId: provider.id,
  });
  return (
    <DiagnosticModelTest
      models={[...models, ...(accountModels.data?.map(({ id }) => id) ?? [])]}
      runModel={(model) =>
        invoke("test_provider_model", {
          appType: appId,
          providerId: provider.id,
          model,
        })
      }
      runEndpoint={
        canCheckEndpoint
          ? async () => {
              const result = await streamCheckProvider(appId, provider.id);
              return {
                success: result.success,
                message: result.message,
                httpStatus: result.httpStatus,
                elapsedMs: result.responseTimeMs,
              };
            }
          : undefined
      }
    />
  );
}

export function useCodexDiagnosticModels(
  accountId?: string,
  useDefault = false,
  proxyTarget?: import("@/lib/api/model-fetch").ProxyTarget,
) {
  return useQuery({
    queryKey: [
      "provider-diagnostics",
      "codex-models",
      accountId,
      !accountId && useDefault,
      proxyTarget,
    ],
    queryFn: () => fetchCodexOauthModels(accountId, proxyTarget),
    enabled: Boolean(accountId) || useDefault,
    staleTime: 60_000,
    retry: false,
  });
}

export function DiagnosticModelTest({
  models,
  runModel,
  runEndpoint,
}: {
  models: readonly string[];
  runModel: (model: string) => Promise<DiagnosticTestResult>;
  runEndpoint?: () => Promise<DiagnosticTestResult>;
}) {
  const { t } = useTranslation();
  const formId = useId();
  const [mode, setMode] = useState<"model" | "endpoint">("model");
  const [modelInput, setModelInput] = useState<string>();
  const choices = [...new Set(models)];
  const model = modelInput ?? choices[0] ?? "";
  const test = useMutation({
    mutationFn: () =>
      mode === "endpoint" && runEndpoint
        ? runEndpoint()
        : runModel(model.trim()),
  });

  return (
    <>
      <form
        id={formId}
        className="space-y-4 overflow-auto px-6 py-4"
        onSubmit={(event) => {
          event.preventDefault();
          if (!test.isPending && (mode === "endpoint" || model.trim()))
            test.mutate();
        }}
      >
        {runEndpoint && (
          <label className="grid gap-1.5 text-body">
            {t("providerDiagnostics.mode")}
            <select
              className="h-9 rounded-field border border-border bg-surface px-3 text-body focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              disabled={test.isPending}
              value={mode}
              onChange={(event) => {
                setMode(
                  event.target.value === "endpoint" ? "endpoint" : "model",
                );
                test.reset();
              }}
            >
              <option value="model">
                {t("providerDiagnostics.modelRequest")}
              </option>
              <option value="endpoint">
                {t("provider.connectivityCheck")}
              </option>
            </select>
          </label>
        )}
        {mode === "model" && (
          <label className="grid gap-1.5 text-body">
            {t("providerDiagnostics.model")}
            <Input
              value={model}
              list={choices.length ? `${formId}-models` : undefined}
              placeholder={t("providerDiagnostics.modelPlaceholder")}
              disabled={test.isPending}
              maxLength={256}
              required
              onChange={(event) => {
                setModelInput(event.target.value);
                test.reset();
              }}
            />
            <datalist id={`${formId}-models`}>
              {choices.map((id) => (
                <option key={id} value={id} />
              ))}
            </datalist>
            <span className="text-caption text-fg-2">
              {t("providerDiagnostics.testMayUseQuota")}
            </span>
          </label>
        )}
        <div
          className="space-y-1 rounded-panel border border-border bg-subtle p-3 text-body"
          role="status"
        >
          {test.isPending ? (
            <p>{t("providerDiagnostics.testing")}</p>
          ) : test.data ? (
            <>
              <p
                className={
                  test.data.success ? "text-success-text" : "text-danger-text"
                }
              >
                {test.data.success
                  ? t("providerDiagnostics.passed")
                  : t("providerDiagnostics.failed")}
              </p>
              <p className="break-words">{test.data.message}</p>
              <div className="flex flex-wrap gap-x-3 text-caption tabular-nums text-fg-2">
                {test.data.httpStatus != null && (
                  <span>HTTP {test.data.httpStatus}</span>
                )}
                {test.data.elapsedMs != null && (
                  <span>
                    {t("providerDiagnostics.elapsed", {
                      count: test.data.elapsedMs,
                    })}
                  </span>
                )}
              </div>
            </>
          ) : test.isError ? (
            <p className="break-words text-danger-text">
              {extractErrorMessage(test.error)}
            </p>
          ) : (
            <p className="text-fg-2">{t("providerDiagnostics.testReady")}</p>
          )}
        </div>
      </form>
      <DialogFooter>
        <DialogClose asChild>
          <Button type="button" variant="neutral">
            {t("common.close")}
          </Button>
        </DialogClose>
        <Button
          type="submit"
          form={formId}
          disabled={test.isPending || (mode === "model" && !model.trim())}
        >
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

function UsageDetails({ appId, provider, isCurrent }: Props) {
  const { t, i18n } = useTranslation();
  const { money } = useMoneyFormat();
  const { data: settings } = useSettingsQuery();
  const usage = useQuery({
    queryKey: ["provider-diagnostics", "usage", appId, provider.id],
    queryFn: () =>
      invoke<UsageWindows>("get_provider_usage_windows", {
        appType: appId,
        providerId: provider.id,
      }),
    retry: false,
  });
  const identity = resolveCodexOfficialIdentity(appId, provider);
  const useManagedQuota =
    identity === "managed_account" ||
    provider.meta?.providerType === "codex_oauth";
  const useNativeQuota = identity === "native_login" && isCurrent;
  const managedQuota = useCodexOauthQuota(provider.meta, {
    enabled: useManagedQuota,
  });
  const nativeQuota = useSubscriptionQuota(appId, useNativeQuota);
  const quota = useManagedQuota
    ? managedQuota
    : useNativeQuota
      ? nativeQuota
      : null;
  const now = useNow(
    quota?.data?.tiers.some((tier) => hasLiveQuotaLine(tier)) ?? false,
  );
  const refreshing = usage.isFetching || quota?.isFetching;
  const refresh = () => {
    void usage.refetch();
    if (quota) void quota.refetch();
  };
  const number = new Intl.NumberFormat(i18n.resolvedLanguage);
  const percentage = new Intl.NumberFormat(i18n.resolvedLanguage, {
    style: "percent",
    maximumFractionDigits: 1,
  });
  const windows = usage.data && [usage.data.fiveHours, usage.data.sevenDays];
  const rows: Array<[string, (data: UsageSummary) => string]> = [
    [t("usage.requests"), (data) => number.format(data.totalRequests)],
    [
      t("usage.successRate"),
      (data) =>
        data.totalRequests ? percentage.format(data.successRate / 100) : "—",
    ],
    [
      t("providerDiagnostics.totalTokens"),
      (data) => number.format(data.realTotalTokens),
    ],
    [t("usage.inputTokens"), (data) => number.format(data.totalInputTokens)],
    [t("usage.outputTokens"), (data) => number.format(data.totalOutputTokens)],
    [
      t("providerDiagnostics.cacheReadTokens"),
      (data) => number.format(data.totalCacheReadTokens),
    ],
    [
      t("providerDiagnostics.cacheWriteTokens"),
      (data) => number.format(data.totalCacheCreationTokens),
    ],
    [
      t("providerDiagnostics.estimatedCost"),
      (data) => money(data.totalCost, 4),
    ],
  ];
  return (
    <>
      <div className="min-h-0 space-y-3 overflow-auto px-6 py-4 text-body">
        <p className="text-fg-2">{t("providerDiagnostics.usageSource")}</p>
        {usage.isPending && <p role="status">{t("common.loading")}</p>}
        {usage.isError && (
          <p role="alert" className="break-words text-danger-text">
            {extractErrorMessage(usage.error)}
          </p>
        )}
        {windows && (
          <>
            <table className="w-full text-start tabular-nums">
              <thead>
                <tr className="border-b border-border text-fg-2">
                  <th scope="col" className="py-2 text-start font-medium">
                    {t("providerDiagnostics.metric")}
                  </th>
                  <th scope="col" className="py-2 text-end font-medium">
                    {t("providerDiagnostics.fiveHours")}
                  </th>
                  <th scope="col" className="py-2 text-end font-medium">
                    {t("providerDiagnostics.sevenDays")}
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {rows.map(([label, value]) => (
                  <tr key={label}>
                    <th
                      scope="row"
                      className="py-2 pe-3 text-start font-normal text-fg-2"
                    >
                      {label}
                    </th>
                    {windows.map((window, index) => (
                      <td key={index} className="py-2 text-end">
                        {value(window)}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
            {windows.every((window) => window.totalRequests === 0) && (
              <p className="text-fg-2">{t("providerDiagnostics.noUsage")}</p>
            )}
          </>
        )}
        {usage.data && (
          <p className="text-caption text-fg-2">
            {t("providerDiagnostics.asOf", {
              time: new Date(usage.data.asOf * 1000).toLocaleString(
                i18n.resolvedLanguage,
              ),
            })}
          </p>
        )}
        {quota?.data?.success && quota.data.tiers.length > 0 && (
          <section className="space-y-2 border-t border-border pt-3">
            <h3 className="font-medium">
              {t("providerDiagnostics.accountQuota")}
            </h3>
            {quota.data.tiers.map((tier) => {
              const utilization = Math.max(0, Math.min(100, tier.utilization));
              const label = tierLabel(t, tier.name);
              const reset = accountQuotaReset(
                tier.resetsAt,
                i18n.resolvedLanguage,
                now,
                settings?.quotaResetTimeZone,
              );
              return (
                <div
                  key={tier.name}
                  className="grid grid-cols-[1fr_auto] items-center gap-x-3 gap-y-1"
                >
                  <span>{label}</span>
                  <span className="tabular-nums text-fg-2">
                    {t("providerDiagnostics.quotaUsed", {
                      percent: percentage.format(utilization / 100),
                    })}
                  </span>
                  <progress
                    aria-label={label}
                    max={100}
                    value={utilization}
                    className="col-span-2 h-1.5 w-full accent-primary"
                  />
                  <QuotaResetTimes
                    reset={reset}
                    className="col-span-2 text-caption text-fg-2"
                  />
                  <QuotaOperations
                    scope={{
                      kind: "provider",
                      appType: appId,
                      providerId: provider.id,
                    }}
                    name={tier.name}
                    reset={tier.resetsAt}
                    pace={tier.paceWindow}
                    utilization={tier.utilization}
                    queriedAt={quota.data?.queriedAt}
                    now={now}
                    refresh={usage.dataUpdatedAt}
                  />
                </div>
              );
            })}
            {quota.data.resetCredits && (
              <p className="text-caption text-fg-2">
                {t("providerDiagnostics.bankedResets", {
                  count: quota.data.resetCredits.expiresAt.length,
                })}
              </p>
            )}
          </section>
        )}
      </div>
      <DialogFooter>
        <DialogClose asChild>
          <Button type="button" variant="neutral">
            {t("common.close")}
          </Button>
        </DialogClose>
        <Button variant="outline" onClick={refresh} disabled={refreshing}>
          <RefreshCw
            className={refreshing ? "h-4 w-4 animate-spin" : "h-4 w-4"}
          />
          {t("common.refresh")}
        </Button>
      </DialogFooter>
    </>
  );
}

export function ProviderDiagnostics(props: Props) {
  const { t } = useTranslation();
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) props.onClose();
      }}
    >
      <DialogContent
        className="w-[calc(100%_-_1.5rem)]"
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          props.restoreFocus();
        }}
      >
        <DialogHeader>
          <DialogTitle>
            {t(
              props.view === "test"
                ? "providerDiagnostics.testProvider"
                : "providerDiagnostics.usageDetails",
            )}
          </DialogTitle>
          <DialogDescription className="break-words">
            {props.provider.name}
          </DialogDescription>
        </DialogHeader>
        {props.view === "test" ? (
          <ModelTest {...props} />
        ) : (
          <UsageDetails {...props} />
        )}
      </DialogContent>
    </Dialog>
  );
}
