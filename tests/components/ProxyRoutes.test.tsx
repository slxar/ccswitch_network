import { useState } from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import type { Settings } from "@/types";
import { ProxyRoutes } from "@/components/settings/ProxyRoutes";

vi.mock("@/lib/query", () => ({
  useProvidersQuery: (app: string) => ({
    data: { providers: { same: { id: "same", name: app + " provider" } } },
  }),
}));

it("preserves explicit overrides and isolates identical IDs between agents", async () => {
  const saved = vi.fn();
  function Panel() {
    const [routes, setRoutes] = useState<Settings["proxyRoutes"]>();
    return (
      <ProxyRoutes
        routes={routes}
        onSave={async ({ proxyRoutes }) => {
          saved(proxyRoutes);
          setRoutes(proxyRoutes);
          return true;
        }}
      />
    );
  }
  render(<Panel />);
  const [agent, fallback] = screen.getAllByRole("combobox");
  const provider = () =>
    screen.getByRole("combobox", { name: /claude provider/ });
  const change = async (control: HTMLElement, value: string) => {
    fireEvent.change(control, { target: { value } });
    await waitFor(() => expect(fallback).toBeEnabled());
  };
  expect(fallback).toHaveValue("global");
  expect(provider()).toHaveValue("");
  await change(fallback, "direct");
  await change(provider(), "global");
  expect(saved).toHaveBeenLastCalledWith({
    claude: { default: "direct", providers: { same: "global" } },
  });
  await change(agent, "codex");
  expect(fallback).toHaveValue("global");
  const codex = screen.getByRole("combobox", { name: /codex provider/ });
  expect(codex).toHaveValue("");
  await change(codex, "direct");
  await change(agent, "claude");
  expect(provider()).toHaveValue("global");
  await change(provider(), "");
  await change(fallback, "global");
  expect(saved).toHaveBeenLastCalledWith({
    codex: { default: "global", providers: { same: "direct" } },
  });
});

it("keeps the stored route when a save fails", async () => {
  render(<ProxyRoutes routes={undefined} onSave={async () => false} />);
  const [, fallback] = screen.getAllByRole("combobox");
  fireEvent.change(fallback, { target: { value: "direct" } });
  await waitFor(() => expect(fallback).toBeEnabled());
  expect(fallback).toHaveValue("global");
});
