import { expect, it } from "vitest";
import { accountQuotaReset } from "@/components/settings/auth/quotaReset";

const now = Date.parse("2030-03-01T00:00:00Z");

it("preserves seconds and adjusts for DST at the reset instant", () => {
  const before = accountQuotaReset(
    "2030-03-10T01:59:45-05:00",
    "en-US",
    now,
    "America/New_York",
  );
  const after = accountQuotaReset(
    "2030-03-10T07:00:15Z",
    "en-US",
    now,
    "America/New_York",
  );
  expect(before?.additional?.text).toMatch(/1:59:45\s*AM EST/);
  expect(after?.additional?.text).toMatch(/3:00:15\s*AM EDT/);
});

it("keeps calendar dates and local times separate from zoned instants", () => {
  expect(
    accountQuotaReset("2030-03-10", "en-US", now, "America/New_York"),
  ).toEqual({
    dateTime: "2030-03-10",
    text: "2030-03-10",
    instant: null,
  });
  const instant = "2030-03-10T07:00:15Z";
  const local = accountQuotaReset(instant, "en-US", now);
  expect(local?.instant).toBe(instant);
  expect(local?.additional).toBeUndefined();
  expect(accountQuotaReset(instant, "en-US", now, "Invalid/Zone")).toEqual(
    local,
  );
});

it.each([
  null,
  "",
  "2030-03-10T07:00:15",
  "2030-02-30T07:00:15Z",
  "2030-02-30",
  "2030-02-28",
  "2030-03-01T00:00:00Z",
])("ignores missing, invalid or stale reset values (%s)", (value) => {
  expect(accountQuotaReset(value, "en-US", now, "Asia/Tokyo")).toBeNull();
});
