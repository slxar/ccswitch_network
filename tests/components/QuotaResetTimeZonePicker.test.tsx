import { useState } from "react";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import i18n from "i18next";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import zh from "@/i18n/locales/zh.json";
import { QuotaResetTimeZonePicker } from "@/components/settings/sections/QuotaResetTimeZonePicker";

const labels = zh.settings.general;
const originalScrollIntoView = Element.prototype.scrollIntoView;

beforeEach(() => {
  i18n.addResourceBundle("zh", "translation", {
    settings: { general: labels },
  });
  Element.prototype.scrollIntoView = vi.fn();
});

afterEach(() => {
  Element.prototype.scrollIntoView = originalScrollIntoView;
});

it("searches for a zone with the keyboard and can turn off the additional time", async () => {
  const user = userEvent.setup();
  const save = vi.fn();
  function Picker() {
    const [value, setValue] = useState<string | null>();
    return (
      <QuotaResetTimeZonePicker
        value={value}
        onChange={(timeZone) => {
          setValue(timeZone);
          save(timeZone);
        }}
      />
    );
  }

  render(<Picker />);
  const trigger = screen.getByRole("button", {
    name: `${labels.quotaResetTimeZone} · ${labels.quotaResetTimeZoneOff}`,
  });
  trigger.focus();
  await user.keyboard("{Enter}");
  const search = screen.getByRole("combobox", {
    name: labels.quotaResetTimeZoneSearch,
  });
  expect(search).toHaveFocus();
  await user.type(search, "new york");
  expect(
    screen.getByRole("option", { name: "America/New_York" }),
  ).toBeVisible();
  expect(screen.queryByRole("option", { name: "Asia/Tokyo" })).toBeNull();
  await user.keyboard("{Enter}");
  expect(save).toHaveBeenLastCalledWith("America/New_York");
  expect(trigger).toHaveTextContent("America/New_York");
  await waitFor(() => expect(trigger).toHaveFocus());

  await user.keyboard("{Enter}");
  await user.click(
    screen.getByRole("option", { name: labels.quotaResetTimeZoneOff }),
  );
  expect(save).toHaveBeenLastCalledWith(null);
  expect(trigger).toHaveTextContent(labels.quotaResetTimeZoneOff);
});
