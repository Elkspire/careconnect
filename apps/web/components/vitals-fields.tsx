import { useTranslations } from "next-intl";
import { FormField } from "@/components/ui/form-field";

const inputClasses =
  "tap-target w-full rounded-md border border-border-strong bg-surface px-3 py-2 text-sm text-text focus:border-primary-600 focus:outline-2 focus:outline-offset-1 focus:outline-primary-600";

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
        <input type="number" name="systolicMmhg" inputMode="numeric" className={inputClasses} />
      </FormField>
      <FormField label={t("diastolicLabel")}>
        <input type="number" name="diastolicMmhg" inputMode="numeric" className={inputClasses} />
      </FormField>
      <FormField label={t("pulseLabel")}>
        <input type="number" name="pulseBpm" inputMode="numeric" className={inputClasses} />
      </FormField>
      <FormField label={t("weightLabel")}>
        <input type="number" step="0.1" name="weightKg" inputMode="decimal" className={inputClasses} />
      </FormField>
      <FormField label={t("temperatureLabel")}>
        <input type="number" step="0.1" name="temperatureF" inputMode="decimal" className={inputClasses} />
      </FormField>
      <FormField label={t("glucoseLabel")}>
        <input type="number" name="glucoseMgDl" inputMode="numeric" className={inputClasses} />
      </FormField>
      <FormField label={t("spo2Label")}>
        <input type="number" name="spo2Percent" inputMode="numeric" max={100} className={inputClasses} />
      </FormField>
    </div>
  );
}
