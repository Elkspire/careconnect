import { CalendarCheck, CalendarClock, ClipboardList, FileText, Video, Wallet } from "lucide-react";
import { getTranslations } from "next-intl/server";
import { Link } from "@/i18n/navigation";
import { CALL_CLOSES_AFTER_MS, CALL_VISIT_TYPES } from "@careconnect/shared-types";
import { listMyAppointments, listMyWaitlist } from "@/lib/api/booking";
import { listFamilyMembers } from "@/lib/api/patients";
import { formatClinicDate, formatClinicDateTime, formatClinicTime } from "@/lib/format-time";
import { PRE_VISIT_STATUSES } from "@/lib/pre-visit";
import { PageHeader } from "@/components/ui/page-header";
import { Alert } from "@/components/ui/alert";
import { Card } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { FormField } from "@/components/ui/form-field";
import { Modal } from "@/components/ui/overlay";
import { StatusBadge } from "@/components/ui/status-badge";
import { formatFee } from "@/lib/format-fee";
import { Tabs } from "@/components/ui/tabs";
import {
  cancelAppointmentAction,
  leaveWaitlistAction,
  rescheduleAppointmentAction,
} from "../../actions";
import { SubmitButton } from "@/components/ui/submit-button";

const REVIEWABLE_STATUSES = ["checked_in", "completed"];
const UPCOMING_STATUSES = ["awaiting_payment", "requested", "booked", "checked_in"];
/** The API's reason when a held slot wasn't paid for in time. */
const NOT_PAID_IN_TIME = "Not paid in time";
/** A video or audio visit's call can be joined from the app while it's on. */
const CALL_STATUSES = ["booked", "checked_in"];
const ACTIVE_WAITLIST_STATUSES = ["waiting", "offered"];
const TABS = ["upcoming", "past", "waitlist"] as const;

const secondaryButtonClasses =
  "tap-target rounded-md border border-border px-3 py-1.5 text-sm font-medium text-text transition hover:border-danger-fg hover:text-danger-fg";

/**
 * A video or audio visit is over once its doctor ends the call, or its
 * call window closes. Nobody checks it in at a desk, so its status stays
 * "booked". A plain helper, not a component, for the impure Date.now().
 */
function callOver(a: {
  visitType: string;
  status: string;
  scheduledEnd: string;
  callEndedAt: string | null;
}): boolean {
  return (
    (CALL_VISIT_TYPES as readonly string[]).includes(a.visitType) &&
    CALL_STATUSES.includes(a.status) &&
    (a.callEndedAt !== null || Date.parse(a.scheduledEnd) + CALL_CLOSES_AFTER_MS < Date.now())
  );
}

export default async function AppointmentsPage(
  props: PageProps<"/[locale]/patient/appointments">,
) {
  const { locale } = await props.params;
  const { tab: tabParam, requested, booked } = await props.searchParams;
  const tab = TABS.find((x) => x === tabParam) ?? "upcoming";
  const [t, tPre, tVisit, tMethod, appointments, waitlistEntries, familyMembers] = await Promise.all([
    getTranslations("patient"),
    getTranslations("preVisit"),
    getTranslations("visitTypes"),
    getTranslations("billing.methods"),
    listMyAppointments(),
    listMyWaitlist(),
    listFamilyMembers(),
  ]);
  const familyMemberNameById = new Map(familyMembers.map((m) => [m.id, m.fullName]));
  const rescheduleAction = rescheduleAppointmentAction.bind(null, locale);
  const cancelAction = cancelAppointmentAction.bind(null, locale);
  const leaveWaitlist = leaveWaitlistAction.bind(null, locale);

  // Video and audio visits whose call is over: past, though still "booked".
  const callsOver = new Set(appointments.filter(callOver).map((a) => a.id));
  const upcoming = appointments.filter((a) => UPCOMING_STATUSES.includes(a.status) && !callsOver.has(a.id));
  const past = appointments.filter((a) => !UPCOMING_STATUSES.includes(a.status) || callsOver.has(a.id));
  const activeWaitlistEntries = waitlistEntries.filter((e) =>
    ACTIVE_WAITLIST_STATUSES.includes(e.status),
  );
  // Just booked: offer the pre-visit form until it's sent.
  const justBooked = upcoming.find((a) => a.id === booked);
  const shown = tab === "past" ? past : upcoming;
  const subjectName = (entry: { subjectType: string; familyMemberId: string | null }) =>
    entry.subjectType === "family_member"
      ? ((entry.familyMemberId && familyMemberNameById.get(entry.familyMemberId)) ??
        t("forFamilyMember"))
      : t("forSelf");

  return (
    <div>
      <PageHeader icon={CalendarCheck} kicker="CareConnect" title={t("appointmentsHeading")} />
      {(justBooked || requested === "1") && (
        <div className="mb-4">
          <Alert
            tone={requested === "1" ? "info" : "success"}
            title={requested === "1" ? t("requestSentTitle") : t("bookingConfirmed")}
            description={
              <>
                {requested === "1" && <p>{t("requestSentBody")}</p>}
                {justBooked && !justBooked.preVisitSentAt && (
                  <>
                    <p>{tPre("offer")}</p>
                    <Link
                      href={`/patient/appointments/${justBooked.id}/form`}
                      className="tap-target mt-2 inline-flex items-center gap-2 rounded-md bg-primary-700 px-4 py-2 text-sm font-semibold text-text-on-primary no-underline transition hover:bg-primary-800"
                    >
                      <ClipboardList aria-hidden className="size-4" />
                      {tPre("fill")}
                    </Link>
                  </>
                )}
              </>
            }
          />
        </div>
      )}

      <Tabs
        label={t("appointmentsHeading")}
        active={tab}
        items={[
          { key: "upcoming", label: t("tabUpcoming"), count: upcoming.length, href: "/patient/appointments" },
          { key: "past", label: t("tabPast"), count: past.length, href: "/patient/appointments?tab=past" },
          {
            key: "waitlist",
            label: t("myWaitlistHeading"),
            count: activeWaitlistEntries.length,
            href: "/patient/appointments?tab=waitlist",
          },
        ]}
      />

      {tab !== "waitlist" &&
        (shown.length === 0 ? (
          <EmptyState icon={CalendarCheck} title={t("noAppointments")} />
        ) : (
          <ul className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
            {shown.map((appt) => (
              <li key={appt.id}>
                <Card className="flex h-full flex-col gap-2">
                  <div className="flex items-start justify-between gap-2">
                    <b className="font-semibold text-text">
                      {formatClinicDateTime(appt.scheduledStart, locale)}
                    </b>
                    <StatusBadge
                      kind="appointment"
                      status={callsOver.has(appt.id) ? "completed" : appt.status}
                      label={
                        callsOver.has(appt.id)
                          ? t("callEnded")
                          : t(`status.${appt.status}` as "status.booked")
                      }
                    />
                  </div>
                  <p className="text-sm text-text-muted">{appt.practitionerFullName}</p>
                  <p className="flex flex-wrap items-center gap-x-2 text-xs text-text-muted">
                    <span className="rounded-full bg-primary-50 px-2 py-0.5 font-semibold text-primary-800">
                      {tVisit(appt.visitType)}
                    </span>
                    {appt.fee !== null && (
                      <span>{t("feeQuoted", { fee: formatFee(appt.fee, locale) })}</span>
                    )}
                  </p>
                  {appt.visitType === "home" && appt.visitAddress && (
                    <p className="text-xs text-text-muted">
                      {t("visitAt", { address: appt.visitAddress })}
                    </p>
                  )}
                  <p className="text-xs text-text-faint">{subjectName(appt)}</p>
                  {appt.status === "requested" && (
                    <p className="text-xs text-warning-fg">{t("awaitingConfirmation")}</p>
                  )}
                  {appt.status === "cancelled" && appt.cancellationReason === NOT_PAID_IN_TIME && (
                    <p className="text-xs text-warning-fg">{t("notPaidInTime")}</p>
                  )}
                  {appt.prepaidAmount !== null && appt.prepaidMethod && (
                    <p className="text-xs text-text-muted" data-testid="prepaid">
                      {appt.prepaidRefund === "refunded"
                        ? t("prepaidRefunded", { amount: formatFee(appt.prepaidAmount, locale), method: tMethod(appt.prepaidMethod) })
                        : appt.prepaidRefund === "due"
                          ? t("prepaidRefunding", { amount: formatFee(appt.prepaidAmount, locale), method: tMethod(appt.prepaidMethod) })
                          : t("prepaid", { amount: formatFee(appt.prepaidAmount, locale), method: tMethod(appt.prepaidMethod) })}
                    </p>
                  )}

                  {appt.status === "awaiting_payment" && appt.paymentDueAt && (
                    <div className="mt-auto flex flex-col gap-2 border-t border-border pt-3">
                      <p className="text-xs text-warning-fg">
                        {t("payToBook", { time: formatClinicTime(appt.paymentDueAt, locale) })}
                      </p>
                      <div className="flex flex-wrap items-start gap-3">
                        <Link
                          href={`/patient/appointments/${appt.id}/pay`}
                          className="tap-target inline-flex items-center gap-2 rounded-md bg-primary-700 px-4 py-2 text-sm font-semibold text-text-on-primary no-underline transition hover:bg-primary-800"
                        >
                          <Wallet aria-hidden className="size-4" />
                          {t("payNow")}
                        </Link>
                        <div>
                          <Modal
                            trigger={t("releaseSlot")}
                            triggerVariant="danger"
                            title={t("releaseSlotTitle")}
                            description={`${appt.practitionerFullName} · ${formatClinicDateTime(appt.scheduledStart, locale)}`}
                            formAction={cancelAction}
                            submitLabel={t("releaseSlot")}
                            submitTone="danger"
                          >
                            <input type="hidden" name="appointmentId" value={appt.id} />
                            <p className="text-sm text-text-muted">{t("releaseSlotBody")}</p>
                          </Modal>
                        </div>
                      </div>
                    </div>
                  )}

                  {(CALL_VISIT_TYPES as readonly string[]).includes(appt.visitType) &&
                    CALL_STATUSES.includes(appt.status) &&
                    !callsOver.has(appt.id) && (
                      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                        <Link
                          href={`/patient/appointments/${appt.id}/call`}
                          className="tap-target inline-flex items-center gap-2 rounded-md bg-primary-700 px-3 py-1.5 text-sm font-semibold text-text-on-primary no-underline transition hover:bg-primary-800"
                        >
                          <Video aria-hidden className="size-4" />
                          {t("joinCall")}
                        </Link>
                        <span className="text-xs text-text-muted">{t("joinCallHint")}</span>
                      </div>
                    )}

                  {PRE_VISIT_STATUSES.includes(appt.status) && (
                    <Link
                      href={`/patient/appointments/${appt.id}/form`}
                      className="inline-flex w-fit items-center gap-1.5 text-sm font-semibold text-primary-700"
                    >
                      <ClipboardList aria-hidden className="size-4" />
                      {appt.preVisitSentAt ? tPre("sentChange") : tPre("fill")}
                    </Link>
                  )}

                  {appt.summarySentAt ? (
                    <Link
                      href={`/patient/visits/${appt.id}`}
                      className="inline-flex w-fit items-center gap-1.5 text-sm font-semibold text-primary-700"
                    >
                      <FileText aria-hidden className="size-4" />
                      {t("visitSummaryLink")}
                    </Link>
                  ) : (
                    callsOver.has(appt.id) && (
                      <p className="text-xs text-text-muted">{t("summaryPending")}</p>
                    )
                  )}

                  {(REVIEWABLE_STATUSES.includes(appt.status) || callsOver.has(appt.id)) && (
                    <Link
                      href={`/practitioners/${appt.practitionerSlug}#review-form`}
                      className="tap-target mt-1 inline-flex w-fit items-center rounded-md border border-border px-3 py-1.5 text-sm font-medium text-text no-underline transition hover:border-primary-500 hover:text-primary-700"
                    >
                      {t("leaveReview")}
                    </Link>
                  )}

                  {appt.status === "requested" && (
                    <div className="mt-auto border-t border-border pt-3">
                      <Modal
                        trigger={t("withdrawRequest")}
                        triggerVariant="danger"
                        title={t("withdrawRequestTitle")}
                        description={`${appt.practitionerFullName} · ${formatClinicDateTime(appt.scheduledStart, locale)}`}
                        formAction={cancelAction}
                        submitLabel={t("withdrawRequest")}
                        submitTone="danger"
                      >
                        <input type="hidden" name="appointmentId" value={appt.id} />
                        <p className="text-sm text-text-muted">{t("withdrawRequestBody")}</p>
                      </Modal>
                    </div>
                  )}

                  {appt.status === "booked" && !callsOver.has(appt.id) && (
                    <div className="mt-auto flex flex-wrap items-start gap-3 border-t border-border pt-3">
                      <div>
                        <Modal
                          trigger={t("reschedule")}
                          title={t("reschedule")}
                          description={`${appt.practitionerFullName} · ${formatClinicDateTime(appt.scheduledStart, locale)}`}
                          formAction={rescheduleAction}
                          submitLabel={t("reschedule")}
                        >
                          <input type="hidden" name="appointmentId" value={appt.id} />
                          <FormField label={t("newTimeLabelPkt")}>
                            <input
                              type="datetime-local"
                              name="scheduledStart"
                              required
                              className="tap-target w-full rounded-md border border-border-strong px-3 py-2 text-sm text-text focus:border-primary-600 focus:outline-2 focus:outline-offset-1 focus:outline-primary-600"
                            />
                          </FormField>
                        </Modal>
                      </div>
                      <div>
                        <Modal
                          trigger={t("cancel")}
                          triggerVariant="danger"
                          title={t("cancelConfirmTitle")}
                          description={`${appt.practitionerFullName} · ${formatClinicDateTime(appt.scheduledStart, locale)}`}
                          formAction={cancelAction}
                          submitLabel={t("cancelAppointment")}
                          submitTone="danger"
                        >
                          <input type="hidden" name="appointmentId" value={appt.id} />
                          <p className="text-sm text-text-muted">{t("cancelConfirmBody")}</p>
                          {appt.prepaidAmount !== null && appt.prepaidMethod && (
                            <p className="mt-2 text-sm text-text-muted">
                              {t("cancelRefundNote", { amount: formatFee(appt.prepaidAmount, locale), method: tMethod(appt.prepaidMethod) })}
                            </p>
                          )}
                        </Modal>
                      </div>
                    </div>
                  )}
                </Card>
              </li>
            ))}
          </ul>
        ))}

      {tab === "waitlist" &&
        (activeWaitlistEntries.length === 0 ? (
          <EmptyState icon={CalendarClock} title={t("noWaitlistEntries")} />
        ) : (
          <ul className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
            {activeWaitlistEntries.map((entry) => (
              <li key={entry.id}>
                <Card className="flex h-full flex-col gap-2">
                  <div className="flex items-start justify-between gap-2">
                    <b className="flex items-center gap-1.5 font-semibold text-text">
                      <CalendarClock aria-hidden className="size-4 text-text-muted" />
                      {formatClinicDate(entry.requestedDate, locale)}
                    </b>
                    <StatusBadge
                      kind="waitlist"
                      status={entry.status}
                      label={t(`waitlistStatus.${entry.status}` as "waitlistStatus.waiting")}
                    />
                  </div>
                  <p className="text-sm text-text-muted">{entry.practitionerFullName}</p>
                  <p className="text-xs text-text-faint">{entry.clinicName}</p>
                  <p className="text-xs text-text-faint">{subjectName(entry)}</p>
                  <form action={leaveWaitlist} className="mt-auto border-t border-border pt-3">
                    <input type="hidden" name="waitlistEntryId" value={entry.id} />
                    <SubmitButton className={secondaryButtonClasses}>{t("leaveWaitlist")}</SubmitButton>
                  </form>
                </Card>
              </li>
            ))}
          </ul>
        ))}
    </div>
  );
}
