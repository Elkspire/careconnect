import { CalendarDays } from "lucide-react";
import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { getScheduleDay, listDeskAppointments } from "@/lib/api/clinic";
import { resolveClinicStaffBySlug } from "@/lib/api/me";
import { clinicTodayIso } from "@/lib/format-time";
import { can } from "@/lib/staff-access";
import { waitingByDoctor } from "@/lib/waiting-by-doctor";
import { CheckInProvider } from "@/components/check-in/check-in-wizard";
import { DeskAppointments } from "@/components/desk/desk-appointments";
import { LiveQueue } from "@/components/live-queue";
import { addDays } from "@/lib/add-days";
import { Alert } from "@/components/ui/alert";
import { PageHeader } from "@/components/ui/page-header";
import { checkInWizardAction, emailTokenAction } from "../../../../(clinic)/actions";
import {
  markNoShowAction,
  phoneBookingAction,
  scheduleSlotsAction,
  searchSchedulePatientsAction,
  staffCancelAppointmentAction,
  staffRescheduleAction,
} from "../../../../(clinic)/schedule-actions";

/** When the page read the list: "Late" counts on from here. */
function renderedAt(): number {
  return Date.now();
}

/** The front desk's appointments, today's or tomorrow's (?day=tomorrow). */
export default async function FrontDeskAppointmentsPage(
  props: PageProps<"/[locale]/desk/[clinicSlug]/appointments">,
) {
  const [{ locale, clinicSlug }, { day }] = await Promise.all([props.params, props.searchParams]);
  const [t, staffCtx] = await Promise.all([
    getTranslations("clinic.deskAppointments"),
    resolveClinicStaffBySlug(clinicSlug),
  ]);
  if (!staffCtx) {
    notFound();
  }
  if (!can(staffCtx, "manageSchedule")) {
    const tSchedule = await getTranslations("clinic.schedule");
    return (
      <div className="max-w-xl">
        <Alert tone="warning" title={tSchedule("noAccess")} />
      </div>
    );
  }
  const clinicId = staffCtx.clinicId;
  const today = clinicTodayIso();
  const isToday = day !== "tomorrow";
  const date = isToday ? today : addDays(today, 1);
  const [appointments, schedule] = await Promise.all([
    listDeskAppointments(clinicId, date),
    getScheduleDay(clinicId, date),
  ]);

  return (
    <CheckInProvider
      appointments={isToday ? appointments.filter((a) => a.status === "booked") : []}
      waitingByDoctor={waitingByDoctor(appointments)}
      clinicName={staffCtx.clinicName}
      canRecordVitals={can(staffCtx, "editRecords")}
      action={checkInWizardAction.bind(null, locale, clinicSlug, clinicId)}
      emailAction={emailTokenAction.bind(null, clinicId)}
    >
      <PageHeader icon={CalendarDays} kicker={staffCtx.clinicName} title={t("heading")} />
      <DeskAppointments
        // Today's filter and messages don't carry over to tomorrow.
        key={date}
        appointments={appointments}
        isToday={isToday}
        today={today}
        renderedAt={renderedAt()}
        basePath={`/desk/${clinicSlug}/appointments`}
        doctors={schedule.doctors.map((d) => ({
          id: d.practitionerId,
          name: d.fullName,
          visitTypes: d.visitTypes,
        }))}
        actions={{
          phoneBooking: phoneBookingAction.bind(null, locale, clinicSlug, clinicId),
          noShow: markNoShowAction.bind(null, locale, clinicSlug, clinicId),
          cancel: staffCancelAppointmentAction.bind(null, locale, clinicSlug),
          reschedule: staffRescheduleAction.bind(null, locale, clinicSlug),
        }}
        search={searchSchedulePatientsAction.bind(null, clinicId)}
        loadSlots={scheduleSlotsAction.bind(null, clinicId)}
      />
      <LiveQueue branchId={clinicId} />
    </CheckInProvider>
  );
}
