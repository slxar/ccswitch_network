import { queryClient } from "@/lib/query/queryClient";

interface HostInfo {
  version: string;
  cursor: number;
  homeDir: string | null;
}

interface HostEvent {
  id: number;
  event: string;
  payload: unknown;
}

interface EventBatch {
  cursor: number;
  events: HostEvent[];
  missed: boolean;
}

let bearer: string | undefined;

export async function requestLan(path: string, init: RequestInit = {}) {
  const headers = new Headers(init.headers);
  if (bearer) headers.set("Authorization", `Bearer ${bearer}`);
  const response = await fetch(`/api/${path}`, {
    ...init,
    headers,
    cache: "no-store",
    credentials: "omit",
    redirect: "error",
  });
  if (bearer && response.status === 401) {
    bearer = undefined;
    window.location.reload();
  }
  if (!response.ok) throw new Error(await response.text());
  return response;
}

export async function signInToLan(password: string) {
  const login = await requestLan("login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ password }),
  });
  const session: { token: string } = await login.json();
  bearer = session.token;
  try {
    const info = await requestLan("info");
    const host: HostInfo = await info.json();
    installTransport(host);
  } catch (error) {
    bearer = undefined;
    throw error;
  }
}

function installTransport(host: HostInfo) {
  let cursor = host.cursor;
  let callbackId = 0;
  const callbacks = new Map<number, (value: unknown) => void>();
  const subscriptions = new Map<number, string>();

  async function poll() {
    try {
      const response = await requestLan(`events?after=${cursor}`, {
        signal: AbortSignal.timeout(10_000),
      });
      const batch: EventBatch = await response.json();
      cursor = batch.cursor;
      for (const event of batch.events) {
        for (const [id, name] of subscriptions) {
          if (name === event.event) callbacks.get(id)?.({ ...event, id });
        }
      }
      if (batch.missed) void queryClient.invalidateQueries();
    } catch {
      // The host may be briefly offline. Keep the cursor for the next poll.
    } finally {
      if (bearer) window.setTimeout(poll, 1500);
    }
  }

  Object.defineProperties(window, {
    __TAURI_INTERNALS__: {
      value: {
        metadata: {
          currentWindow: { label: "main" },
          currentWebview: { label: "main", windowLabel: "main" },
        },
        transformCallback(callback: (value: unknown) => void, once = false) {
          const id = ++callbackId;
          callbacks.set(id, (value) => {
            if (once) callbacks.delete(id);
            callback(value);
          });
          return id;
        },
        unregisterCallback(id: number) {
          callbacks.delete(id);
        },
        async invoke(command: string, args: Record<string, unknown> = {}) {
          switch (command) {
            case "plugin:event|listen": {
              const { event, handler } = args;
              if (typeof event !== "string" || typeof handler !== "number")
                throw new Error("Invalid event subscription.");
              subscriptions.set(handler, event);
              return handler;
            }
            case "plugin:event|unlisten":
              return;
            case "take_tray_navigation":
              return null;
            case "take_startup_attach_failures":
              return [];
            case "plugin:app|version":
              return host.version;
            case "plugin:path|resolve_directory":
              return host.homeDir ?? "";
            case "plugin:dialog|ask":
            case "plugin:dialog|confirm":
              return window.confirm(String(args.message));
            case "copy_text_to_clipboard":
              return navigator.clipboard.writeText(String(args.text));
            case "open_external": {
              const url = new URL(String(args.url));
              if (url.protocol !== "https:" && url.protocol !== "http:")
                throw new Error(
                  "Only HTTP and HTTPS links can be opened in the browser.",
                );
              window.open(url.href, "_blank", "noopener,noreferrer");
              return;
            }
          }

          const response = await requestLan(
            `invoke/${encodeURIComponent(command)}`,
            {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify(args),
            },
          );
          if (
            response.headers.get("Content-Type") === "application/octet-stream"
          )
            return response.arrayBuffer();
          return response.json();
        },
      },
    },
    __TAURI_EVENT_PLUGIN_INTERNALS__: {
      value: {
        unregisterListener(_event: string, id: number) {
          subscriptions.delete(id);
          callbacks.delete(id);
        },
      },
    },
  });
  void poll();
}
