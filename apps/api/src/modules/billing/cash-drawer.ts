import { ConflictException } from '@nestjs/common';
import { and, eq, isNull, sql } from 'drizzle-orm';
import type { Database } from '../../common/database/database.module';
import { dayCloses } from '../../common/database/schema';
import { toClinicDateString } from '../booking/availability';

type Tx = Parameters<Parameters<Database['transaction']>[0]>[0];

/**
 * Payments and the day's close take turns at a branch, so a payment can't
 * slip in between the close adding up the cash and the day being closed.
 * Take it after any invoice lock: the close holds no other.
 */
export async function lockDrawer(tx: Tx, clinicId: string) {
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${`day_closes:${clinicId}`}, 0))`,
  );
}

export async function isDayClosed(
  db: Database | Tx,
  clinicId: string,
  date: string,
): Promise<boolean> {
  const [row] = await db
    .select({ id: dayCloses.id })
    .from(dayCloses)
    .where(
      and(
        eq(dayCloses.clinicId, clinicId),
        eq(dayCloses.businessDate, date),
        isNull(dayCloses.reopenedAt),
      ),
    )
    .limit(1);
  return !!row;
}

/** Before taking money: refuses once today is closed. */
export async function assertDayOpen(tx: Tx, clinicId: string) {
  await lockDrawer(tx, clinicId);
  if (await isDayClosed(tx, clinicId, toClinicDateString(new Date()))) {
    throw dayClosed();
  }
}

export const dayClosed = () =>
  new ConflictException({
    code: 'day_closed',
    message: 'The day is closed; the owner can reopen it',
  });
