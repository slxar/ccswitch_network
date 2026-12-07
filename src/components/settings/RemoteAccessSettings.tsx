import { isLanBrowser } from "@/lib/lanEnvironment";
import { useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { invoke } from "@tauri-apps/api/core";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { SettingsBlock, SettingsCard, SettingsRow } from "./SettingsLayout";
import { extractErrorMessage } from "@/utils/errorUtils";

interface RemoteAccessStatus {
  running: { url: string; certificateFingerprint: string } | null;
  passwordSet: boolean;
  suggestedLanAddress: string | null;
}

type Change =
  | { kind: "start"; address: string }
  | { kind: "stop" }
  | { kind: "password" };

const remoteAccessKey = ["remote-access"];

export function RemoteAccessSettings() {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const [address, setAddress] = useState<string>();
  const [password, setPassword] = useState("");
  const pendingPassword = useRef("");
  const access = useQuery({
    queryKey: remoteAccessKey,
    queryFn: () => invoke<RemoteAccessStatus>("remote_access_status"),
    retry: false,
  });
  const info = access.data?.running;
  const bindAddress = address ?? access.data?.suggestedLanAddress ?? "";
  const change = useMutation({
    mutationFn: (change: Change) => {
      switch (change.kind) {
        case "start":
          return invoke<RemoteAccessStatus>("start_remote_access", {
            address: change.address,
          });
        case "stop":
          return invoke<RemoteAccessStatus>("stop_remote_access");
        case "password": {
          const password = pendingPassword.current;
          pendingPassword.current = "";
          return invoke<RemoteAccessStatus>("set_remote_access_password", {
            password,
          });
        }
      }
    },
    onSuccess: (status) => queryClient.setQueryData(remoteAccessKey, status),
    gcTime: 0,
  });

  return (
    <SettingsBlock title={t("settings.remoteAccess.title")}>
      <SettingsCard>
        <SettingsRow
          label={t("settings.remoteAccess.browser")}
          control={
            !isLanBrowser && (
              <Button
                type="button"
                size="compact"
                variant={info ? "neutral" : "solid"}
                disabled={
                  access.isPending ||
                  change.isPending ||
                  !access.data?.passwordSet
                }
                onClick={() =>
                  change.mutate(
                    info
                      ? { kind: "stop" }
                      : { kind: "start", address: bindAddress },
                  )
                }
              >
                {t(
                  info
                    ? "settings.remoteAccess.stop"
                    : "settings.remoteAccess.start",
                )}
              </Button>
            )
          }
        >
          <p className="text-caption text-fg-2">
            {t(
              isLanBrowser
                ? "settings.remoteAccess.desktopControls"
                : "settings.remoteAccess.description",
            )}
          </p>
          {(change.error || access.error) && (
            <p role="alert" className="mt-2 text-caption text-danger-text">
              {extractErrorMessage(change.error ?? access.error)}
            </p>
          )}
        </SettingsRow>
        {!info && !isLanBrowser && (
          <>
            <SettingsRow
              label={t("settings.remoteAccess.bindAddress")}
              htmlFor="remote-access-address"
            >
              <Input
                id="remote-access-address"
                value={bindAddress}
                placeholder="127.0.0.1"
                aria-describedby="remote-access-address-help"
                disabled={change.isPending}
                onChange={(event) => setAddress(event.target.value)}
              />
              <p
                id="remote-access-address-help"
                className="mt-2 text-caption text-fg-2"
              >
                {t("settings.remoteAccess.bindHelp")}
              </p>
            </SettingsRow>
            <SettingsRow
              label={t("settings.remoteAccess.password")}
              htmlFor="remote-access-password"
            >
              <form
                className="flex flex-wrap items-center gap-2"
                onSubmit={(event) => {
                  event.preventDefault();
                  pendingPassword.current = password;
                  change.mutate({ kind: "password" });
                  setPassword("");
                }}
              >
                <Input
                  id="remote-access-password"
                  type="password"
                  autoComplete="new-password"
                  aria-describedby="remote-access-password-help"
                  minLength={12}
                  maxLength={256}
                  required
                  value={password}
                  disabled={change.isPending}
                  className="min-w-40 flex-1"
                  onChange={(event) => setPassword(event.target.value)}
                />
                <Button
                  type="submit"
                  size="compact"
                  variant="neutral"
                  disabled={change.isPending || !password}
                >
                  {t("settings.remoteAccess.savePassword")}
                </Button>
              </form>
              <p
                id="remote-access-password-help"
                className="mt-2 text-caption text-fg-2"
                role="status"
              >
                {t(
                  access.data?.passwordSet
                    ? "settings.remoteAccess.passwordSet"
                    : "settings.remoteAccess.passwordHelp",
                )}
              </p>
            </SettingsRow>
          </>
        )}
        {info && (
          <SettingsRow
            label={t("settings.remoteAccess.address")}
            description={<code>{info.url}</code>}
          >
            <p className="text-caption text-fg-2">
              {t("settings.remoteAccess.certificateHelp")}
            </p>
            <code className="mt-2 block break-all text-caption text-fg-1">
              {info.certificateFingerprint}
            </code>
          </SettingsRow>
        )}
      </SettingsCard>
    </SettingsBlock>
  );
}
