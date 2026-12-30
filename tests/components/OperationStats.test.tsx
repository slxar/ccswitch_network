import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, it, vi } from "vitest";
import i18n from "i18next";
import zh from "@/i18n/locales/zh.json";
import {
  AccountQuotaColumn,
  subscriptionQuotaState,
} from "@/components/settings/auth/AccountQuota";
import { renderWithQueryClient } from "../utils/testQueryClient";
import {
  DashboardOperations,
  quotaPeriod,
  quotaEstimate,
  QuotaOperations,
} from "@/components/usage/OperationStats";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke }));
const reset = "2030-01-02T03:30:00+08:00";
const end = Date.parse(reset) / 1000;
const now = (end - 300) * 1000;
const data = {
  start: end - 18000,
  end: end - 300,
  requests: 4,
  errors: 1,
  throttled: 1,
  serverErrors: 0,
  input: 500,
  output: 200,
  cacheRead: 500,
  cacheWrite: 0,
  usd: 0.125,
  adjustedUsd: 0.25,
  zeroCostRequests: 0,
  latency: { samples: 4, avg: 16, p50: 10, p90: 24, p95: 25, p99: 26, max: 30 },
  firstToken: null,
  outputSpeed: null,
  buckets: [{ requests: 4, tokens: 1200, errors: 1 }],
};

beforeEach(async () => {
  invoke.mockReset().mockResolvedValue(data);
  i18n.addResourceBundle("zh", "translation", zh);
  await i18n.changeLanguage("zh");
});

it("uses the reset instant and exact duration, even for nonstandard windows", () => {
  expect(quotaPeriod("five_hour", reset, undefined, now)).toEqual({
    startDate: end - 18000,
    endDate: end - 1,
  });
  expect(quotaPeriod("seven_day", reset, "byTier", now)?.startDate).toBe(
    end - 604800,
  );
  expect(quotaPeriod("1_hour", reset, { seconds: 5400 }, now)?.startDate).toBe(
    end - 5400,
  );
  expect(quotaPeriod("five_hour", reset, "unknown", now)).toBeNull();
  expect(quotaPeriod("five_hour", reset, undefined, end * 1000)).toBeNull();
  expect(
    quotaPeriod("five_hour", reset, undefined, (end - 18001) * 1000),
  ).toBeNull();
  expect(quotaPeriod("seven_day_opus", reset, undefined, now)).toBeNull();
  expect(quotaPeriod("seven_day", "2030-01-02", undefined, now)).toBeNull();
});

it("shows USD separately from adjusted cost and expands to timings and errors", async () => {
  const scope = {
    kind: "account" as const,
    target: "codex_oauth",
    id: "fixture",
  };
  const user = userEvent.setup();
  renderWithQueryClient(
    <QuotaOperations
      scope={scope}
      name="five_hour"
      reset={reset}
      now={now}
      refresh={1}
    />,
  );
  const button = await screen.findByRole("button", { name: /US\$0\.1250/ });
  expect(invoke).toHaveBeenCalledWith("get_operation_stats", {
    scope,
    startDate: end - 18000,
    endDate: end - 1,
  });
  await user.click(button);
  expect(await screen.findByText("US$0.2500")).toBeInTheDocument();
  expect(screen.getByText("75%")).toBeInTheDocument();
  expect(screen.getByText("P99")).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "TPS" }));
  expect(screen.getByRole("img", { name: "TPS" })).toBeInTheDocument();
});

it("keeps the dashboard filters when switching to the last hour", async () => {
  const scope = {
    kind: "dashboard" as const,
    appType: "codex",
    providerName: "Example",
    model: "test",
  };
  const user = userEvent.setup();
  invoke.mockResolvedValue({ ...data, requests: 0, buckets: [] });
  renderWithQueryClient(
    <DashboardOperations
      scope={scope}
      range={{ preset: "custom", customStartDate: 12, customEndDate: 34 }}
    />,
  );
  expect(invoke).not.toHaveBeenCalled();
  await user.click(screen.getByRole("button", { name: zh.operations.title }));
  expect(await screen.findByText(zh.operations.empty)).toBeInTheDocument();
  expect(invoke).toHaveBeenCalledWith("get_operation_stats", {
    scope,
    startDate: 12,
    endDate: 34,
  });
  await user.click(screen.getByRole("button", { name: zh.operations.hour }));
  await waitFor(() => expect(invoke).toHaveBeenCalledTimes(2));
  const range = invoke.mock.calls[1][1];
  expect(range.scope).toEqual(scope);
  expect(range.endDate - range.startDate).toBe(3599);
});

it("does not report missing prices as zero-dollar usage", async () => {
  const user = userEvent.setup();
  invoke.mockResolvedValue({
    ...data,
    usd: 0,
    adjustedUsd: 0,
    zeroCostRequests: 3,
  });
  renderWithQueryClient(
    <QuotaOperations
      scope={{ kind: "provider", appType: "codex", providerId: "example" }}
      name="five_hour"
      reset={reset}
      now={now}
      refresh={1}
    />,
  );
  await user.click(
    screen.getByRole("button", { name: new RegExp(zh.operations.period) }),
  );
  expect(
    await screen.findByText(zh.operations.zero.replace("{{total}}", "3")),
  ).toBeInTheDocument();
  expect(screen.queryByText("US$0.0000")).not.toBeInTheDocument();
});

it("estimates a full week and remaining USD from unrounded utilization", async () => {
  const scope = {
    kind: "account" as const,
    target: "codex_oauth",
    id: "second",
  };
  const queriedAt = now - 1000;
  renderWithQueryClient(
    <QuotaOperations
      scope={scope}
      name="seven_day"
      reset={reset}
      now={now}
      refresh={1}
      utilization={12.5}
      queriedAt={queriedAt}
    />,
  );
  expect(await screen.findByText("US$1.0000")).toBeInTheDocument();
  expect(screen.getByText("US$0.8750")).toBeInTheDocument();
  expect(invoke).toHaveBeenCalledWith("get_operation_stats", {
    scope,
    startDate: end - 604800,
    endDate: queriedAt / 1000,
  });
  expect(quotaEstimate(3, 100, 0)).toEqual({ total: 3, remaining: 0 });
  expect(quotaEstimate(3, 0, 0)).toBeNull();
  expect(quotaEstimate(3, 101, 0)).toBeNull();
  expect(quotaEstimate(3, 50, 1)).toBeNull();
  expect(quotaEstimate(0, 50, 0)).toBeNull();
});

it("keeps the weekly projection out of shorter provider periods", async () => {
  renderWithQueryClient(
    <QuotaOperations
      scope={{ kind: "provider", appType: "codex", providerId: "first" }}
      name="five_hour"
      reset={reset}
      now={now}
      refresh={1}
      utilization={25}
    />,
  );
  expect(await screen.findByText("US$0.1250")).toBeInTheDocument();
  expect(screen.queryByText(zh.operations.weeklyTotal)).not.toBeInTheDocument();
  expect(screen.getByText(zh.operations.estimatedTotal)).toBeVisible();
  expect(screen.getByText("US$0.5000")).toBeVisible();
  expect(screen.getByText("US$0.3750")).toBeVisible();
});

it("shows each account window with its own costs and quota, including spend at zero percent", async () => {
  const queriedAt = Date.now();
  const at = Math.floor(queriedAt / 1000);
  const instant = new Date((at + 3600) * 1000).toISOString();
  const account = { target: "codex_oauth" as const, id: "account-2" };
  invoke.mockImplementation(async (cmd, args) => {
    if (cmd !== "get_operation_stats") return {};
    if (args.startDate === at - 14400)
      return { ...data, requests: 480, usd: 1.08, adjustedUsd: 1.03 };
    return { ...data, requests: 720, usd: 2.5, adjustedUsd: 2.5 };
  });
  const state = subscriptionQuotaState(
    i18n.t,
    {
      tool: "codex_oauth",
      credentialStatus: "valid",
      credentialMessage: null,
      success: true,
      queriedAt,
      extraUsage: null,
      error: null,
      tiers: [
        { name: "five_hour", utilization: 0, resetsAt: instant },
        { name: "seven_day", utilization: 12.5, resetsAt: instant },
      ],
    },
    false,
    "zh",
    "left",
  );
  const { container } = renderWithQueryClient(
    <AccountQuotaColumn
      account={account}
      login="fixture"
      state={state}
      loading={false}
      queriedAt={queriedAt}
      onRefresh={() => {}}
    />,
  );
  const tiers = Array.from(
    container.querySelectorAll<HTMLElement>(".auth-quota-tier"),
  );
  const five = within(tiers[0]);
  const week = within(tiers[1]);
  expect(await five.findByText(/US\$1\.0800/)).toBeVisible();
  expect(five.getByText(/US\$1\.0300/)).toBeVisible();
  expect(five.getByText(/480 /)).toBeVisible();
  expect(
    five.getByText(zh.operations.estimatedTotal + " \u2014"),
  ).toBeVisible();
  expect(await week.findByText(/US\$2\.5000/)).toBeVisible();
  expect(week.getByText(/US\$20\.0000/)).toBeVisible();
  expect(week.queryByText(/US\$1\.0800/)).not.toBeInTheDocument();
  for (const duration of [18000, 604800]) {
    expect(invoke).toHaveBeenCalledWith("get_operation_stats", {
      scope: { kind: "account", ...account },
      startDate: at + 3600 - duration,
      endDate: at,
    });
  }
});
