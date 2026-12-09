import {
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { and, asc, eq, gte, inArray, lt, or, sql } from 'drizzle-orm';
import type {
  NotifyDelayInput,
  SetDoctorStatusInput,
} from '@careconnect/validation';
import type { DoctorStatus } from '@careconnect/shared-types';
import { DRIZZLE, type Database } from '../../common/database/database.module';
import {
  appointments,
  authUsers,
  practitionerClinic,
  practitioners,
} from '../../common/database/schema';
import {
  AppointmentDelayedEvent,
  EVENT_APPOINTMENT_DELAYED,
} from '../notifications/events';
import {
  clinicDateTime,
  DAY_MS,
  toClinicDateString,
} from '../booking/availability';
import { inBatches } from '../../common/util/in-batches';

/** A second "running late" email inside this long needs a longer delay. */
export const DELAY_RENOTIFY_MINUTES = 30;

/** Today in the clinic's time zone, as [start, end). */
export function clinicToday(now = new Date()): [Date, Date] {
  const start = clinicDateTime(toClinicDateString(now), '00:00');
  return [start, new Date(start.getTime() + DAY_MS)];
}

/**
 * The status as it stands today. One set on an earlier day (the doctor
 * went home running late) has run out: they start the day available.
 */
export function effectiveDoctorStatus(
  row: {
    status: DoctorStatus;
    statusMinutes: number | null;
    statusChangedAt: Date | null;
  },
  now = new Date(),
): { status: DoctorStatus; minutes: number | null; since: Date | null } {
  const [todayStart] = clinicToday(now);
  if (
    row.status === 'available' ||
    !row.statusChangedAt ||
    row.statusChangedAt < todayStart
  ) {
    return {
      status: 'available',
      minutes: null,
      since:
        row.statusChangedAt && row.statusChangedAt >= todayStart
          ? row.statusChangedAt
          : null,
    };
  }
  return {
    status: row.status,
    minutes: row.statusMinutes,
    since: row.statusChangedAt,
  };
}

/**
 * How much later than the queue says a patient will be seen: the delay
 * while the doctor runs late, the rest of a prayer break.
 */
export function doctorDelayMinutes(
  row: {
    status: DoctorStatus;
    statusMinutes: number | null;
    statusChangedAt: Date | null;
  },
  now = new Date(),
): number {
  const current = effectiveDoctorStatus(row, now);
  if (current.status === 'running_late') return current.minutes ?? 0;
  if (current.status === 'prayer_break' && current.minutes && current.since) {
    const gone = Math.floor((now.getTime() - current.since.getTime()) / 60_000);
    return Math.max(0, current.minutes - gone);
  }
  return 0;
}

/** Today's patients who haven't seen the doctor yet (booked, or checked in and not yet called). */
const stillToSee = or(
  eq(appointments.status, 'booked'),
  and(
    eq(appointments.status, 'checked_in'),
    inArray(appointments.visitStage, ['waiting', 'vitals', 'ready']),
  ),
);

/**
 * The doctors' status strip on Today: available, in a consult, on a prayer
 * break, or running late, and emailing their patients about a delay.
 */
@Injectable()
export class DoctorStatusService {
  constructor(
    @Inject(DRIZZLE) private readonly db: Database,
    private readonly eventEmitter: EventEmitter2,
  ) {}

  /** Each doctor practising at the branch, with their status and how many patients they still have today. */
  async list(clinicId: string) {
    const [todayStart, todayEnd] = clinicToday();
    const rows = await this.db
      .select({
        practitionerId: practitionerClinic.practitionerId,
        fullName: practitioners.fullName,
        tokenPrefix: practitionerClinic.tokenPrefix,
        status: practitionerClinic.status,
        statusMinutes: practitionerClinic.statusMinutes,
        statusChangedAt: practitionerClinic.statusChangedAt,
        delayNotifiedAt: practitionerClinic.delayNotifiedAt,
        delayNotifiedMinutes: practitionerClinic.delayNotifiedMinutes,
        counts: sql<{ all: number; reachable: number }>`(
          select json_build_object(
            'all', count(*),
            'reachable', count(*) filter (where exists (
              select 1 from ${authUsers} where ${authUsers.id} = ${appointments.patientId}
            ))
          )
          from ${appointments}
          where ${appointments.practitionerId} = ${practitionerClinic.practitionerId}
            and ${appointments.clinicId} = ${practitionerClinic.clinicId}
            and ${appointments.scheduledStart} >= ${todayStart.toISOString()}
            and ${appointments.scheduledStart} < ${todayEnd.toISOString()}
            and (${appointments.status} = 'booked'
              or (${appointments.status} = 'checked_in'
                and ${appointments.visitStage} in ('waiting', 'vitals', 'ready')))
        )`,
      })
      .from(practitionerClinic)
      .innerJoin(
        practitioners,
        eq(practitioners.id, practitionerClinic.practitionerId),
      )
      .where(
        and(
          eq(practitionerClinic.clinicId, clinicId),
          eq(practitionerClinic.isActive, true),
        ),
      )
      .orderBy(asc(practitioners.fullName));

    return rows.map((row) => this.present(row, todayStart));
  }

  async setStatus(
    clinicId: string,
    practitionerId: string,
    input: SetDoctorStatusInput,
  ) {
    const [row] = await this.db
      .update(practitionerClinic)
      .set({
        status: input.status,
        statusMinutes: input.minutes,
        statusChangedAt: new Date(),
      })
      .where(
        and(
          eq(practitionerClinic.clinicId, clinicId),
          eq(practitionerClinic.practitionerId, practitionerId),
          eq(practitionerClinic.isActive, true),
        ),
      )
      .returning({
        practitionerId: practitionerClinic.practitionerId,
        status: practitionerClinic.status,
        statusMinutes: practitionerClinic.statusMinutes,
        statusChangedAt: practitionerClinic.statusChangedAt,
      });
    if (!row) {
      throw new NotFoundException('Doctor not found at this clinic');
    }
    return {
      practitionerId: row.practitionerId,
      ...effectiveDoctorStatus(row),
    };
  }

  /**
   * Emails each patient the doctor still has to see today (booked, or
   * waiting in the clinic) that they'll start about `minutes` late.
   * Refused if the desk already sent one at least this long in the last
   * half hour, so a double click doesn't email everyone twice.
   */
  async notifyDelay(
    clinicId: string,
    practitionerId: string,
    input: NotifyDelayInput,
  ) {
    const now = new Date();
    const renotifyAfter = new Date(
      now.getTime() - DELAY_RENOTIFY_MINUTES * 60_000,
    );
    // Claimed in the update itself: two desks pressing at once send once.
    const [claimed] = await this.db
      .update(practitionerClinic)
      .set({ delayNotifiedAt: now, delayNotifiedMinutes: input.minutes })
      .where(
        and(
          eq(practitionerClinic.clinicId, clinicId),
          eq(practitionerClinic.practitionerId, practitionerId),
          eq(practitionerClinic.isActive, true),
          sql`(${practitionerClinic.delayNotifiedAt} is null
            or ${practitionerClinic.delayNotifiedAt} < ${renotifyAfter.toISOString()}
            or ${practitionerClinic.delayNotifiedMinutes} < ${input.minutes})`,
        ),
      )
      .returning({ id: practitionerClinic.id });
    if (!claimed) {
      const [exists] = await this.db
        .select({ at: practitionerClinic.delayNotifiedAt })
        .from(practitionerClinic)
        .where(
          and(
            eq(practitionerClinic.clinicId, clinicId),
            eq(practitionerClinic.practitionerId, practitionerId),
            eq(practitionerClinic.isActive, true),
          ),
        )
        .limit(1);
      if (!exists) {
        throw new NotFoundException('Doctor not found at this clinic');
      }
      throw new ConflictException({
        code: 'already_notified',
        message: 'Patients were already told about this delay',
      });
    }

    const [todayStart, todayEnd] = clinicToday(now);
    const stillToCome = await this.db
      .select({
        appointmentId: appointments.id,
        patientId: appointments.patientId,
        scheduledStart: appointments.scheduledStart,
        // Messages go to app accounts (notification_log needs one): a
        // patient the clinic registered without one can't be emailed yet.
        hasAccount: sql<boolean>`${authUsers.id} is not null`,
      })
      .from(appointments)
      .leftJoin(authUsers, eq(authUsers.id, appointments.patientId))
      .where(
        and(
          eq(appointments.practitionerId, practitionerId),
          eq(appointments.clinicId, clinicId),
          gte(appointments.scheduledStart, todayStart),
          lt(appointments.scheduledStart, todayEnd),
          stillToSee,
        ),
      );

    const patientsToTell = stillToCome.filter((a) => a.hasAccount);

    // Awaited: Vercel can freeze the function once the response is sent.
    let emailed = 0;
    await inBatches(patientsToTell, 5, async (a) => {
      const sent: unknown[] = await this.eventEmitter.emitAsync(
        EVENT_APPOINTMENT_DELAYED,
        new AppointmentDelayedEvent(
          {
            appointmentId: a.appointmentId,
            patientId: a.patientId,
            practitionerId,
            clinicId,
            scheduledStart: a.scheduledStart,
          },
          input.minutes,
        ),
      );
      if (sent.includes(true)) emailed++;
    });
    return {
      notified: patientsToTell.length,
      /** Still to be seen but with no app account to message. */
      unreachable: stillToCome.length - patientsToTell.length,
      /** Of those notified, the ones whose email was sent. */
      emailed,
      minutes: input.minutes,
    };
  }

  private present(
    row: {
      practitionerId: string;
      fullName: string;
      tokenPrefix: string | null;
      status: DoctorStatus;
      statusMinutes: number | null;
      statusChangedAt: Date | null;
      delayNotifiedAt: Date | null;
      delayNotifiedMinutes: number | null;
      counts: { all: number; reachable: number };
    },
    todayStart: Date,
  ) {
    const notifiedToday =
      row.delayNotifiedAt && row.delayNotifiedAt >= todayStart;
    return {
      practitionerId: row.practitionerId,
      fullName: row.fullName,
      tokenPrefix: row.tokenPrefix,
      ...effectiveDoctorStatus(row),
      stillToSee: row.counts.all,
      /** Of those, the ones a delay email can reach (they have an app account). */
      reachable: row.counts.reachable,
      delayNotifiedAt: notifiedToday ? row.delayNotifiedAt : null,
      delayNotifiedMinutes: notifiedToday ? row.delayNotifiedMinutes : null,
    };
  }
}
