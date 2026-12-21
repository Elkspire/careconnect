"use client";

import { useTranslations } from "next-intl";
import type { MedicineSupply } from "@/lib/api/patients";
import type { FormResult } from "@/lib/form-result";
import { FormField } from "@/components/ui/form-field";
import { Modal } from "@/components/ui/overlay";

const inputClasses =
  "tap-target w-full rounded-md border border-border-strong bg-surface px-3 py-2 text-sm text-text focus:border-primary-600 focus:outline-2 focus:outline-offset-1 focus:outline-primary-600";

/** "How many do you have now?": starts keeping count, or counts again after a refill. */
export function MedicineSupplyModal({
  drugName,
  supply,
  action,
}: {
  drugName: string;
  supply: MedicineSupply | null;
  action: (formData: FormData) => Promise<FormResult>;
}) {
  const t = useTranslations("patient.medicines.supply");
  return (
    <Modal
      trigger={t(supply ? "refilled" : "track")}
      triggerVariant="link"
      title={t("title", { name: drugName })}
      description={t("hint")}
      formAction={action}
      submitLabel={t("save")}
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <FormField label={t("unitsLeft")} hint={t("unitsLeftHint")}>
          <input type="number" name="unitsLeft" required min={0} max={5000} step={0.5} inputMode="decimal" className={inputClasses} />
        </FormField>
        <FormField label={t("unitsPerDose")} hint={t("unitsPerDoseHint")}>
          <input
            type="number"
            name="unitsPerDose"
            required
            min={0.5}
            max={100}
            step={0.5}
            inputMode="decimal"
            defaultValue={supply?.unitsPerDose ?? 1}
            className={inputClasses}
          />
        </FormField>
      </div>
    </Modal>
  );
}
