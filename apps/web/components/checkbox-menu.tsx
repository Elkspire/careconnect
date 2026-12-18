"use client";

import { useEffect, useRef } from "react";
import { useTranslations } from "next-intl";
import { ChevronDown } from "lucide-react";

/**
 * A select that takes several choices, for a GET filter form: a disclosure
 * of checkboxes all named `name`, so the address carries each choice. Closes
 * on a click elsewhere or Escape; works as a plain disclosure without script.
 */
export function CheckboxMenu({
  name,
  label,
  allLabel,
  options,
  selected,
}: {
  name: string;
  label: string;
  /** Shown when nothing is ticked, e.g. "All payers". */
  allLabel: string;
  options: { value: string; label: string }[];
  selected: readonly string[];
}) {
  const t = useTranslations("clinic.patientSearch");
  const ref = useRef<HTMLDetailsElement>(null);

  useEffect(() => {
    const close = (e: Event) => {
      const el = ref.current;
      if (!el?.open) return;
      if (e instanceof KeyboardEvent ? e.key === "Escape" : !el.contains(e.target as Node)) {
        el.open = false;
        if (e instanceof KeyboardEvent) el.querySelector("summary")?.focus();
      }
    };
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", close);
    return () => {
      document.removeEventListener("mousedown", close);
      document.removeEventListener("keydown", close);
    };
  }, []);

  const picked = options.filter((o) => selected.includes(o.value));
  const summary =
    picked.length === 0 ? allLabel : picked.length === 1 ? picked[0]!.label : t("selectedCount", { count: picked.length });

  return (
    <div className="min-w-0">
      <span className="mb-1 block text-sm font-medium text-text">{label}</span>
      <details ref={ref} className="group relative">
        <summary
          className="tap-target flex w-full cursor-pointer list-none items-center justify-between gap-2 rounded-md border border-border-strong bg-surface px-3 py-2 text-sm text-text focus:border-primary-600 focus:outline-2 focus:outline-offset-1 focus:outline-primary-600 [&::-webkit-details-marker]:hidden"
          aria-label={`${label}: ${summary}`}
        >
          <span className="truncate">{summary}</span>
          <ChevronDown aria-hidden className="size-4 shrink-0 text-text-faint transition group-open:rotate-180" />
        </summary>
        <fieldset className="absolute inset-x-0 top-full z-20 mt-1 max-h-72 min-w-48 overflow-y-auto rounded-md border border-border bg-surface p-1.5 shadow-lg">
          <legend className="sr-only">{label}</legend>
          {options.length === 0 && <p className="px-2 py-1.5 text-sm text-text-muted">{t("noChoices")}</p>}
          {options.map((o) => (
            <label
              key={o.value}
              className="tap-target flex cursor-pointer items-center gap-2 rounded px-2 py-1.5 text-sm text-text hover:bg-surface-muted"
            >
              <input
                type="checkbox"
                name={name}
                value={o.value}
                defaultChecked={selected.includes(o.value)}
                className="size-4 accent-primary-700"
              />
              {o.label}
            </label>
          ))}
        </fieldset>
      </details>
    </div>
  );
}
