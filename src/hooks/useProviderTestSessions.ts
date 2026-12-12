import { useCallback, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { AppId } from "@/lib/api";
import type { DiagnosticTestResult } from "@/components/providers/ProviderDiagnostics";
import { extractErrorMessage } from "@/utils/errorUtils";

interface ModelTarget {
  appType: AppId;
  providerId: string;
  providerName: string;
  model: string;
}

type TestMode = { mode: "prompt"; prompt: string } | { mode: "fingerprint" };

export type ProviderTestRequest = ModelTarget & TestMode;

interface ProviderTestResult extends DiagnosticTestResult {
  output?: string;
  partial?: boolean;
}

export interface ModelFingerprintResult {
  decision: "scored" | "partial" | "unscorable" | "not_model";
  referenceVersion: string;
  candidates: {
    model: string;
    display_name: string;
    probability: number | null;
  }[];
  samples: {
    accepted: boolean;
    numbers: number;
    expected: number;
    httpStatus: number | null;
    error: string | null;
  }[];
}

export type ProviderTestSession = ModelTarget & { id: number } & (
    | (TestMode & ({ status: "running" } | { status: "error"; error: string }))
    | {
        mode: "prompt";
        prompt: string;
        status: "finished";
        result: ProviderTestResult;
      }
    | {
        mode: "fingerprint";
        status: "finished";
        result: ModelFingerprintResult;
      }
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
      const { appType, providerId, model } = request;
      const target = { appType, providerId, model };
      if (session.mode === "fingerprint") {
        const result = await invoke<ModelFingerprintResult>(
          "fingerprint_provider_model",
          target,
        );
        finished = { ...session, status: "finished", result };
      } else {
        const result = await invoke<ProviderTestResult>("test_provider_model", {
          ...target,
          prompt: session.prompt,
        });
        finished = { ...session, status: "finished", result };
      }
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
