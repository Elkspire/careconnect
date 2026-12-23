import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { PAYMENT_METHOD, type PaymentMethod } from '@careconnect/shared-types';
import type { CloseDayInput } from '@careconnect/validation';
import {
  and,
  count,
  desc,
  eq,
  gt,
  gte,
  inArray,
  isNull,
  lt,
  sql,
  sum,
} from 'drizzle-orm';
import { DRIZZLE, type Database } from '../../common/database/database.module';
import {
  appointments,
  branchCashDrawers,
  clinics,
  clinicStaff,
  dayCloses,
  insuranceClaims,
  invoicePayments,
  invoiceRefunds,
  invoices,
  paymentRequests,
  practitioners,
} from '../../common/database/schema';
import {
  clinicDateTime,
  DAY_MS,
  toClinicDateString,
} from '../booking/availability';
import { postToLedger } from '../ledger/ledger';
import { DayClosedEvent, EVENT_DAY_CLOSED } from '../notifications/events';
import { BillingService } from './billing.service';
import { dayClosed, isDayClosed, lockDrawer } from './cash-drawer';
import { countedCashLines } from './ledger-postings';

type Tx = Parameters<Parameters<Database['transaction']>[0]>[0];

/** How far back a forgotten day can still be closed, and the history goes. */
const DAYS_BACK = 30;

/**
 * The end of the day at the desk: what came in by each method, and the
 * cash that should be in the drawer (the float and the day's cash
 * payments, less cash refunds) against what was counted.
 */
@Injectable()
export class DayCloseService {
  constructor(
    @Inject(DRIZZLE) private readonly db: Database,
    private readonly billing: BillingService,
    private readonly eventEmitter: EventEmitter2,
  ) {}

  /** The day's bounds; refuses one to come, or too long ago to still count. */
  private bounds(date: string) {
    const start = clinicDateTime(date, '00:00');
    const today = clinicDateTime(toClinicDateString(new Date()), '00:00');
    const age = Math.round((today.getTime() - start.getTime()) / DAY_MS);
    if (age < 0 || age > DAYS_BACK) {
      throw new BadRequestException({
        code: 'day_out_of_range',
        message: `Pick today or one of the last ${DAYS_BACK} days`,
      });
    }
    return {
      start,
      end: new Date(start.getTime() + DAY_MS),
      isToday: age === 0,
    };
  }

  /** When a close (or reopening) counts in the books: within its own day. */
  private inDay(end: Date) {
    return new Date(Math.min(Date.now(), end.getTime() - 1000));
  }

  private async openingFloat(db: Database | Tx, clinicId: string) {
    const [drawer] = await db
      .select({ openingFloat: branchCashDrawers.openingFloat })
      .from(branchCashDrawers)
      .where(eq(branchCashDrawers.clinicId, clinicId))
      .limit(1);
    return drawer?.openingFloat ?? 0;
  }

  private async collections(
    db: Database | Tx,
    clinicId: string,
    { start, end }: { start: Date; end: Date },
  ) {
    // Paid in the app is CareConnect's to pay out, not the desk's takings.
    const online = sql<boolean>`${invoicePayments.onlinePaymentId} is not null`;
    const rows = await db
      .select({
        method: invoicePayments.method,
        online,
        amount: sum(invoicePayments.amount).mapWith(Number),
      })
      .from(invoicePayments)
      .innerJoin(invoices, eq(invoices.id, invoicePayments.invoiceId))
      .where(
        and(
          eq(invoices.clinicId, clinicId),
          gte(invoicePayments.receivedAt, start),
          lt(invoicePayments.receivedAt, end),
        ),
      )
      .groupBy(invoicePayments.method, online);
    const atDesk = rows.filter((r) => !r.online);
    return {
      ...(Object.fromEntries(
        PAYMENT_METHOD.map((m) => [
          m,
          atDesk.find((r) => r.method === m)?.amount ?? 0,
        ]),
      ) as Record<PaymentMethod, number>),
      online: rows
        .filter((r) => r.online)
        .reduce((total, r) => total + r.amount, 0),
    };
  }

  /**
   * What was given back that day, by how: whenever it had been paid. What
   * went back through the app (CareConnect's provider) isn't the desk's,
   * like what came in that way; it's counted on its own.
   */
  private async refunds(
    db: Database | Tx,
    clinicId: string,
    { start, end }: { start: Date; end: Date },
  ) {
    const rows = await db
      .select({
        method: invoiceRefunds.method,
        online: invoiceRefunds.viaGateway,
        amount: sum(invoiceRefunds.amount).mapWith(Number),
      })
      .from(invoiceRefunds)
      .innerJoin(invoices, eq(invoices.id, invoiceRefunds.invoiceId))
      .where(
        and(
          eq(invoices.clinicId, clinicId),
          gte(invoiceRefunds.refundedAt, start),
          lt(invoiceRefunds.refundedAt, end),
        ),
      )
      .groupBy(invoiceRefunds.method, invoiceRefunds.viaGateway);
    const atDesk = rows.filter((r) => !r.online);
    return {
      cash: atDesk.find((r) => r.method === 'cash')?.amount ?? 0,
      total: atDesk.reduce((total, r) => total + r.amount, 0),
      online: rows
        .filter((r) => r.online)
        .reduce((total, r) => total + r.amount, 0),
    };
  }

  /** What the drawer should be holding. Take lockDrawer first. */
  async cashInDrawer(tx: Tx, clinicId: string, date: string) {
    const bounds = this.bounds(date);
    const openingFloat = await this.openingFloat(tx, clinicId);
    const { cash } = await this.collections(tx, clinicId, bounds);
    const refunds = await this.refunds(tx, clinicId, bounds);
    return openingFloat + cash - refunds.cash;
  }

  /** Requests a patient could still approve: their money isn't in yet. */
  private async waitingRequests(db: Database | Tx, clinicId: string) {
    const [row] = await db
      .select({ n: count() })
      .from(paymentRequests)
      .where(
        and(
          eq(paymentRequests.clinicId, clinicId),
          eq(paymentRequests.status, 'pending'),
          gt(paymentRequests.expiresAt, new Date()),
        ),
      );
    return row!.n;
  }

  /** Closes since `since`, newest first, without the reopened ones. */
  private closesSince(clinicId: string, since: string) {
    return this.db
      .select({
        date: dayCloses.businessDate,
        openingFloat: dayCloses.openingFloat,
        cashPayments: dayCloses.cashPayments,
        cashRefunds: dayCloses.cashRefunds,
        expectedCash: dayCloses.expectedCash,
        countedCash: dayCloses.countedCash,
        note: dayCloses.note,
        closedAt: dayCloses.closedAt,
        closedByName: sql<
          string | null
        >`coalesce(${practitioners.fullName}, ${clinicStaff.fullName})`,
      })
      .from(dayCloses)
      .leftJoin(practitioners, eq(practitioners.id, dayCloses.closedBy))
      .leftJoin(
        clinicStaff,
        and(
          eq(clinicStaff.userId, dayCloses.closedBy),
          eq(clinicStaff.clinicId, dayCloses.clinicId),
        ),
      )
      .where(
        and(
          eq(dayCloses.clinicId, clinicId),
          gte(dayCloses.businessDate, since),
          isNull(dayCloses.reopenedAt),
        ),
      )
      .orderBy(desc(dayCloses.businessDate));
  }

  async day(clinicId: string, date = toClinicDateString(new Date())) {
    const bounds = this.bounds(date);
    const { start, end, isToday } = bounds;
    const today = clinicDateTime(toClinicDateString(new Date()), '00:00');
    const since = new Date(today.getTime() - DAYS_BACK * DAY_MS);
    const paidOn = sql<string>`to_char(${invoicePayments.receivedAt} at time zone 'Asia/Karachi', 'YYYY-MM-DD')`;
    const refundedOn = sql<string>`to_char(${invoiceRefunds.refundedAt} at time zone 'Asia/Karachi', 'YYYY-MM-DD')`;

    const [
      closes,
      byMethod,
      refunds,
      setFloat,
      [visits],
      [claims],
      waitingRequests,
      paidDays,
      refundDays,
      desk,
    ] = await Promise.all([
      this.closesSince(clinicId, toClinicDateString(since)),
      this.collections(this.db, clinicId, bounds),
      this.refunds(this.db, clinicId, bounds),
      this.openingFloat(this.db, clinicId),
      this.db
        .select({
          seen: sql<number>`count(*) filter (where ${appointments.status} = 'completed')`.mapWith(
            Number,
          ),
          noShows:
            sql<number>`count(*) filter (where ${appointments.status} = 'no_show')`.mapWith(
              Number,
            ),
        })
        .from(appointments)
        .where(
          and(
            eq(appointments.clinicId, clinicId),
            inArray(appointments.status, ['completed', 'no_show']),
            gte(appointments.scheduledStart, start),
            lt(appointments.scheduledStart, end),
          ),
        ),
      this.db
        .select({
          amount:
            sql<number>`coalesce(sum(${insuranceClaims.amount}), 0)`.mapWith(
              Number,
            ),
        })
        .from(insuranceClaims)
        .where(
          and(
            eq(insuranceClaims.clinicId, clinicId),
            gte(insuranceClaims.createdAt, start),
            lt(insuranceClaims.createdAt, end),
          ),
        ),
      isToday ? this.waitingRequests(this.db, clinicId) : 0,
      this.db
        .select({ date: paidOn })
        .from(invoicePayments)
        .innerJoin(invoices, eq(invoices.id, invoicePayments.invoiceId))
        .where(
          and(
            eq(invoices.clinicId, clinicId),
            gte(invoicePayments.receivedAt, since),
            lt(invoicePayments.receivedAt, today),
            // The desk has nothing to close for what came in through the app.
            isNull(invoicePayments.onlinePaymentId),
          ),
        )
        .groupBy(sql`1`)
        .orderBy(sql`1 desc`),
      this.db
        .selectDistinct({ date: refundedOn })
        .from(invoiceRefunds)
        .innerJoin(invoices, eq(invoices.id, invoiceRefunds.invoiceId))
        .where(
          and(
            eq(invoices.clinicId, clinicId),
            gte(invoiceRefunds.refundedAt, since),
            lt(invoiceRefunds.refundedAt, today),
            // Nor for what went back through the app.
            eq(invoiceRefunds.viaGateway, false),
          ),
        ),
      isToday ? this.billing.desk(clinicId) : null,
    ]);

    const close = closes.find((c) => c.date === date) ?? null;
    // Once closed, as it was then: the owner may have changed the float.
    const openingFloat = close?.openingFloat ?? setFloat;
    const cashPayments = close?.cashPayments ?? byMethod.cash;
    const cashRefunds = close?.cashRefunds ?? refunds.cash;
    return {
      date,
      isToday,
      byMethod: Object.fromEntries(
        PAYMENT_METHOD.map((m) => [m, byMethod[m]]),
      ) as Record<PaymentMethod, number>,
      collected: PAYMENT_METHOD.reduce((total, m) => total + byMethod[m], 0),
      /** Paid by patients in the app: CareConnect pays it out; not in `collected`. */
      paidOnline: byMethod.online,
      /** Given back, by any method; not taken off `collected`. */
      refunded: refunds.total,
      /** Given back through the app that day: not from the drawer. */
      refundedOnline: refunds.online,
      /** Put on payers' claims: owed, not collected. */
      claimed: claims!.amount,
      openingFloat,
      cashPayments,
      cashRefunds,
      expectedCash: openingFloat + cashPayments - cashRefunds,
      seen: visits!.seen,
      noShows: visits!.noShows,
      stillToPay: desk?.toCollect.length ?? 0,
      waitingRequests,
      close,
      history: closes,
      /** Past days that moved money and were never closed. */
      notClosed: [...new Set([...paidDays, ...refundDays].map((d) => d.date))]
        .sort()
        .reverse()
        .filter((d) => !closes.some((c) => c.date === d)),
    };
  }

  async close(clinicId: string, input: CloseDayInput, callerId: string) {
    const bounds = this.bounds(input.date);
    await this.db.transaction(async (tx) => {
      await lockDrawer(tx, clinicId);
      if (await isDayClosed(tx, clinicId, input.date)) throw dayClosed();
      if (bounds.isToday && (await this.waitingRequests(tx, clinicId)) > 0) {
        throw new ConflictException({
          code: 'requests_waiting',
          message:
            'A wallet payment is waiting on a patient; let it finish or cancel it first',
        });
      }
      const openingFloat = await this.openingFloat(tx, clinicId);
      const { cash } = await this.collections(tx, clinicId, bounds);
      const refunds = await this.refunds(tx, clinicId, bounds);
      if (openingFloat + cash - refunds.cash !== input.expectedCash) {
        throw new ConflictException({
          code: 'cash_changed',
          message: 'The expected cash has changed; check the count again',
        });
      }
      const [branch] = await tx
        .select({ organisationId: clinics.organisationId })
        .from(clinics)
        .where(eq(clinics.id, clinicId))
        .limit(1);
      if (!branch) throw new NotFoundException('Clinic not found');
      const [close] = await tx
        .insert(dayCloses)
        .values({
          organisationId: branch.organisationId,
          clinicId,
          businessDate: input.date,
          openingFloat,
          cashPayments: cash,
          cashRefunds: refunds.cash,
          countedCash: input.countedCash,
          note: input.note || null,
          closedBy: callerId,
        })
        .returning({ id: dayCloses.id });
      await postToLedger(tx, {
        organisationId: branch.organisationId,
        clinicId,
        kind: 'day_close',
        sourceId: close!.id,
        occurredAt: this.inDay(bounds.end),
        createdBy: callerId,
        lines: countedCashLines(input.countedCash - input.expectedCash),
      });
    });
    const day = await this.day(clinicId, input.date);
    // Awaited: Vercel can freeze the function once the response is sent.
    await this.eventEmitter.emitAsync(
      EVENT_DAY_CLOSED,
      new DayClosedEvent(clinicId, callerId, {
        date: input.date,
        collected: day.collected,
        refunded: day.refunded,
        expectedCash: input.expectedCash,
        countedCash: input.countedCash,
        note: input.note || null,
      }),
    );
    return day;
  }

  /** The owner's: payments can be taken again, and the day closed again. */
  async reopen(clinicId: string, date: string, callerId: string) {
    const { end } = this.bounds(date);
    await this.db.transaction(async (tx) => {
      const [row] = await tx
        .update(dayCloses)
        .set({ reopenedAt: new Date(), reopenedBy: callerId })
        .where(
          and(
            eq(dayCloses.clinicId, clinicId),
            eq(dayCloses.businessDate, date),
            isNull(dayCloses.reopenedAt),
          ),
        )
        .returning({
          id: dayCloses.id,
          organisationId: dayCloses.organisationId,
          expectedCash: dayCloses.expectedCash,
          countedCash: dayCloses.countedCash,
        });
      if (!row) {
        throw new ConflictException({
          code: 'day_not_closed',
          message: 'That day isn’t closed',
        });
      }
      // It will be counted again: the difference is taken back out.
      await postToLedger(tx, {
        organisationId: row.organisationId,
        clinicId,
        kind: 'day_reopen',
        sourceId: row.id,
        occurredAt: this.inDay(end),
        createdBy: callerId,
        lines: countedCashLines(row.expectedCash - row.countedCash),
      });
    });
    return this.day(clinicId, date);
  }
}
