import { Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { and, eq, inArray, isNull, or, sql } from 'drizzle-orm';
import { DRIZZLE, type Database } from '../../common/database/database.module';
import {
  authUsers,
  medications,
  medicationSupplies,
  patients,
} from '../../common/database/schema';
import { inBatches } from '../../common/util/in-batches';
import { NotificationDispatcher } from '../notifications/notification-dispatcher.service';
import { toNotificationLocale } from '../notifications/templates';
import { MedicationsService } from './medications.service';

const BATCH_SIZE = 10;
export const EVENT_REFILL_DUE = 'medicine.refill_due';
export const EVENT_REFILL_LAST_DAY = 'medicine.refill_last_day';

/**
 * Once a day (CronController, 9 AM in Pakistan): tells people whose medicine
 * is about to run out. Twice per count: "running low" from 5 days ahead,
 * then "runs out tomorrow" the day before, with today to get to a pharmacy.
 * Counting what's left again starts both over.
 */
@Injectable()
export class RefillReminderService {
  private readonly logger = new Logger(RefillReminderService.name);

  constructor(
    @Inject(DRIZZLE) private readonly db: Database,
    private readonly medicationsService: MedicationsService,
    private readonly notifications: NotificationDispatcher,
    private readonly config: ConfigService,
  ) {}

  /** One message per person however many medicines, and one per count. Returns how many people. */
  async sendDue(): Promise<number> {
    const accounts = await this.db
      .selectDistinct({ id: medicationSupplies.accountId })
      .from(medicationSupplies)
      .innerJoin(
        medications,
        eq(medications.id, medicationSupplies.medicationId),
      )
      .where(
        and(
          or(
            isNull(medicationSupplies.remindedAt),
            isNull(medicationSupplies.lastDayRemindedAt),
          ),
          isNull(medications.stoppedAt),
        ),
      );
    let reminded = 0;
    await inBatches(accounts, BATCH_SIZE, async ({ id }) => {
      // One person's failure mustn't cost the others their reminder.
      try {
        if (await this.remind(id)) reminded++;
      } catch (err) {
        const error = err as Error;
        this.logger.error(
          `Refill reminder failed: ${error.message}`,
          error.stack,
        );
      }
    });
    return reminded;
  }

  private async remind(accountId: string): Promise<boolean> {
    // The same list they see, so a medicine no longer theirs isn't in it.
    const list = await this.medicationsService.todayFor(accountId);
    const lastDay = list.filter((m) => m.supply?.daysLeft === 1);
    const low = list.filter(
      (m) =>
        (m.supply?.status === 'low' || m.supply?.status === 'out') &&
        m.supply.daysLeft !== 1,
    );
    if (lastDay.length === 0 && low.length === 0) return false;

    // Claimed first: two runs at once must not both send. Running out
    // tomorrow also counts as told it's running low, so a medicine counted
    // late gets the one message, not both.
    const now = new Date();
    const claimedLastDay =
      lastDay.length === 0
        ? []
        : await this.db
            .update(medicationSupplies)
            .set({
              lastDayRemindedAt: now,
              remindedAt: sql`coalesce(${medicationSupplies.remindedAt}, ${now.toISOString()}::timestamptz)`,
            })
            .where(
              and(
                inArray(
                  medicationSupplies.medicationId,
                  lastDay.map((m) => m.id),
                ),
                eq(medicationSupplies.accountId, accountId),
                isNull(medicationSupplies.lastDayRemindedAt),
              ),
            )
            .returning({ id: medicationSupplies.medicationId });
    const claimedLow =
      low.length === 0
        ? []
        : await this.db
            .update(medicationSupplies)
            .set({ remindedAt: now })
            .where(
              and(
                inArray(
                  medicationSupplies.medicationId,
                  low.map((m) => m.id),
                ),
                eq(medicationSupplies.accountId, accountId),
                isNull(medicationSupplies.remindedAt),
              ),
            )
            .returning({ id: medicationSupplies.medicationId });
    if (claimedLastDay.length === 0 && claimedLow.length === 0) return false;

    const [person] = await this.db
      .select({
        phone: patients.phone,
        email: sql<
          string | null
        >`coalesce(${patients.email}, ${authUsers.email})`,
        locale: patients.preferredLanguage,
      })
      .from(patients)
      .innerJoin(authUsers, eq(authUsers.id, patients.id))
      .where(eq(patients.id, accountId))
      .limit(1);
    if (!person) return false;
    const locale = toNotificationLocale(person.locale);
    const origin = this.config.get<string>('WEB_ORIGIN');
    const recipient = {
      userId: accountId,
      phone: person.phone ?? undefined,
      email: person.email ?? undefined,
    };
    const url = origin ? `${origin}/${locale}/patient/medicines` : '';
    // One message: the medicines running out tomorrow, and any others
    // newly running low in the same breath.
    await this.notifications.dispatch(
      claimedLastDay.length > 0
        ? {
            eventType: EVENT_REFILL_LAST_DAY,
            templateKey: 'refill_last_day',
            recipient,
            payload: {
              count: String(claimedLastDay.length),
              low: String(claimedLow.length),
              url,
            },
            locale,
          }
        : {
            eventType: EVENT_REFILL_DUE,
            templateKey: 'refill_due',
            recipient,
            payload: { count: String(claimedLow.length), url },
            locale,
          },
    );
    return true;
  }
}
