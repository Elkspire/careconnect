import { NotebookPen, Pill } from "lucide-react";
import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import {
  getAppointmentAllergies,
  getClinicalNote,
  getPrescription,
} from "@/lib/api/clinical";
import { getVitals } from "@/lib/api/clinic";
import { resolveClinicStaffBySlug } from "@/lib/api/me";
import { PageHeader } from "@/components/ui/page-header";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Alert } from "@/components/ui/alert";
import { ListRow } from "@/components/ui/list-row";
import { FormField } from "@/components/ui/form-field";
import {
  cosignPrescriptionAction,
  saveClinicalNoteAction,
  saveClinicalPrescriptionAction,
} from "../../../../actions";
import { SubmitButton } from "@/components/ui/submit-button";
import { AuditNotice } from "@/components/audit-notice";
import { auditNoticeFrom, unlessRefused } from "@/lib/api/audit";
import { can } from "@/lib/staff-access";

const PRESCRIPTION_ROWS = 8;
const inputClasses =
  "tap-target w-full rounded-md border border-border-strong px-3 py-2 text-sm text-text focus:border-primary-600 focus:outline-2 focus:outline-offset-1 focus:outline-primary-600";

export default async function ClinicalNotePage(
  props: PageProps<"/[locale]/clinic/[clinicSlug]/clinical-notes/[appointmentId]">,
) {
  const { locale, clinicSlug, appointmentId } = await props.params;
  const sp = await props.searchParams;
  const notice = auditNoticeFrom(sp.audit);
  const warned = typeof sp.warned === "string" ? sp.warned.split(",").filter(Boolean) : [];
  const [t, staffCtx] = await Promise.all([
    getTranslations("clinic"),
    resolveClinicStaffBySlug(clinicSlug),
  ]);
  if (!staffCtx) {
    notFound();
  }
  const clinicId = staffCtx.clinicId;

  // Server-side check — not just an absent nav link. The API enforces the
  // same permissions (ClinicalController via ClinicRoleGuard); this is a
  // second, independent check so the page never even fetches clinical
  // data for someone without viewRecords.
  const canEditNote = can(staffCtx, "editRecords");
  const canPrescribe = can(staffCtx, "writePrescriptions");
  // Without "Sign without co-sign", what they prescribe waits for the owner.
  const needsCosign = canPrescribe && !can(staffCtx, "signWithoutCosign");
  const isOwner = staffCtx.role === "owner";
  if (!can(staffCtx, "viewRecords")) {
    return (
      <div className="max-w-xl">
        <Alert tone="warning" title={t("accessDenied")} />
      </div>
    );
  }

  const allergyWarning = warned.length > 0 && (
    <div role="alert" className="my-4">
      <Alert
        tone="danger"
        title={t("allergyWarningTitle")}
        description={t("allergyWarningBody", { drugs: warned.join(", ") })}
      />
    </div>
  );

  const clinical = await unlessRefused(
    Promise.all([
      getClinicalNote(clinicId, appointmentId),
      getAppointmentAllergies(clinicId, appointmentId),
      getPrescription(clinicId, appointmentId),
      getVitals(clinicId, appointmentId),
    ]),
  );
  if (!clinical) {
    // No form either: an empty one would overwrite a note we can't see.
    return (
      <div className="max-w-2xl">
        <PageHeader icon={NotebookPen} kicker="CareConnect" title={t("notesHeading")} />
        {allergyWarning}
        {notice === "saved" && <AuditNotice kind="saved" />}
        <AuditNotice kind="refused" />
      </div>
    );
  }
  const [note, allergies, prescriptionItems, vitals] = clinical;
  const action = saveClinicalNoteAction.bind(
    null,
    locale,
    clinicSlug,
    clinicId,
    appointmentId,
    note !== null,
  );
  const prescriptionAction = saveClinicalPrescriptionAction.bind(
    null,
    locale,
    clinicSlug,
    clinicId,
    appointmentId,
  );
  const cosignAction = cosignPrescriptionAction.bind(
    null,
    locale,
    clinicSlug,
    clinicId,
    appointmentId,
  );
  const awaitingCosign = note?.prescriptionAwaitingCosign ?? false;
  const rows = Array.from({ length: PRESCRIPTION_ROWS }, (_, i) => prescriptionItems[i] ?? null);

  return (
    <div className="max-w-2xl">
      <PageHeader icon={NotebookPen} kicker="CareConnect" title={t("notesHeading")} />

      {notice && <AuditNotice kind={notice} />}

      {allergies.length > 0 && (
        <div className="mb-4 flex flex-wrap gap-2">
          {allergies.map((a) => (
            <Badge key={a} tone="red">
              {a}
            </Badge>
          ))}
        </div>
      )}

      <Card>
        <p className="text-xs font-semibold uppercase tracking-wide text-text-muted">
          {t("vitalsSummaryHeading")}
        </p>
        {vitals ? (
          <>
            <div className="mt-2 flex flex-col">
              {(vitals.systolicMmhg !== null || vitals.diastolicMmhg !== null) && (
                <ListRow
                  title={t("bloodPressureLabel")}
                  meta={`${vitals.systolicMmhg ?? "—"}/${vitals.diastolicMmhg ?? "—"}`}
                />
              )}
              {vitals.pulseBpm !== null && (
                <ListRow title={t("pulseLabel")} meta={vitals.pulseBpm} />
              )}
              {vitals.weightKg !== null && (
                <ListRow title={t("weightLabel")} meta={vitals.weightKg} />
              )}
              {vitals.temperatureF !== null && (
                <ListRow title={t("temperatureLabel")} meta={vitals.temperatureF} />
              )}
              {vitals.glucoseMgDl !== null && (
                <ListRow title={t("glucoseLabel")} meta={vitals.glucoseMgDl} />
              )}
              {vitals.spo2Percent !== null && (
                <ListRow title={t("spo2Label")} meta={vitals.spo2Percent} />
              )}
            </div>
            <small className="mt-2 block text-xs text-text-muted">
              {t("recordedByLabel", { name: vitals.recordedByName ?? vitals.recordedByEmail ?? "" })}
            </small>
          </>
        ) : (
          <p className="mt-2 text-sm text-text-muted">{t("noVitalsRecorded")}</p>
        )}
      </Card>

      {allergyWarning}

      <Card padding="lg" className="mt-6">
        <div className="mb-4 flex items-center gap-2">
          <NotebookPen aria-hidden className="size-4 text-primary-600" />
          <b className="font-semibold text-text">{t("notesHeading")}</b>
        </div>
        <form action={action} className="flex flex-col gap-4">
          {/* Read-only for those who may view but not edit. */}
          <fieldset disabled={!canEditNote} className="contents">
          <FormField label={t("notesLabel")}>
            <textarea
              name="notes"
              required
              defaultValue={note?.notes}
              rows={6}
              className={inputClasses}
            />
          </FormField>
          <FormField label={t("diagnosisLabel")}>
            <input
              type="text"
              name="diagnosis"
              defaultValue={note?.diagnosis ?? ""}
              className={inputClasses}
            />
          </FormField>
          </fieldset>
          {canEditNote && (
          <SubmitButton
            className="tap-target self-start rounded-md bg-primary-700 px-4 py-2 text-sm font-semibold text-text-on-primary transition hover:bg-primary-800"
          >
            {t("saveNote")}
          </SubmitButton>
          )}
        </form>
      </Card>

      {note && (
        <Card padding="lg" className="mt-6">
          <div className="mb-4 flex items-center gap-2">
            <Pill aria-hidden className="size-4 text-primary-600" />
            <b className="font-semibold text-text">{t("prescriptionHeading")}</b>
            {!awaitingCosign && note.prescriptionCosignedAt && prescriptionItems.length > 0 && (
              <Badge tone="green">{t("cosign.cosignedBadge")}</Badge>
            )}
          </div>
          {awaitingCosign && (
            <div className="mb-4 flex flex-col gap-3">
              <Alert
                tone="warning"
                title={t("cosign.awaitingTitle")}
                description={
                  note.prescribedByName
                    ? t("cosign.awaitingBodyBy", { name: note.prescribedByName })
                    : t("cosign.awaitingBody")
                }
              />
              {isOwner && (
                <form action={cosignAction} className="flex flex-wrap items-center gap-3">
                  <SubmitButton className="tap-target rounded-md bg-primary-700 px-4 py-2 text-sm font-semibold text-text-on-primary transition hover:bg-primary-800">
                    {t("cosign.cosignButton")}
                  </SubmitButton>
                  <span className="text-xs text-text-muted">{t("cosign.ownerEditHint")}</span>
                </form>
              )}
            </div>
          )}
          <form action={prescriptionAction} className="flex flex-col gap-3">
            <fieldset disabled={!canPrescribe} className="contents">
            {rows.map((item, i) => (
              <div key={i} className="flex flex-wrap gap-2 sm:flex-nowrap">
                <input
                  type="text"
                  name={`drugName${i + 1}`}
                  defaultValue={item?.drugName ?? ""}
                  placeholder={t("drugNameLabel")}
                  className={`${inputClasses} flex-[1_1_160px]`}
                />
                <input
                  type="text"
                  name={`dosage${i + 1}`}
                  defaultValue={item?.dosage ?? ""}
                  placeholder={t("dosageLabel")}
                  className={`${inputClasses} flex-[1_1_90px]`}
                />
                <input
                  type="text"
                  name={`frequency${i + 1}`}
                  defaultValue={item?.frequency ?? ""}
                  placeholder={t("frequencyLabel")}
                  className={`${inputClasses} flex-[1_1_90px]`}
                />
                <input
                  type="text"
                  name={`duration${i + 1}`}
                  defaultValue={item?.duration ?? ""}
                  placeholder={t("durationLabel")}
                  className={`${inputClasses} flex-[1_1_90px]`}
                />
                <input
                  type="text"
                  name={`instructions${i + 1}`}
                  defaultValue={item?.instructions ?? ""}
                  placeholder={t("instructionsLabel")}
                  className={`${inputClasses} flex-[1_1_140px]`}
                />
              </div>
            ))}

            <label className="flex items-start gap-2 border-t border-border pt-3">
              <input type="checkbox" required className="mt-0.5 size-4 accent-primary-600" />
              <span className="text-sm text-text">
                {allergies.length > 0
                  ? t("reviewedAllergiesLabel")
                  : t("reviewedNoAllergiesLabel")}
              </span>
            </label>

            </fieldset>
            {needsCosign && (
              <p className="text-xs text-text-muted">{t("cosign.needsCosignHint")}</p>
            )}
            {canPrescribe && (
            <SubmitButton
              className="tap-target self-start rounded-md bg-primary-700 px-4 py-2 text-sm font-semibold text-text-on-primary transition hover:bg-primary-800"
            >
              {t("savePrescription")}
            </SubmitButton>
            )}
          </form>
        </Card>
      )}
    </div>
  );
}
