import { VITAL_BOUNDS, type VitalMeasure } from "@careconnect/validation";
import { useTranslations } from "next-intl";
import { FormField } from "@/components/ui/form-field";

const inputClasses =
  "tap-target w-full rounded-md border border-border-strong bg-surface px-3 py-2 text-sm text-text focus:border-primary-600 focus:outline-2 focus:outline-offset-1 focus:outline-primary-600";

/** What a device could read: the browser stops a typo, or °C typed as °F, before it is sent. */
const bounds = (measure: VitalMeasure) => {
  const { min, max, whole } = VITAL_BOUNDS[measure];
  return { min, max, step: whole ? 1 : 0.1, inputMode: whole ? ("numeric" as const) : ("decimal" as const) };
};

/**
 * Pre-consult vitals: the Today page's Record vitals and the check-in
 * wizard both use these, and both save them the same way (vitalsFrom in
 * the clinic actions). Every field is optional.
 */
export function VitalsFields() {
  const t = useTranslations("clinic");
  return (
    <div className="grid grid-cols-2 gap-4">
      <FormField label={t("systolicLabel")}>
        <input type="number" name="systolicMmhg" {...bounds("systolic")} className={inputClasses} />
      </FormField>
      <FormField label={t("diastolicLabel")}>
        <input type="number" name="diastolicMmhg" {...bounds("diastolic")} className={inputClasses} />
      </FormField>
      <FormField label={t("pulseLabel")}>
        <input type="number" name="pulseBpm" {...bounds("pulse")} className={inputClasses} />
      </FormField>
      <FormField label={t("weightLabel")}>
        <input type="number" name="weightKg" {...bounds("weight")} className={inputClasses} />
      </FormField>
      <FormField label={t("temperatureLabel")}>
        <input type="number" name="temperatureF" {...bounds("temperature")} className={inputClasses} />
      </FormField>
      <FormField label={t("glucoseLabel")}>
        <input type="number" name="glucoseMgDl" {...bounds("glucose")} className={inputClasses} />
      </FormField>
      <FormField label={t("spo2Label")}>
        <input type="number" name="spo2Percent" {...bounds("spo2")} className={inputClasses} />
      </FormField>
    </div>
  );
}
