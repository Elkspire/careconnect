import { Inject, Injectable, Logger } from '@nestjs/common';
import { and, asc, eq, inArray, lte } from 'drizzle-orm';
import { DRIZZLE, type Database } from '../../common/database/database.module';
import { appointments, notificationLog } from '../../common/database/schema';
import { inBatches } from '../../common/util/in-batches';
import {
  EVENT_APPOINTMENT_NO_SHOW,
  EVENT_APPOINTMENT_REMINDER,
} from './events';
import { NotificationDispatcher } from './notification-dispatcher.service';

const BATCH = 50;
const LEASE_MS = 10 * 60_000;

@Injectable()
export class NotificationQueueService {
  private readonly logger = new Logger(NotificationQueueService.name);

  constructor(
    @Inject(DRIZZLE) private readonly db: Database,
    private readonly dispatcher: NotificationDispatcher,
  ) {}

  async flushDue(): Promise<number> {
    const due = await this.db.transaction(async (tx) => {
      const rows = await tx
        .select()
        .from(notificationLog)
        .where(
          and(
            eq(notificationLog.status, 'queued'),
            lte(notificationLog.sendAfter, new Date()),
          ),
        )
        .orderBy(asc(notificationLog.createdAt))
        .limit(BATCH)
        .for('update', { skipLocked: true });
      if (rows.length > 0) {
        await tx
          .update(notificationLog)
          .set({ sendAfter: new Date(Date.now() + LEASE_MS) })
          .where(
            inArray(
              notificationLog.id,
              rows.map((r) => r.id),
            ),
          );
      }
      return rows;
    });
    if (due.length === 0) return 0;

    const ids = [
      ...new Set(
        due
          .map((r) => r.relatedAppointmentId)
          .filter((id): id is string => !!id),
      ),
    ];
    const status = new Map(
      ids.length === 0
        ? []
        : (
            await this.db
              .select({ id: appointments.id, status: appointments.status })
              .from(appointments)
              .where(inArray(appointments.id, ids))
          ).map((a) => [a.id, a.status]),
    );
    const stale = (r: (typeof due)[number]) =>
      !!r.relatedAppointmentId &&
      ((r.eventType.startsWith(EVENT_APPOINTMENT_REMINDER) &&
        status.get(r.relatedAppointmentId) !== 'booked') ||
        (r.eventType === EVENT_APPOINTMENT_NO_SHOW &&
          status.get(r.relatedAppointmentId) !== 'no_show'));

    await inBatches(due, 10, (row) =>
      stale(row)
        ? this.dispatcher.markRow(row.id, 'cancelled')
        : this.dispatcher.deliverQueued(row),
    );
    this.logger.log(`Released ${due.length} held notification(s)`);
    return due.length;
  }
}
