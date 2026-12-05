import { useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { ask } from "@tauri-apps/plugin-dialog";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import {
  subscriptionApi,
  type CodexResetAccount,
} from "@/lib/api/subscription";
import { toast } from "@/lib/toast";
import { extractErrorMessage } from "@/utils/errorUtils";

export function CodexResetButton({
  account,
  creditId,
  refresh,
}: {
  account: CodexResetAccount;
  creditId: string;
  refresh: () => unknown;
}) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState(false);
  const request = useRef<{ creditId: string; id: string }>();

  const redeem = async () => {
    setBusy(true);
    try {
      if (
        !(await ask(
          t("quota.resetCredits.confirm", {
            defaultValue:
              "Use one banked reset to restore eligible usage now? This spends the reset and may change when your weekly allowance renews.",
          }),
          {
            title: t("quota.resetCredits.redeem", {
              defaultValue: "Use banked reset",
            }),
            kind: "warning",
          },
        ))
      ) {
        return;
      }
      if (request.current?.creditId !== creditId) {
        request.current = { creditId, id: crypto.randomUUID() };
      }
      try {
        await subscriptionApi.redeemCodexReset(
          account,
          creditId,
          request.current.id,
        );
        toast.success(
          t("quota.resetCredits.redeemed", {
            defaultValue: "Usage reset applied.",
          }),
        );
      } finally {
        await queryClient.invalidateQueries({
          queryKey:
            account.kind === "native"
              ? ["subscription", "quota", "codex"]
              : ["codex_oauth", "quota"],
          refetchType: "none",
        });
        await refresh();
      }
    } catch (error) {
      toast.error(extractErrorMessage(error));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Button
      type="button"
      size="sm"
      variant="outline"
      className="mt-3 w-full"
      disabled={busy}
      onClick={(event) => {
        event.stopPropagation();
        void redeem();
      }}
    >
      {busy
        ? t("quota.resetCredits.redeeming", { defaultValue: "Applying reset…" })
        : t("quota.resetCredits.redeem", { defaultValue: "Use banked reset" })}
    </Button>
  );
}
