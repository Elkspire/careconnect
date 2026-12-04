"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { GENDER, PATIENT_PAYER } from "@careconnect/shared-types";
import { FormField } from "@/components/ui/form-field";

const inputClasses =
  "tap-target w-full rounded-md border border-border-strong px-3 py-2 text-sm text-text focus:border-primary-600 focus:outline-2 focus:outline-offset-1 focus:outline-primary-600";

/** Relationships a family account can list, in the order the patient app offers them. */
const RELATIONSHIPS = ["son", "daughter", "wife", "husband", "mother", "father", "other"] as const;

/**
 * The Add patient form's fields (the plan's modal). A new household needs
 * an email (their sign-in; they're emailed a link to set a password) and
 * may give a mobile (a contact number). Linking to a family account swaps
 * both for a relationship: a family member uses their account holder's.
 */
export function AddPatientFields({
  households,
}: {
  /** Account holders at this branch, to add a family member to. */
  households: Array<{ patientId: string; fullName: string; mrn: string }>;
}) {
  const t = useTranslations("clinic.addPatient");
  const tCare = useTranslations("clinic.patientCare");
  const tPatient = useTranslations("patient");
  const [household, setHousehold] = useState("");

  return (
    <div className="flex flex-col gap-4">
      <FormField label={t("fullName")}>
        <input name="fullName" required maxLength={120} placeholder={t("fullNamePlaceholder")} className={inputClasses} />
      </FormField>
      <div className="grid gap-4 sm:grid-cols-2">
        <FormField label={tCare("nationalIdKind.either")} hint={tCare("nationalIdHint")}>
          <input name="nationalId" inputMode="numeric" autoComplete="off" placeholder="00000-0000000-0" className={inputClasses} />
        </FormField>
        {household ? (
          <FormField label={t("relationship")}>
            <select name="relationship" required defaultValue="" className={inputClasses}>
              <option value="" disabled>
                {t("chooseRelationship")}
              </option>
              {RELATIONSHIPS.map((r) => (
                <option key={r} value={r}>
                  {tPatient(`relationship.${r}` as "relationship.son")}
                </option>
              ))}
            </select>
          </FormField>
        ) : (
          <FormField label={t("email")} hint={t("emailHint")}>
            <input name="email" type="email" required autoComplete="off" placeholder="name@example.com" className={inputClasses} />
          </FormField>
        )}
        {!household && (
          <FormField label={t("mobile")} hint={t("mobileHint")}>
            <input name="phone" type="tel" inputMode="tel" placeholder="+92 3__ _______" className={inputClasses} />
          </FormField>
        )}
        <FormField label={t("dob")}>
          <input name="dob" type="date" className={inputClasses} />
        </FormField>
        <FormField label={t("sex")}>
          <select name="gender" defaultValue="" className={inputClasses}>
            <option value="">—</option>
            {GENDER.map((g) => (
              <option key={g} value={g}>
                {t(`genders.${g}`)}
              </option>
            ))}
          </select>
        </FormField>
        <FormField label={t("payer")}>
          <select name="payer" defaultValue="self_pay" className={inputClasses}>
            {PATIENT_PAYER.map((p) => (
              <option key={p} value={p}>
                {tCare(`payers.${p}`)}
              </option>
            ))}
          </select>
        </FormField>
        <FormField label={t("household")}>
          <select name="household" value={household} onChange={(e) => setHousehold(e.target.value)} className={inputClasses}>
            <option value="">{t("newHousehold")}</option>
            {households.map((h) => (
              <option key={h.patientId} value={h.patientId}>
                {h.fullName} ({h.mrn})
              </option>
            ))}
          </select>
        </FormField>
        {!household && (
          <FormField label={t("city")}>
            <input name="city" maxLength={80} placeholder={t("cityPlaceholder")} className={inputClasses} />
          </FormField>
        )}
      </div>
    </div>
  );
}
