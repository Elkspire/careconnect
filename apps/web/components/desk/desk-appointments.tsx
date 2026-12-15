"use client";

import { CalendarDays, CheckCircle2, Phone, TriangleAlert } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { useEffect, useState } from "react";
import type { PhoneBookingResult } from "@/app/[locale]/(clinic)/schedule-actions";
import { Link } from "@/i18n/navigation";
import type { TodayAppointment } from "@/lib/api/clinic";
import type { FormResult } from "@/lib/form-result";
import { formatClinicTime } from "@/lib/format-time";
import { CheckInButton } from "@/components/check-in/check-in-wizard";
import {
  DaySlotPicker,
  inputClasses,
  type LoadSlots,
  type PatientMatch,
} from "@/components/schedule/schedule-modals";
import { Badge, type BadgeTone } from "@/components/ui/badge";
import { EmptyState } from "@/components/ui/empty-state";
import { FormField } from "@/components/ui/form-field";
import { Modal } from "@/components/ui/overlay";
import { statusTone } from "@/components/ui/status-badge";
import { PhoneBookingModal, type DeskDoctor } from "./phone-booking-modal";

type FormActionFn = (formData: FormData) => Promise<FormResult>;
type Filter = "all" | "booked" | "arrived" | "no_show";
type Dialog = { kind: "noShow" | "cancel" | "reschedule"; row: TodayAppointment };

const LATE_AFTER_MS = 10 * 60_000;

const FILTERS: Record<Filter, (a: TodayAppointment) => boolean> = {
  all: () => true,
  booked: (a) => a.status === "booked",
  arrived: (a) => a.status === "checked_in" || a.status === "completed",
  no_show: (a) => a.status === "no_show",
};

const pill = (on: boolean) =>
  `tap-target inline-flex items-center gap-1.5 rounded-full px-4 py-1.5 text-sm font-semibold no-underline transition ${
    on
      ? "bg-primary-700 text-text-on-primary hover:bg-primary-800"
      : "border border-border-strong bg-surface text-text hover:bg-surface-muted"
  }`;
const rowButton =
  "tap-target inline-flex items-center justify-center rounded-md border border-border-strong bg-surface px-3 py-1.5 text-xs font-semibold text-text transition hover:bg-surface-muted";
const rowPrimary =
  "tap-target inline-flex items-center justify-center rounded-md bg-primary-700 px-3 py-1.5 text-xs font-semibold text-text-on-primary transition hover:bg-primary-800";

/** Doctor, reason and type: their own columns on a wide screen, a line under the patient on a tablet. */
const wideOnly = "hidden min-[1400px]:table-cell";

/**
 * The plan's front desk Appointments: today's or tomorrow's list with what
 * the desk does to each, and Phone booking. The dialogs sit here, not in the
 * rows: a row changes once its visit does, and would take its dialog and the
 * result message with it.
 */
export function DeskAppointments({
  appointments,
  isToday,
  today,
  renderedAt,
  basePath,
  doctors,
  actions,
  search,
  loadSlots,
}: {
  appointments: TodayAppointment[];
  isToday: boolean;
  /** YYYY-MM-DD, PKT. */
  today: string;
  /** When the server read the list: who's late counts on from here. */
  renderedAt: number;
  basePath: string;
  doctors: DeskDoctor[];
  actions: {
    phoneBooking: (formData: FormData) => Promise<PhoneBookingResult>;
    noShow: FormActionFn;
    cancel: FormActionFn;
    reschedule: FormActionFn;
  };
  search: (query: string) => Promise<PatientMatch[]>;
  loadSlots: LoadSlots;
}) {
  const t = useTranslations("clinic.deskAppointments");
  const tSchedule = useTranslations("clinic.schedule");
  const tQueue = useTranslations("clinic.queue");
  const tTypes = useTranslations("visitTypes");
  const locale = useLocale();
  const [filter, setFilter] = useState<Filter>("all");
  const [notice, setNotice] = useState<FormResult>();
  const [dialog, setDialog] = useState<Dialog>();
  const [booking, setBooking] = useState<{ open: boolean; count: number; row?: TodayAppointment }>({
    open: false,
    count: 0,
  });
  const [tick, setTick] = useState(renderedAt);
  const now = Math.max(tick, renderedAt);
  useEffect(() => {
    const timer = setInterval(() => setTick(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);

  const show = (next: Dialog) => {
    setNotice(undefined);
    setDialog(next);
  };
  const openBooking = (row?: TodayAppointment) => {
    setNotice(undefined);
    setBooking((b) => ({ open: true, count: b.count + 1, row }));
  };
  /** An error stays in the dialog; anything else is shown above the list. */
  const withNotice = (action: FormActionFn) => async (formData: FormData) => {
    const result = await action(formData);
    if (result.status === "error") return result;
    setNotice(result);
  };

  const shown = appointments.filter(FILTERS[isToday ? filter : "all"]);

  const statusOf = (a: TodayAppointment): { label: string; tone: BadgeTone } => {
    if (a.status === "booked" && isToday) {
      return now - Date.parse(a.scheduledStart) > LATE_AFTER_MS
        ? { label: t("late"), tone: "red" }
        : { label: t("filters.booked"), tone: "gray" };
    }
    if (a.status === "checked_in" && a.visitStage) {
      return { label: tQueue(`stages.${a.visitStage}`), tone: "teal" };
    }
    return { label: tSchedule(`status.${a.status}` as "status.booked"), tone: statusTone("appointment", a.status) };
  };

  return (
    <div>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <Link href={basePath} aria-current={isToday ? "page" : undefined} className={pill(isToday)}>
            {t("today")}
          </Link>
          <Link href={`${basePath}?day=tomorrow`} aria-current={isToday ? undefined : "page"} className={pill(!isToday)}>
            {t("tomorrow")}
          </Link>
          {isToday && (
            <div role="group" aria-label={t("show")} className="flex flex-wrap gap-2 border-border sm:border-s sm:ps-3">
              {(Object.keys(FILTERS) as Filter[]).map((f) => (
                <button key={f} type="button" aria-pressed={filter === f} onClick={() => setFilter(f)} className={pill(filter === f)}>
                  {t(`filters.${f}`)}
                  <span className="text-xs tabular-nums opacity-80">{appointments.filter(FILTERS[f]).length}</span>
                </button>
              ))}
            </div>
          )}
        </div>
        {doctors.length > 0 && (
          <button
            type="button"
            onClick={() => openBooking()}
            className="tap-target inline-flex items-center justify-center gap-2 rounded-md bg-primary-700 px-4 py-2 text-sm font-semibold text-text-on-primary transition hover:bg-primary-800"
          >
            <Phone aria-hidden className="size-4" />
            {t("phone.title")}
          </button>
        )}
      </div>

      <div role="status">
        {notice && (
          <p
            className={`mb-4 flex items-start gap-2 rounded-md px-3 py-2.5 text-sm font-medium ${
              notice.status === "warning" ? "bg-warning-bg text-warning-fg" : "bg-success-bg text-success-fg"
            }`}
          >
            {notice.status === "warning" ? (
              <TriangleAlert aria-hidden className="mt-0.5 size-4 shrink-0" />
            ) : (
              <CheckCircle2 aria-hidden className="mt-0.5 size-4 shrink-0" />
            )}
            {notice.message}
          </p>
        )}
      </div>

      {shown.length === 0 ? (
        <EmptyState icon={CalendarDays} title={t("empty")} />
      ) : (
        <div className="overflow-x-auto rounded-lg border border-border bg-surface shadow-sm">
          <table className="w-full text-sm">
            <thead className="bg-table-head text-xs font-semibold text-text-muted">
              <tr>
                {(["time", "patient", "doctor", "reason"] as const).map((c) => (
                  <th key={c} scope="col" className={`px-4 py-2.5 text-start ${c === "doctor" || c === "reason" ? wideOnly : ""}`}>
                    {tSchedule(`columns.${c}`)}
                  </th>
                ))}
                <th scope="col" className={`px-4 py-2.5 text-start ${wideOnly}`}>{t("phone.type")}</th>
                <th scope="col" className="px-4 py-2.5 text-start">{tSchedule("columns.status")}</th>
                <th scope="col" className="px-4 py-2.5 text-end">{t("actions")}</th>
              </tr>
            </thead>
            <tbody>
              {shown.map((a) => {
                const status = statusOf(a);
                const started = Date.parse(a.scheduledStart) < now;
                return (
                  <tr key={a.appointmentId} data-appointment={a.appointmentId} className="border-t border-table-line hover:bg-table-hover">
                    <td className="whitespace-nowrap px-4 py-3 font-semibold text-text">
                      <bdi dir="ltr">{formatClinicTime(a.scheduledStart, locale)}</bdi>
                    </td>
                    <td className="px-4 py-3">
                      <b className="block font-semibold text-text">{a.patientFullName}</b>
                      <span className="block whitespace-nowrap text-xs text-text-muted">
                        {a.patientMrn}
                        {a.patientPhone && (
                          <>
                            {" · "}
                            <bdi dir="ltr">{a.patientPhone}</bdi>
                          </>
                        )}
                      </span>
                      <span className="mt-0.5 block text-xs text-text-muted min-[1400px]:hidden">
                        {[a.practitionerFullName, tTypes(a.visitType), a.reason].filter(Boolean).join(" · ")}
                      </span>
                    </td>
                    <td className={`px-4 py-3 text-text-muted ${wideOnly}`}>{a.practitionerFullName}</td>
                    <td className={`max-w-56 truncate px-4 py-3 text-text-muted ${wideOnly}`}>{a.reason ?? "—"}</td>
                    <td className={`px-4 py-3 ${wideOnly}`}>
                      <Badge tone={a.visitType === "in_clinic" ? "gray" : "purple"}>{tTypes(a.visitType)}</Badge>
                    </td>
                    <td className="px-4 py-3 lg:whitespace-nowrap">
                      <Badge tone={status.tone} dot>
                        {status.label}
                      </Badge>
                      {a.token && FILTERS.arrived(a) && (
                        <b className="ms-2 text-xs tabular-nums text-primary-700">
                          <bdi dir="ltr">{a.token}</bdi>
                        </b>
                      )}
                    </td>
                    <td className="px-4 py-3">
                      <div className="flex flex-wrap justify-end gap-2 whitespace-nowrap lg:flex-nowrap">
                        {a.status === "booked" && isToday && (
                          <CheckInButton appointmentId={a.appointmentId} className={rowPrimary}>
                            {tSchedule("checkIn")}
                          </CheckInButton>
                        )}
                        {a.status === "booked" && isToday && started && (
                          <button type="button" className={rowButton} onClick={() => show({ kind: "noShow", row: a })}>
                            {t("noShow.button")}
                          </button>
                        )}
                        {a.status === "booked" && !started && (
                          <button type="button" className={rowButton} onClick={() => show({ kind: "reschedule", row: a })}>
                            {tSchedule("reschedule")}
                          </button>
                        )}
                        {(a.status === "booked" || a.status === "checked_in") && (
                          <button type="button" className={rowButton} onClick={() => show({ kind: "cancel", row: a })}>
                            {t("cancel")}
                          </button>
                        )}
                        {a.status === "no_show" && doctors.length > 0 && (
                          <button type="button" className={rowButton} onClick={() => openBooking(a)}>
                            {t("bookAgain")}
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      <p className="mt-3 text-xs text-text-muted">{t(isToday ? "noShowNote" : "reminderNote")}</p>

      <PhoneBookingModal
        key={booking.count}
        open={booking.open}
        onClose={() => setBooking((b) => ({ ...b, open: false }))}
        onBooked={setNotice}
        doctors={doctors}
        startPatient={booking.row && matchFrom(booking.row)}
        startDoctorId={booking.row?.practitionerId}
        startVisitType={booking.row?.visitType}
        today={today}
        action={actions.phoneBooking}
        search={search}
        loadSlots={loadSlots}
      />
      {dialog && (
        <RowDialog
          // A fresh dialog each time, without the last one's error.
          key={`${dialog.kind}:${dialog.row.appointmentId}`}
          dialog={dialog}
          onClose={() => setDialog(undefined)}
          action={withNotice(actions[dialog.kind])}
          today={today}
          loadSlots={loadSlots}
        />
      )}
    </div>
  );
}

function RowDialog({
  dialog: { kind, row },
  onClose,
  action,
  today,
  loadSlots,
}: {
  dialog: Dialog;
  onClose: () => void;
  action: (formData: FormData) => Promise<FormResult | void>;
  today: string;
  loadSlots: LoadSlots;
}) {
  const t = useTranslations("clinic.deskAppointments");
  const tSchedule = useTranslations("clinic.schedule");
  const locale = useLocale();
  const name = row.patientFullName;
  const title = {
    noShow: t("noShow.title", { name }),
    cancel: tSchedule("cancelTitle", { name }),
    reschedule: tSchedule("rescheduleTitle", { name }),
  }[kind];
  const submitLabel = {
    noShow: t("noShow.submit"),
    cancel: tSchedule("cancelAppointment"),
    reschedule: tSchedule("confirmNewTime"),
  }[kind];

  return (
    <Modal
      open
      onClose={onClose}
      title={title}
      description={`${row.practitionerFullName} · ${formatClinicTime(row.scheduledStart, locale)}`}
      formAction={action}
      submitLabel={submitLabel}
      submitTone={kind === "reschedule" ? "primary" : "danger"}
    >
      <input type="hidden" name="appointmentId" value={row.appointmentId} />
      {kind === "noShow" && (
        <p className="text-sm text-text">{t(row.patientHasAccount ? "noShow.body" : "noShow.bodyNoAccount")}</p>
      )}
      {kind === "cancel" && (
        <>
          <p className="mb-3 text-sm text-text-muted">{tSchedule("cancelBody")}</p>
          {row.status === "checked_in" && row.collectPayment === "advance" && (
            <p className="mb-3 rounded-md bg-info-bg px-3 py-2 text-sm text-info-fg">{t("cancelRefund")}</p>
          )}
          <FormField label={tSchedule("cancelReasonLabel")}>
            <input type="text" name="reason" maxLength={300} className={inputClasses} />
          </FormField>
        </>
      )}
      {kind === "reschedule" && (
        <DaySlotPicker
          practitionerId={row.practitionerId}
          visitType={row.visitType}
          fromDate={today}
          locale={locale}
          loadSlots={loadSlots}
        />
      )}
    </Modal>
  );
}

function matchFrom(a: TodayAppointment): PatientMatch {
  return {
    patientId: a.patientId,
    familyMemberId: a.familyMemberId,
    fullName: a.patientFullName,
    guardianFullName: null,
    mrn: a.patientMrn,
    phone: a.patientPhone,
    email: a.patientEmail,
  };
}
