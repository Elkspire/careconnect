import {
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { RefundPaymentInput } from '@careconnect/validation';
import { and, eq, sql } from 'drizzle-orm';
import { DRIZZLE, type Database } from '../../common/database/database.module';
import {
  appointments,
  invoicePayments,
  invoiceRefunds,
  invoices,
} from '../../common/database/schema';
import { toClinicDateString } from '../booking/availability';
import { postToLedger } from '../ledger/ledger';
import { assertDayOpen } from './cash-drawer';
import { DayCloseService } from './day-close.service';
import { refundLines } from './ledger-postings';

/**
 * Giving money back at the desk, once the visit is over: cancelled after
 * an advance, or finished. While the patient is still here the invoice can
 * change, so there's nothing to refund yet.
 */
@Injectable()
export class RefundsService {
  constructor(
    @Inject(DRIZZLE) private readonly db: Database,
    private readonly dayClose: DayCloseService,
  ) {}

  async refund(
    clinicId: string,
    invoiceId: string,
    paymentId: string,
    input: RefundPaymentInput,
    callerId: string,
  ) {
    return this.db.transaction(async (tx) => {
      // The invoice, then the drawer: the order payments lock them in.
      const [invoice] = await tx
        .select({
          organisationId: invoices.organisationId,
          status: appointments.status,
        })
        .from(invoices)
        .innerJoin(appointments, eq(appointments.id, invoices.appointmentId))
        .where(and(eq(invoices.id, invoiceId), eq(invoices.clinicId, clinicId)))
        .for('update', { of: invoices })
        .limit(1);
      const [payment] = await tx
        .select({
          amount: invoicePayments.amount,
          method: invoicePayments.method,
          onlinePaymentId: invoicePayments.onlinePaymentId,
        })
        .from(invoicePayments)
        .where(
          and(
            eq(invoicePayments.id, paymentId),
            eq(invoicePayments.invoiceId, invoiceId),
          ),
        )
        .limit(1);
      if (!invoice || !payment) {
        throw new NotFoundException('Payment not found');
      }
      if (invoice.status !== 'cancelled' && invoice.status !== 'completed') {
        throw new ConflictException({
          code: 'visit_open',
          message: 'Finish or cancel the visit before refunding it',
        });
      }
      // Paid in the app: CareConnect's provider holds it, so the desk can
      // only give it back from the drawer.
      if (payment.onlinePaymentId && input.method !== 'cash') {
        throw new ConflictException({
          code: 'refund_method',
          message: 'Paid in the app: refund it in cash',
        });
      }
      if (input.method !== 'cash' && input.method !== payment.method) {
        throw new ConflictException({
          code: 'refund_method',
          message: 'Refund it the way it was paid, or in cash',
        });
      }
      await assertDayOpen(tx, clinicId);
      const [before] = await tx
        .select({
          refunded:
            sql<number>`coalesce(sum(${invoiceRefunds.amount}), 0)`.mapWith(
              Number,
            ),
        })
        .from(invoiceRefunds)
        .where(eq(invoiceRefunds.paymentId, paymentId));
      if (input.amount > payment.amount - before!.refunded) {
        throw new ConflictException({
          code: 'over_refund',
          message: 'That is more than is left of this payment',
        });
      }
      // The drawer can't hand over more than it should be holding.
      if (
        input.method === 'cash' &&
        input.amount >
          (await this.dayClose.cashInDrawer(
            tx,
            clinicId,
            toClinicDateString(new Date()),
          ))
      ) {
        throw new ConflictException({
          code: 'drawer_short',
          message: 'There isn’t that much cash in the drawer',
        });
      }

      const [refund] = await tx
        .insert(invoiceRefunds)
        .values({
          organisationId: invoice.organisationId,
          invoiceId,
          paymentId,
          amount: input.amount,
          method: input.method,
          reason: input.reason,
          reference: input.method === 'cash' ? null : input.reference,
          refundedBy: callerId,
        })
        .returning({
          id: invoiceRefunds.id,
          number: invoiceRefunds.number,
          amount: invoiceRefunds.amount,
          refundedAt: invoiceRefunds.refundedAt,
        });
      await postToLedger(tx, {
        organisationId: invoice.organisationId,
        clinicId,
        kind: 'refund',
        sourceId: refund!.id,
        occurredAt: refund!.refundedAt,
        createdBy: callerId,
        lines: refundLines(
          input.method,
          input.amount,
          invoice.status === 'completed',
        ),
      });
      // Other desks reload.
      await tx
        .update(invoices)
        .set({ updatedAt: new Date() })
        .where(eq(invoices.id, invoiceId));
      return refund!;
    });
  }
}
