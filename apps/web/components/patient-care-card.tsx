import { getTranslations } from "next-intl/server";
import { PATIENT_ACUITY, PATIENT_PAYER, type PatientPayer } from "@careconnect/shared-types";
import type { PatientCare } from "@/lib/api/clinic";
import { listPrimaryDoctors } from "@/lib/api/clinic";
import { formatClinicDate } from "@/lib/format-time";
import { nationalIdKind } from "@/lib/patient-display";
import { savePatientCareAction, savePatientIdentityAction } from "@/app/[locale]/(clinic)/actions";
import { Card } from "@/components/ui/card";
import { Modal } from "@/components/ui/overlay";
import { FormField } from "@/components/ui/form-field";
import { AcuityBadge, PatientStatusBadge } from "@/components/patient-badges";

const inputClasses =
  "tap-target w-full rounded-md border border-border-strong px-3 py-2 text-sm text-text focus:border-primary-600 focus:outline-2 focus:outline-offset-1 focus:outline-primary-600";

/**
 * The top of a patient's record at the clinic (the plan's record header):
 * MRN, CNIC / B-Form, acuity, status, primary doctor. Clinical staff
 * (editRecords) change acuity, doctor and discharge; the front desk can
 * record the CNIC / B-Form too.
 */
export async function PatientCareCard({
  locale,
  clinicSlug,
  clinicId,
  patientId,
  familyMemberId,
  subjectName,
  mrn,
  nationalId,
  dob,
  payer,
  city,
  care,
  canEditCare,
  canEditIdentity,
}: {
  locale: string;
  clinicSlug: string;
  clinicId: string;
  patientId: string;
  familyMemberId?: string;
  subjectName: string;
  mrn: string;
  /** As the API sent it: masked for staff who aren't doctors. */
  nationalId: string | null;
  dob: string | null;
  payer: PatientPayer | null;
  /** The household's city; left out for a family member (theirs is the account holder's). */
  city?: string | null;
  care: PatientCare;
  canEditCare: boolean;
  canEditIdentity: boolean;
}) {
  const t = await getTranslations("clinic.patientCare");
  const kind = nationalIdKind(dob);
  const doctors = canEditCare ? await listPrimaryDoctors(clinicId) : [];
  const saveCare = savePatientCareAction.bind(null, locale, clinicSlug, clinicId, patientId, familyMemberId);
  const saveIdentity = savePatientIdentityAction.bind(null, locale, clinicSlug, clinicId, patientId, familyMemberId);

  const item = (label: string, value: React.ReactNode) => (
    <div className="min-w-0">
      <dt className="text-xs font-medium text-text-muted">{label}</dt>
      <dd className="mt-0.5 text-sm font-semibold text-text">{value}</dd>
    </div>
  );

  return (
    <Card padding="lg" className="mb-6">
      <div className="flex flex-wrap items-center gap-2">
        <AcuityBadge acuity={care.acuity} />
        <PatientStatusBadge status={care.status} />
        {care.status === "discharged" && care.dischargedAt && (
          <span className="text-xs text-text-muted">
            {t("dischargedOn", { date: formatClinicDate(care.dischargedAt, locale) })}
          </span>
        )}
      </div>

      <dl className="mt-4 grid grid-cols-2 gap-4 sm:grid-cols-3">
        {item(t("mrnLabel"), mrn)}
        {item(
          t(`nationalIdKind.${kind}`),
          nationalId ?? <span className="font-medium text-warning-fg">{t("notRecorded")}</span>,
        )}
        {item(t("primaryDoctorLabel"), care.primaryDoctorName ?? t("notSet"))}
        {item(t("payerLabel"), payer ? t(`payers.${payer}`) : t("notSet"))}
        {city !== undefined && item(t("cityLabel"), city ?? t("notSet"))}
      </dl>

      {(canEditCare || canEditIdentity) && (
        <div className="mt-4 flex flex-wrap gap-2 border-t border-border pt-4">
          {canEditCare && (
            <Modal
              trigger={t("editCare")}
              title={t("editCare")}
              description={subjectName}
              formAction={saveCare}
              submitLabel={t("save")}
            >
              <div className="flex flex-col gap-4">
                <FormField label={t("acuityLabel")}>
                  <select name="acuity" defaultValue={care.acuity ?? ""} className={inputClasses}>
                    <option value="">{t("notSet")}</option>
                    {PATIENT_ACUITY.map((a) => (
                      <option key={a} value={a}>
                        {t(`acuity.${a}`)}
                      </option>
                    ))}
                  </select>
                </FormField>
                <FormField label={t("primaryDoctorLabel")}>
                  <select name="primaryDoctorId" defaultValue={care.primaryDoctorId ?? ""} className={inputClasses}>
                    <option value="">{t("notSet")}</option>
                    {doctors.map((d) => (
                      <option key={d.id} value={d.id}>
                        {d.fullName}
                      </option>
                    ))}
                  </select>
                </FormField>
                <label className="flex items-start gap-2">
                  <input
                    type="checkbox"
                    name="discharged"
                    defaultChecked={care.status === "discharged"}
                    className="mt-0.5 size-4 accent-primary-600"
                  />
                  <span className="text-sm text-text">
                    {t("dischargedLabel")}
                    <span className="block text-xs text-text-muted">{t("dischargedHint")}</span>
                  </span>
                </label>
              </div>
            </Modal>
          )}
          {canEditIdentity && (
            <Modal
              trigger={t("editDetails")}
              title={t("editDetails")}
              description={subjectName}
              formAction={saveIdentity}
              submitLabel={t("save")}
            >
              <div className="flex flex-col gap-4">
                <FormField
                  label={t(`nationalIdKind.${kind}`)}
                  hint={nationalId ? t("nationalIdKeepHint", { current: nationalId }) : t("nationalIdHint")}
                >
                  <input
                    name="nationalId"
                    inputMode="numeric"
                    autoComplete="off"
                    placeholder="00000-0000000-0"
                    className={inputClasses}
                  />
                </FormField>
                <FormField label={t("payerLabel")}>
                  <select name="payer" defaultValue={payer ?? ""} className={inputClasses}>
                    <option value="">{t("notSet")}</option>
                    {PATIENT_PAYER.map((p) => (
                      <option key={p} value={p}>
                        {t(`payers.${p}`)}
                      </option>
                    ))}
                  </select>
                </FormField>
                {city !== undefined && (
                  <FormField label={t("cityLabel")}>
                    <input name="city" maxLength={80} defaultValue={city ?? ""} className={inputClasses} />
                  </FormField>
                )}
              </div>
            </Modal>
          )}
        </div>
      )}
    </Card>
  );
}
