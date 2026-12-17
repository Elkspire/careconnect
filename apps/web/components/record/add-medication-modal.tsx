"use client";

import { matchAllergies, MAX_DOSES_PER_DAY, repeatedMedicines, type CurrentMedicine } from "@careconnect/validation";
import { MEDICATION_FREQUENCY, MEDICATION_TIMING, type MedicationFrequency } from "@careconnect/shared-types";
import { Plus } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { useState } from "react";
import type { FormResult } from "@/lib/form-result";
import { weekdays } from "@/lib/medicines";
import { FormField } from "@/components/ui/form-field";
import { Modal } from "@/components/ui/overlay";
import { AllergyNote } from "@/components/notes/allergy-note";
import { RepeatedMedicineNote, RepeatsSeen } from "@/components/notes/repeated-medicine";

const inputClasses =
  "tap-target w-full rounded-md border border-border-strong bg-surface px-3 py-2 text-sm text-text focus:border-primary-600 focus:outline-2 focus:outline-offset-1 focus:outline-primary-600";
const pill =
  "tap-target inline-flex cursor-pointer items-center rounded-full border border-border-strong px-3.5 py-1.5 text-sm font-semibold text-text has-checked:border-primary-700 has-checked:bg-primary-700 has-checked:text-text-on-primary has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-primary-600";

/**
 * "Add medication": name and dose, how often (every day, on some days, or
 * as needed) and how many doses a day, when to take it, and its dates. The
 * patient checks each dose off on CareConnect; "as needed" has none. One
 * already on the list is pointed out, and has to be ticked before adding.
 */
export function AddMedicationModal({
  action,
  today,
  subjectName,
  current,
  allergies,
  needsConfirmation,
}: {
  action: (formData: FormData) => Promise<FormResult>;
  /** The clinic-local date, for the start date. */
  today: string;
  subjectName: string;
  /** The medicines on the list now. */
  current: CurrentMedicine[];
  allergies: string[];
  /** Theirs waits for a doctor before the patient sees it. */
  needsConfirmation: boolean;
}) {
  const t = useTranslations("clinic.medications");
  const tm = useTranslations("medicines");
  const locale = useLocale();
  const [frequency, setFrequency] = useState<MedicationFrequency>("daily");
  const [drugName, setDrugName] = useState("");
  const repeats = repeatedMedicines([drugName], current);
  return (
    <Modal
      trigger={
        <>
          <Plus aria-hidden className="size-4" />
          {t("add")}
        </>
      }
      triggerVariant="primary"
      title={t("add")}
      description={subjectName}
      formAction={async (formData) => {
        const result = await action(formData);
        // The next one starts blank.
        if (result.status !== "error") setDrugName("");
        return result;
      }}
      submitLabel={t("save")}
    >
      <div className="flex flex-col gap-4">
        {needsConfirmation && <p className="text-sm text-text-muted rtl:leading-loose">{t("needsConfirmation")}</p>}
        <FormField label={t("fields.drugName")} hint={t("fields.drugNameHint")}>
          <input
            type="text"
            name="drugName"
            required
            maxLength={120}
            autoComplete="off"
            value={drugName}
            onChange={(e) => setDrugName(e.target.value)}
            className={inputClasses}
          />
        </FormField>
        {matchAllergies([drugName], allergies).map((match) => (
          <AllergyNote key={match.index} match={match} />
        ))}
        {repeats.map((repeat) => (
          <RepeatedMedicineNote key={repeat.index} repeat={repeat} />
        ))}
        <RepeatsSeen repeats={repeats} />
        <div className="grid gap-4 sm:grid-cols-2">
          <FormField label={t("fields.dose")}>
            <input type="text" name="dose" maxLength={60} placeholder={t("fields.dosePlaceholder")} className={inputClasses} />
          </FormField>
          <FormField label={t("fields.timing")}>
            <select name="timing" defaultValue="" className={inputClasses}>
              <option value="">{t("fields.timingNone")}</option>
              {MEDICATION_TIMING.map((timing) => (
                <option key={timing} value={timing}>
                  {tm(`timing.${timing}`)}
                </option>
              ))}
            </select>
          </FormField>
        </div>
        <fieldset>
          <legend className="mb-1.5 text-sm font-semibold text-text-label">{t("fields.frequency")}</legend>
          <div className="flex flex-wrap gap-2">
            {MEDICATION_FREQUENCY.map((f) => (
              <label key={f} className={pill}>
                <input
                  type="radio"
                  name="frequency"
                  value={f}
                  checked={frequency === f}
                  onChange={() => setFrequency(f)}
                  className="sr-only"
                />
                {t(`fields.frequencies.${f}`)}
              </label>
            ))}
          </div>
        </fieldset>
        {frequency === "specific_days" && (
          <fieldset>
            <legend className="mb-1.5 text-sm font-semibold text-text-label">{t("fields.days")}</legend>
            <div className="flex flex-wrap gap-2">
              {weekdays(locale).map(({ day, label }) => (
                <label key={day} className={pill}>
                  <input type="checkbox" name="days" value={day} className="sr-only" />
                  {label}
                </label>
              ))}
            </div>
          </fieldset>
        )}
        {frequency !== "as_needed" && (
          <FormField label={t("fields.timesPerDay")}>
            <select name="timesPerDay" defaultValue="1" className={inputClasses}>
              {Array.from({ length: MAX_DOSES_PER_DAY }, (_, i) => i + 1).map((n) => (
                <option key={n} value={n}>
                  {tm("timesPerDay", { count: n })}
                </option>
              ))}
            </select>
          </FormField>
        )}
        <div className="grid gap-4 sm:grid-cols-2">
          <FormField label={t("fields.startDate")}>
            <input type="date" name="startDate" required defaultValue={today} className={inputClasses} />
          </FormField>
          <FormField label={t("fields.endDate")}>
            <input type="date" name="endDate" className={inputClasses} />
          </FormField>
        </div>
      </div>
    </Modal>
  );
}
