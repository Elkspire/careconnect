import { Clock3, ListChecks, PenLine, Upload, Users } from "lucide-react";
import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import {
  getPractitionerConfig,
  listAppointmentsForAttach,
  listClinicWaitlist,
  listToday,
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
import { attachRecordAction, checkInAction, recordVitalsAction } from "../../../actions";
import { SubmitButton } from "@/components/ui/submit-button";
import { AuditNotice } from "@/components/audit-notice";
import { auditNoticeFrom } from "@/lib/api/audit";
import { can } from "@/lib/staff-access";
import { LiveQueue } from "@/components/live-queue";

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
  const action = checkInAction.bind(null, locale, clinicSlug, clinicId);
  const vitalsAction = recordVitalsAction.bind(null, locale, clinicSlug, clinicId);
  const attachAction = attachRecordAction.bind(null, locale, clinicSlug, clinicId);
  const checkedInCount = appointments.filter((a) => a.status === "checked_in").length;
  const waitingCount = appointments.length - checkedInCount;

  return (
    <div>
      <PageHeader
        icon={ListChecks}
        kicker={staffCtx.clinicName}
        title={t("todayHeading")}
        actions={
          canAttachRecords &&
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
          )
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
        <KpiCard icon={Clock3} value={appointments.length} label={t("todayHeading")} />
        <KpiCard icon={ListChecks} tone="blue" value={checkedInCount} label={t("checkedIn")} />
        <KpiCard icon={Users} tone="amber" value={waitingCount} label={t("notCheckedIn")} />
      </KpiGrid>

      <div className="mt-6">
        {appointments.length === 0 ? (
          <EmptyState icon={Clock3} title={t("noAppointmentsToday")} />
        ) : (
          <Card>
            {appointments.map((appt, i) => (
              <div key={appt.appointmentId} className="border-b border-border py-3 last:border-b-0">
                <div className="flex items-center gap-3">
                  <span className="w-6 shrink-0 text-sm font-semibold text-text-faint">
                    {String(i + 1).padStart(2, "0")}
                  </span>
                  <div className="min-w-0 flex-1">
                    <b className="flex items-center gap-2 font-semibold text-text">
                      <span className="truncate">{appt.patientFullName}</span>
                      {appt.visitType !== "in_clinic" && (
                        <span className="shrink-0 rounded-full bg-primary-50 px-2 py-0.5 text-xs font-semibold text-primary-800">
                          {tVisit(appt.visitType)}
                        </span>
                      )}
                    </b>
                    <small className="block truncate text-xs text-text-muted">
                      {formatClinicTime(appt.scheduledStart, locale)} · {appt.patientPhone}
                    </small>
                    {appt.visitType === "home" && appt.visitAddress && (
                      <small className="block truncate text-xs text-text-muted">
                        {appt.visitAddress}
                      </small>
                    )}
                  </div>
                  {appt.status === "checked_in" ? (
                    <StatusBadge kind="appointment" status="checked_in" label={t("checkedIn")} />
                  ) : canCheckIn ? (
                    <form action={action}>
                      <input type="hidden" name="appointmentId" value={appt.appointmentId} />
                      <SubmitButton className={secondaryButtonClasses}>
                        {t("checkIn")}
                      </SubmitButton>
                    </form>
                  ) : (
                    <StatusBadge kind="appointment" status="booked" label={t("notCheckedIn")} />
                  )}
                </div>
                {appt.status === "checked_in" && canRecordVitals && (
                  <div className="ms-9 mt-1.5">
                    <Modal
                      trigger={t("recordVitals")}
                      triggerVariant="link"
                      title={t("recordVitals")}
                      description={`${appt.patientFullName} · ${formatClinicTime(appt.scheduledStart, locale)}`}
                      formAction={vitalsAction}
                      submitLabel={t("saveVitals")}
                    >
                      <input type="hidden" name="appointmentId" value={appt.appointmentId} />
                      <div className="grid grid-cols-2 gap-4">
                        <FormField label={t("systolicLabel")}>
                          <input type="number" name="systolicMmhg" className={wideInputClasses} />
                        </FormField>
                        <FormField label={t("diastolicLabel")}>
                          <input type="number" name="diastolicMmhg" className={wideInputClasses} />
                        </FormField>
                        <FormField label={t("pulseLabel")}>
                          <input type="number" name="pulseBpm" className={wideInputClasses} />
                        </FormField>
                        <FormField label={t("weightLabel")}>
                          <input type="number" step="0.1" name="weightKg" className={wideInputClasses} />
                        </FormField>
                        <FormField label={t("temperatureLabel")}>
                          <input
                            type="number"
                            step="0.1"
                            name="temperatureF"
                            className={wideInputClasses}
                          />
                        </FormField>
                      </div>
                    </Modal>
                  </div>
                )}
              </div>
            ))}
          </Card>
        )}
      </div>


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
  );
}
