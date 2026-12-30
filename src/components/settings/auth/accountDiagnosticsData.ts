import type { TFunction } from "i18next";
import {
  codebuddyAccountQuota,
  workbuddyAccountQuota,
  type AuthCenterTarget,
} from "@/lib/api/auth";
import { dshApi } from "@/lib/api/dsh";
import { kimiOAuthApi } from "@/lib/api/kimiOAuth";
import { qoderApi } from "@/lib/api/qoder";
import { stepcodeAccountApi } from "@/lib/api/stepcodeAccount";
import { subscriptionApi } from "@/lib/api/subscription";
import { fetchCopilotQuota } from "@/lib/query/copilot";
import type { SubscriptionQuota } from "@/types/subscription";
import type { QuotaDisplay } from "@/components/quota/quotaRules";
import { copilotQuotaRows } from "@/components/CopilotQuotaFooter";
import { quotaFailureReason } from "@/components/SubscriptionQuotaFooter";
import {
  codebuddyQuotaLang,
  codebuddyQuotaState,
  subscriptionQuotaState,
  workbuddyQuotaState,
  type AccountQuotaState,
} from "./AccountQuota";

type AccountScope = Exclude<AuthCenterTarget, "dsh_account">;

export type DiagnosticAccount =
  | { target: AccountScope; id: string }
  | { target: "dsh_account"; grant: string };

interface QuotaFormat {
  t: TFunction;
  locale: string;
  display: QuotaDisplay;
}

export interface AccountDiagnosticsData {
  outcome: "verified" | "failed" | "unavailable" | "local";
  state: AccountQuotaState;
  tiers?: SubscriptionQuota["tiers"];
  note?: string;
  saved?: boolean;
  queriedAt?: number | null;
}

function subscription(
  { t, locale, display }: QuotaFormat,
  quota: SubscriptionQuota,
): AccountDiagnosticsData {
  return {
    outcome: quota.success ? "verified" : "failed",
    state: subscriptionQuotaState(t, quota, false, locale, display),
    tiers: quota.tiers,
    note: quota.success ? undefined : quotaFailureReason(t, quota),
    queriedAt: quota.queriedAt,
  };
}

export async function readAccountDiagnostics(
  account: DiagnosticAccount,
  format: QuotaFormat,
): Promise<AccountDiagnosticsData> {
  const { t, locale, display } = format;
  switch (account.target) {
    case "codex_oauth":
      return subscription(
        format,
        await subscriptionApi.getCodexOauthQuota(account.id),
      );
    case "xai_oauth":
      return subscription(
        format,
        await subscriptionApi.getXaiOauthQuota(account.id),
      );
    case "claude_official":
      return subscription(
        format,
        await subscriptionApi.getClaudeAccountQuota(account.id),
      );
    case "kimi_oauth":
      return subscription(format, await kimiOAuthApi.quota(account.id));
    case "github_copilot": {
      const quota = await fetchCopilotQuota(account.id);
      return {
        outcome: "verified",
        state: {
          kind: "rows",
          rows: copilotQuotaRows(t, quota.tiers, { display, locale }),
        },
        queriedAt: quota.queriedAt,
      };
    }
    case "agy_oauth": {
      const quota = await subscriptionApi.getAgyAccountQuota(account.id, true);
      if (quota.live) return subscription(format, quota);
      return {
        outcome: "unavailable",
        state: subscriptionQuotaState(
          t,
          quota.success ? quota : undefined,
          false,
          locale,
          display,
        ),
        note: quota.gatewayInUse
          ? undefined
          : t("authCenter.agy.quotaRefreshDisabledHint"),
        saved: quota.success,
        queriedAt: quota.queriedAt,
      };
    }
    case "workbuddy_account": {
      const quota = await workbuddyAccountQuota(account.id, true);
      const notes = {
        not_running: t("workbuddy.quota.onlyWhileRunning"),
        not_current: t("providerDiagnostics.activateAccountForCheck", {
          app: "WorkBuddy",
        }),
        not_signed_in: t("authCenter.needsReauth"),
        failed: quota.error || t("workbuddy.quota.unavailable"),
      };
      const unavailable = quota.unavailable;
      return {
        outcome:
          unavailable === "failed"
            ? "failed"
            : unavailable
              ? "unavailable"
              : "verified",
        state: workbuddyQuotaState(t, quota, false, locale, display),
        note: unavailable ? notes[unavailable] : undefined,
        saved: unavailable !== null && quota.snapshot !== null,
        queriedAt: quota.snapshot?.queriedAt,
      };
    }
    case "codebuddy_oauth": {
      const quota = await codebuddyAccountQuota(
        account.id,
        codebuddyQuotaLang(locale),
        true,
      );
      const state = codebuddyQuotaState(t, quota, false, locale, display);
      return {
        outcome: quota.success ? "verified" : "failed",
        state,
        note:
          !quota.success && !state
            ? quota.error || t("authCenter.needsReauth")
            : undefined,
        queriedAt: quota.queriedAt,
      };
    }
    case "dsh_account": {
      const status = await dshApi.accountStatus(true, account.grant);
      if (
        !status.signedIn ||
        status.grantFingerprint !== account.grant ||
        status.expired
      ) {
        return {
          outcome: "failed",
          state: null,
          note: t("authCenter.needsReauth"),
        };
      }
      const wallets = [
        ...status.wallets.map(
          (wallet) =>
            [
              wallet,
              (amount: string) => t("dsh.account.balance", { amount }),
            ] as const,
        ),
        ...status.bonusWallets.map(
          (wallet) =>
            [
              wallet,
              (amount: string) => t("dsh.account.bonus", { amount }),
            ] as const,
        ),
      ];
      return {
        outcome: status.error ? "failed" : "verified",
        state: wallets.length
          ? {
              kind: "rows",
              rows: wallets.map(([wallet, formatWallet], index) => ({
                label: wallet.currency,
                line: {
                  key: String(index),
                  text: formatWallet(wallet.balance),
                  tone: "plain",
                  left: Infinity,
                },
              })),
            }
          : null,
        note: status.error ?? undefined,
        queriedAt: Date.now(),
      };
    }
    case "stepcode_oauth":
      return subscription(format, await stepcodeAccountApi.quota(account.id, true));
    case "qoder_oauth": {
      const status = await qoderApi.getAuthStatus();
      const saved = status.accounts?.find(({ id }) => id === account.id);
      return saved
        ? {
            outcome: "local",
            state: saved.plan ? { kind: "note", text: saved.plan } : null,
          }
        : { outcome: "failed", state: null, note: t("authCenter.needsReauth") };
    }
  }
}
