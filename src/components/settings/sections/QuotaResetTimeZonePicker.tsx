import { useMemo, useState } from "react";
import { Check, ChevronDown } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { isQuotaResetTimeZone } from "../auth/quotaReset";

const FALLBACK_ZONES = [
  "Africa/Johannesburg",
  "America/Chicago",
  "America/Los_Angeles",
  "America/Mexico_City",
  "America/New_York",
  "America/Sao_Paulo",
  "Asia/Dubai",
  "Asia/Hong_Kong",
  "Asia/Kolkata",
  "Asia/Seoul",
  "Asia/Shanghai",
  "Asia/Singapore",
  "Asia/Taipei",
  "Asia/Tokyo",
  "Australia/Sydney",
  "Europe/Berlin",
  "Europe/Istanbul",
  "Europe/London",
  "Europe/Moscow",
  "Pacific/Auckland",
];

function getTimeZones() {
  const intl = Intl as typeof Intl & {
    supportedValuesOf?: (key: "timeZone") => string[];
  };
  const zones =
    intl.supportedValuesOf?.("timeZone") ??
    FALLBACK_ZONES.filter(isQuotaResetTimeZone);
  return [...new Set([...zones, "UTC"])].sort();
}

export function QuotaResetTimeZonePicker({
  value,
  onChange,
}: {
  value?: string | null;
  onChange: (value: string | null) => void;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const zones = useMemo(getTimeZones, []);
  const selected = value && isQuotaResetTimeZone(value) ? value : null;
  const options =
    selected && !zones.includes(selected) ? [selected, ...zones] : zones;
  const label = t("settings.general.quotaResetTimeZone");
  const off = t("settings.general.quotaResetTimeZoneOff");
  const search = t("settings.general.quotaResetTimeZoneSearch");

  function choose(timeZone: string | null) {
    setOpen(false);
    if (timeZone !== selected) onChange(timeZone);
  }

  return (
    <Popover modal open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="outline"
          size="compact"
          className="w-[160px] justify-between"
          aria-label={`${label} · ${selected ?? off}`}
          title={selected ?? undefined}
        >
          <span className="truncate">{selected ?? off}</span>
          <ChevronDown className="size-3.5 shrink-0" aria-hidden="true" />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        collisionPadding={8}
        aria-label={label}
        className="z-[200] w-64 max-w-[var(--radix-popover-content-available-width)] p-0"
      >
        <Command label={search}>
          <CommandInput placeholder={search} />
          <CommandList className="max-h-[min(16rem,calc(var(--radix-popover-content-available-height)-2.25rem))]">
            <CommandEmpty>
              {t("settings.general.quotaResetTimeZoneEmpty")}
            </CommandEmpty>
            <CommandGroup>
              <CommandItem
                value="off"
                keywords={[off]}
                aria-current={selected === null}
                onSelect={() => choose(null)}
              >
                <span className="min-w-0 flex-1">{off}</span>
                {selected === null && <Check aria-hidden="true" />}
              </CommandItem>
              {options.map((zone) => (
                <CommandItem
                  key={zone}
                  value={zone}
                  keywords={[zone.replace(/_/g, " ")]}
                  aria-current={selected === zone}
                  onSelect={() => choose(zone)}
                >
                  <span className="min-w-0 flex-1 break-all">{zone}</span>
                  {selected === zone && <Check aria-hidden="true" />}
                </CommandItem>
              ))}
            </CommandGroup>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}
