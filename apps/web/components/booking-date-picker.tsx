"use client";

import { useEffect, useRef, useTransition } from "react";
import { usePathname, useRouter } from "@/i18n/navigation";
import { FormField } from "@/components/ui/form-field";

/**
 * The booking page's date field. Picking a date reloads the slot list
 * straight away (a soft navigation to ?date=…) instead of making the
 * patient press a separate "Pick a date" button. The page itself still
 * reads the date from the URL server-side, so a refresh or shared link
 * shows the same day.
 */
export function BookingDatePicker({
  label,
  loadingLabel,
  date,
  minDate,
  className,
  keep = {},
}: {
  label: string;
  loadingLabel: string;
  date: string;
  minDate: string;
  className: string;
  /** Other query parameters to keep, like the chosen visit type. */
  keep?: Record<string, string>;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const [pending, startTransition] = useTransition();

  // A day picked elsewhere (the week strip) shows here too.
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (input.current && input.current.value !== date) input.current.value = date;
  }, [date]);

  function onChange(value: string) {
    // A date input reports "" while a date is only partly typed.
    // Before today: a year still being typed ("0002").
    if (!value || value === date || value < minDate) return;
    startTransition(() => {
      const query = new URLSearchParams({ date: value, ...keep });
      router.replace(`${pathname}?${query}`, { scroll: false });
    });
  }

  return (
    <FormField label={label}>
      <span className="flex items-center gap-3">
        <input
          ref={input}
          type="date"
          name="date"
          defaultValue={date}
          min={minDate}
          onChange={(e) => onChange(e.target.value)}
          className={className}
        />
        {pending && (
          <span role="status" className="whitespace-nowrap text-sm text-text-muted">
            {loadingLabel}
          </span>
        )}
      </span>
    </FormField>
  );
}
