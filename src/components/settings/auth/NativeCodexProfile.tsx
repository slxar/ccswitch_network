import { useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { isLanBrowser } from "@/lib/lanEnvironment";
import { isLinux, isMac } from "@/lib/platform";
import { useSettingsQuery } from "@/lib/query/queries";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { QuotaResetTimes } from "./QuotaResetTimes";
import { accountQuotaReset } from "./quotaReset";

export const nativeProfilesAvailable = !isLanBrowser && (isMac() || isLinux());

type Action = "signIn" | "verify" | "open" | "stop";
interface Profile {
  plan: string;
  workspace: string;
  windows: {
    usedPercent: number;
    resetsAt: number | null;
    windowDurationMins: number | null;
  }[];
  models: {
    model: string;
    inputModalities: string[];
    serviceTiers: { name: string }[];
  }[];
}

export function NativeCodexProfile({
  accountId,
  login,
  onClose,
  restoreFocus,
}: {
  accountId: string;
  login: string;
  onClose: () => void;
  restoreFocus: () => void;
}) {
  const { t, i18n } = useTranslation();
  const { data: settings } = useSettingsQuery();
  const [confirmStop, setConfirmStop] = useState(false);
  const status = useQuery({
    queryKey: ["native-codex-profile", accountId],
    queryFn: () =>
      invoke<"ready" | "missing" | "running">("codex_profile_status", {
        accountId,
      }),
    retry: false,
    refetchOnWindowFocus: false,
  });
  const operation = useMutation({
    mutationFn: (action: Action) =>
      invoke<Profile | null>("native_codex_profile", { accountId, action }),
    retry: false,
    onSettled: () => {
      void status.refetch();
    },
  });
  const profile = operation.data;
  const busy = operation.isPending || status.isPending;
  const failure = String(operation.error ?? status.error);
  const loginError = ["login", "mismatch"].includes(failure);
  const needsLogin =
    status.data === "missing" || loginError || failure === "unavailable";
  const running = status.data === "running" || Boolean(profile);
  const run = (action: Action) => {
    setConfirmStop(false);
    operation.mutate(action);
  };
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent
        zIndex="top"
        className="w-[calc(100%_-_1.5rem)]"
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          restoreFocus();
        }}
      >
        <DialogHeader>
          <DialogTitle>{t("nativeCodex.title")}</DialogTitle>
          <DialogDescription className="break-all">{login}</DialogDescription>
        </DialogHeader>
        <div className="min-h-0 space-y-3 overflow-auto px-6 py-4 text-body">
          <p className="text-fg-2">{t("nativeCodex.hint")}</p>
          {busy && (
            <p role="status">
              {t(
                operation.variables === "signIn"
                  ? "nativeCodex.wait"
                  : "common.loading",
              )}
            </p>
          )}
          {(operation.isError || status.isError) && (
            <p role="alert" className="text-danger-text">
              {t(
                loginError
                  ? "nativeCodex.login"
                  : failure === "busy"
                    ? "nativeCodex.busy"
                    : failure === "cli"
                      ? "nativeCodex.cli"
                      : failure === "terminal"
                        ? "nativeCodex.terminal"
                        : "nativeCodex.failed",
              )}
            </p>
          )}
          {operation.isSuccess && !profile && (
            <p role="status">{t("nativeCodex.stopped")}</p>
          )}
          {profile && (
            <>
              <p role="status" className="break-words font-medium">
                {t("nativeCodex.verified")} · {profile.workspace} ·{" "}
                {profile.plan}
              </p>
              {profile.windows.map((window, index) => {
                const date =
                  window.resetsAt == null
                    ? null
                    : new Date(window.resetsAt * 1000);
                const reset = accountQuotaReset(
                  date && Number.isFinite(date.getTime())
                    ? date.toISOString()
                    : null,
                  i18n.resolvedLanguage,
                  Date.now(),
                  settings?.quotaResetTimeZone,
                );
                const minutes = window.windowDurationMins;
                return (
                  <div key={index} className="tabular-nums">
                    {minutes != null && minutes > 0 && (
                      <span>
                        {minutes % 1440 === 0
                          ? minutes / 1440 + "d"
                          : minutes % 60 === 0
                            ? minutes / 60 + "h"
                            : minutes + "m"}{" "}
                        ·{" "}
                      </span>
                    )}
                    {t("nativeCodex.used", { percent: window.usedPercent })}
                    <QuotaResetTimes
                      reset={reset}
                      className="text-caption text-fg-2"
                    />
                  </div>
                );
              })}
              <details>
                <summary className="cursor-pointer">
                  {t("nativeCodex.models")} ({profile.models.length})
                </summary>
                <ul className="divide-y divide-border text-caption">
                  {profile.models.map((model) => (
                    <li
                      className="flex flex-wrap justify-between gap-1 py-1"
                      key={model.model}
                    >
                      <span className="break-all">{model.model}</span>
                      <span className="text-fg-2">
                        {[
                          ...model.inputModalities,
                          ...model.serviceTiers.map((tier) => tier.name),
                        ].join(" · ")}
                      </span>
                    </li>
                  ))}
                </ul>
              </details>
            </>
          )}
          {confirmStop && <p role="alert">{t("nativeCodex.stopWarning")}</p>}
        </div>
        <DialogFooter>
          {confirmStop ? (
            <>
              <Button variant="neutral" onClick={() => setConfirmStop(false)}>
                {t("common.cancel")}
              </Button>
              <Button onClick={() => run("stop")}>
                {t("nativeCodex.stop")}
              </Button>
            </>
          ) : (
            <>
              {running && (
                <Button
                  disabled={busy}
                  variant="quiet"
                  onClick={() => setConfirmStop(true)}
                >
                  {t("nativeCodex.stop")}
                </Button>
              )}
              <Button
                disabled={busy}
                variant="outline"
                onClick={() => run("verify")}
              >
                {t("nativeCodex.verify")}
              </Button>
              {needsLogin && !running ? (
                <Button disabled={busy} onClick={() => run("signIn")}>
                  {t("nativeCodex.signIn")}
                </Button>
              ) : (
                <Button disabled={busy} onClick={() => run("open")}>
                  {t("nativeCodex.open")}
                </Button>
              )}
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
