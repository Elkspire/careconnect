import { ArrowLeft } from "lucide-react";
import { getTranslations } from "next-intl/server";
import { Link } from "@/i18n/navigation";
import {
  getFamilyMemberMedicalSummary,
  getPatientMedicalSummary,
  getPatientTimeline,
  listMedications,
  type ClinicFamilyMemberDetail,
  type ClinicPatientDetail,
} from "@/lib/api/clinic";
import { listLabReports } from "@/lib/api/labs";
import { unlessRefused, type AuditNoticeKind } from "@/lib/api/audit";
import { getMe, type resolveClinicStaffBySlug } from "@/lib/api/me";
import { listPatientTasks, listTaskAssignees } from "@/lib/api/tasks";
import { clinicTodayIso, formatClinicDay } from "@/lib/format-time";
import { ageInYears } from "@/lib/patient-display";
import { rangesFor } from "@/lib/readings";
import { recordPath } from "@/lib/record-path";
import { can } from "@/lib/staff-access";
import {
  addMedicationAction,
  confirmMedicationAction,
  deleteLabReportAction,
  saveLabReportAction,
  saveVitalTargetsAction,
  stopMedicationAction,
  upsertClinicMedicalSummaryAction,
  viewClinicRecordAction,
} from "@/app/[locale]/(clinic)/actions";
import { AuditNotice } from "@/components/audit-notice";
import { MergeNotices } from "@/components/duplicate-actions";
import { MedicalSummaryModal } from "@/components/medical-summary-modal";
import { Tabs } from "@/components/ui/tabs";
import { AddMedicationModal } from "./add-medication-modal";
import { LabReportModal } from "./lab-report-modal";
import { RecordHeader, type RecordPerson } from "./record-header";
import { RecordLabs } from "./record-labs";
import { RecordMedications } from "./record-medications";
import { RecordOverview } from "./record-overview";
import { RecordPain } from "./record-pain";
import { RecordTasks } from "./record-tasks";
import { RecordTimeline } from "./record-timeline";
import { RecordVitals } from "./record-vitals";
import { timelineItems } from "./timeline-items";
import { VitalTargetsModal } from "./vital-targets-modal";
import { LiveRefresh } from "@/components/live-queue";

export const RECORD_TABS = ["overview", "timeline", "vitals", "medications", "labs", "pain"] as const;
export type RecordTab = (typeof RECORD_TABS)[number];

type StaffContext = NonNullable<Awaited<ReturnType<typeof resolveClinicStaffBySlug>>>;

/**
 * A patient's or family member's record at the clinic: the header, then
 * Overview, Timeline (?tab=timeline), Vitals (?tab=vitals), Medications
 * (?tab=medications), Labs (?tab=labs) or Pain map (?tab=pain). Notes, readings, prescriptions,
 * records and the medical summary come with viewRecords (a receptionist
 * only once the owner switches it on); without it, just who they are and
 * their visits.
 */
export async function PatientRecord({
  locale,
  clinicSlug,
  staffCtx,
  detail,
  patientId,
  tab,
  notice,
}: {
  locale: string;
  clinicSlug: string;
  staffCtx: StaffContext;
  detail: ClinicPatientDetail | ClinicFamilyMemberDetail;
  patientId: string;
  tab: RecordTab;
  notice: AuditNoticeKind | undefined;
}) {
  const [t, tn, tp] = await Promise.all([
    getTranslations(),
    getTranslations("visitNote"),
    getTranslations("visitNote.pain"),
  ]);
  const clinicId = staffCtx.clinicId;
  const canViewClinical = can(staffCtx, "viewRecords");
  const canEditClinical = can(staffCtx, "editRecords");
  // Medicines added by anyone else wait for someone with this.
  const canConfirm = canEditClinical && can(staffCtx, "signWithoutCosign");
  const member = "familyMember" in detail ? detail.familyMember : null;
  const familyMemberId = member?.familyMemberId;

  const clinical = canViewClinical
    ? await unlessRefused(
        Promise.all([
          getPatientTimeline(clinicId, patientId, familyMemberId),
          familyMemberId
            ? getFamilyMemberMedicalSummary(clinicId, patientId, familyMemberId)
            : getPatientMedicalSummary(clinicId, patientId),
        ]),
      )
    : null;
  const [timeline, summary] = clinical ?? [null, null];
  // Only on their tab: each look is audited.
  const medications =
    clinical && tab === "medications"
      ? await unlessRefused(listMedications(clinicId, patientId, familyMemberId))
      : null;
  const labs =
    clinical && tab === "labs" ? await unlessRefused(listLabReports(clinicId, patientId, familyMemberId)) : null;
  const tasks =
    clinical && tab === "overview"
      ? await Promise.all([
          unlessRefused(listPatientTasks(clinicId, patientId, familyMemberId)),
          listTaskAssignees(clinicId),
          getMe(),
        ])
      : null;
  // The API couldn't record the access, so it showed us nothing.
  const refused = canViewClinical && !clinical;

  const person: RecordPerson =
    "familyMember" in detail
      ? {
          ...detail.familyMember,
          phone: detail.familyMember.guardianPhone,
          email: detail.familyMember.guardianEmail,
          city: detail.familyMember.guardianCity,
        }
      : detail.patient;
  const guardianPath = recordPath(clinicSlug, { patientId, familyMemberId: null });
  const family =
    "familyMember" in detail
      ? [{ name: detail.familyMember.guardianFullName, note: t("clinic.panel.accountHolder"), href: guardianPath }]
      : detail.familyMembers.map((f) => ({
          name: f.fullName,
          note: f.lastVisit ? `${t("clinic.lastVisitLabel")}: ${formatClinicDay(f.lastVisit, locale)}` : t("clinic.record.noVisits"),
          href: recordPath(clinicSlug, { patientId, familyMemberId: f.familyMemberId }),
        }));

  const age = ageInYears(person.dob);
  const adult = age !== null && age >= 18;
  // The patient's own targets, else the usual ranges (for a child, only temperature and oxygen).
  const ranges = rangesFor(timeline?.targets ?? {}, adult);
  const items = timelineItems({
    t,
    tn,
    tp,
    locale,
    clinicSlug,
    visits: detail.appointments,
    timeline,
    ranges,
    canWriteNotes: canEditClinical,
  });
  const path = recordPath(clinicSlug, { patientId, familyMemberId: familyMemberId ?? null });

  return (
    <div className="flex flex-col gap-5">
      {/* The nurse's vitals appear here without a reload. */}
      {clinical && (
        <LiveRefresh
          topic={`record:${clinicId}:${patientId}${familyMemberId ? `:${familyMemberId}` : ""}`}
          catchUp={false}
        />
      )}
      <Link
        href={`/clinic/${clinicSlug}/patients`}
        className="inline-flex items-center gap-1.5 self-start text-sm font-medium text-primary-700 hover:text-primary-800"
      >
        <ArrowLeft aria-hidden className="size-4 rtl:rotate-180" />
        {t("clinic.backToPatients")}
      </Link>

      <RecordHeader
        locale={locale}
        clinicSlug={clinicSlug}
        clinicId={clinicId}
        patientId={patientId}
        familyMemberId={familyMemberId}
        person={person}
        guardian={
          member && {
            name: member.guardianFullName,
            relationship: t(`patient.relationship.${member.relationship}` as "patient.relationship.spouse"),
            href: guardianPath,
          }
        }
        familyCount={family.length}
        care={detail.care}
        favorite={detail.favorite}
        visits={detail.appointments}
        // Undefined: not theirs to see. Null: nothing on file yet.
        summary={clinical ? summary : undefined}
        canEditCare={canEditClinical}
        canEditIdentity={canEditClinical || can(staffCtx, "manageSchedule")}
      />

      {notice === "saved" && <AuditNotice kind="saved" />}
      {(refused || notice === "refused") && <AuditNotice kind="refused" />}
      <MergeNotices
        locale={locale}
        clinicSlug={clinicSlug}
        clinicId={clinicId}
        self={{
          patientId,
          familyMemberId: familyMemberId ?? null,
          fullName: person.fullName,
          mrn: person.mrn,
          nationalId: person.nationalId,
          dob: person.dob,
          phone: person.phone,
          email: person.email,
        }}
        view={detail}
        canMerge={can(staffCtx, "manageSchedule") || canEditClinical}
      />

      <div>
        <Tabs
          label={t("clinic.record.tabsLabel")}
          active={tab}
          items={[
            { key: "overview", label: t("clinic.record.tabs.overview"), href: path },
            { key: "timeline", label: t("clinic.record.tabs.timeline"), href: `${path}?tab=timeline` },
            ...(timeline ? [{ key: "vitals", label: t("clinic.record.tabs.vitals"), href: `${path}?tab=vitals` }] : []),
            ...(clinical
              ? [{ key: "medications", label: t("clinic.record.tabs.medications"), href: `${path}?tab=medications` }]
              : []),
            ...(clinical ? [{ key: "labs", label: t("clinic.record.tabs.labs"), href: `${path}?tab=labs` }] : []),
            ...(timeline ? [{ key: "pain", label: t("clinic.record.tabs.pain"), href: `${path}?tab=pain` }] : []),
          ]}
        />
        {tab === "vitals" && timeline ? (
          <RecordVitals
            locale={locale}
            readings={timeline.readings}
            ranges={ranges}
            own={timeline.targets}
            editTargets={
              canEditClinical && (
                <VitalTargetsModal
                  targets={timeline.targets}
                  adult={adult}
                  subjectName={person.fullName}
                  action={saveVitalTargetsAction.bind(null, locale, clinicSlug, clinicId, patientId, familyMemberId)}
                />
              )
            }
          />
        ) : tab === "pain" && timeline ? (
          <RecordPain locale={locale} clinicSlug={clinicSlug} notes={timeline.notes} />
        ) : tab === "medications" && medications ? (
          <RecordMedications
            locale={locale}
            medications={medications}
            allergies={summary?.allergies ?? []}
            today={clinicTodayIso()}
            add={
              canEditClinical && (
                <AddMedicationModal
                  today={clinicTodayIso()}
                  subjectName={person.fullName}
                  current={medications
                    .filter((m) => !m.stoppedAt && (!m.endDate || m.endDate >= clinicTodayIso()))
                    .map((m) => ({ name: m.drugName, source: "record", since: m.startDate }))}
                  allergies={summary?.allergies ?? []}
                  needsConfirmation={!canConfirm}
                  action={addMedicationAction.bind(null, locale, clinicSlug, clinicId, patientId, familyMemberId)}
                />
              )
            }
            confirm={
              canConfirm
                ? (medicationId) =>
                    confirmMedicationAction.bind(
                      null,
                      locale,
                      clinicSlug,
                      clinicId,
                      patientId,
                      familyMemberId,
                      medicationId,
                    )
                : undefined
            }
            stop={
              canEditClinical
                ? (medicationId) =>
                    stopMedicationAction.bind(null, locale, clinicSlug, clinicId, patientId, familyMemberId, medicationId)
                : undefined
            }
          />
        ) : tab === "labs" && labs ? (
          <RecordLabs
            locale={locale}
            reports={labs}
            add={
              canEditClinical && (
                <LabReportModal
                  today={clinicTodayIso()}
                  subjectName={person.fullName}
                  action={saveLabReportAction.bind(null, locale, clinicSlug, clinicId, patientId, familyMemberId, undefined)}
                />
              )
            }
            edit={
              canEditClinical
                ? (report) => (
                    <LabReportModal
                      report={report}
                      today={clinicTodayIso()}
                      subjectName={person.fullName}
                      action={saveLabReportAction.bind(null, locale, clinicSlug, clinicId, patientId, familyMemberId, report.id)}
                    />
                  )
                : undefined
            }
            remove={
              canEditClinical
                ? (reportId) =>
                    deleteLabReportAction.bind(null, locale, clinicSlug, clinicId, patientId, familyMemberId, reportId)
                : undefined
            }
          />
        ) : (tab === "medications" || tab === "labs") && clinical ? (
          <AuditNotice kind="refused" />
        ) : tab === "timeline" ? (
          <RecordTimeline
            items={items}
            viewRecord={viewClinicRecordAction.bind(null, clinicSlug, clinicId, patientId, familyMemberId)}
          />
        ) : (
          <RecordOverview
            locale={locale}
            timeline={timeline}
            summary={summary}
            items={items}
            ranges={ranges}
            timelineHref={`${path}?tab=timeline`}
            family={family}
            tasks={
              tasks && (
                <RecordTasks
                  tasks={tasks[0]}
                  context={{ locale, clinicSlug, clinicId, me: tasks[2].id, assignees: tasks[1], patients: true }}
                  about={{ patientId, familyMemberId: familyMemberId ?? null, fullName: person.fullName }}
                />
              )
            }
            editSummary={
              clinical &&
              canEditClinical && (
                <MedicalSummaryModal
                  summary={summary}
                  action={upsertClinicMedicalSummaryAction.bind(null, locale, clinicSlug, clinicId, patientId)}
                  familyMemberId={familyMemberId}
                  subjectName={person.fullName}
                />
              )
            }
          />
        )}
      </div>
    </div>
  );
}
