import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import i18n from "i18next";
import zh from "@/i18n/locales/zh.json";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, it, vi } from "vitest";
import { AccountDiagnostics } from "@/components/settings/auth/AccountDiagnostics";
import { ManagedAccountsGroup } from "@/components/settings/auth/ManagedAccountsGroup";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke }));

beforeEach(() => {
  i18n.addResourceBundle("zh", "translation", {
    common: zh.common,
    quota: zh.quota,
    subscription: zh.subscription,
    providerDiagnostics: zh.providerDiagnostics,
  });
});

it("tests and loads usage for the selected ChatGPT login", async () => {
  invoke.mockImplementation(async (command: string) => {
    switch (command) {
      case "get_codex_oauth_models":
        return [{ id: "test-model" }];
      case "test_chatgpt_account_model":
        return { success: true, message: "Response verified", httpStatus: 200 };
      case "get_codex_oauth_quota":
        return {
          success: true,
          credentialStatus: "valid",
          tiers: [{ name: "five_hour", utilization: 20, resetsAt: null }],
          extraUsage: null,
        };
      case "get_settings":
        return {};
      default:
        throw new Error(`Unexpected command: ${command}`);
    }
  });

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
  );

  const menu = screen.getByRole("button", {
    name: "Selected account 的更多操作",
  });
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
  expect(invoke).toHaveBeenCalledWith("get_codex_oauth_quota", {
    accountId: "selected",
  });
  expect(invoke).not.toHaveBeenCalledWith(
    expect.any(String),
    expect.objectContaining({ accountId: "default" }),
  );
});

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
