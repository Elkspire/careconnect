import { CheckCircle2, Clock3, ListChecks, PenLine, Pill, Upload, UserCheck, Users } from "lucide-react";
import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import {
  getPractitionerConfig,
  listAppointmentsForAttach,
  listClinicWaitlist,
  listDoctorStatus,
  listMedicationsToConfirm,
  listToday,
  listVitalAlerts,
} from "@/lib/api/clinic";
import { getAdvancesDue } from "@/lib/api/billing";
import { listAwaitingCosign } from "@/lib/api/clinical";
import { Link } from "@/i18n/navigation";
import { resolveClinicStaffBySlug } from "@/lib/api/me";
import { recordPath } from "@/lib/record-path";
import { formatClinicDate } from "@/lib/format-time";
import { PageHeader } from "@/components/ui/page-header";
import { KpiCard, KpiGrid } from "@/components/ui/kpi-card";
import { Modal } from "@/components/ui/overlay";
import { StatusBadge } from "@/components/ui/status-badge";
import { Card } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { FormField } from "@/components/ui/form-field";
import { Alert } from "@/components/ui/alert";
import {
  attachRecordAction,
  checkInWizardAction,
  emailTokenAction,
  getTvKeyAction,
  moveVisitStageAction,
  notifyDelayAction,
  recordVitalsAction,
  replaceTvKeyAction,
  setDoctorStatusAction,
} from "../../../actions";
import { CheckInButton, CheckInProvider } from "@/components/check-in/check-in-wizard";
import { QueueBoard } from "@/components/queue/queue-board";
import { DoctorStatusStrip } from "@/components/queue/doctor-status-strip";
import { TvLinkButton } from "@/components/tv/tv-link-button";
import { AuditNotice } from "@/components/audit-notice";
import { auditNoticeFrom, unlessRefused } from "@/lib/api/audit";
import { can } from "@/lib/staff-access";
import { waitingByDoctor } from "@/lib/waiting-by-doctor";
import { LiveQueue } from "@/components/live-queue";
import { VitalAlerts } from "@/components/vital-alerts";

/** When the page read the queue: the board's wait timers count on from here. */
function renderedAt(): number {
  return Date.now();
}

const wideInputClasses =
  "tap-target w-full rounded-md border border-border-strong px-3 py-2 text-sm text-text focus:border-primary-600 focus:outline-2 focus:outline-offset-1 focus:outline-primary-600";

export default async function ClinicTodayPage(
  props: PageProps<"/[locale]/clinic/[clinicSlug]/today">,
) {
  const { locale, clinicSlug } = await props.params;
  const notice = auditNoticeFrom((await props.searchParams).audit);
  const [t, staffCtx] = await Promise.all([
    getTranslations("clinic"),
    resolveClinicStaffBySlug(clinicSlug),
  ]);
  if (!staffCtx) {
    notFound();
  }
  const clinicId = staffCtx.clinicId;
  // The queue, and checking in, come with manageSchedule ("book,
  // reschedule, check in"); the API refuses the rest.
  if (!can(staffCtx, "manageSchedule")) {
    return (
      <div className="max-w-xl">
        <Alert tone="warning" title={t("accessDenied")} />
      </div>
    );
  }
  const canCheckIn = can(staffCtx, "manageSchedule");
  // Pre-consult vitals and attaching reports are editRecords ("add notes,
  // vitals, documents"): owner, doctor, junior doctor, nurse.
  const canRecordVitals = can(staffCtx, "editRecords");
  const canAttachRecords = can(staffCtx, "editRecords");

  const isOwner = staffCtx.role === "owner";
  const [appointments, waitlist, attachableAppointments, practitionerConfig, awaitingCosign, doctors, alerts, advancesDue, toConfirm] =
    await Promise.all([
      listToday(clinicId),
      listClinicWaitlist(clinicId),
      canAttachRecords ? listAppointmentsForAttach(clinicId) : Promise.resolve([]),
      // Only owners have hours to set here (see the schedule page).
      isOwner ? getPractitionerConfig(clinicId) : Promise.resolve(undefined),
      // Junior doctors' prescriptions wait for the owner's co-sign.
      isOwner ? listAwaitingCosign(clinicId) : Promise.resolve([]),
      listDoctorStatus(clinicId),
      // High-acuity alerts are for the clinical staff who take vitals.
      // Null: the API couldn't record the look, so it refused it.
      canRecordVitals ? unlessRefused(listVitalAlerts(clinicId)) : Promise.resolve([]),
      can(staffCtx, "billingPayments") ? getAdvancesDue(clinicId) : Promise.resolve({}),
      // Medicines nurses and junior doctors added wait for a doctor.
      can(staffCtx, "signWithoutCosign") ? listMedicationsToConfirm(clinicId) : Promise.resolve([]),
    ]);
  // A doctor who just registered lands here first, with no slots and no
  // directory listing until they save working hours — say so up front.
  const needsWorkingHours = staffCtx.role === "owner" && practitionerConfig === null;
  const checkInWizard = checkInWizardAction.bind(null, locale, clinicSlug, clinicId);
  const vitalsAction = recordVitalsAction.bind(null, locale, clinicSlug, clinicId);
  const attachAction = attachRecordAction.bind(null, locale, clinicSlug, clinicId);
  const moveAction = moveVisitStageAction.bind(null, locale, clinicSlug, clinicId);
  const doctorStatusAction = setDoctorStatusAction.bind(null, locale, clinicSlug, clinicId);
  const delayAction = notifyDelayAction.bind(null, locale, clinicSlug, clinicId);
  const arriving = appointments.filter((a) => a.status === "booked");
  const inClinic = appointments.filter((a) => a.status === "checked_in");
  const done = appointments.filter((a) => a.status === "completed");
  const wizardProps = {
    appointments: arriving,
    waitingByDoctor: waitingByDoctor(inClinic),
    clinicName: staffCtx.clinicName,
    canRecordVitals,
    action: checkInWizard,
    emailAction: emailTokenAction.bind(null, clinicId),
  };

  return (
    <CheckInProvider {...wizardProps}>
    <div>
      <PageHeader
        icon={ListChecks}
        kicker={staffCtx.clinicName}
        title={t("todayHeading")}
        actions={
          <div className="flex flex-wrap gap-2">
          {canCheckIn && (
            <CheckInButton className="tap-target inline-flex items-center justify-center gap-2 rounded-md border border-border-strong bg-surface px-4 py-2 text-sm font-semibold text-text transition hover:bg-surface-muted">
              <UserCheck aria-hidden className="size-4" />
              {t("checkIn")}
            </CheckInButton>
          )}
          <TvLinkButton
            getKeyAction={getTvKeyAction.bind(null, clinicId)}
            replaceKeyAction={replaceTvKeyAction.bind(null, clinicId)}
          />
          {canAttachRecords &&
          attachableAppointments.length > 0 && (
            <Modal
              trigger={
                <>
                  <Upload aria-hidden className="size-4" />
                  {t("attachRecord")}
                </>
              }
              triggerVariant="primary"
              title={t("attachRecordHeading")}
              description={t("attachRecordPrompt")}
              formAction={attachAction}
              submitLabel={t("attachRecord")}
            >
              <div className="flex flex-col gap-4">
                <FormField label={t("attachRecordPatientLabel")}>
                  <select name="appointmentId" required className={wideInputClasses}>
                    {attachableAppointments.map((appt) => (
                      <option key={appt.appointmentId} value={appt.appointmentId}>
                        {appt.familyMemberFullName ?? appt.patientFullName} ·{" "}
                        {formatClinicDate(appt.scheduledStart, locale)}
                        {appt.familyMemberFullName ? ` (${appt.patientFullName})` : ""}
                      </option>
                    ))}
                  </select>
                </FormField>
                <FormField label={t("recordTypeLabel")}>
                  <select name="recordType" className={wideInputClasses}>
                    <option value="lab_report">{t("types.lab_report")}</option>
                    <option value="prescription_photo">{t("types.prescription_photo")}</option>
                    <option value="other_document">{t("types.other_document")}</option>
                  </select>
                </FormField>
                <FormField label={t("fileLabel")}>
                  <input
                    type="file"
                    name="file"
                    required
                    accept="application/pdf,image/jpeg,image/png,image/heic"
                    className="tap-target text-sm"
                  />
                </FormField>
              </div>
            </Modal>
          )}
          </div>
        }
      />

      {notice && <AuditNotice kind={notice} />}

      {needsWorkingHours && (
        <div className="mb-5">
          <Alert
            tone="warning"
            title={t("workingHours.notSetTitle")}
            description={
              <Link
                href={`/clinic/${clinicSlug}/schedule`}
                className="font-semibold underline"
              >
                {t("workingHours.setUpLink")}
              </Link>
            }
          />
        </div>
      )}

      {alerts ? (
        <VitalAlerts locale={locale} clinicSlug={clinicSlug} clinicId={clinicId} alerts={alerts} />
      ) : (
        <AuditNotice kind="refused" />
      )}

      {awaitingCosign.length > 0 && (
        <Card className="mb-5">
          <div className="mb-1 flex items-center gap-2">
            <PenLine aria-hidden className="size-4 text-warning-fg" />
            <b className="font-semibold text-text">
              {t("cosign.queueHeading", { count: awaitingCosign.length })}
            </b>
          </div>
          <p className="mb-2 text-xs text-text-muted">{t("cosign.queuePrompt")}</p>
          {awaitingCosign.map((item) => (
            <Link
              key={item.appointmentId}
              href={`/clinic/${clinicSlug}/co-sign`}
              className="flex items-center gap-3 border-t border-border py-2.5 text-text no-underline transition hover:text-primary-700"
            >
              <span className="min-w-0 flex-1">
                <b className="block truncate text-sm font-semibold">{item.patientFullName}</b>
                <small className="block truncate text-xs text-text-muted">
                  {t("cosign.queueMeta", {
                    name: item.prescribedByName ?? "—",
                    date: formatClinicDate(item.scheduledStart, locale),
                  })}
                </small>
              </span>
              <span className="text-sm font-semibold text-primary-700">{t("cosign.review")}</span>
            </Link>
          ))}
        </Card>
      )}

      {toConfirm.length > 0 && (
        <Card className="mb-5">
          <div className="mb-1 flex items-center gap-2">
            <Pill aria-hidden className="size-4 text-warning-fg" />
            <b className="font-semibold text-text">{t("medications.queueHeading", { count: toConfirm.length })}</b>
          </div>
          <p className="mb-2 text-xs text-text-muted">{t("medications.queuePrompt")}</p>
          {toConfirm.map((item) => (
            <Link
              key={item.id}
              data-medication-to-confirm={item.patientFullName}
              href={`${recordPath(clinicSlug, item)}?tab=medications`}
              className="flex items-center gap-3 border-t border-border py-2.5 text-text no-underline transition hover:text-primary-700"
            >
              <span className="min-w-0 flex-1">
                <b className="block truncate text-sm font-semibold">{item.patientFullName}</b>
                <small className="block truncate text-xs text-text-muted">
                  {t("medications.queueMeta", {
                    name: item.addedByName ?? "—",
                    date: formatClinicDate(item.createdAt, locale),
                  })}
                </small>
              </span>
              <span className="text-sm font-semibold text-primary-700">{t("cosign.review")}</span>
            </Link>
          ))}
        </Card>
      )}

      <KpiGrid>
        <KpiCard icon={Users} tone="blue" value={inClinic.length} label={t("queue.inClinic")} />
        <KpiCard icon={Clock3} tone="amber" value={arriving.length} label={t("queue.toArrive")} />
        <KpiCard icon={CheckCircle2} value={done.length} label={t("queue.doneToday")} />
      </KpiGrid>

      {doctors.length > 0 && (
        <DoctorStatusStrip
          doctors={doctors}
          canMessage={can(staffCtx, "messagePatients")}
          setStatusAction={doctorStatusAction}
          notifyAction={delayAction}
        />
      )}

      {appointments.length === 0 ? (
        <div className="mt-6">
          <EmptyState icon={Clock3} title={t("noAppointmentsToday")} />
        </div>
      ) : (
        <QueueBoard
          appointments={appointments}
          renderedAt={renderedAt()}
          canCheckIn={canCheckIn}
          canRecordVitals={canRecordVitals}
          moveAction={moveAction}
          vitalsAction={vitalsAction}
          billingPath={can(staffCtx, "billingPayments") ? `/desk/${clinicSlug}/billing` : undefined}
          advancesDue={advancesDue}
        />
      )}


      {waitlist.length > 0 && (
        <>
          <h2 className="mb-3 mt-8 text-base font-bold text-text">
            {t("waitlistHeading")}
          </h2>
          <Card>
            {waitlist.map((entry, i) => (
              <div
                key={entry.id}
                className="flex items-center gap-3 border-b border-border py-3 last:border-b-0"
              >
                <span className="w-6 shrink-0 text-sm font-semibold text-text-faint">
                  {String(i + 1).padStart(2, "0")}
                </span>
                <div className="min-w-0 flex-1">
                  <b className="block truncate font-semibold text-text">{entry.patientFullName}</b>
                  <small className="block truncate text-xs text-text-muted">
                    {formatClinicDate(entry.requestedDate, locale)} · {entry.practitionerFullName}
                    {entry.subjectType === "family_member" && entry.familyMemberFullName
                      ? ` · ${entry.familyMemberFullName}`
                      : ""}
                    {entry.patientPhone ? ` · ${entry.patientPhone}` : ""}
                    {entry.patientEmail ? ` · ${entry.patientEmail}` : ""}
                  </small>
                </div>
                <StatusBadge
                  kind="waitlist"
                  status={entry.status}
                  label={t(`waitlistStatus.${entry.status}` as "waitlistStatus.waiting")}
                />
              </div>
            ))}
          </Card>
        </>
      )}
      <LiveQueue branchId={clinicId} />
    </div>
    </CheckInProvider>
  );
}
