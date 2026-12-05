import { invoke } from "@tauri-apps/api/core";
import { ask } from "@tauri-apps/plugin-dialog";
import type { TFunction } from "i18next";
import type { AppId } from "@/lib/api";
import { toast } from "@/lib/toast";
import { extractErrorMessage } from "@/utils/errorUtils";

const closableApps: Partial<Record<AppId, string>> = {
  claude: "Claude Code",
  "claude-desktop": "Claude Desktop",
  codex: "Codex",
  gemini: "Gemini CLI",
  grokbuild: "Grok Build",
  agy: "Antigravity",
};

export function agentShutdownToast(app: AppId, t: TFunction) {
  const name = closableApps[app];
  if (!name) return undefined;

  const label = t("notifications.closeInstances", {
    defaultValue: "Close all instances",
  });

  return {
    duration: 12000,
    action: {
      label,
      onClick: async () => {
        try {
          const confirmed = await ask(
            t("notifications.closeInstancesConfirm", {
              defaultValue:
                "Close all running {{name}} instances for this OS user? Active work may be interrupted. Reopen {{name}} to use the updated configuration.",
              name,
            }),
            { title: label, kind: "warning" },
          );
          if (!confirmed) return;
          const result = await invoke<{ requested: number; remaining: number }>(
            "close_agent_instances",
            { app },
          );
          if (result.remaining > 0) {
            toast.warning(
              t("notifications.instancesStillRunning", {
                defaultValue:
                  "{{count}} instances are still running. Close them manually.",
                count: result.remaining,
              }),
              { duration: 6000, closeButton: true },
            );
          } else {
            toast.success(
              t(
                result.requested
                  ? "notifications.instancesClosed"
                  : "notifications.noInstancesRunning",
                {
                  defaultValue: result.requested
                    ? "{{name}} closed. Reopen it to use the updated configuration."
                    : "No {{name}} instances are running. The next launch will use the updated configuration.",
                  name,
                },
              ),
              { closeButton: true },
            );
          }
        } catch (error) {
          toast.error(extractErrorMessage(error));
        }
      },
    },
  };
}
