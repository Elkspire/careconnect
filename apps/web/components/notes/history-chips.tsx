"use client";

import {
  SYMPTOM_ONSET,
  SYMPTOM_TIMING,
  VISIT_SYMPTOM,
} from "@careconnect/shared-types";
import type { VisitHistory } from "@careconnect/validation";
import { useTranslations } from "next-intl";

const pillBase =
  "tap-target inline-flex items-center rounded-full border px-3 py-1 text-sm font-medium transition rtl:leading-loose";
const pill = `${pillBase} border-border-strong bg-surface text-text hover:border-primary-500`;
const pillOn = `${pillBase} border-primary-700 bg-primary-700 text-text-on-primary`;

/** On if it was off, off if it was on; kept in the order the chips are shown. */
function toggled<T extends string>(all: readonly T[], on: readonly T[], value: T): T[] {
  return all.filter((v) => (v === value ? !on.includes(v) : on.includes(v)));
}

/** "History of present illness": any symptoms and timings, one onset (press it again to clear it). */
export function HistoryChips({
  value,
  onChange,
}: {
  value: VisitHistory;
  onChange: (next: VisitHistory) => void;
}) {
  const t = useTranslations("visitNote");
  const groups = [
    {
      key: "symptoms" as const,
      options: VISIT_SYMPTOM.map((s) => ({
        key: s,
        label: t(`symptom.${s}`),
        on: value.symptoms.includes(s),
        press: () => onChange({ ...value, symptoms: toggled(VISIT_SYMPTOM, value.symptoms, s) }),
      })),
    },
    {
      key: "onset" as const,
      options: SYMPTOM_ONSET.map((o) => ({
        key: o,
        label: t(`onsetOption.${o}`),
        on: value.onset === o,
        press: () => onChange({ ...value, onset: value.onset === o ? null : o }),
      })),
    },
    {
      key: "timing" as const,
      options: SYMPTOM_TIMING.map((o) => ({
        key: o,
        label: t(`timingOption.${o}`),
        on: value.timing.includes(o),
        press: () => onChange({ ...value, timing: toggled(SYMPTOM_TIMING, value.timing, o) }),
      })),
    },
  ];
  return (
    <div className="flex flex-col gap-4">
      {groups.map((g) => (
        <div key={g.key} role="group" aria-label={t(g.key)}>
          <p className="mb-1.5 text-xs font-semibold text-text-label">{t(g.key)}</p>
          <div className="flex flex-wrap gap-2">
            {g.options.map((o) => (
              <button key={o.key} type="button" aria-pressed={o.on} onClick={o.press} className={o.on ? pillOn : pill}>
                {o.label}
              </button>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}
