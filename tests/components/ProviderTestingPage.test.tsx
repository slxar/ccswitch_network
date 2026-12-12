import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import i18n from "i18next";
import { expect, it, vi } from "vitest";
import { ProviderTestingPage } from "@/components/providers/ProviderTestingPage";
import { useProviderTestSessions } from "@/hooks/useProviderTestSessions";
import en from "@/i18n/locales/en.json";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke }));

vi.mock("@/lib/query", () => ({
  useProvidersQuery(app: string) {
    const provider =
      app === "codex"
        ? {
            id: "alpha",
            name: "Alpha",
            settingsConfig: { model: "alpha-model" },
            meta: { providerType: "codex_oauth" },
          }
        : { id: "beta", name: "Beta", settingsConfig: { model: "beta-model" } };
    return {
      data: {
        providers: { [provider.id]: provider },
        currentProviderId: provider.id,
      },
      isPending: false,
    };
  },
}));

function TestingPage() {
  const sessions = useProviderTestSessions();
  return <ProviderTestingPage initialApp="codex" {...sessions} />;
}

it("runs two provider requests concurrently and keeps each response with its own prompt", async () => {
  i18n.addResourceBundle("en", "translation", {
    providerTesting: en.providerTesting,
    providerDiagnostics: en.providerDiagnostics,
  });
  await i18n.changeLanguage("en");
  const replies = new Map<string, (output: string) => void>();
  invoke.mockImplementation(
    (command: string, { providerId }: { providerId: string }) => {
      if (command === "get_codex_oauth_models") {
        return Promise.resolve([{ id: "managed-model" }]);
      }
      return new Promise((resolve) => {
        replies.set(providerId, (output) =>
          resolve({ success: true, output, httpStatus: 200, elapsedMs: 75 }),
        );
      });
    },
  );

  const user = userEvent.setup();
  const { container } = render(
    <QueryClientProvider client={new QueryClient()}>
      <TestingPage />
    </QueryClientProvider>,
  );
  const managedOption = 'datalist option[value="managed-model"]';
  await waitFor(() =>
    expect(container.querySelector(managedOption)).toBeInTheDocument(),
  );
  const prompt = screen.getByRole("textbox", { name: "Prompt" });
  await user.type(prompt, "First question");
  await user.click(screen.getByRole("button", { name: "Run test" }));

  await user.selectOptions(
    screen.getByRole("combobox", { name: "Application" }),
    "claude",
  );
  const model = screen.getByLabelText("Model");
  expect(container.querySelector(managedOption)).not.toBeInTheDocument();
  expect(model).toHaveValue("beta-model");
  await user.clear(model);
  await user.type(model, "beta-alternative");
  await user.clear(prompt);
  await user.type(prompt, "Second question");
  await user.click(screen.getByRole("button", { name: "Run test" }));

  expect(screen.getAllByText("Testing…")).toHaveLength(2);
  expect(invoke).toHaveBeenCalledWith("test_provider_model", {
    appType: "codex",
    providerId: "alpha",
    model: "alpha-model",
    prompt: "First question",
  });
  expect(invoke).toHaveBeenCalledWith("test_provider_model", {
    appType: "claude",
    providerId: "beta",
    model: "beta-alternative",
    prompt: "Second question",
  });

  const [beta, alpha] = screen.getAllByRole("article");
  await act(async () => replies.get("beta")?.("Second answer"));
  expect(within(beta).getByText("Second answer")).toBeInTheDocument();
  expect(within(alpha).getByText("Testing…")).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Clear finished" }));
  expect(screen.queryByText("Second answer")).not.toBeInTheDocument();

  await act(async () => replies.get("alpha")?.("First answer"));
  expect(within(alpha).getByText("First answer")).toBeInTheDocument();
  expect(within(alpha).getByText("First question")).toBeInTheDocument();
});
