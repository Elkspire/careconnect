import { Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { and, eq, gte, lt, notExists, sql } from 'drizzle-orm';
import { DRIZZLE, type Database } from '../../common/database/database.module';
import {
  appointments,
  authUsers,
  familyMembers,
  notificationLog,
  patients,
  practitioners,
  preVisitForms,
} from '../../common/database/schema';
import { inBatches } from '../../common/util/in-batches';
import { DAY_MS, startOfClinicDay } from '../booking/availability';
import { NotificationDispatcher } from './notification-dispatcher.service';
import { formatTime, formatWhen } from './notification-listener.service';
import { toNotificationLocale } from './templates';

const BATCH_SIZE = 10;
const TWO_HOURS_MS = 2 * 60 * 60_000;
export const EVENT_PRE_VISIT_FORM_REMINDER = 'pre_visit_form.reminder';

/**
 * "Please fill in the pre-visit form", the day before a visit and again
 * two hours before, for as long as it isn't filled in. Its own message, at
 * the same moments as the appointment reminders (ReminderService), from the
 * same cron routes.
 *
 * Like those, it follows the patient's appointment-reminder setting and
 * channels. Unlike the 2h appointment reminder it waits for quiet hours: a
 * form isn't worth waking someone for. If quiet hours would hold it until
 * the visit has started, it's dropped.
 */
@Injectable()
export class PreVisitFormReminderService {
  private readonly logger = new Logger(PreVisitFormReminderService.name);

  constructor(
    @Inject(DRIZZLE) private readonly db: Database,
    private readonly notifications: NotificationDispatcher,
    private readonly config: ConfigService,
  ) {}

  /** Tomorrow's visits in clinic time, from the evening reminders run. */
  async sendDayBefore(): Promise<number> {
    const tomorrow = startOfClinicDay(new Date(Date.now() + DAY_MS));
    return this.remindWindow(
      '24h',
      tomorrow,
      new Date(tomorrow.getTime() + DAY_MS),
    );
  }

  /** Visits in the next two hours, from the every-5-minutes run. */
  async sendTwoHoursBefore(): Promise<number> {
    const now = new Date();
    return this.remindWindow('2h', now, new Date(now.getTime() + TWO_HOURS_MS));
  }

  private async remindWindow(
    window: '24h' | '2h',
    from: Date,
    to: Date,
  ): Promise<number> {
    const eventType = `${EVENT_PRE_VISIT_FORM_REMINDER}.${window}`;
    const due = await this.db
      .select({
        appointmentId: appointments.id,
        patientId: appointments.patientId,
        clinicId: appointments.clinicId,
        scheduledStart: appointments.scheduledStart,
        practitionerName: practitioners.fullName,
        person: familyMembers.fullName,
        phone: patients.phone,
        email: sql<
          string | null
        >`coalesce(${patients.email}, ${authUsers.email})`,
        locale: patients.preferredLanguage,
      })
      .from(appointments)
      .innerJoin(
        practitioners,
        eq(practitioners.id, appointments.practitionerId),
      )
      .innerJoin(patients, eq(patients.id, appointments.patientId))
      // The form is filled in signed in: no account, no one to remind.
      .innerJoin(authUsers, eq(authUsers.id, appointments.patientId))
      .leftJoin(
        familyMembers,
        eq(familyMembers.id, appointments.familyMemberId),
      )
      .where(
        and(
          eq(appointments.status, 'booked'),
          gte(appointments.scheduledStart, from),
          lt(appointments.scheduledStart, to),
          notExists(
            this.db
              .select({ id: preVisitForms.appointmentId })
              .from(preVisitForms)
              .where(eq(preVisitForms.appointmentId, appointments.id)),
          ),
          notExists(
            this.db
              .select({ id: notificationLog.id })
              .from(notificationLog)
              .where(
                and(
                  eq(notificationLog.relatedAppointmentId, appointments.id),
                  eq(notificationLog.eventType, eventType),
                ),
              ),
          ),
        ),
      );

    const origin = this.config.get<string>('WEB_ORIGIN');
    let reminded = 0;
    // Awaited: Vercel can freeze the function once the response is sent.
    await inBatches(due, BATCH_SIZE, async (visit) => {
      // One person's failure mustn't cost the others their reminder.
      try {
        const locale = toNotificationLocale(visit.locale);
        const results = await this.notifications.dispatch({
          eventType,
          templateKey:
            window === '24h' ? 'pre_visit_form_24h' : 'pre_visit_form_2h',
          recipient: {
            userId: visit.patientId,
            phone: visit.phone ?? undefined,
            email: visit.email ?? undefined,
          },
          payload: {
            practitionerName: visit.practitionerName,
            when:
              window === '24h'
                ? formatWhen(visit.scheduledStart)
                : formatTime(visit.scheduledStart),
            person: visit.person ?? '',
            url: origin
              ? `${origin}/${locale}/patient/appointments/${visit.appointmentId}/form`
              : '',
          },
          locale,
          relatedAppointmentId: visit.appointmentId,
          clinicId: visit.clinicId,
          sendBy: visit.scheduledStart,
        });
        if (results.length > 0) reminded++;
      } catch (err) {
        const error = err as Error;
        this.logger.error(
          `Pre-visit form reminder failed: ${error.message}`,
          error.stack,
        );
      }
    });
    if (reminded > 0) {
      this.logger.log(`Sent ${reminded} ${window} pre-visit form reminder(s)`);
    }
    return reminded;
  }
}
