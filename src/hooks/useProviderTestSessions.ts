import { useCallback, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { AppId } from "@/lib/api";
import type { DiagnosticTestResult } from "@/components/providers/ProviderDiagnostics";
import { extractErrorMessage } from "@/utils/errorUtils";

export interface ProviderTestRequest {
  appType: AppId;
  providerId: string;
  providerName: string;
  model: string;
  prompt: string;
}

interface ProviderTestResult extends DiagnosticTestResult {
  output?: string;
  partial?: boolean;
}

export type ProviderTestSession = ProviderTestRequest & { id: number } & (
    | { status: "running" }
    | { status: "finished"; result: ProviderTestResult }
    | { status: "error"; error: string }
  );

export function useProviderTestSessions() {
  const nextId = useRef(0);
  const [sessions, setSessions] = useState<ProviderTestSession[]>([]);

  const run = useCallback(async (request: ProviderTestRequest) => {
    const id = ++nextId.current;
    const session = { ...request, id };
    setSessions((previous) => [{ ...session, status: "running" }, ...previous]);

    let finished: ProviderTestSession;
    try {
      const { appType, providerId, model, prompt } = request;
      const result = await invoke<ProviderTestResult>("test_provider_model", {
        appType,
        providerId,
        model,
        prompt,
      });
      finished = { ...session, status: "finished", result };
    } catch (error) {
      finished = {
        ...session,
        status: "error",
        error: extractErrorMessage(error),
      };
    }
    setSessions((previous) =>
      previous.map((item) => (item.id === id ? finished : item)),
    );
  }, []);

  const clearFinished = useCallback(() => {
    setSessions((previous) =>
      previous.filter((item) => item.status === "running"),
    );
  }, []);

  return { sessions, run, clearFinished };
}
