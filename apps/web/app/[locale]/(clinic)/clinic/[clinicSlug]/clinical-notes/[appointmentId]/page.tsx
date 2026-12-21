import { PRACTITIONER_STAFF_ROLES } from "@careconnect/shared-types";
import { NotebookPen, Pill } from "lucide-react";
import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import {
  getAppointmentAllergies,
  getClinicalNote,
  getPrescription,
  getPreVisitForm,
  getSentVisitSummary,
  listCurrentMedicines,
  listNoteTemplates,
} from "@/lib/api/clinical";
import { getVitals } from "@/lib/api/clinic";
import { resolveClinicStaffBySlug } from "@/lib/api/me";
import { PageHeader } from "@/components/ui/page-header";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Alert } from "@/components/ui/alert";
import { ListRow } from "@/components/ui/list-row";
import { NoteEditor } from "@/components/notes/note-editor";
import { NoteView } from "@/components/notes/note-view";
import { CosignDecision } from "@/components/notes/cosign-decision";
import { PreVisitCard } from "@/components/pre-visit/pre-visit-card";
import { VisitSummaryCard } from "@/components/notes/visit-summary-card";
import { clinicTodayIso, formatClinicDateTime } from "@/lib/format-time";
import { PrescriptionEditor } from "@/components/notes/prescription-editor";
import {
  decidePrescriptionAction,
  deleteNoteTemplateAction,
  saveClinicalPrescriptionAction,
  saveNoteDraftAction,
  saveNoteTemplateAction,
  sendVisitSummaryAction,
  searchIcd10Action,
  signNoteAction,
} from "../../../../actions";
import { AuditNotice } from "@/components/audit-notice";
import { auditNoticeFrom, unlessRefused } from "@/lib/api/audit";
import { can } from "@/lib/staff-access";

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
      canEditNote ? listNoteTemplates(clinicId) : [],
      listCurrentMedicines(clinicId, appointmentId),
      getPreVisitForm(clinicId, appointmentId),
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
  const [note, allergies, prescriptionItems, vitals, templates, currentMedicines, preVisit] = clinical;
  const path = `/clinic/${clinicSlug}/clinical-notes/${appointmentId}`;
  const isDoctor = PRACTITIONER_STAFF_ROLES.includes(staffCtx.role);
  // Null: there's no signed note to summarise, or the look was refused.
  const summary = note?.signedAt ? await unlessRefused(getSentVisitSummary(clinicId, appointmentId)) : null;
  const awaitingCosign = note?.prescriptionAwaitingCosign ?? false;

  return (
    <div className="max-w-5xl">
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

      {preVisit && <PreVisitCard form={preVisit} />}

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

      {canEditNote && !note?.signedAt ? (
        <NoteEditor
          initial={{
            notes: note?.notes ?? "",
            diagnosis: note?.diagnosis ?? "",
            diagnosisCodes: note?.diagnosisCodes ?? [],
            painPoints: note?.painPoints ?? [],
            history: note?.history ?? { symptoms: [], onset: null, timing: [] },
          }}
          initialRevision={note?.revision ?? null}
          canSign={isDoctor}
          templates={templates}
          searchCodes={searchIcd10Action.bind(null, clinicId)}
          saveAction={saveNoteDraftAction.bind(null, locale, clinicId, appointmentId)}
          signAction={signNoteAction.bind(null, locale, clinicSlug, clinicId, appointmentId)}
          saveTemplateAction={saveNoteTemplateAction.bind(null, locale, clinicSlug, clinicId, appointmentId)}
          deleteTemplateAction={deleteNoteTemplateAction.bind(null, locale, clinicSlug, clinicId, appointmentId)}
        />
      ) : (
        <NoteView note={note} />
      )}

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
              {note.prescriptionReturnedAt && (
                <Alert
                  tone="danger"
                  title={t("cosign.returnedBy", {
                    name: note.prescriptionReturnedByName ?? "—",
                    time: formatClinicDateTime(note.prescriptionReturnedAt, locale),
                  })}
                  description={<bdi className="whitespace-pre-wrap">{note.prescriptionReturnReason}</bdi>}
                />
              )}
              {isOwner && (
                <div className="flex flex-col gap-2">
                  <CosignDecision
                    key={prescriptionItems.map((i) => i.id).join()}
                    patientName={t("cosign.thisPatient")}
                    decide={decidePrescriptionAction.bind(
                      null,
                      locale,
                      clinicSlug,
                      clinicId,
                      appointmentId,
                      prescriptionItems.map((i) => i.id),
                      path,
                    )}
                  />
                  <span className="text-xs text-text-muted">{t("cosign.ownerEditHint")}</span>
                </div>
              )}
            </div>
          )}
          <PrescriptionEditor
            initial={prescriptionItems}
            current={currentMedicines}
            allergies={allergies}
            canPrescribe={canPrescribe}
            needsCosign={needsCosign}
            reviewedLabel={t(allergies.length > 0 ? "reviewedAllergiesLabel" : "reviewedNoAllergiesLabel")}
            path={path}
            saveAction={saveClinicalPrescriptionAction.bind(null, locale, clinicSlug, clinicId, appointmentId)}
          />
        </Card>
      )}

      {summary && (isDoctor || summary.sent) && (
        <VisitSummaryCard
          summary={summary}
          canSend={isDoctor && canEditNote}
          awaitingCosign={awaitingCosign}
          today={clinicTodayIso()}
          sendAction={sendVisitSummaryAction.bind(null, locale, clinicSlug, clinicId, appointmentId)}
        />
      )}
    </div>
  );
}
