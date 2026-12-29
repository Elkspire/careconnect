import { toNotificationLocale, type NotificationLocale } from './templates';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { OnEvent } from '@nestjs/event-emitter';
import { and, eq, or, sql } from 'drizzle-orm';
import { DRIZZLE, type Database } from '../../common/database/database.module';
import {
  appointments,
  authUsers,
  clinicStaff,
  clinics,
  familyMembers,
  patients,
  practitioners,
} from '../../common/database/schema';
import { staffNameAt } from '../../common/database/staff-name';
import {
  AppointmentBookedEvent,
  AppointmentCancelledEvent,
  AppointmentDelayedEvent,
  AppointmentNoShowEvent,
  AppointmentReminderEvent,
  AppointmentRequestDeclinedEvent,
  AppointmentRequestedEvent,
  AppointmentRescheduledEvent,
  DayClosedEvent,
  EVENT_APPOINTMENT_BOOKED,
  EVENT_APPOINTMENT_REQUEST_DECLINED,
  EVENT_APPOINTMENT_REQUESTED,
  EVENT_APPOINTMENT_CANCELLED,
  EVENT_APPOINTMENT_DELAYED,
  EVENT_APPOINTMENT_NO_SHOW,
  EVENT_APPOINTMENT_REMINDER,
  EVENT_APPOINTMENT_RESCHEDULED,
  EVENT_PATIENT_CHECKED_IN,
  EVENT_WAITLIST_OFFERED,
  EVENT_STAFF_INVITED,
  EVENT_PRESCRIPTION_AWAITING_COSIGN,
  EVENT_DAY_CLOSED,
  type NoShowMessage,
  PatientCheckedInEvent,
  EVENT_PRESCRIPTION_RETURNED,
  EVENT_RED_FLAG_REPORTED,
  EVENT_TASK_ASSIGNED,
  PrescriptionAwaitingCosignEvent,
  PrescriptionReturnedEvent,
  RedFlagReportedEvent,
  StaffInvitedEvent,
  TaskAssignedEvent,
  WaitlistOfferedEvent,
} from './events';
import { NotificationDispatcher } from './notification-dispatcher.service';

export function formatWhen(date: Date): string {
  return date.toLocaleString('en-GB', {
    timeZone: 'Asia/Karachi',
    dateStyle: 'medium',
    timeStyle: 'short',
  });
}

/** "4:20 PM": the day goes without saying in a same-day message. */
export function formatTime(date: Date): string {
  return date.toLocaleTimeString('en-GB', {
    timeZone: 'Asia/Karachi',
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
  });
}

interface AppointmentContext {
  patientId: string;
  /** Contact mobile (SMS, WhatsApp). */
  patientPhone: string | undefined;
  /** Sign-in email. */
  patientEmail: string | undefined;
  patientLocale: NotificationLocale;
  practitionerName: string;
  practitionerUserId: string;
  practitionerEmail: string | undefined;
  practitionerLocale: NotificationLocale;
  clinicName: string;
  /** Where the patient books this doctor at this branch (no language prefix). */
  bookPath: string;
}

@Injectable()
export class NotificationListenerService {
  private readonly logger = new Logger(NotificationListenerService.name);

  constructor(
    @Inject(DRIZZLE) private readonly db: Database,
    private readonly dispatcher: NotificationDispatcher,
    private readonly config: ConfigService,
  ) {}

  @OnEvent(EVENT_APPOINTMENT_BOOKED)
  async onBooked(event: AppointmentBookedEvent): Promise<void> {
    const ctx = await this.loadContext(event.appointment);
    if (!ctx) return;
    await this.dispatcher.dispatch({
      eventType: EVENT_APPOINTMENT_BOOKED,
      templateKey: 'appointment_booked',
      recipient: {
        userId: ctx.patientId,
        phone: ctx.patientPhone,
        email: ctx.patientEmail,
      },
      payload: {
        practitionerName: ctx.practitionerName,
        clinicName: ctx.clinicName,
        when: formatWhen(event.appointment.scheduledStart),
      },
      locale: ctx.patientLocale,
      relatedAppointmentId: event.appointment.appointmentId,
      clinicId: event.appointment.clinicId,
    });
  }

  @OnEvent(EVENT_APPOINTMENT_REQUESTED)
  async onRequested(event: AppointmentRequestedEvent): Promise<void> {
    const ctx = await this.loadContext(event.appointment);
    if (!ctx) return;
    await this.dispatcher.dispatch({
      eventType: EVENT_APPOINTMENT_REQUESTED,
      templateKey: 'appointment_requested',
      recipient: {
        userId: ctx.patientId,
        phone: ctx.patientPhone,
        email: ctx.patientEmail,
      },
      payload: {
        practitionerName: ctx.practitionerName,
        clinicName: ctx.clinicName,
        when: formatWhen(event.appointment.scheduledStart),
      },
      locale: ctx.patientLocale,
      relatedAppointmentId: event.appointment.appointmentId,
      clinicId: event.appointment.clinicId,
    });
  }

  @OnEvent(EVENT_APPOINTMENT_REQUEST_DECLINED)
  async onRequestDeclined(
    event: AppointmentRequestDeclinedEvent,
  ): Promise<void> {
    const ctx = await this.loadContext(event.appointment);
    if (!ctx) return;
    await this.dispatcher.dispatch({
      eventType: EVENT_APPOINTMENT_REQUEST_DECLINED,
      templateKey: 'appointment_request_declined',
      recipient: {
        userId: ctx.patientId,
        phone: ctx.patientPhone,
        email: ctx.patientEmail,
      },
      payload: {
        practitionerName: ctx.practitionerName,
        clinicName: ctx.clinicName,
        when: formatWhen(event.appointment.scheduledStart),
        reason: event.reason ?? '',
      },
      locale: ctx.patientLocale,
      relatedAppointmentId: event.appointment.appointmentId,
      clinicId: event.appointment.clinicId,
    });
  }

  @OnEvent(EVENT_APPOINTMENT_RESCHEDULED)
  async onRescheduled(event: AppointmentRescheduledEvent): Promise<void> {
    const ctx = await this.loadContext(event.appointment);
    if (!ctx) return;
    await this.dispatcher.dispatch({
      eventType: EVENT_APPOINTMENT_RESCHEDULED,
      templateKey: 'appointment_rescheduled',
      recipient: {
        userId: ctx.patientId,
        phone: ctx.patientPhone,
        email: ctx.patientEmail,
      },
      payload: {
        practitionerName: ctx.practitionerName,
        when: formatWhen(event.appointment.scheduledStart),
      },
      locale: ctx.patientLocale,
      relatedAppointmentId: event.appointment.appointmentId,
      clinicId: event.appointment.clinicId,
    });
  }

  @OnEvent(EVENT_APPOINTMENT_CANCELLED)
  async onCancelled(event: AppointmentCancelledEvent): Promise<void> {
    const ctx = await this.loadContext(event.appointment);
    if (!ctx) return;
    await this.dispatcher.dispatch({
      eventType: EVENT_APPOINTMENT_CANCELLED,
      templateKey: event.cancelledByStaff
        ? 'appointment_cancelled_by_clinic'
        : 'appointment_cancelled_by_patient',
      recipient: {
        userId: ctx.patientId,
        phone: ctx.patientPhone,
        email: ctx.patientEmail,
      },
      payload: {
        practitionerName: ctx.practitionerName,
        clinicName: ctx.clinicName,
        when: formatWhen(event.appointment.scheduledStart),
      },
      locale: ctx.patientLocale,
      relatedAppointmentId: event.appointment.appointmentId,
      clinicId: event.appointment.clinicId,
    });
  }

  @OnEvent(EVENT_APPOINTMENT_REMINDER)
  async onReminder(event: AppointmentReminderEvent): Promise<void> {
    const ctx = await this.loadContext(event.appointment);
    if (!ctx) return;
    await this.dispatcher.dispatch({
      eventType: `${EVENT_APPOINTMENT_REMINDER}.${event.window}`,
      templateKey:
        event.window === '24h'
          ? 'appointment_reminder_24h'
          : 'appointment_reminder_2h',
      recipient: {
        userId: ctx.patientId,
        phone: ctx.patientPhone,
        email: ctx.patientEmail,
      },
      payload: {
        practitionerName: ctx.practitionerName,
        when: formatWhen(event.appointment.scheduledStart),
      },
      locale: ctx.patientLocale,
      relatedAppointmentId: event.appointment.appointmentId,
      clinicId: event.appointment.clinicId,
      bypassQuietHours: event.window === '2h',
    });
  }

  /**
   * The desk's "running late" email (and in-app notice; no SMS or WhatsApp).
   * Sent at once whatever the quiet hours: it's about today's visit, and only
   * worth anything now. Returns whether the email went.
   */
  @OnEvent(EVENT_APPOINTMENT_DELAYED)
  async onDelayed(event: AppointmentDelayedEvent): Promise<boolean> {
    const ctx = await this.loadContext(event.appointment);
    if (!ctx) return false;
    const results = await this.dispatcher.dispatch({
      eventType: EVENT_APPOINTMENT_DELAYED,
      templateKey: 'appointment_delayed',
      recipient: {
        userId: ctx.patientId,
        phone: ctx.patientPhone,
        email: ctx.patientEmail,
      },
      payload: {
        practitionerName: ctx.practitionerName,
        clinicName: ctx.clinicName,
        minutes: String(event.minutes),
        time: formatTime(event.appointment.scheduledStart),
      },
      locale: ctx.patientLocale,
      relatedAppointmentId: event.appointment.appointmentId,
      clinicId: event.appointment.clinicId,
      bypassQuietHours: true,
      channels: ['email', 'in_app', 'push'],
    });
    return results.some((r) => r.channel === 'email' && r.status === 'sent');
  }

  /** "Book again", with a link to the same doctor's open slots. */
  @OnEvent(EVENT_APPOINTMENT_NO_SHOW)
  async onNoShow(event: AppointmentNoShowEvent): Promise<NoShowMessage> {
    const ctx = await this.loadContext(event.appointment);
    if (!ctx) return 'none';
    const webOrigin = this.config.get<string>('WEB_ORIGIN');
    const results = await this.dispatcher.dispatch({
      eventType: EVENT_APPOINTMENT_NO_SHOW,
      templateKey: 'appointment_no_show',
      recipient: {
        userId: ctx.patientId,
        phone: ctx.patientPhone,
        email: ctx.patientEmail,
      },
      payload: {
        practitionerName: ctx.practitionerName,
        clinicName: ctx.clinicName,
        when: formatWhen(event.appointment.scheduledStart),
        bookUrl: webOrigin
          ? `${webOrigin}/${ctx.patientLocale}${ctx.bookPath}`
          : '',
      },
      locale: ctx.patientLocale,
      relatedAppointmentId: event.appointment.appointmentId,
      clinicId: event.appointment.clinicId,
    });
    if (results.some((r) => r.status === 'queued')) return 'held';
    return results.some(
      (r) =>
        ['sms', 'whatsapp', 'email'].includes(r.channel) && r.status === 'sent',
    )
      ? 'sent'
      : 'app_only';
  }

  /** Notifies the clinic (practitioner-owner), not the patient — "patient checked in and waiting" is a to-the-clinic notification per the product doc. */
  @OnEvent(EVENT_PATIENT_CHECKED_IN)
  async onCheckedIn(event: PatientCheckedInEvent): Promise<void> {
    const ctx = await this.loadContext(event.appointment);
    if (!ctx) return;
    const [patient] = await this.db
      .select({ fullName: patients.fullName })
      .from(patients)
      .where(eq(patients.id, event.appointment.patientId))
      .limit(1);
    if (!patient) return;

    await this.dispatcher.dispatch({
      eventType: EVENT_PATIENT_CHECKED_IN,
      templateKey: 'patient_checked_in',
      recipient: {
        userId: ctx.practitionerUserId,
        email: ctx.practitionerEmail,
      },
      payload: {
        patientName: event.token
          ? `${patient.fullName} (${event.token})`
          : patient.fullName,
      },
      locale: ctx.practitionerLocale,
      relatedAppointmentId: event.appointment.appointmentId,
      clinicId: event.appointment.clinicId,
    });
  }

  @OnEvent(EVENT_WAITLIST_OFFERED)
  async onWaitlistOffered(event: WaitlistOfferedEvent): Promise<void> {
    const ctx = await this.loadContext({
      patientId: event.patientId,
      practitionerId: event.practitionerId,
      clinicId: event.clinicId,
    });
    if (!ctx) return;

    await this.dispatcher.dispatch({
      eventType: EVENT_WAITLIST_OFFERED,
      templateKey: 'waitlist_slot_available',
      recipient: {
        userId: ctx.patientId,
        phone: ctx.patientPhone,
        email: ctx.patientEmail,
      },
      payload: {
        practitionerName: ctx.practitionerName,
        clinicName: ctx.clinicName,
        requestedDate: event.requestedDate,
      },
      locale: ctx.patientLocale,
      clinicId: event.clinicId,
    });
  }

  /** Tells the invitee which clinic added them and as what — without this they had no way to learn they'd been invited at all. */
  @OnEvent(EVENT_STAFF_INVITED)
  async onStaffInvited(event: StaffInvitedEvent): Promise<void> {
    const [clinic] = await this.db
      .select({ name: clinics.name })
      .from(clinics)
      .where(eq(clinics.id, event.clinicId))
      .limit(1);
    const [inviter] = await this.db
      .select({ fullName: practitioners.fullName })
      .from(practitioners)
      .where(eq(practitioners.id, event.invitedBy))
      .limit(1);
    const [invitee] = await this.db
      .select({ email: authUsers.email })
      .from(authUsers)
      .where(eq(authUsers.id, event.userId))
      .limit(1);
    if (!clinic) return;

    await this.dispatcher.dispatch({
      eventType: EVENT_STAFF_INVITED,
      templateKey: 'staff_invited',
      recipient: {
        userId: event.userId,
        email: invitee?.email ?? undefined,
      },
      payload: {
        inviterName: inviter?.fullName ?? clinic.name,
        clinicName: clinic.name,
        role: event.role,
      },
      locale: 'en',
      clinicId: event.clinicId,
    });
  }

  /**
   * Tells the branch's owner a prescription is waiting for their co-sign.
   * In the app only (no SMS or WhatsApp): it's a work item, and the owner
   * acts on it from the clinic dashboard.
   */
  @OnEvent(EVENT_PRESCRIPTION_AWAITING_COSIGN)
  async onPrescriptionAwaitingCosign(
    event: PrescriptionAwaitingCosignEvent,
  ): Promise<void> {
    const [visit] = await this.db
      .select({
        clinicName: clinics.name,
        patientName: sql<string>`coalesce(${familyMembers.fullName}, ${patients.fullName})`,
      })
      .from(appointments)
      .innerJoin(clinics, eq(clinics.id, appointments.clinicId))
      .innerJoin(patients, eq(patients.id, appointments.patientId))
      .leftJoin(
        familyMembers,
        eq(familyMembers.id, appointments.familyMemberId),
      )
      .where(eq(appointments.id, event.appointmentId))
      .limit(1);
    if (!visit) return;
    const [prescriber] = await this.db
      .select({
        name: sql<
          string | null
        >`coalesce(${practitioners.fullName}, ${clinicStaff.fullName})`,
      })
      .from(clinicStaff)
      .leftJoin(practitioners, eq(practitioners.id, clinicStaff.userId))
      .where(
        and(
          eq(clinicStaff.clinicId, event.clinicId),
          eq(clinicStaff.userId, event.prescribedBy),
        ),
      )
      .limit(1);
    const owners = await this.db
      .select({
        userId: clinicStaff.userId,
        languages: practitioners.languages,
      })
      .from(clinicStaff)
      .leftJoin(practitioners, eq(practitioners.id, clinicStaff.userId))
      .where(
        and(
          eq(clinicStaff.clinicId, event.clinicId),
          eq(clinicStaff.role, 'owner'),
          eq(clinicStaff.status, 'active'),
        ),
      );

    await Promise.all(
      owners.map((owner) =>
        this.dispatcher.dispatch({
          eventType: EVENT_PRESCRIPTION_AWAITING_COSIGN,
          templateKey: 'prescription_awaiting_cosign',
          recipient: { userId: owner.userId },
          payload: {
            prescriberName: prescriber?.name ?? 'A junior doctor',
            patientName: visit.patientName,
            clinicName: visit.clinicName,
          },
          locale: toNotificationLocale(owner.languages?.[0]),
          relatedAppointmentId: event.appointmentId,
          clinicId: event.clinicId,
        }),
      ),
    );
  }

  /** The prescriber learns it came back; why is on the co-sign page, not in the message. */
  @OnEvent(EVENT_PRESCRIPTION_RETURNED)
  async onPrescriptionReturned(
    event: PrescriptionReturnedEvent,
  ): Promise<void> {
    const [visit] = await this.db
      .select({
        clinicName: clinics.name,
        patientName: sql<string>`coalesce(${familyMembers.fullName}, ${patients.fullName})`,
      })
      .from(appointments)
      .innerJoin(clinics, eq(clinics.id, appointments.clinicId))
      .innerJoin(patients, eq(patients.id, appointments.patientId))
      .leftJoin(
        familyMembers,
        eq(familyMembers.id, appointments.familyMemberId),
      )
      .where(eq(appointments.id, event.appointmentId))
      .limit(1);
    if (!visit) return;
    const [prescriber] = await this.db
      .select({ languages: practitioners.languages })
      .from(practitioners)
      .where(eq(practitioners.id, event.prescribedBy))
      .limit(1);
    await this.dispatcher.dispatch({
      eventType: EVENT_PRESCRIPTION_RETURNED,
      templateKey: 'prescription_returned',
      recipient: { userId: event.prescribedBy },
      payload: { ...visit },
      locale: toNotificationLocale(prescriber?.languages?.[0]),
      relatedAppointmentId: event.appointmentId,
      clinicId: event.clinicId,
    });
  }

  /**
   * A colleague gave them a task. The message leaves out what it says and who
   * it's about, as it can reach a locked phone's screen: they read it in the app.
   */
  @OnEvent(EVENT_TASK_ASSIGNED)
  async onTaskAssigned(event: TaskAssignedEvent): Promise<void> {
    const [given] = await this.db
      .select({
        clinicName: clinics.name,
        assignedByName: staffNameAt(event.clinicId, clinicStaff.userId),
      })
      .from(clinicStaff)
      .innerJoin(clinics, eq(clinics.id, clinicStaff.clinicId))
      .where(
        and(
          eq(clinicStaff.clinicId, event.clinicId),
          eq(clinicStaff.userId, event.assignedBy),
        ),
      )
      .limit(1);
    if (!given) return;
    const [assignee] = await this.db
      .select({ email: authUsers.email, languages: practitioners.languages })
      .from(authUsers)
      .leftJoin(practitioners, eq(practitioners.id, authUsers.id))
      .where(eq(authUsers.id, event.assignedTo))
      .limit(1);
    const locale = toNotificationLocale(assignee?.languages?.[0]);
    await this.dispatcher.dispatch({
      eventType: EVENT_TASK_ASSIGNED,
      templateKey: 'task_assigned',
      recipient: {
        userId: event.assignedTo,
        email: assignee?.email ?? undefined,
      },
      payload: {
        clinicName: given.clinicName,
        assignedByName: given.assignedByName ?? given.clinicName,
        priority: event.priority,
        // A day, not a moment: read as UTC so it can't move by a day.
        dueOn: new Date(event.dueOn).toLocaleDateString(
          locale === 'ur' ? 'ur-PK' : 'en-GB',
          { timeZone: 'UTC', dateStyle: 'medium' },
        ),
      },
      locale,
      clinicId: event.clinicId,
      // Staff get it in the app and by email, not by SMS or WhatsApp.
      channels: ['in_app', 'push', 'email'],
    });
  }

  /** At once, quiet hours or not: the visit's doctor and the owner. */
  @OnEvent(EVENT_RED_FLAG_REPORTED)
  async onRedFlagReported(event: RedFlagReportedEvent): Promise<void> {
    const staff = await this.db
      .select({
        userId: clinicStaff.userId,
        email: authUsers.email,
        languages: practitioners.languages,
        clinicName: clinics.name,
      })
      .from(clinicStaff)
      .innerJoin(clinics, eq(clinics.id, clinicStaff.clinicId))
      .innerJoin(authUsers, eq(authUsers.id, clinicStaff.userId))
      .leftJoin(practitioners, eq(practitioners.id, clinicStaff.userId))
      .where(
        and(
          eq(clinicStaff.clinicId, event.clinicId),
          eq(clinicStaff.status, 'active'),
          or(
            eq(clinicStaff.role, 'owner'),
            eq(clinicStaff.userId, event.practitionerId),
          ),
        ),
      );
    await Promise.all(
      staff.map((person) =>
        this.dispatcher.dispatch({
          eventType: EVENT_RED_FLAG_REPORTED,
          templateKey: 'red_flag_reported',
          recipient: {
            userId: person.userId,
            email: person.email ?? undefined,
          },
          payload: { clinicName: person.clinicName },
          locale: toNotificationLocale(person.languages?.[0]),
          relatedAppointmentId: event.appointmentId,
          clinicId: event.clinicId,
          bypassQuietHours: true,
          channels: ['in_app', 'push', 'email'],
        }),
      ),
    );
  }

  /**
   * The day's summary to the branch's owner, by email and in the app. Sent
   * at once: the day is usually closed in the evening, within quiet hours.
   */
  @OnEvent(EVENT_DAY_CLOSED)
  async onDayClosed(event: DayClosedEvent): Promise<void> {
    const { clinicId, closedBy, day } = event;
    const staff = await this.db
      .select({
        userId: clinicStaff.userId,
        role: clinicStaff.role,
        status: clinicStaff.status,
        name: sql<
          string | null
        >`coalesce(${practitioners.fullName}, ${clinicStaff.fullName})`,
        languages: practitioners.languages,
        email: authUsers.email,
        clinicName: clinics.name,
      })
      .from(clinicStaff)
      .innerJoin(clinics, eq(clinics.id, clinicStaff.clinicId))
      .innerJoin(authUsers, eq(authUsers.id, clinicStaff.userId))
      .leftJoin(practitioners, eq(practitioners.id, clinicStaff.userId))
      .where(
        and(
          eq(clinicStaff.clinicId, clinicId),
          or(eq(clinicStaff.role, 'owner'), eq(clinicStaff.userId, closedBy)),
        ),
      );
    const closer = staff.find((s) => s.userId === closedBy);

    await Promise.all(
      staff
        .filter((s) => s.role === 'owner' && s.status === 'active')
        .map((owner) =>
          this.dispatcher.dispatch({
            eventType: EVENT_DAY_CLOSED,
            templateKey: 'day_closed',
            recipient: {
              userId: owner.userId,
              email: owner.email ?? undefined,
            },
            payload: {
              clinicName: owner.clinicName,
              closedByName: closer?.name ?? '',
              day: new Date(`${day.date}T12:00:00+05:00`).toLocaleDateString(
                'en-GB',
                { timeZone: 'Asia/Karachi', dateStyle: 'medium' },
              ),
              collected: String(day.collected),
              refunded: String(day.refunded),
              expected: String(day.expectedCash),
              counted: String(day.countedCash),
              difference: String(day.countedCash - day.expectedCash),
              note: day.note ?? '',
            },
            locale: toNotificationLocale(owner.languages?.[0]),
            clinicId,
            bypassQuietHours: true,
            channels: ['email', 'in_app'],
          }),
        ),
    );
  }

  private async loadContext(appointment: {
    patientId: string;
    practitionerId: string;
    clinicId: string;
  }): Promise<AppointmentContext | null> {
    const [row] = await this.db
      .select({
        // The contact mobile (sign-in is by email now).
        patientPhone: patients.phone,
        patientEmail: sql<
          string | null
        >`coalesce(${patients.email}, ${authUsers.email})`,
        patientLocale: patients.preferredLanguage,
        practitionerName: practitioners.fullName,
        practitionerLanguages: practitioners.languages,
        practitionerSlug: practitioners.slug,
        clinicName: clinics.name,
        clinicSlug: clinics.slug,
      })
      .from(patients)
      .innerJoin(
        practitioners,
        eq(practitioners.id, appointment.practitionerId),
      )
      .innerJoin(clinics, eq(clinics.id, appointment.clinicId))
      .innerJoin(authUsers, eq(authUsers.id, patients.id))
      .where(eq(patients.id, appointment.patientId))
      .limit(1);

    if (!row) {
      this.logger.warn(
        `Could not load notification context for appointment (patient=${appointment.patientId})`,
      );
      return null;
    }

    const [practitionerUser] = await this.db
      .select({ email: authUsers.email })
      .from(authUsers)
      .where(eq(authUsers.id, appointment.practitionerId))
      .limit(1);

    return {
      patientId: appointment.patientId,
      patientPhone: row.patientPhone ?? undefined,
      patientEmail: row.patientEmail ?? undefined,
      patientLocale: toNotificationLocale(row.patientLocale),
      practitionerName: row.practitionerName,
      practitionerUserId: appointment.practitionerId,
      practitionerEmail: practitionerUser?.email ?? undefined,
      practitionerLocale: toNotificationLocale(row.practitionerLanguages[0]),
      clinicName: row.clinicName,
      bookPath: `/patient/book/${row.practitionerSlug}/${row.clinicSlug}`,
    };
  }
}
