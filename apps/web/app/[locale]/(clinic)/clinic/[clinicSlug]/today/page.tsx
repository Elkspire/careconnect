import { CheckCircle2, Clock3, ListChecks, PenLine, TriangleAlert, Upload, UserCheck, Users } from "lucide-react";
import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { VISIT_STAGE, type VisitStage } from "@careconnect/shared-types";
import {
  getPractitionerConfig,
  listAppointmentsForAttach,
  listClinicWaitlist,
  listToday,
  type TodayAppointment,
} from "@/lib/api/clinic";
import { listAwaitingCosign } from "@/lib/api/clinical";
import { Link } from "@/i18n/navigation";
import { resolveClinicStaffBySlug } from "@/lib/api/me";
import { formatClinicDate, formatClinicTime } from "@/lib/format-time";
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
  moveVisitStageAction,
  recordVitalsAction,
} from "../../../actions";
import { CheckInButton, CheckInProvider } from "@/components/check-in/check-in-wizard";
import { VitalsFields } from "@/components/vitals-fields";
import { SubmitButton } from "@/components/ui/submit-button";
import { AuditNotice } from "@/components/audit-notice";
import { auditNoticeFrom } from "@/lib/api/audit";
import { can } from "@/lib/staff-access";
import { LiveQueue } from "@/components/live-queue";

/** Each stage's one button: the patient's next step ("done" finishes the visit). */
const NEXT_STAGE: Record<VisitStage, VisitStage | "done"> = {
  waiting: "vitals",
  vitals: "ready",
  ready: "with_doctor",
  with_doctor: "billing",
  billing: "done",
};
/** One step back, for a wrong click. */
const PREVIOUS_STAGE: Partial<Record<VisitStage, VisitStage>> = {
  vitals: "waiting",
  ready: "vitals",
  with_doctor: "ready",
  billing: "with_doctor",
};
/** From here the wait shows in red. */
const LONG_WAIT_MINUTES = 30;

/** Whole minutes since `iso`. Out of the component, which must render the same each time. */
function minutesSince(iso: string | null): number | null {
  if (!iso) return null;
  return Math.max(0, Math.floor((Date.now() - Date.parse(iso)) / 60_000));
}

const wideInputClasses =
  "tap-target w-full rounded-md border border-border-strong px-3 py-2 text-sm text-text focus:border-primary-600 focus:outline-2 focus:outline-offset-1 focus:outline-primary-600";
const secondaryButtonClasses =
  "tap-target rounded-md border border-border px-3 py-1.5 text-sm font-medium text-text transition hover:border-primary-500 hover:text-primary-700";

export default async function ClinicTodayPage(
  props: PageProps<"/[locale]/clinic/[clinicSlug]/today">,
) {
  const { locale, clinicSlug } = await props.params;
  const notice = auditNoticeFrom((await props.searchParams).audit);
  const [t, tVisit, staffCtx] = await Promise.all([
    getTranslations("clinic"),
    getTranslations("visitTypes"),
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
  const [appointments, waitlist, attachableAppointments, practitionerConfig, awaitingCosign] =
    await Promise.all([
      listToday(clinicId),
      listClinicWaitlist(clinicId),
      canAttachRecords ? listAppointmentsForAttach(clinicId) : Promise.resolve([]),
      // Only owners have hours to set here (see the schedule page).
      isOwner ? getPractitionerConfig(clinicId) : Promise.resolve(undefined),
      // Junior doctors' prescriptions wait for the owner's co-sign.
      isOwner ? listAwaitingCosign(clinicId) : Promise.resolve([]),
    ]);
  // A doctor who just registered lands here first, with no slots and no
  // directory listing until they save working hours — say so up front.
  const needsWorkingHours = staffCtx.role === "owner" && practitionerConfig === null;
  const checkInWizard = checkInWizardAction.bind(null, locale, clinicSlug, clinicId);
  const vitalsAction = recordVitalsAction.bind(null, locale, clinicSlug, clinicId);
  const attachAction = attachRecordAction.bind(null, locale, clinicSlug, clinicId);
  const moveAction = moveVisitStageAction.bind(null, locale, clinicSlug, clinicId);
  const arriving = appointments.filter((a) => a.status === "booked");
  const inClinic = appointments.filter((a) => a.status === "checked_in");
  const done = appointments.filter((a) => a.status === "completed");
  // For the wizard's doctor chip: who each doctor still has to see.
  const waitingByDoctor: Record<string, number> = {};
  for (const a of inClinic) {
    if (a.visitStage === "waiting" || a.visitStage === "vitals" || a.visitStage === "ready") {
      waitingByDoctor[a.practitionerId] = (waitingByDoctor[a.practitionerId] ?? 0) + 1;
    }
  }
  const wizardProps = {
    appointments: arriving,
    waitingByDoctor,
    clinicName: staffCtx.clinicName,
    canRecordVitals,
    action: checkInWizard,
  };

  const card = (appt: TodayAppointment, children?: React.ReactNode) => (
    <>
      {(appt.token || appt.triageFlags.length > 0) && (
        <span className="mb-1 flex flex-wrap items-center gap-2">
          {appt.token && (
            <bdi dir="ltr" className="text-lg font-bold tracking-tight text-primary-800">
              {appt.token}
            </bdi>
          )}
          {appt.triageFlags.length > 0 && (
            <span
              title={appt.triageFlags.map((f) => t(`checkInWizard.triage.${f}`)).join(", ")}
              className="inline-flex items-center gap-1 rounded-full bg-danger-bg px-2 py-0.5 text-xs font-semibold text-danger-fg"
            >
              <TriangleAlert aria-hidden className="size-3" />
              {t("queue.urgent")}
            </span>
          )}
        </span>
      )}
      <b className="flex items-center gap-2 font-semibold text-text">
        <span className="truncate">{appt.patientFullName}</span>
        {appt.visitType !== "in_clinic" && (
          <span className="shrink-0 rounded-full bg-primary-50 px-2 py-0.5 text-xs font-semibold text-primary-800">
            {tVisit(appt.visitType)}
          </span>
        )}
      </b>
      <small className="block truncate text-xs text-text-muted">
        <bdi dir="ltr">{formatClinicTime(appt.scheduledStart, locale)}</bdi> · {appt.practitionerFullName}
      </small>
      {appt.reason && <small className="block truncate text-xs text-text">{appt.reason}</small>}
      {appt.visitType === "home" && appt.visitAddress && (
        <small className="block truncate text-xs text-text-muted">{appt.visitAddress}</small>
      )}
      {children}
    </>
  );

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
              href={`/clinic/${clinicSlug}/clinical-notes/${item.appointmentId}`}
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

      <KpiGrid>
        <KpiCard icon={Users} tone="blue" value={inClinic.length} label={t("queue.inClinic")} />
        <KpiCard icon={Clock3} tone="amber" value={arriving.length} label={t("queue.toArrive")} />
        <KpiCard icon={CheckCircle2} value={done.length} label={t("queue.doneToday")} />
      </KpiGrid>

      {appointments.length === 0 ? (
        <div className="mt-6">
          <EmptyState icon={Clock3} title={t("noAppointmentsToday")} />
        </div>
      ) : (
        <>
          {arriving.length > 0 && (
            <Card className="mt-6">
              <div className="mb-2 flex items-baseline justify-between gap-3">
                <h2 className="text-base font-bold text-text">{t("queue.arriving")}</h2>
                <small className="text-xs text-text-muted">{t("queue.arrivingHint")}</small>
              </div>
              <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
                {arriving.map((appt) => (
                  <li key={appt.appointmentId} className="rounded-lg border border-border p-3">
                    {card(
                      appt,
                      canCheckIn && (
                        <div className="mt-2">
                          <CheckInButton
                            appointmentId={appt.appointmentId}
                            className={`${secondaryButtonClasses} w-full`}
                          >
                            {t("checkIn")}
                          </CheckInButton>
                        </div>
                      ),
                    )}
                  </li>
                ))}
              </ul>
            </Card>
          )}

          {/* The patients in the clinic, by where they are in the visit. */}
          <div className="mt-6 grid gap-4 md:grid-cols-2 xl:grid-cols-5">
            {VISIT_STAGE.map((stage) => {
              const here = inClinic.filter((a) => a.visitStage === stage);
              const next = NEXT_STAGE[stage];
              const back = PREVIOUS_STAGE[stage];
              return (
                <section
                  key={stage}
                  aria-labelledby={`stage-${stage}`}
                  className="rounded-lg bg-surface-muted p-3"
                >
                  <h2
                    id={`stage-${stage}`}
                    className="mb-3 flex items-center justify-between text-sm font-bold text-text"
                  >
                    {t(`queue.stages.${stage}`)}
                    <span className="rounded-full bg-surface px-2 py-0.5 text-xs font-semibold text-text-muted">
                      {here.length}
                    </span>
                  </h2>
                  {here.length === 0 && (
                    <p className="py-4 text-center text-xs text-text-faint">{t("queue.empty")}</p>
                  )}
                  <ul className="flex flex-col gap-3">
                    {here.map((appt) => {
                      const minutes = minutesSince(appt.stageChangedAt);
                      return (
                        <li key={appt.appointmentId} className="rounded-lg border border-border bg-surface p-3">
                          {minutes !== null && (
                            <span
                              className={`mb-1.5 inline-block rounded-full px-2 py-0.5 text-xs font-semibold ${
                                minutes >= LONG_WAIT_MINUTES ? "bg-danger-bg text-danger-fg" : "bg-warning-bg text-warning-fg"
                              }`}
                            >
                              {t("queue.minutes", { minutes })}
                            </span>
                          )}
                          {card(
                            appt,
                            <>
                              <form action={moveAction} className="mt-3">
                                <input type="hidden" name="appointmentId" value={appt.appointmentId} />
                                <input type="hidden" name="from" value={stage} />
                                <SubmitButton
                                  name="stage"
                                  value={next}
                                  className="tap-target w-full rounded-md bg-primary-600 px-3 py-1.5 text-sm font-semibold text-text-on-primary transition hover:bg-primary-700"
                                >
                                  {t(`queue.next.${stage}`)}
                                </SubmitButton>
                              </form>
                              <div className="mt-1.5 flex flex-wrap items-center justify-between gap-x-3">
                                {canRecordVitals && stage !== "billing" && (
                                  <Modal
                                    trigger={t("recordVitals")}
                                    triggerVariant="link"
                                    title={t("recordVitals")}
                                    description={`${appt.patientFullName} · ${formatClinicTime(appt.scheduledStart, locale)}`}
                                    formAction={vitalsAction}
                                    submitLabel={t("saveVitals")}
                                  >
                                    <input type="hidden" name="appointmentId" value={appt.appointmentId} />
                                    <VitalsFields />
                                  </Modal>
                                )}
                                {back && (
                                  <form action={moveAction}>
                                    <input type="hidden" name="appointmentId" value={appt.appointmentId} />
                                    <input type="hidden" name="from" value={stage} />
                                    <SubmitButton
                                      name="stage"
                                      value={back}
                                      className="text-xs font-medium text-text-muted underline-offset-2 hover:text-primary-700 hover:underline"
                                    >
                                      {t("queue.back", { stage: t(`queue.stages.${back}`) })}
                                    </SubmitButton>
                                  </form>
                                )}
                              </div>
                            </>,
                          )}
                        </li>
                      );
                    })}
                  </ul>
                </section>
              );
            })}
          </div>

          {done.length > 0 && (
            <Card className="mt-6">
              <h2 className="mb-2 text-base font-bold text-text">{t("queue.done")}</h2>
              <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
                {done.map((appt) => (
                  <li key={appt.appointmentId} className="rounded-lg border border-border p-3 opacity-80">
                    {card(appt)}
                  </li>
                ))}
              </ul>
            </Card>
          )}
        </>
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
      <LiveQueue branchId={ clinicId } />
    </div>
    </CheckInProvider>
  );
}
