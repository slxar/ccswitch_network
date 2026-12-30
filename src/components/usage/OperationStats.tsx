import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { invoke } from "@tauri-apps/api/core";
import { useTranslation } from "react-i18next";
import { ChevronDown } from "lucide-react";
import { tierWindowMs } from "@/components/quota/quotaPace";
import { accountQuotaReset } from "@/components/settings/auth/quotaReset";
import type { PaceWindow } from "@/types/subscription";
import type { UsageRangeSelection } from "@/types/usage";
import { resolveUsageRange } from "@/lib/usageRange";
import { extractErrorMessage } from "@/utils/errorUtils";

type Scope =
  | {
      kind: "dashboard";
      appType?: string;
      providerName?: string;
      model?: string;
    }
  | { kind: "provider"; appType: string; providerId: string }
  | { kind: "account"; target: string; id: string };

type Distribution = Record<
  "samples" | "avg" | "p50" | "p90" | "p95" | "p99" | "max",
  number
>;
type Bucket = { requests: number; tokens: number; errors: number };
interface Stats {
  start: number;
  end: number;
  requests: number;
  errors: number;
  throttled: number;
  serverErrors: number;
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  usd: number;
  adjustedUsd: number;
  zeroCostRequests: number;
  latency: Distribution | null;
  firstToken: Distribution | null;
  outputSpeed: Distribution | null;
  buckets: Bucket[];
}

export function quotaPeriod(
  name: string,
  reset: string | null | undefined,
  pace: PaceWindow | undefined,
  now: number,
) {
  // A provider-wide total cannot be attributed to a model-specific limit.
  if (
    !/^(five_hour|seven_day|weekly_limit|\d+_(hour|day))$/.test(name) ||
    pace === "unknown"
  )
    return null;
  const instant = accountQuotaReset(reset, undefined, now)?.instant;
  if (!instant) return null;
  const end = Date.parse(instant);
  const duration =
    pace && typeof pace === "object"
      ? pace.seconds * 1000
      : tierWindowMs(name, end, instant);
  if (
    !duration ||
    !Number.isSafeInteger(duration) ||
    duration <= 0 ||
    end - duration > now
  )
    return null;
  return {
    startDate: Math.ceil((end - duration) / 1000),
    endDate: Math.ceil(end / 1000) - 1,
  };
}

function usd(value: number) {
  return value > 0 && value < 0.0001 ? "< US$0.0001" : "US$" + value.toFixed(4);
}

function estimate(data: Stats, value = data.usd) {
  if (!data.requests || (data.zeroCostRequests > 0 && !data.usd))
    return "\u2014";
  return (data.zeroCostRequests ? "\u2248 " : "") + usd(value);
}

function Throughput({ data }: { data: Stats }) {
  const { t, i18n } = useTranslation();
  const [metric, setMetric] = useState<keyof Bucket>("requests");
  const seconds = data.end - data.start + 1;
  const size = data.buckets.length;
  const edge = (i: number) => Math.ceil((i * seconds) / size);
  const values = data.buckets.map((b, i) =>
    metric === "errors" ? b.errors : b[metric] / (edge(i + 1) - edge(i)),
  );
  const max = Math.max(...values);
  const labels = {
    requests: "QPS",
    tokens: "TPS",
    errors: t("operations.errors"),
  };
  const date = (s: number) =>
    new Date(s * 1000).toLocaleString(i18n.resolvedLanguage);
  return (
    <div className="space-y-1">
      <div className="flex flex-wrap items-center gap-3">
        {(["requests", "tokens", "errors"] as const).map((key) => (
          <button
            key={key}
            type="button"
            aria-pressed={metric === key}
            className="border-b-2 border-transparent py-1 text-fg-2 aria-pressed:border-primary aria-pressed:text-fg"
            onClick={() => setMetric(key)}
          >
            {labels[key]}
          </button>
        ))}
        <span className="ms-auto text-fg-2">
          {t("operations.peak")} {Number(max.toPrecision(4))} {labels[metric]}
        </span>
      </div>
      <div
        role="img"
        aria-label={labels[metric]}
        className="flex h-16 items-end gap-px border-b border-border"
      >
        {values.map((value, i) => (
          <div
            key={i}
            className="flex h-full min-w-0 flex-1 items-end hover:bg-muted"
            title={
              date(data.start + edge(i)) +
              " – " +
              date(data.start + edge(i + 1) - 1) +
              " · " +
              Number(value.toPrecision(4)) +
              " " +
              labels[metric]
            }
          >
            {value > 0 && (
              <span
                className="block min-h-px w-full bg-primary/80"
                style={{ height: (value / max) * 100 + "%" }}
              />
            )}
          </div>
        ))}
      </div>
      <div className="flex flex-wrap justify-between gap-1 text-fg-2">
        <time>{date(data.start)}</time>
        <time>{date(data.end)}</time>
      </div>
    </div>
  );
}

function OperationDetails({ data }: { data: Stats }) {
  const { t, i18n } = useTranslation();
  const number = (n: number) =>
    n.toLocaleString(i18n.resolvedLanguage, { maximumFractionDigits: 2 });
  const rate = (n: number, total: number) =>
    total ? number((100 * n) / total) + "%" : "—";
  const seconds = data.end - data.start + 1;
  const tokens = data.input + data.output + data.cacheRead + data.cacheWrite;
  const metrics = [
    [t("operations.usd"), estimate(data)],
    [t("operations.adjusted"), estimate(data, data.adjustedUsd)],
    [t("usage.requests"), number(data.requests)],
    [t("usage.successRate"), rate(data.requests - data.errors, data.requests)],
    [
      t("operations.errors"),
      number(data.errors) + " · " + rate(data.errors, data.requests),
    ],
    ["429 / 529", number(data.throttled)],
    [t("operations.serverErrors"), number(data.serverErrors)],
    [t("providerDiagnostics.totalTokens"), number(tokens)],
    [t("usage.inputTokens"), number(data.input)],
    [t("usage.outputTokens"), number(data.output)],
    [t("providerDiagnostics.cacheReadTokens"), number(data.cacheRead)],
    [t("providerDiagnostics.cacheWriteTokens"), number(data.cacheWrite)],
    [
      t("usage.cacheHitRate"),
      rate(data.cacheRead, data.cacheRead + data.cacheWrite + data.input),
    ],
    [
      "QPS / TPS",
      Number((data.requests / seconds).toPrecision(4)) +
        " / " +
        Number((tokens / seconds).toPrecision(4)),
    ],
  ];
  const timing: [string, Distribution | null][] = [
    [t("operations.latency") + " (ms)", data.latency],
    [t("usage.firstToken") + " (ms)", data.firstToken],
    [t("usage.speed") + " (tok/s)", data.outputSpeed],
  ];
  if (!data.requests)
    return <p className="text-fg-2">{t("operations.empty")}</p>;
  return (
    <div className="space-y-3 tabular-nums">
      <dl className="grid grid-cols-[repeat(auto-fit,minmax(9rem,1fr))] gap-x-3 gap-y-2">
        {metrics.map(([label, value]) => (
          <div key={label}>
            <dt className="text-fg-2">{label}</dt>
            <dd className="font-medium">{value}</dd>
          </div>
        ))}
      </dl>
      {data.zeroCostRequests > 0 && (
        <p className="text-fg-2">
          {t("operations.zero", { total: data.zeroCostRequests })}
        </p>
      )}
      <Throughput data={data} />
      <div className="overflow-x-auto">
        <table className="w-full whitespace-nowrap text-end">
          <thead className="text-fg-2">
            <tr>
              {[
                t("providerDiagnostics.metric"),
                "N",
                t("operations.average"),
                "P50",
                "P90",
                "P95",
                "P99",
                t("operations.max"),
              ].map((label, i) => (
                <th
                  scope="col"
                  key={label}
                  className={
                    i
                      ? "ps-3 py-1 text-end font-medium"
                      : "text-start font-medium"
                  }
                >
                  {label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {timing.map(([title, stats]) => (
              <tr key={title} className="border-t border-border">
                <th className="py-1 text-start font-normal" scope="row">
                  {title}
                </th>
                {(
                  ["samples", "avg", "p50", "p90", "p95", "p99", "max"] as const
                ).map((key) => (
                  <td key={key} className="ps-3">
                    {stats ? number(stats[key]) : "—"}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="text-fg-2">{t("operations.source")}</p>
    </div>
  );
}

export function quotaEstimate(
  usedUsd: number,
  usedPercent: number,
  zeroCostRequests: number,
) {
  if (
    !(usedUsd > 0 && usedPercent > 0 && usedPercent <= 100) ||
    zeroCostRequests
  )
    return null;
  const total = usedUsd / (usedPercent / 100);
  return Number.isFinite(total) ? { total, remaining: total - usedUsd } : null;
}

function WindowSummary({
  data,
  total,
  hint,
}: {
  data: Stats;
  total?: number;
  hint: string;
}) {
  const { t, i18n } = useTranslation();
  const number = new Intl.NumberFormat(i18n.resolvedLanguage, {
    notation: "compact",
    maximumFractionDigits: 1,
  });
  const tokens = data.input + data.output + data.cacheRead + data.cacheWrite;
  const cost = estimate(data);
  const adjusted = estimate(data, data.adjustedUsd);
  const details = [
    t("operations.usd") + " " + cost,
    t("operations.adjusted") + " " + adjusted,
    total != null &&
      t("operations.estimatedRemaining") + " " + usd(total - data.usd),
    data.zeroCostRequests > 0 &&
      t("operations.zero", { total: data.zeroCostRequests }),
    hint,
  ]
    .filter(Boolean)
    .join("\n");
  return (
    <div
      title={details}
      className="col-span-full flex min-w-0 flex-wrap items-baseline gap-x-3 gap-y-0.5 pt-0.5 text-caption leading-tight tabular-nums text-fg-3 [contain:inline-size]"
    >
      <span>
        {number.format(data.requests)} {t("usage.requests")}
      </span>
      <span>
        {number.format(tokens)} {t("usage.tokens")}
      </span>
      <span className="text-fg-2">
        {t("operations.usd")} {cost}
      </span>
      {adjusted !== cost && (
        <span>
          {t("operations.adjusted")} {adjusted}
        </span>
      )}
      <span>
        {t("operations.estimatedTotal")} {total == null ? "\u2014" : usd(total)}
      </span>
    </div>
  );
}

type PanelProps = {
  compact?: boolean;
  weekly?: boolean;
  usedPercent?: number;
  scope: Scope;
  period?: { startDate: number; endDate: number };
  range?: UsageRangeSelection;
  refresh?: number;
};
function Panel({
  scope,
  period,
  range,
  refresh,
  usedPercent,
  compact,
  weekly,
}: PanelProps) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [hour, setHour] = useState(false);
  const query = useQuery({
    queryKey: ["usage", "operations", scope, period, range, hour, refresh],
    enabled: open || !!period,
    queryFn: () => {
      const endDate = Math.floor(Date.now() / 1000);
      const dates =
        period ??
        (range && !hour
          ? resolveUsageRange(range)
          : { startDate: endDate - 3599, endDate });
      return invoke<Stats>("get_operation_stats", { scope, ...dates });
    },
    refetchInterval: open && !period ? 30000 : false,
    refetchOnWindowFocus: false,
    retry: false,
  });
  const data = query.data;
  const allowance =
    data && usedPercent != null
      ? quotaEstimate(data.usd, usedPercent, data.zeroCostRequests)
      : null;
  const hint = allowance
    ? t("operations.estimateHint", { percent: usedPercent })
    : t("operations.insufficient");
  if (compact) {
    if (query.isError)
      return (
        <span
          className="col-span-full text-caption text-danger-text"
          title={extractErrorMessage(query.error)}
        >
          {t("providerDiagnostics.failed")}
        </span>
      );
    if (!data?.requests) return null;
    return <WindowSummary data={data} total={allowance?.total} hint={hint} />;
  }
  return (
    <section
      className={
        period
          ? "col-span-2 space-y-2 text-caption"
          : "space-y-2 border-t border-border px-4 py-3 text-body"
      }
    >
      <button
        type="button"
        aria-expanded={open}
        className="flex w-full items-center gap-2 text-start font-medium"
        onClick={() => setOpen(!open)}
      >
        <ChevronDown
          className={"size-4 shrink-0 " + (open ? "rotate-180" : "")}
        />
        {period ? t("operations.period") : t("operations.title")}
        {period && (
          <span className="ms-auto text-end tabular-nums">
            {query.isLoading
              ? t("common.loading")
              : data
                ? estimate(data)
                : "\u2014"}
          </span>
        )}
      </button>
      {allowance && (
        <dl className="grid grid-cols-2 gap-3 tabular-nums">
          <div>
            <dt className="text-fg-2">
              {t(
                weekly ? "operations.weeklyTotal" : "operations.estimatedTotal",
              )}
            </dt>
            <dd className="font-medium">{usd(allowance.total)}</dd>
          </div>
          <div className="text-end">
            <dt className="text-fg-2">{t("operations.estimatedRemaining")}</dt>
            <dd className="font-medium">{usd(allowance.remaining)}</dd>
          </div>
        </dl>
      )}
      {open && (
        <>
          {range && (
            <div className="flex gap-4">
              {[false, true].map((h) => (
                <button
                  key={String(h)}
                  type="button"
                  aria-pressed={hour === h}
                  className="text-fg-2 aria-pressed:font-medium aria-pressed:text-fg"
                  onClick={() => setHour(h)}
                >
                  {h ? t("operations.hour") : t("usage.timeRange")}
                </button>
              ))}
            </div>
          )}
          {query.isLoading && <p role="status">{t("common.loading")}</p>}
          {query.isError && (
            <p role="alert" className="text-danger-text">
              {extractErrorMessage(query.error)}
            </p>
          )}
          {usedPercent != null && data && <p className="text-fg-2">{hint}</p>}
          {data && <OperationDetails data={data} />}
        </>
      )}
    </section>
  );
}

export function QuotaOperations({
  scope,
  name,
  reset,
  pace,
  now,
  refresh,
  utilization,
  queriedAt,
  compact,
}: {
  scope: Scope;
  name: string;
  reset?: string | null;
  pace?: PaceWindow;
  utilization?: number;
  queriedAt?: number | null;
  now: number;
  refresh?: number;
  compact?: boolean;
}) {
  const period = quotaPeriod(name, reset, pace, now);
  if (!period) return null;
  const weekly = period.endDate - period.startDate + 1 === 7 * 86400;
  // Align the numerator with the provider snapshot even if the dialog stays open.
  const asOf =
    queriedAt == null
      ? period.endDate
      : Math.min(period.endDate, Math.floor(queriedAt / 1000));
  if (asOf < period.startDate) return null;
  return (
    <Panel
      scope={scope}
      period={{ ...period, endDate: asOf }}
      refresh={refresh}
      weekly={weekly}
      compact={compact}
      usedPercent={utilization}
    />
  );
}

export function DashboardOperations({
  scope,
  range,
}: {
  scope: Scope;
  range: UsageRangeSelection;
}) {
  return <Panel scope={scope} range={range} />;
}
