import { Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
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

/** Once a day (CronController): tells people whose medicine is about to run out. */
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
          isNull(medicationSupplies.remindedAt),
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
    const low = (await this.medicationsService.todayFor(accountId)).filter(
      (m) => m.supply?.status === 'low' || m.supply?.status === 'out',
    );
    if (low.length === 0) return false;
    // Claimed first: two runs at once must not both send.
    const claimed = await this.db
      .update(medicationSupplies)
      .set({ remindedAt: new Date() })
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
    if (claimed.length === 0) return false;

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
    await this.notifications.dispatch({
      eventType: EVENT_REFILL_DUE,
      templateKey: 'refill_due',
      recipient: {
        userId: accountId,
        phone: person.phone ?? undefined,
        email: person.email ?? undefined,
      },
      payload: {
        count: String(claimed.length),
        url: origin ? `${origin}/${locale}/patient/medicines` : '',
      },
      locale,
    });
    return true;
  }
}
