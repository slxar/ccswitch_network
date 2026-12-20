import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";
import { NativeCodexProfile } from "@/components/settings/auth/NativeCodexProfile";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke }));
vi.mock("@/lib/query/queries", () => ({
  useSettingsQuery: () => ({ data: { quotaResetTimeZone: "Asia/Taipei" } }),
}));

it("verifies the chosen account before opening and requires confirmation to stop", async () => {
  const user = userEvent.setup();
  const report = {
    plan: "pro",
    workspace: "Workspace B",
    windows: [
      { usedPercent: 0, windowDurationMins: 300, resetsAt: 1900000000 },
    ],
    models: [
      {
        model: "example-model",
        inputModalities: ["text", "image"],
        serviceTiers: [{ name: "Fast" }],
      },
    ],
  };
  let state = "missing";
  const actions = vi.fn(async ({ action }: { action: string }) => {
    if (action === "verify") throw "login";
    state = action === "stop" ? "ready" : "running";
    return action === "stop" ? null : report;
  });
  invoke.mockImplementation(
    async (command: string, params: { action: string; accountId: string }) => {
      expect(params.accountId).toBe("selected");
      if (command === "codex_profile_status") return state;
      expect(command).toBe("native_codex_profile");
      return actions(params);
    },
  );
  render(
    <QueryClientProvider client={new QueryClient()}>
      <NativeCodexProfile
        accountId="selected"
        login="Account B"
        onClose={vi.fn()}
        restoreFocus={vi.fn()}
      />
    </QueryClientProvider>,
  );
  const click = async (key: string) =>
    user.click(
      await screen.findByRole("button", { name: "nativeCodex." + key }),
    );
  expect(
    await screen.findByRole("button", { name: "nativeCodex.signIn" }),
  ).toBeEnabled();
  await click("verify");
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "nativeCodex.login",
  );
  await click("signIn");
  expect(await screen.findByRole("status")).toHaveTextContent(
    "Workspace B · pro",
  );
  expect(document.querySelectorAll("time")).toHaveLength(2);
  expect(screen.getByText("example-model")).toBeInTheDocument();
  expect(screen.getByText("text · image · Fast")).toBeInTheDocument();
  await click("open");
  await screen.findByText(/Workspace B/);
  await click("stop");
  expect(actions).toHaveBeenCalledTimes(3);
  await click("stop");
  expect(await screen.findByText("nativeCodex.stopped")).toBeVisible();
  expect(actions.mock.calls).toEqual(
    ["verify", "signIn", "open", "stop"].map((action) => [
      { accountId: "selected", action },
    ]),
  );
});
