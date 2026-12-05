const byId = (id) => document.getElementById(id);
const connect = byId("connect");
const disconnect = byId("disconnect");
const passwordInput = byId("password");
const appSelect = byId("app");
const providerSelect = byId("provider");
const nameInput = byId("name");
const config = byId("config");
const controls = byId("controls");
const workspace = byId("workspace");
const edit = byId("edit");
const switchButton = byId("switch");
const closeButton = byId("close");
const dialog = byId("confirmation");
let token = "";
let apps = [];
let providers = [];
let selectedApp = "";
let selectedProvider = "";
let savedEdit = null;

async function api(path, { method = "GET", body } = {}) {
  const headers = token ? { Authorization: `Bearer ${token}` } : {};
  if (body !== undefined) headers["Content-Type"] = "application/json";
  const response = await fetch(`/api${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!response.ok) {
    const message = await response.text();
    if (response.status === 401) reset();
    throw new Error(message || `Request failed (HTTP ${response.status}).`);
  }
  return response.json();
}

function announce(message = "", error = "") {
  byId("status").textContent = message;
  byId("error").textContent = error;
}

async function run(task) {
  controls.disabled = true;
  disconnect.disabled = true;
  connect.querySelector("button").disabled = true;
  announce();
  try {
    await task();
  } catch (error) {
    announce("", error.message);
  } finally {
    controls.disabled = false;
    disconnect.disabled = false;
    connect.querySelector("button").disabled = false;
  }
}

function confirmAction(title, message) {
  byId("confirm-title").textContent = title;
  byId("confirm-message").textContent = message;
  byId("confirm-action").textContent = title;
  dialog.returnValue = "";
  dialog.showModal();
  return new Promise((resolve) => {
    dialog.addEventListener(
      "close",
      () => resolve(dialog.returnValue === "confirm"),
      { once: true },
    );
  });
}

function options(select, placeholder, entries) {
  select.replaceChildren(new Option(placeholder, ""));
  for (const { name, id, active } of entries) {
    select.add(new Option(active ? `${name} (active)` : name, id));
  }
}

function clearEditor() {
  savedEdit = null;
  selectedProvider = "";
  edit.hidden = true;
  config.value = "";
  nameInput.value = "";
}

function reset() {
  token = "";
  passwordInput.value = "";
  selectedApp = "";
  apps = [];
  providers = [];
  appSelect.replaceChildren();
  providerSelect.replaceChildren();
  clearEditor();
  workspace.hidden = true;
  disconnect.hidden = true;
  connect.hidden = false;
  passwordInput.focus();
}

function dirty() {
  return (
    savedEdit &&
    (nameInput.value !== savedEdit.name || config.value !== savedEdit.formatted)
  );
}

async function mayDiscard() {
  return (
    !dirty() ||
    confirmAction(
      "Discard changes",
      "Leave this provider without saving your changes?",
    )
  );
}

function appPath() {
  return `/apps/${encodeURIComponent(selectedApp)}`;
}

function providerPath(id = selectedProvider) {
  return `${appPath()}/providers/${encodeURIComponent(id)}`;
}

async function loadProviders(keep = "") {
  providers = selectedApp ? await api(`${appPath()}/providers`) : [];
  options(providerSelect, "Choose a provider", providers);
  providerSelect.disabled = providers.length === 0;
  providerSelect.value = keep;
  if (selectedApp && providers.length === 0)
    announce("This application has no saved providers.");
}

async function loadEditor(id) {
  clearEditor();
  if (!id) return;
  const provider = await api(providerPath(id));
  const formatted = JSON.stringify(provider.settingsConfig, null, 2);
  savedEdit = { ...provider, formatted };
  selectedProvider = id;
  nameInput.value = provider.name;
  config.value = formatted;
  const app = apps.find((entry) => entry.id === selectedApp);
  const active = providers.some((entry) => entry.id === id && entry.active);
  switchButton.textContent = app.canEnableMultiple
    ? "Enable in application"
    : "Switch provider";
  switchButton.disabled = active;
  closeButton.hidden = !app.canClose;
  edit.hidden = false;
}

connect.addEventListener("submit", (event) => {
  event.preventDefault();
  void run(async () => {
    const password = passwordInput.value;
    passwordInput.value = "";
    try {
      ({ token } = await api("/login", { method: "POST", body: { password } }));
      apps = await api("/apps");
    } catch (error) {
      token = "";
      throw error;
    }
    passwordInput.value = "";
    options(appSelect, "Choose an application", apps);
    providerSelect.disabled = true;
    connect.hidden = true;
    disconnect.hidden = false;
    workspace.hidden = false;
  }).then(() => {
    if (!workspace.hidden) appSelect.focus();
  });
});

disconnect.addEventListener("click", () => {
  void run(async () => {
    if (await mayDiscard()) reset();
  });
});

appSelect.addEventListener("change", () => {
  const next = appSelect.value;
  appSelect.value = selectedApp;
  void run(async () => {
    if (!(await mayDiscard())) return;
    selectedApp = next;
    appSelect.value = next;
    options(providerSelect, "Choose a provider", []);
    providerSelect.disabled = true;
    clearEditor();
    await loadProviders();
  });
});

providerSelect.addEventListener("change", () => {
  const next = providerSelect.value;
  providerSelect.value = selectedProvider;
  void run(async () => {
    if (!(await mayDiscard())) return;
    providerSelect.value = next;
    try {
      await loadEditor(next);
    } catch (error) {
      providerSelect.value = "";
      throw error;
    }
  });
});

edit.addEventListener("submit", (event) => {
  event.preventDefault();
  void run(async () => {
    let settingsConfig;
    try {
      settingsConfig = JSON.parse(config.value);
    } catch {
      config.setAttribute("aria-invalid", "true");
      throw new Error("Provider settings must be valid JSON.");
    }
    if (
      settingsConfig === null ||
      typeof settingsConfig !== "object" ||
      Array.isArray(settingsConfig)
    ) {
      config.setAttribute("aria-invalid", "true");
      throw new Error("Provider settings must be a JSON object.");
    }
    const id = selectedProvider;
    const saved = await api(providerPath(), {
      method: "PUT",
      body: {
        revision: savedEdit.revision,
        name: nameInput.value,
        settingsConfig,
      },
    });
    try {
      await loadProviders(id);
      await loadEditor(id);
    } catch (error) {
      throw new Error(
        `Provider updated, but the editor could not reload. ${error.message}`,
      );
    }
    announce(
      saved ? "Provider settings saved." : "No provider settings changed.",
    );
  });
});

config.addEventListener("input", () => config.removeAttribute("aria-invalid"));

byId("reload").addEventListener("click", () => {
  void run(async () => {
    if (!(await mayDiscard())) return;
    const id = selectedProvider;
    await loadProviders(id);
    await loadEditor(providerSelect.value);
    announce("Provider settings reloaded.");
  });
});

switchButton.addEventListener("click", () => {
  void run(async () => {
    if (!(await mayDiscard())) return;
    const id = selectedProvider;
    const result = await api(`${providerPath()}/switch`, { method: "PUT" });
    try {
      await loadProviders(id);
      await loadEditor(id);
    } catch (error) {
      throw new Error(
        `Provider applied, but the editor could not reload. ${error.message}`,
      );
    }
    const warnings = result.warnings?.length;
    announce(
      warnings
        ? "Provider applied with warnings. Check CC Switch on the managed machine."
        : "Provider applied.",
    );
  });
});

closeButton.addEventListener("click", () => {
  void run(async () => {
    const app = apps.find((entry) => entry.id === selectedApp);
    if (
      !(await confirmAction(
        "Close all instances",
        `Close all running ${app.name} instances on the managed machine? Active work may be interrupted. Reopen the application to load the current configuration.`,
      ))
    )
      return;
    const { requested, remaining } = await api(`${appPath()}/close`, {
      method: "POST",
    });
    if (remaining) {
      announce(
        "",
        `${remaining} instances are still running. Close them on the managed machine.`,
      );
    } else {
      announce(requested ? "Instances closed." : "No running instances found.");
    }
  });
});
