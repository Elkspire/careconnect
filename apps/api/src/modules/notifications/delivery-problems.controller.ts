import { Controller, Get, Inject, Param, ParseUUIDPipe } from '@nestjs/common';
import { and, desc, eq, gte, inArray, isNull, not, or, sql } from 'drizzle-orm';
import { DRIZZLE, type Database } from '../../common/database/database.module';
import {
  appointments,
  notificationLog,
  patients,
  scheduledEmails,
} from '../../common/database/schema';
import { RequireStaffPermission } from '../../common/decorators/require-clinic-role.decorator';
import { DAY_MS } from '../booking/availability';

/** How far back the clinic sees what didn't arrive. */
const DAYS = 14;
const LIMIT = 200;
/**
 * Never tried rather than failed: no app on their phone, no number or
 * address, or a channel the clinic hasn't set up. Counted, not listed.
 */
export const NOT_ATTEMPTED = [
  'no_subscription',
  'no_phone',
  'no_email',
  'not_configured',
];

/** What didn't reach this clinic's patients in the last 14 days, and why. */
@Controller('clinics/:clinicId/delivery-problems')
@RequireStaffPermission('messagePatients')
export class DeliveryProblemsController {
  constructor(@Inject(DRIZZLE) private readonly db: Database) {}

  @Get()
  async list(@Param('clinicId', ParseUUIDPipe) clinicId: string) {
    const since = new Date(Date.now() - DAYS * DAY_MS);
    // A visit's notices, or a copy of one of the clinic's own emails.
    const thisClinic = and(
      eq(notificationLog.status, 'failed'),
      gte(notificationLog.createdAt, since),
      or(
        eq(appointments.clinicId, clinicId),
        eq(scheduledEmails.clinicId, clinicId),
      ),
    );
    const notAttempted = inArray(notificationLog.error, NOT_ATTEMPTED);

    const failed = await this.db
      .select({
        id: notificationLog.id,
        at: notificationLog.createdAt,
        eventType: notificationLog.eventType,
        channel: notificationLog.channel,
        error: notificationLog.error,
        patientName: patients.fullName,
      })
      .from(notificationLog)
      .leftJoin(
        appointments,
        eq(appointments.id, notificationLog.relatedAppointmentId),
      )
      .leftJoin(
        scheduledEmails,
        eq(scheduledEmails.id, notificationLog.scheduledEmailId),
      )
      .leftJoin(
        patients,
        eq(
          patients.id,
          sql`coalesce(${appointments.patientId}, ${notificationLog.recipientUserId}, (${notificationLog.recipient}->>'userId')::uuid)`,
        ),
      )
      // Rows from before 0080 have no reason: listed, as "unknown".
      .where(
        and(thisClinic, or(isNull(notificationLog.error), not(notAttempted))),
      )
      .orderBy(desc(notificationLog.createdAt))
      .limit(LIMIT);

    const [skipped] = await this.db
      .select({ count: sql<number>`count(*)::int` })
      .from(notificationLog)
      .leftJoin(
        appointments,
        eq(appointments.id, notificationLog.relatedAppointmentId),
      )
      .leftJoin(
        scheduledEmails,
        eq(scheduledEmails.id, notificationLog.scheduledEmailId),
      )
      .where(and(thisClinic, notAttempted));

    return { failed, notAttempted: skipped?.count ?? 0 };
  }
}
