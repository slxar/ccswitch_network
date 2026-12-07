import { useState, type FormEvent } from "react";
import { createRoot } from "react-dom/client";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ThemeProvider } from "@/components/theme-provider";
import logo from "@/assets/icons/logo.svg";
import { i18nReady } from "@/i18n";
import { signInToLan } from "@/lib/lanTransport";
import "./index.css";

function SignIn({ onSignIn }: { onSignIn: () => void }) {
  const { t } = useTranslation();
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    const password = new FormData(event.currentTarget).get("password");
    if (typeof password !== "string") return;
    setError("");
    setPending(true);
    try {
      await signInToLan(password);
      onSignIn();
    } catch (error) {
      setError(String(error instanceof Error ? error.message : error));
      setPending(false);
    }
  }

  return (
    <main className="grid min-h-dvh place-items-center bg-background p-6">
      <form onSubmit={submit} className="grid w-full max-w-sm gap-5">
        <div className="flex items-center gap-3">
          <img src={logo} alt="" className="h-8 w-8" />
          <h1 className="text-2xl font-semibold text-foreground">CC Switch</h1>
        </div>
        <p className="text-sm text-muted-foreground">
          {t("settings.remoteAccess.signInHelp")}
        </p>
        <div className="grid gap-2">
          <Label htmlFor="lan-password">
            {t("settings.remoteAccess.password")}
          </Label>
          <Input
            id="lan-password"
            name="password"
            type="password"
            autoComplete="current-password"
            required
          />
        </div>
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
        <Button type="submit" disabled={pending}>
          {t("settings.remoteAccess.signIn")}
        </Button>
      </form>
    </main>
  );
}

async function mount() {
  await i18nReady;
  const container = document.getElementById("root");
  if (!container) throw new Error("CC Switch root is missing.");
  const root = createRoot(container);
  root.render(
    <ThemeProvider defaultTheme="system" storageKey="cc-switch-theme">
      <SignIn
        onSignIn={() => {
          root.unmount();
          void import("./main").catch(() => {
            container.textContent =
              "CC Switch could not load. Reload this page to try again.";
          });
        }}
      />
    </ThemeProvider>,
  );
}

void mount();
