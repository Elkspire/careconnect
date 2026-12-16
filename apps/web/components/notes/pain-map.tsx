"use client";

import { PAIN_TYPE, type PainSite } from "@careconnect/shared-types";
import type { PainPoint } from "@careconnect/validation";
import { Trash2 } from "lucide-react";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { Badge } from "@/components/ui/badge";
import { FormField } from "@/components/ui/form-field";
import { PAIN_TONE, painSeverity, type PainSeverity } from "@/lib/pain";
import { BodyMap, PainLegend } from "./body-map";

const inputClasses =
  "tap-target w-full rounded-md border border-border-strong bg-surface px-3 py-2 text-sm text-text focus:border-primary-600 focus:outline-2 focus:outline-offset-1 focus:outline-primary-600";
const pillBase =
  "tap-target inline-flex items-center rounded-full border px-3 py-1 text-sm font-medium transition rtl:leading-loose";
const SCORE: Record<PainSeverity, { off: string; on: string }> = {
  none: { off: "text-neutral-fg", on: "border-neutral-fg bg-neutral-fg" },
  mild: { off: "text-success-fg", on: "border-success-fg bg-success-fg" },
  moderate: { off: "text-warning-fg", on: "border-warning-fg bg-warning-fg" },
  severe: { off: "text-danger-fg", on: "border-danger-fg bg-danger-fg" },
};

/**
 * Where it hurts and how much. Press a place, then a score: the score is
 * what adds it, so a stray press on the body adds nothing.
 */
export function PainMap({ value, onChange }: { value: PainPoint[]; onChange: (next: PainPoint[]) => void }) {
  const t = useTranslations("visitNote.pain");
  const [selected, setSelected] = useState<PainSite | null>(value[0]?.site ?? null);
  const point = value.find((p) => p.site === selected);

  const set = (change: Partial<PainPoint>) => {
    if (!selected) return;
    if (point) onChange(value.map((p) => (p === point ? { ...p, ...change } : p)));
    else if (change.score !== undefined) {
      onChange([...value, { site: selected, score: change.score, types: [], note: "" }]);
    }
  };

  return (
    <div className="grid items-start gap-6 lg:grid-cols-2">
      <div className="flex flex-col gap-3">
        <PainLegend />
        <BodyMap
          scores={Object.fromEntries(value.map((p) => [p.site, p.score]))}
          selected={selected}
          onSelect={setSelected}
        />
      </div>
      <div className="flex min-w-0 flex-col gap-4">
        <p className="text-sm text-text-muted">{t("prompt")}</p>
        {value.length > 0 && (
          <ul className="flex flex-wrap gap-2">
            {value.map((p) => (
              <li key={p.site}>
                <button
                  type="button"
                  aria-pressed={p.site === selected}
                  onClick={() => setSelected(p.site)}
                  className={`${pillBase} gap-2 ${p.site === selected ? "border-primary-700 bg-primary-50" : "border-border-strong bg-surface hover:border-primary-500"} text-text`}
                >
                  {t(`site.${p.site}`)}
                  <Badge tone={PAIN_TONE[painSeverity(p.score)]}>{t("outOf", { score: p.score })}</Badge>
                </button>
              </li>
            ))}
          </ul>
        )}
        {selected && (
          <div data-testid="pain-place" className="flex flex-col gap-4 rounded-lg border border-border p-4">
            <div className="flex items-center justify-between gap-3">
              <h3 className="text-sm font-bold text-text">{t(`site.${selected}`)}</h3>
              {point && (
                <button
                  type="button"
                  onClick={() => {
                    onChange(value.filter((p) => p !== point));
                    setSelected(null);
                  }}
                  className="tap-target inline-flex items-center gap-1 text-xs font-semibold text-danger-fg hover:underline"
                >
                  <Trash2 aria-hidden className="size-3.5" />
                  {t("remove")}
                </button>
              )}
            </div>
            <div role="group" aria-label={t("score")}>
              <p className="mb-1.5 text-xs font-semibold text-text-label">{t("score")}</p>
              <div dir="ltr" className="grid grid-cols-11 gap-0.5 sm:gap-1">
                {Array.from({ length: 11 }, (_, n) => {
                  const look = SCORE[painSeverity(n)];
                  const on = point?.score === n;
                  return (
                    <button
                      key={n}
                      type="button"
                      aria-pressed={on}
                      onClick={() => set({ score: n })}
                      className={`h-9 rounded-sm border text-xs font-bold transition ${on ? `${look.on} text-surface` : `border-border-strong bg-surface ${look.off} hover:border-primary-500`}`}
                    >
                      {n}
                    </button>
                  );
                })}
              </div>
              {!point && <p className="mt-1.5 text-xs text-text-muted">{t("scoreFirst")}</p>}
            </div>
            {point && (
              <>
                <div role="group" aria-label={t("typesLabel")}>
                  <p className="mb-1.5 text-xs font-semibold text-text-label">{t("typesLabel")}</p>
                  <div className="flex flex-wrap gap-2">
                    {PAIN_TYPE.map((type) => {
                      const on = point.types.includes(type);
                      return (
                        <button
                          key={type}
                          type="button"
                          aria-pressed={on}
                          onClick={() =>
                            set({ types: PAIN_TYPE.filter((x) => (x === type ? !on : point.types.includes(x))) })
                          }
                          className={`${pillBase} ${on ? "border-primary-700 bg-primary-700 text-text-on-primary" : "border-border-strong bg-surface text-text hover:border-primary-500"}`}
                        >
                          {t(`type.${type}`)}
                        </button>
                      );
                    })}
                  </div>
                </div>
                <FormField label={t("note")}>
                  <input
                    type="text"
                    maxLength={200}
                    placeholder={t("notePlaceholder")}
                    value={point.note}
                    onChange={(e) => set({ note: e.target.value })}
                    className={inputClasses}
                  />
                </FormField>
              </>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
