import { useState } from "react";
import { useTranslation } from "react-i18next";
import { APP_DISPLAY_NAME } from "@/components/shell/AppGlyph";
import { fieldClass } from "@/components/ui/input";
import { APP_IDS } from "@/config/appSpecs";
import { useProvidersQuery } from "@/lib/query";
import type { AppId } from "@/lib/api";
import type { ProxyRoute, Settings } from "@/types";

type Props = {
  routes: Settings["proxyRoutes"];
  onSave: (changes: Pick<Settings, "proxyRoutes">) => Promise<boolean>;
};

export function ProxyRoutes({ routes = {}, onSave }: Props) {
  const { t } = useTranslation();
  const [app, setApp] = useState<AppId>("claude");
  const [saving, setSaving] = useState(false);
  const query = useProvidersQuery(app);
  const providers = Object.values(query.data?.providers ?? {});
  const agent = routes[app];
  const fallback = agent?.default ?? "global";
  const labels = {
    global: t("settings.globalProxy.label"),
    direct: t("settings.globalProxy.direct"),
  };

  async function change(value: string, id?: string) {
    if (saving) return;
    const overrides = { ...agent?.providers };
    let next: ProxyRoute = fallback;
    if (id === undefined) {
      next = value === "direct" ? "direct" : "global";
    } else if (value === "direct" || value === "global") {
      overrides[id] = value;
    } else {
      delete overrides[id];
    }
    const updated = { ...routes };
    if (next === "global" && Object.keys(overrides).length === 0) {
      delete updated[app];
    } else {
      updated[app] = { default: next, providers: overrides };
    }
    setSaving(true);
    try {
      await onSave({ proxyRoutes: updated });
    } finally {
      setSaving(false);
    }
  }

  function routeSelect(id?: string) {
    return (
      <select
        className={`${fieldClass} h-control min-w-0`}
        value={id === undefined ? fallback : (agent?.providers[id] ?? "")}
        disabled={saving}
        onChange={(event) => void change(event.target.value, id)}
      >
        {id !== undefined && (
          <option value="">
            {t("settings.globalProxy.inherit", { route: labels[fallback] })}
          </option>
        )}
        <option value="global">{labels.global}</option>
        <option value="direct">{labels.direct}</option>
      </select>
    );
  }

  return (
    <div className="mt-5 space-y-3 border-t border-border pt-4">
      <p className="text-sm text-fg-2">{t("settings.globalProxy.scopeHint")}</p>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="grid min-w-0 gap-1.5 text-body">
          {t("providerTesting.app")}
          <select
            className={`${fieldClass} h-control`}
            value={app}
            onChange={(event) => setApp(event.target.value as AppId)}
          >
            {APP_IDS.map((key) => (
              <option key={key} value={key}>
                {APP_DISPLAY_NAME[key]} ·{" "}
                {labels[routes[key]?.default ?? "global"]}
                {Object.keys(routes[key]?.providers ?? {}).length > 0 &&
                  " · " +
                    t("settings.globalProxy.overrides", {
                      total: Object.keys(routes[key]?.providers ?? {}).length,
                    })}
              </option>
            ))}
          </select>
        </label>
        <label className="grid min-w-0 gap-1.5 text-body">
          {t("settings.globalProxy.agentDefault")}
          {routeSelect()}
        </label>
      </div>
      <div className="max-h-72 overflow-y-auto px-1">
        {providers.map(({ id, name }) => (
          <label
            key={id}
            className="grid grid-cols-2 items-center gap-3 py-1.5 text-body"
          >
            <span className="break-words">{name}</span>
            {routeSelect(id)}
          </label>
        ))}
        {!providers.length && (
          <p className="text-sm text-fg-2">
            {t(
              query.isLoading
                ? "common.loading"
                : query.isError || query.data?.providersUnavailable
                  ? "settings.globalProxy.loadError"
                  : "providerTesting.noProviders",
            )}
          </p>
        )}
      </div>
    </div>
  );
}
