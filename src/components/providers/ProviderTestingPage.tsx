import { useId, useState } from "react";
import { FlaskConical, Play } from "lucide-react";
import { useTranslation } from "react-i18next";
import {
  getConfiguredTestModels,
  useCodexDiagnosticModels,
} from "./ProviderDiagnostics";
import { AppPageHeader } from "@/components/shell/AppPageHeader";
import { APP_DISPLAY_NAME } from "@/components/shell/AppGlyph";
import { Button } from "@/components/ui/button";
import { fieldClass, Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { APP_IDS } from "@/config/appSpecs";
import type {
  ProviderTestRequest,
  ProviderTestSession,
} from "@/hooks/useProviderTestSessions";
import type { AppId } from "@/lib/api";
import { resolveManagedAccountId } from "@/lib/authBinding";
import { useProvidersQuery } from "@/lib/query";

interface Props {
  initialApp: AppId;
  sessions: readonly ProviderTestSession[];
  run: (request: ProviderTestRequest) => Promise<void>;
  clearFinished: () => void;
}

export function ProviderTestingPage({
  initialApp,
  sessions,
  run,
  clearFinished,
}: Props) {
  const { t } = useTranslation();
  const id = useId();
  const [app, setApp] = useState(initialApp);
  const [providerId, setProviderId] = useState("");
  const [modelInput, setModelInput] = useState<{
    providerId: string;
    value: string;
  }>();
  const [prompt, setPrompt] = useState("");
  const providers = useProvidersQuery(app);
  const rows = providers.data?.providers ?? {};
  const provider =
    rows[providerId] ??
    rows[providers.data?.currentProviderId ?? ""] ??
    Object.values(rows)[0];
  const codexAccountId = resolveManagedAccountId(
    provider?.meta,
    "codex_oauth",
  )?.trim();
  const accountModels = useCodexDiagnosticModels(
    codexAccountId,
    provider?.meta?.providerType === "codex_oauth",
  );
  const models = [
    ...new Set([
      ...(provider ? getConfiguredTestModels(provider) : []),
      ...(accountModels.data?.map(({ id }) => id) ?? []),
    ]),
  ];
  const model =
    modelInput && modelInput.providerId === provider?.id
      ? modelInput.value
      : (models[0] ?? "");

  return (
    <>
      <AppPageHeader
        icon={<FlaskConical className="h-5 w-5" strokeWidth={1.5} />}
        title={t("providerTesting.title")}
      />
      <div
        id="main-content"
        className="min-h-0 flex-1 overflow-y-auto scroll-stable"
      >
        <div className="mx-auto max-w-5xl space-y-6 px-4 pb-10 pt-4 sm:px-6">
          <form
            method="post"
            aria-label={t("providerTesting.title")}
            className="space-y-4 rounded-panel border border-border bg-surface p-4"
            onSubmit={(event) => {
              event.preventDefault();
              if (!provider || !model.trim() || !prompt.trim()) return;
              void run({
                appType: app,
                providerId: provider.id,
                providerName: provider.name,
                model: model.trim(),
                prompt,
              });
            }}
          >
            <div className="grid gap-3 sm:grid-cols-3">
              <label className="grid min-w-0 gap-1.5 text-body">
                {t("providerTesting.app")}
                <select
                  name="app"
                  className={`${fieldClass} h-control`}
                  value={app}
                  onChange={(event) => {
                    const selected = APP_IDS.find(
                      (item) => item === event.target.value,
                    );
                    if (!selected) return;
                    setApp(selected);
                    setProviderId("");
                    setModelInput(undefined);
                  }}
                >
                  {APP_IDS.map((app) => (
                    <option key={app} value={app}>
                      {APP_DISPLAY_NAME[app]}
                    </option>
                  ))}
                </select>
              </label>
              <label className="grid min-w-0 gap-1.5 text-body">
                {t("providerTesting.provider")}
                <select
                  name="provider"
                  className={`${fieldClass} h-control`}
                  value={provider?.id ?? ""}
                  disabled={!provider}
                  onChange={(event) => {
                    setProviderId(event.target.value);
                    setModelInput(undefined);
                  }}
                >
                  {!provider && (
                    <option value="">
                      {t(
                        providers.isPending
                          ? "common.loading"
                          : "providerTesting.noProviders",
                      )}
                    </option>
                  )}
                  {Object.values(rows).map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.name}
                    </option>
                  ))}
                </select>
              </label>
              <label className="grid min-w-0 gap-1.5 text-body">
                {t("providerDiagnostics.model")}
                <Input
                  name="model"
                  value={model}
                  required
                  disabled={!provider}
                  list={models.length ? `${id}-models` : undefined}
                  placeholder={t("providerDiagnostics.modelPlaceholder")}
                  maxLength={256}
                  onChange={(event) =>
                    setModelInput(
                      provider
                        ? { providerId: provider.id, value: event.target.value }
                        : undefined,
                    )
                  }
                />
                <datalist id={`${id}-models`}>
                  {models.map((model) => (
                    <option key={model} value={model} />
                  ))}
                </datalist>
              </label>
            </div>
            <label className="grid gap-1.5 text-body">
              {t("providerTesting.prompt")}
              <Textarea
                name="prompt"
                className="min-h-28"
                aria-describedby={`${id}-quota`}
                value={prompt}
                required
                maxLength={12_000}
                spellCheck
                onChange={(event) => setPrompt(event.target.value)}
              />
            </label>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p id={`${id}-quota`} className="text-caption text-fg-2">
                {t("providerTesting.quota")}
              </p>
              <Button
                type="submit"
                variant="solid"
                disabled={!provider || !model.trim() || !prompt.trim()}
              >
                <Play className="h-4 w-4" />
                {t("providerDiagnostics.runTest")}
              </Button>
            </div>
          </form>

          <section aria-labelledby={`${id}-sessions`}>
            <div className="mb-2 flex items-center justify-between gap-2">
              <h2 id={`${id}-sessions`} className="text-title">
                {t("providerTesting.sessions")}
              </h2>
              {sessions.some((session) => session.status !== "running") && (
                <Button
                  type="button"
                  variant="neutral"
                  size="compact"
                  onClick={clearFinished}
                >
                  {t("providerTesting.clearFinished")}
                </Button>
              )}
            </div>
            <div className="divide-y divide-border rounded-panel border border-border bg-surface">
              {sessions.length === 0 && (
                <p className="p-4 text-body text-fg-2">
                  {t("providerTesting.empty")}
                </p>
              )}
              {sessions.map((session) => (
                <TestSession key={session.id} session={session} />
              ))}
            </div>
          </section>
        </div>
      </div>
    </>
  );
}

function TestSession({ session }: { session: ProviderTestSession }) {
  const { t } = useTranslation();
  const result = session.status === "finished" ? session.result : null;
  return (
    <article className="space-y-2 p-4">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <div className="min-w-0">
          <h3 className="break-words font-medium">{session.providerName}</h3>
          <p className="break-words text-caption text-fg-2">
            {APP_DISPLAY_NAME[session.appType]} · {session.model}
          </p>
        </div>
        <p className="text-caption text-fg-2" role="status">
          {t(
            session.status === "running"
              ? "providerDiagnostics.testing"
              : result?.success
                ? "providerTesting.completed"
                : "providerDiagnostics.failed",
          )}
        </p>
      </div>
      <details className="text-caption text-fg-2">
        <summary className="cursor-pointer">
          {t("providerTesting.prompt")}
        </summary>
        <p className="mt-2 whitespace-pre-wrap break-words">{session.prompt}</p>
      </details>
      {session.status === "error" && (
        <p className="break-words text-body text-danger-text">
          {session.error}
        </p>
      )}
      {result && (
        <>
          <div className="flex flex-wrap gap-x-3 text-caption tabular-nums text-fg-2">
            {result.httpStatus != null && <span>HTTP {result.httpStatus}</span>}
            {result.elapsedMs != null && (
              <span>
                {t("providerDiagnostics.elapsed", { count: result.elapsedMs })}
              </span>
            )}
            {result.partial && <span>{t("providerTesting.partial")}</span>}
          </div>
          {result.output ? (
            <pre className="max-h-96 overflow-auto whitespace-pre-wrap break-words rounded-panel bg-subtle p-3 text-body">
              {result.output}
            </pre>
          ) : (
            <p className="break-words text-body text-fg-2">{result.message}</p>
          )}
        </>
      )}
    </article>
  );
}
