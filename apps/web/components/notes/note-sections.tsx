import { PRACTITIONER_STAFF_ROLES } from "@careconnect/shared-types";
import { Pill } from "lucide-react";
import type { ReactNode } from "react";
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
import { listCallRecordings } from "@/lib/api/video";
import { listCallTranscripts } from "@/lib/api/call-transcripts";
import type { resolveClinicStaffBySlug } from "@/lib/api/me";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Alert } from "@/components/ui/alert";
import { ListRow } from "@/components/ui/list-row";
import { NoteEditor } from "@/components/notes/note-editor";
import { NoteView } from "@/components/notes/note-view";
import { CosignDecision } from "@/components/notes/cosign-decision";
import { PreVisitCard } from "@/components/pre-visit/pre-visit-card";
import { VisitSummaryCard } from "@/components/notes/visit-summary-card";
import { PrescriptionEditor } from "@/components/notes/prescription-editor";
import { CallRecordings } from "@/components/call/call-recordings";
import { CallTranscripts } from "@/components/call/call-transcripts";
import { clinicTodayIso, formatClinicDateTime } from "@/lib/format-time";
import {
  decidePrescriptionAction,
  deleteNoteTemplateAction,
  saveClinicalPrescriptionAction,
  saveNoteDraftAction,
  saveNoteTemplateAction,
  sendVisitSummaryAction,
  searchIcd10Action,
  signNoteAction,
} from "@/app/[locale]/(clinic)/actions";
import { recordingPlayUrlAction } from "@/app/[locale]/call-actions";
import { unlessRefused } from "@/lib/api/audit";
import { can } from "@/lib/staff-access";
import { listLabReports } from "@/lib/api/labs";
import { RecordLabs } from "@/components/record/record-labs";

type StaffContext = NonNullable<Awaited<ReturnType<typeof resolveClinicStaffBySlug>>>;

/** The parts of a visit's clinical note, for the note page and the doctor's side of a call. */
export interface NoteSections {
  allergies: ReactNode;
  preVisit: ReactNode;
  vitals: ReactNode;
  note: ReactNode;
  prescription: ReactNode;
  /** Null until the note is signed (or the look was refused). */
  summary: ReactNode;
  /** Null when there are none (or the look was refused). */
  recordings: ReactNode;
  transcripts: ReactNode;
  /** Whether the note is signed, so its summary can go. */
  signed: boolean;
  /** The person's lab reports, read-only; null before there's a note (or the look was refused). */
  labs: ReactNode;
}

/**
 * Loads a visit's note, prescription, vitals, pre-visit form, summary and
 * call recordings, and lays each out. Null when the API refused the look
 * (the caller shows the refusal): never an empty form that would overwrite
 * a note we can't see.
 *
 * `path` is the page these sit on: saving a prescription comes back to it.
 */
export async function loadNoteSections({
  locale,
  clinicSlug,
  staffCtx,
  appointmentId,
  path,
}: {
  locale: string;
  clinicSlug: string;
  staffCtx: StaffContext;
  appointmentId: string;
  path: string;
}): Promise<NoteSections | null> {
  const t = await getTranslations("clinic");
  const clinicId = staffCtx.clinicId;
  const canEditNote = can(staffCtx, "editRecords");
  const canPrescribe = can(staffCtx, "writePrescriptions");
  // Without "Sign without co-sign", what they prescribe waits for the owner.
  const needsCosign = canPrescribe && !can(staffCtx, "signWithoutCosign");
  const isOwner = staffCtx.role === "owner";
  const isDoctor = PRACTITIONER_STAFF_ROLES.includes(staffCtx.role);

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
  if (!clinical) return null;
  const [note, allergies, prescriptionItems, vitals, templates, currentMedicines, preVisit] = clinical;
  // Null: there's no signed note to summarise, or the look was refused.
  // Lab reports: whose they are comes from the note, so none before it.
  const [summary, recordings, transcripts, labReports] = await Promise.all([
    note?.signedAt ? unlessRefused(getSentVisitSummary(clinicId, appointmentId)) : null,
    unlessRefused(listCallRecordings(clinicId, appointmentId)),
    unlessRefused(listCallTranscripts(clinicId, appointmentId)),
    note
      ? unlessRefused(listLabReports(clinicId, note.patientId, note.familyMemberId ?? undefined))
      : null,
  ]);
  const awaitingCosign = note?.prescriptionAwaitingCosign ?? false;

  return {
    signed: !!note?.signedAt,
    allergies: allergies.length > 0 && (
      <div className="mb-4 flex flex-wrap gap-2">
        {allergies.map((a) => (
          <Badge key={a} tone="red">
            {a}
          </Badge>
        ))}
      </div>
    ),
    preVisit: preVisit && <PreVisitCard form={preVisit} />,
    vitals: (
      <Card>
        <p className="text-xs font-semibold uppercase tracking-wide text-text-muted">{t("vitalsSummaryHeading")}</p>
        {vitals ? (
          <>
            <div className="mt-2 flex flex-col">
              {(vitals.systolicMmhg !== null || vitals.diastolicMmhg !== null) && (
                <ListRow
                  title={t("bloodPressureLabel")}
                  meta={`${vitals.systolicMmhg ?? "—"}/${vitals.diastolicMmhg ?? "—"}`}
                />
              )}
              {vitals.pulseBpm !== null && <ListRow title={t("pulseLabel")} meta={vitals.pulseBpm} />}
              {vitals.weightKg !== null && <ListRow title={t("weightLabel")} meta={vitals.weightKg} />}
              {vitals.temperatureF !== null && <ListRow title={t("temperatureLabel")} meta={vitals.temperatureF} />}
              {vitals.glucoseMgDl !== null && <ListRow title={t("glucoseLabel")} meta={vitals.glucoseMgDl} />}
              {vitals.spo2Percent !== null && <ListRow title={t("spo2Label")} meta={vitals.spo2Percent} />}
            </div>
            <small className="mt-2 block text-xs text-text-muted">
              {t("recordedByLabel", { name: vitals.recordedByName ?? vitals.recordedByEmail ?? "" })}
            </small>
          </>
        ) : (
          <p className="mt-2 text-sm text-text-muted">{t("noVitalsRecorded")}</p>
        )}
      </Card>
    ),
    note:
      canEditNote && !note?.signedAt ? (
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
      ),
    prescription: note ? (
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
    ) : null,
    summary:
      summary && (isDoctor || summary.sent) ? (
        <VisitSummaryCard
          summary={summary}
          canSend={isDoctor && canEditNote}
          awaitingCosign={awaitingCosign}
          today={clinicTodayIso()}
          sendAction={sendVisitSummaryAction.bind(null, locale, clinicSlug, clinicId, appointmentId)}
        />
      ) : null,
    recordings:
      recordings && recordings.length > 0 ? (
        <CallRecordings
          recordings={recordings}
          play={recordingPlayUrlAction.bind(null, clinicId, appointmentId)}
        />
      ) : null,
    transcripts: transcripts && transcripts.length > 0 ? <CallTranscripts transcripts={transcripts} /> : null,
    labs: labReports && <RecordLabs locale={locale} reports={labReports} add={null} />,
  };
}
