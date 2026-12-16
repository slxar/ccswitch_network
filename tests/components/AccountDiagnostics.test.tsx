import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import i18n from "i18next";
import zh from "@/i18n/locales/zh.json";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, it, vi } from "vitest";
import { ProviderDiagnostics } from "@/components/providers/ProviderDiagnostics";
import { AccountDiagnostics } from "@/components/settings/auth/AccountDiagnostics";
import { SubscriptionExpiryDate } from "@/components/settings/auth/ChatGptSubscriptionExpiry";
import { ManagedAccountsGroup } from "@/components/settings/auth/ManagedAccountsGroup";
import { AuthQuotaResetTimeZoneContext } from "@/components/settings/auth/quotaReset";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke }));

beforeEach(() => {
  i18n.addResourceBundle("zh", "translation", {
    common: zh.common,
    quota: zh.quota,
    subscription: zh.subscription,
    providerDiagnostics: zh.providerDiagnostics,
    authCenter: zh.authCenter,
  });
});

function localExpiry(value: string) {
  const date = new Date(value);
  return `${date.toLocaleDateString("sv-SE")} ${date.toLocaleTimeString("en-GB")}`;
}

it("tests and loads usage for the selected ChatGPT login", async () => {
  const quotaReset = "2030-12-14T18:23:45Z";
  const firstExpiry = "2030-12-25T02:03:47.123Z";
  const renewedExpiry = "2031-01-25T09:13:58.456Z";
  // Choose a different expiry date regardless of the test runner's local zone.
  const { timeZone, city, firstInZone, renewedInZone } =
    new Date(firstExpiry).getDate() === 24
      ? {
          timeZone: "Pacific/Kiritimati",
          city: "Kiritimati",
          firstInZone: "2030-12-25 16:03:47",
          renewedInZone: "2031-01-25 23:13:58",
        }
      : {
          timeZone: "Pacific/Honolulu",
          city: "Honolulu",
          firstInZone: "2030-12-24 16:03:47",
          renewedInZone: "2031-01-24 23:13:58",
        };
  const tooltipTime = (value: string, zone?: string) =>
    new Date(value).toLocaleString("zh", {
      year: "numeric",
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
      second: "2-digit",
      timeZoneName: "short",
      timeZone: zone,
    });
  const expectExpiry = (local: HTMLElement, value: string, inZone: string) => {
    const additional = local.nextElementSibling;
    const zoneTitle = `${city} · ${tooltipTime(value, timeZone)}`;
    expect(local).toHaveAttribute("datetime", value);
    expect(local).toHaveTextContent(`订阅有效期至 ${localExpiry(value)}`);
    expect(local).toHaveAttribute(
      "title",
      `${tooltipTime(value)}\n${zoneTitle}`,
    );
    expect(additional).toBeVisible();
    expect(additional).toHaveAttribute("datetime", value);
    expect(additional).toHaveTextContent(`${city} · ${inZone}`);
    expect(additional).toHaveAttribute("title", zoneTitle);
  };
  let selectedExpiry = firstExpiry;
  invoke.mockImplementation(
    async (command: string, params?: { accountId: string }) => {
      switch (command) {
        case "get_codex_oauth_models":
          return [{ id: "test-model" }];
        case "test_chatgpt_account_model":
          return {
            success: true,
            message: "Response verified",
            httpStatus: 200,
          };
        case "get_codex_oauth_quota":
          return {
            success: true,
            credentialStatus: "valid",
            tiers: [
              { name: "five_hour", utilization: 20, resetsAt: quotaReset },
            ],
            extraUsage: null,
          };
        case "get_codex_oauth_subscription_expiry":
          return params?.accountId === "selected"
            ? Date.parse(selectedExpiry)
            : null;
        case "get_settings":
          return { quotaResetTimeZone: timeZone };
        default:
          throw new Error(`Unexpected command: ${command}`);
      }
    },
  );

  const user = userEvent.setup();
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  render(
    <QueryClientProvider client={client}>
      <ManagedAccountsGroup
        diagnosticTarget="codex_oauth"
        slug="chatgpt"
        name="ChatGPT"
        iconName="openai"
        help="ChatGPT"
        accounts={[
          {
            id: "default",
            login: "Default account",
            isDefault: true,
            needsReauth: false,
            details: [],
            users: [],
          },
          {
            id: "selected",
            login: "Selected account",
            isDefault: false,
            needsReauth: false,
            details: [],
            users: [],
          },
        ]}
        status="ready"
        statusErrorText=""
        onRetryStatus={() => {}}
        emptyText=""
        onAdd={() => {}}
        canReauth={false}
        onReauth={() => {}}
        settingDefault={false}
        onRemove={() => {}}
        removing={false}
        login={{
          starting: false,
          polling: false,
          pollingState: "idle",
          deviceCode: null,
          error: null,
          onCancel: () => {},
          onRetry: () => {},
        }}
      />
    </QueryClientProvider>,
    {
      wrapper: ({ children }) => (
        <AuthQuotaResetTimeZoneContext.Provider value={timeZone}>
          {children}
        </AuthQuotaResetTimeZoneContext.Provider>
      ),
    },
  );

  const menu = screen.getByRole("button", {
    name: "Selected account 的更多操作",
  });
  const rowExpiry = await screen.findByText(/订阅有效期至/);
  expectExpiry(rowExpiry, firstExpiry, firstInZone);
  await user.click(menu);
  await user.click(await screen.findByRole("menuitem", { name: "测试账号" }));
  const testDialog = screen.getByRole("dialog", { name: "测试账号" });
  expect(within(testDialog).getByText("Selected account")).toBeInTheDocument();
  await waitFor(() =>
    expect(
      within(testDialog).getByPlaceholderText(
        zh.providerDiagnostics.modelPlaceholder,
      ),
    ).toHaveValue("test-model"),
  );
  await user.click(
    within(testDialog).getByRole("button", { name: "开始测试" }),
  );
  expect(
    await within(testDialog).findByText("Response verified"),
  ).toBeInTheDocument();
  expect(invoke).toHaveBeenCalledWith("get_codex_oauth_models", {
    accountId: "selected",
  });
  expect(invoke).toHaveBeenCalledWith("test_chatgpt_account_model", {
    accountId: "selected",
    model: "test-model",
  });

  await user.keyboard("{Escape}");
  await waitFor(() => expect(menu).toHaveFocus());
  await new Promise((resolve) => setTimeout(resolve, 250));
  await user.keyboard("{Enter}");
  await user.click(await screen.findByRole("menuitem", { name: "用量详情" }));
  const usage = screen.getByRole("dialog", { name: "用量详情" });
  expect(await within(usage).findByText(/80%/)).toBeInTheDocument();
  expect(within(usage).getByText(/重置时间/)).toHaveAttribute(
    "datetime",
    quotaReset,
  );
  expect(await within(usage).findByText(new RegExp(timeZone))).toHaveAttribute(
    "datetime",
    quotaReset,
  );
  const usageExpiry = within(usage).getByText(/订阅有效期至/);
  expectExpiry(usageExpiry, firstExpiry, firstInZone);
  expect(invoke).toHaveBeenCalledWith("get_codex_oauth_quota", {
    accountId: "selected",
  });
  expect(invoke).toHaveBeenCalledWith("get_codex_oauth_subscription_expiry", {
    accountId: "selected",
  });
  expect(invoke).not.toHaveBeenCalledWith("get_codex_oauth_quota", {
    accountId: "default",
  });

  selectedExpiry = renewedExpiry;
  await user.click(
    within(usage).getByRole("button", { name: zh.common.refresh }),
  );
  await waitFor(() => expectExpiry(usageExpiry, renewedExpiry, renewedInZone));
  await user.keyboard("{Escape}");
  expectExpiry(rowExpiry, renewedExpiry, renewedInZone);
});

it("omits missing and invalid expiries", () => {
  const { rerender } = render(<SubscriptionExpiryDate expiresAt={null} />);
  expect(screen.queryByText(/订阅有效期至/)).not.toBeInTheDocument();

  rerender(<SubscriptionExpiryDate expiresAt={Number.POSITIVE_INFINITY} />);
  expect(screen.queryByText(/订阅有效期至/)).not.toBeInTheDocument();
});

it("labels a single expiry with the selected city when wall times match", () => {
  const expiry = "2030-12-25T02:03:47.123Z";
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const city = timeZone.replace(/^.*\//, "").replace(/_/g, " ");
  render(
    <SubscriptionExpiryDate
      expiresAt={Date.parse(expiry)}
      timeZone={timeZone}
    />,
  );
  const timestamp = screen.getByText(/订阅有效期至/);
  expect(timestamp).toBeVisible();
  expect(timestamp).toHaveAttribute("datetime", expiry);
  expect(timestamp.textContent).toBe(
    `订阅有效期至 ${localExpiry(expiry)} · ${city}`,
  );
  expect(timestamp).toHaveAttribute(
    "title",
    expect.stringContaining(`\n${city} · `),
  );
  expect(timestamp.nextElementSibling).toBeNull();
});

it.each([null, "Invalid/Zone"])(
  "shows only the local expiry with the additional zone set to %s",
  (timeZone) => {
    const expiry = "2030-12-25T02:03:47.123Z";
    render(
      <SubscriptionExpiryDate
        expiresAt={Date.parse(expiry)}
        timeZone={timeZone}
      />,
    );
    const timestamp = screen.getByText(/订阅有效期至/);
    expect(timestamp).toHaveAttribute("datetime", expiry);
    expect(timestamp.textContent).toBe(`订阅有效期至 ${localExpiry(expiry)}`);
    expect(timestamp.nextElementSibling).toBeNull();
    expect(timestamp).toHaveAttribute("title", expect.stringContaining(":47"));
    expect(timestamp.getAttribute("title")).not.toContain("\n");
  },
);

it("shows saved Antigravity quota without reporting a live connection", async () => {
  invoke.mockImplementation(async (command: string) => {
    if (command === "get_settings") return {};
    if (command === "agy_account_quota") {
      return {
        success: true,
        live: false,
        credentialStatus: "valid",
        queriedAt: 1_000,
        tiers: [{ name: "five_hour", utilization: 30, resetsAt: null }],
        extraUsage: null,
      };
    }
    throw new Error(`Unexpected command: ${command}`);
  });
  const account = { target: "agy_oauth", id: "inactive" } as const;
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const view = (view: "test" | "usage") => (
    <QueryClientProvider client={client}>
      <AccountDiagnostics
        account={account}
        login="Inactive account"
        view={view}
        onClose={() => {}}
        restoreFocus={() => {}}
      />
    </QueryClientProvider>
  );
  const { rerender } = render(view("test"));
  await userEvent.click(
    screen.getByRole("button", { name: zh.providerDiagnostics.runTest }),
  );
  expect(
    await screen.findByText(zh.providerDiagnostics.accountCheckUnavailable),
  ).toBeInTheDocument();
  expect(
    screen.queryByText(zh.providerDiagnostics.connectionVerified),
  ).not.toBeInTheDocument();
  expect(invoke).toHaveBeenCalledWith("agy_account_quota", {
    accountId: "inactive",
    force: true,
  });

  rerender(view("usage"));
  expect(
    await screen.findByText(zh.providerDiagnostics.savedUsage),
  ).toBeInTheDocument();
  expect(screen.getByText(/70%/)).toBeInTheDocument();
});

it("shows the additional reset zone in provider usage details", async () => {
  const resetsAt = "2050-01-02T03:04:05Z";
  const usage = {
    totalRequests: 0,
    realTotalTokens: 0,
    totalInputTokens: 0,
    totalOutputTokens: 0,
    totalCacheReadTokens: 0,
    totalCost: "0",
  };
  invoke.mockImplementation(async (command: string) => {
    switch (command) {
      case "get_settings":
        return { quotaResetTimeZone: "Asia/Tokyo" };
      case "get_provider_usage_windows":
        return { fiveHours: usage, sevenDays: usage, asOf: 1 };
      case "get_codex_oauth_quota":
        return {
          success: true,
          credentialStatus: "valid",
          tiers: [
            { name: "five_hour", utilization: 0, resetsAt },
            { name: "seven_day", utilization: 50, resetsAt: "2050-01-10" },
          ],
        };
      default:
        throw new Error(`Unexpected command: ${command}`);
    }
  });

  render(
    <QueryClientProvider client={new QueryClient()}>
      <ProviderDiagnostics
        appId="codex"
        provider={{
          id: "managed",
          name: "Managed ChatGPT",
          settingsConfig: {},
          meta: { providerType: "codex_oauth" },
        }}
        view="usage"
        isCurrent
        canCheckEndpoint
        onClose={vi.fn()}
        restoreFocus={vi.fn()}
      />
    </QueryClientProvider>,
  );

  const additional = await screen.findByText(/Asia\/Tokyo/);
  expect(additional).toHaveAttribute("datetime", resetsAt);
  expect(additional.previousElementSibling).toHaveAttribute(
    "datetime",
    resetsAt,
  );
  expect(screen.getByText(/2050-01-10/)).toHaveAttribute(
    "datetime",
    "2050-01-10",
  );
  expect(screen.getAllByText(/Asia\/Tokyo/)).toHaveLength(1);
  expect(
    invoke.mock.calls.filter(
      ([command]) => command === "get_codex_oauth_quota",
    ),
  ).toHaveLength(1);
});
