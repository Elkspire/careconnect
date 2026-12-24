import { Inject, Injectable, Logger } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { and, eq, lt, sql } from 'drizzle-orm';
import { DRIZZLE, type Database } from '../../common/database/database.module';
import {
  appointments,
  practitionerClinic,
  videoCalls,
} from '../../common/database/schema';
import { inBatches } from '../../common/util/in-batches';
import {
  AppointmentNoShowEvent,
  AppointmentRequestDeclinedEvent,
  EVENT_APPOINTMENT_NO_SHOW,
  EVENT_APPOINTMENT_REQUEST_DECLINED,
  EVENT_PREPAYMENT_SWEEP,
  EVENT_VISITS_CANCELLED,
  VisitsCancelledEvent,
} from '../notifications/events';
import { releaseLapsedHolds } from './booking.service';
import { clinicDateTime, toClinicDateString } from './availability';

/** Recorded on a booking request nobody accepted before its time came. */
export const REQUEST_EXPIRED_REASON =
  'Not confirmed before the appointment time';

/**
 * Older visits are still closed out, but a patient isn't messaged about one
 * from days ago — the first run after an outage would otherwise do that for
 * every visit the outage left behind. Over 24 hours because two daily runs on
 * Vercel's Hobby plan can be up to 25 hours apart.
 */
const NOTIFY_WITHIN_MS = 26 * 60 * 60_000;
const BATCH_SIZE = 10;

/**
 * How many minutes late the appointment's doctor is today: the status on
 * the Today page, or the delay their patients were told about if that's
 * longer. The second still counts once calling a patient in has changed the
 * status to "in consult".
 */
function doctorDelay(now: Date) {
  const today = clinicDateTime(toClinicDateString(now), '00:00').toISOString();
  return sql`coalesce((
    select greatest(
      case when ${practitionerClinic.status} = 'running_late'
        and ${practitionerClinic.statusChangedAt} >= ${today}::timestamptz
        then ${practitionerClinic.statusMinutes} else 0 end,
      case when ${practitionerClinic.delayNotifiedAt} >= ${today}::timestamptz
        then ${practitionerClinic.delayNotifiedMinutes} else 0 end
    )
    from ${practitionerClinic}
    where ${practitionerClinic.practitionerId} = ${appointments.practitionerId}
      and ${practitionerClinic.clinicId} = ${appointments.clinicId}
  ), 0)`;
}

/**
 * A patient who never checks in by the end of their own slot
 * (scheduled_end — practitioner_clinic.slot_length_minutes after
 * scheduled_start, e.g. 20 minutes) automatically becomes a no-show, so the
 * clinic doesn't have to manually close out every missed appointment. If
 * their doctor is running late today, they get that much longer.
 * "checked_in" appointments are untouched (that status only applies before
 * scheduled_end anyway — see clinic.service.ts's check-in flow).
 *
 * Runs once a day, in the evening (CronController), rather than exactly at
 * each appointment's scheduled_end — the WHERE clause below only ever matches appointments
 * still sitting at "booked" past their own scheduled_end, so a missed or
 * delayed run just catches up on the next tick instead of double-processing
 * anything.
 */
@Injectable()
export class NoShowService {
  private readonly logger = new Logger(NoShowService.name);

  constructor(
    @Inject(DRIZZLE) private readonly db: Database,
    private readonly eventEmitter: EventEmitter2,
  ) {}

  /** Resolves once every notification has been attempted, with how many visits were marked. */
  async markNoShows(): Promise<number> {
    const now = new Date();
    const overdue = await this.db
      .update(appointments)
      .set({ status: 'no_show' })
      .where(
        and(
          eq(appointments.status, 'booked'),
          lt(appointments.scheduledEnd, now),
          // A video or audio visit whose call connected took place, though
          // nobody checked the patient in at a desk.
          sql`not exists (select 1 from ${videoCalls} where ${videoCalls.appointmentId} = ${appointments.id} and ${videoCalls.connectedAt} is not null)`,
          sql`${appointments.scheduledEnd} + make_interval(mins => ${doctorDelay(now)}) < ${now.toISOString()}::timestamptz`,
        ),
      )
      .returning({
        id: appointments.id,
        patientId: appointments.patientId,
        practitionerId: appointments.practitionerId,
        clinicId: appointments.clinicId,
        scheduledStart: appointments.scheduledStart,
        scheduledEnd: appointments.scheduledEnd,
      });

    const recent = overdue.filter(
      (a) => now.getTime() - a.scheduledEnd.getTime() < NOTIFY_WITHIN_MS,
    );
    // Awaited: Vercel can freeze the function once the response is sent.
    await inBatches(recent, BATCH_SIZE, (appointment) =>
      this.eventEmitter.emitAsync(
        EVENT_APPOINTMENT_NO_SHOW,
        new AppointmentNoShowEvent({
          appointmentId: appointment.id,
          patientId: appointment.patientId,
          practitionerId: appointment.practitionerId,
          clinicId: appointment.clinicId,
          scheduledStart: appointment.scheduledStart,
        }),
      ),
    );

    if (overdue.length > 0) {
      this.logger.log(`Marked ${overdue.length} appointment(s) as no-show`);
    }
    await this.expireRequests(now);
    // Visits held for a payment at booking that never came.
    const released = await releaseLapsedHolds(this.db);
    if (released > 0) {
      this.logger.log(`Released ${released} visit(s) not paid in time`);
    }
    // And any cancelled visit whose in-app payment hasn't gone back yet.
    await this.eventEmitter.emitAsync(EVENT_PREPAYMENT_SWEEP);
    return overdue.length;
  }

  /**
   * Booking requests the clinic never accepted or declined before their
   * time: cancelled, and the patient told the clinic couldn't confirm it.
   */
  private async expireRequests(now: Date): Promise<void> {
    const expired = await this.db
      .update(appointments)
      .set({
        status: 'cancelled',
        cancellationReason: REQUEST_EXPIRED_REASON,
        cancelledAt: now,
      })
      .where(
        and(
          eq(appointments.status, 'requested'),
          lt(appointments.scheduledStart, now),
        ),
      )
      .returning({
        id: appointments.id,
        patientId: appointments.patientId,
        practitionerId: appointments.practitionerId,
        clinicId: appointments.clinicId,
        scheduledStart: appointments.scheduledStart,
      });

    const recent = expired.filter(
      (a) => now.getTime() - a.scheduledStart.getTime() < NOTIFY_WITHIN_MS,
    );
    // Awaited: Vercel can freeze the function once the response is sent.
    await inBatches(recent, BATCH_SIZE, (appointment) =>
      this.eventEmitter.emitAsync(
        EVENT_APPOINTMENT_REQUEST_DECLINED,
        new AppointmentRequestDeclinedEvent(
          {
            appointmentId: appointment.id,
            patientId: appointment.patientId,
            practitionerId: appointment.practitionerId,
            clinicId: appointment.clinicId,
            scheduledStart: appointment.scheduledStart,
          },
          null,
        ),
      ),
    );
    if (expired.length > 0) {
      this.logger.log(`Closed ${expired.length} unanswered booking request(s)`);
      // Paid at booking: the clinic never confirmed, so it goes back.
      await this.eventEmitter.emitAsync(
        EVENT_VISITS_CANCELLED,
        new VisitsCancelledEvent(
          expired.map((a) => a.id),
          null,
          'system',
        ),
      );
    }
  }
}
