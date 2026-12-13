"use client";

import { VITAL_BOUNDS, VITAL_MEASURES, type VitalTargets } from "@careconnect/validation";
import { useTranslations } from "next-intl";
import type { FormResult } from "@/lib/form-result";
import { MEASURE_UNIT, usualTargets } from "@/lib/readings";
import { Modal } from "@/components/ui/overlay";

const inputClasses =
  "tap-target w-full rounded-md border border-border-strong bg-surface px-3 py-2 text-sm text-text focus:border-primary-600 focus:outline-2 focus:outline-offset-1 focus:outline-primary-600";

/**
 * "Edit targets": each measure's low and high, both included. Empty ends
 * are open; a measure left empty uses its usual range (shown as the
 * placeholder; for a child, only temperature and oxygen have one), or if
 * it has none, isn't flagged.
 */
export function VitalTargetsModal({
  targets,
  adult,
  action,
  subjectName,
}: {
  targets: VitalTargets;
  adult: boolean;
  action: (formData: FormData) => Promise<FormResult>;
  subjectName: string;
}) {
  const t = useTranslations("clinic.vitals");
  return (
    <Modal
      trigger={t("editTargets")}
      triggerVariant="link"
      title={t("editTargets")}
      description={subjectName}
      formAction={action}
      submitLabel={t("saveTargets")}
    >
      <p className="mb-4 text-sm text-text-muted">{adult ? t("targetsHint") : t("targetsHintChild")}</p>
      <div className="flex flex-col gap-3">
        {VITAL_MEASURES.map((m) => {
          const usual = usualTargets(adult)[m];
          const { min, max, whole } = VITAL_BOUNDS[m];
          return (
            <div
              key={m}
              role="group"
              aria-labelledby={`target-${m}`}
              data-target={m}
              className="grid grid-cols-[1fr_6rem_6rem] items-end gap-2"
            >
              <span id={`target-${m}`} className="self-center text-sm font-semibold text-text rtl:leading-loose">
                {t(`measures.${m}`)} <span className="font-normal text-text-muted">({MEASURE_UNIT[m]})</span>
              </span>
              {(["low", "high"] as const).map((end) => (
                <label key={end} className="flex flex-col gap-1 text-xs font-semibold text-text-muted">
                  {t(end)}
                  <input
                    type="number"
                    name={`${m}.${end}`}
                    min={min}
                    max={max}
                    step={whole ? 1 : 0.1}
                    inputMode={whole ? "numeric" : "decimal"}
                    defaultValue={targets[m]?.[end] ?? ""}
                    placeholder={usual?.[end]?.toString() ?? ""}
                    className={inputClasses}
                  />
                </label>
              ))}
            </div>
          );
        })}
      </div>
    </Modal>
  );
}
