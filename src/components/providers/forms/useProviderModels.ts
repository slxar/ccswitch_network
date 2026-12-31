import { createContext, useContext, useMemo } from "react";
import * as copilot from "@/lib/api/copilot";
import * as models from "@/lib/api/model-fetch";
import type { ProxyTarget } from "@/lib/api/model-fetch";

export const ProviderTarget = createContext<ProxyTarget | undefined>(undefined);

type ModelRequests = Pick<
  typeof models,
  | "fetchModelsForConfig"
  | "fetchCodexOauthModels"
  | "fetchXaiOauthModels"
  | "getAgyModels"
>;

export function useProviderModels(): ModelRequests {
  const target = useContext(ProviderTarget);
  return useMemo<ModelRequests>(() => {
    if (!target) return models;
    return {
      fetchModelsForConfig: (base, key, full, url, ua, options) =>
        models.fetchModelsForConfig(base, key, full, url, ua, {
          ...options,
          proxyTarget: target,
        }),
      fetchCodexOauthModels: (id?: string | null) =>
        models.fetchCodexOauthModels(id, target),
      fetchXaiOauthModels: (id?: string | null) =>
        models.fetchXaiOauthModels(id, target),
      getAgyModels: (options?: Parameters<typeof models.getAgyModels>[0]) =>
        models.getAgyModels(options, target),
    };
  }, [target]);
}

export function useCopilotModels() {
  const target = useContext(ProviderTarget);
  return useMemo(
    () => (account?: string | null, proxyUrl?: string) => {
      if (proxyUrl)
        return account
          ? copilot.copilotGetModelsForAccount(account, target, proxyUrl)
          : copilot.copilotGetModels(target, proxyUrl);
      if (account)
        return target
          ? copilot.copilotGetModelsForAccount(account, target)
          : copilot.copilotGetModelsForAccount(account);
      return target
        ? copilot.copilotGetModels(target)
        : copilot.copilotGetModels();
    },
    [target],
  );
}
