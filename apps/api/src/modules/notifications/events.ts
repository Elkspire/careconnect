import type { TaskPriority } from '@careconnect/validation';
/**
 * Domain events the booking/clinic modules emit via EventEmitter2.
 * NotificationsModule listens for these and fans them out through the
 * dispatcher — see notification-listener.service.ts.
 */

export const EVENT_APPOINTMENT_BOOKED = 'appointment.booked';
export const EVENT_APPOINTMENT_RESCHEDULED = 'appointment.rescheduled';
export const EVENT_APPOINTMENT_CANCELLED = 'appointment.cancelled';
export const EVENT_PATIENT_CHECKED_IN = 'patient.checked_in';
export const EVENT_WAITLIST_OFFERED = 'waitlist.offered';
export const EVENT_APPOINTMENT_REMINDER = 'appointment.reminder';
export const EVENT_APPOINTMENT_NO_SHOW = 'appointment.no_show';
export const EVENT_APPOINTMENT_REQUESTED = 'appointment.requested';
export const EVENT_APPOINTMENT_REQUEST_DECLINED =
  'appointment.request_declined';

interface AppointmentEventBase {
  appointmentId: string;
  patientId: string;
  practitionerId: string;
  clinicId: string;
  scheduledStart: Date;
}

export class AppointmentBookedEvent {
  constructor(public readonly appointment: AppointmentEventBase) {}
}

/** A patient asked for a slot with a doctor whose bookings the clinic accepts first. Accepting it fires AppointmentBookedEvent. */
export class AppointmentRequestedEvent {
  constructor(public readonly appointment: AppointmentEventBase) {}
}

/** The clinic declined a booking request, or its time passed before anyone accepted it (reason null). */
export class AppointmentRequestDeclinedEvent {
  constructor(
    public readonly appointment: AppointmentEventBase,
    public readonly reason: string | null,
  ) {}
}

export class AppointmentRescheduledEvent {
  constructor(
    public readonly appointment: AppointmentEventBase,
    public readonly previousStart: Date,
  ) {}
}

export class AppointmentCancelledEvent {
  constructor(
    public readonly appointment: AppointmentEventBase,
    public readonly cancelledByStaff: boolean,
  ) {}
}

export class PatientCheckedInEvent {
  constructor(
    public readonly appointment: AppointmentEventBase,
    /** Their token, "A-012" (null if the doctor has no letter here). */
    public readonly token: string | null = null,
  ) {}
}

export class WaitlistOfferedEvent {
  constructor(
    public readonly waitlistEntryId: string,
    public readonly patientId: string,
    public readonly practitionerId: string,
    public readonly clinicId: string,
    public readonly requestedDate: string,
  ) {}
}

/** window: which reminder this is — drives template choice, not timing (ReminderService already selected the right appointments). */
export class AppointmentReminderEvent {
  constructor(
    public readonly appointment: AppointmentEventBase,
    public readonly window: '24h' | '2h',
  ) {}
}

export const EVENT_APPOINTMENT_DELAYED = 'appointment.delayed';

/** The doctor is running late: the patient will be seen about `minutes` later than booked. */
export class AppointmentDelayedEvent {
  constructor(
    public readonly appointment: AppointmentEventBase,
    public readonly minutes: number,
  ) {}
}

/**
 * How the "book again" message went: out by SMS, WhatsApp or email; held for
 * quiet hours; only to their notifications in the app; or not at all (no app
 * account).
 */
export type NoShowMessage = 'sent' | 'held' | 'app_only' | 'none';

export class AppointmentNoShowEvent {
  constructor(public readonly appointment: AppointmentEventBase) {}
}

export const EVENT_STAFF_INVITED = 'staff.invited';

/** Fired after a clinic owner adds someone to their clinic's staff — tells the invitee, who otherwise has no way to find out. */
export class StaffInvitedEvent {
  constructor(
    public readonly clinicId: string,
    public readonly userId: string,
    public readonly role: string,
    public readonly invitedBy: string,
  ) {}
}

export const EVENT_PRESCRIPTION_AWAITING_COSIGN =
  'prescription.awaiting_cosign';

/** A prescription was saved by someone without "Sign without co-sign" — tells the owner it's waiting for them. */
export class PrescriptionAwaitingCosignEvent {
  constructor(
    public readonly clinicId: string,
    public readonly appointmentId: string,
    public readonly prescribedBy: string,
  ) {}
}

export const EVENT_DAY_CLOSED = 'billing.day_closed';

/** The desk closed the day: the owner gets the summary. */
export class DayClosedEvent {
  constructor(
    public readonly clinicId: string,
    public readonly closedBy: string,
    public readonly day: {
      /** YYYY-MM-DD, in Pakistan. */
      date: string;
      collected: number;
      refunded: number;
      expectedCash: number;
      countedCash: number;
      note: string | null;
    },
  ) {}
}

export const EVENT_PRESCRIPTION_RETURNED = 'prescription.returned';

/** The owner sent a prescription back instead of co-signing it: the prescriber is told. */
export class PrescriptionReturnedEvent {
  constructor(
    public readonly clinicId: string,
    public readonly appointmentId: string,
    public readonly prescribedBy: string,
  ) {}
}

export const EVENT_RED_FLAG_REPORTED = 'pre_visit.red_flag';

/** A patient picked a red-flag symptom on the pre-visit form: the visit's doctor and the owner are told. */
export class RedFlagReportedEvent {
  constructor(
    public readonly clinicId: string,
    public readonly appointmentId: string,
    public readonly practitionerId: string,
  ) {}
}

export const EVENT_TASK_ASSIGNED = 'task.assigned';

/** Someone was given a task by a colleague. Not fired for a task someone gives themself. */
export class TaskAssignedEvent {
  constructor(
    public readonly clinicId: string,
    public readonly assignedTo: string,
    public readonly assignedBy: string,
    public readonly priority: TaskPriority,
    /** YYYY-MM-DD, in Pakistan. */
    public readonly dueOn: string,
  ) {}
}
