import {
  ConflictException,
  ForbiddenException,
  HttpException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { staffPermissions } from '@careconnect/shared-types';
import type { RefundPaymentInput } from '@careconnect/validation';
import { and, eq, sql } from 'drizzle-orm';
import { DRIZZLE, type Database } from '../../common/database/database.module';
import {
  appointments,
  clinicStaff,
  invoicePayments,
  invoiceRefunds,
  invoices,
  onlinePayments,
  organisations,
} from '../../common/database/schema';
import type { RequestOrigin } from '../../common/util/request-origin';
import { AuditLogService } from '../audit/audit.service';
import { toClinicDateString } from '../booking/availability';
import { postToLedger } from '../ledger/ledger';
import { assertDayOpen } from './cash-drawer';
import { DayCloseService } from './day-close.service';
import { gatewayRefundLines, refundLines } from './ledger-postings';
import { PaymentWebhooksService } from './payment-webhooks.service';

type Tx = Parameters<Parameters<Database['transaction']>[0]>[0];

/** Who's giving money back, for the permission check and the audit trail. */
export interface RefundActor extends RequestOrigin {
  userId: string | null;
  /** Their role at the branch, 'patient' or 'system'. */
  role: string;
}

/** Visit statuses after which money can be given back. */
const OVER = ['cancelled', 'completed', 'no_show'];

/** The invoice, as locked for a refund. */
interface RefundInvoice {
  id: string;
  organisationId: string;
  clinicId: string;
  number: number;
  patientId: string;
  status: string;
}

/** The payment being refunded, with what's already gone back of it. */
interface RefundPayment {
  id: string;
  number: number;
  amount: number;
  method: (typeof invoicePayments.$inferSelect)['method'];
  onlinePaymentId: string | null;
  refunded: number;
}

/**
 * Giving money back once the visit is over (cancelled, finished or missed).
 * Only staff with issueRefunds (the owner, and whoever they give it to),
 * and every refund, and every attempt refused, goes in the audit trail.
 *
 * Paid at the desk, it's handed back from the drawer, or reversed the way
 * it was paid. Paid in the app, it can go back through the provider that
 * took it (the whole payment), or in cash; a visit paid for as it was booked
 * goes back that way by itself when it's cancelled (PrepaymentsService).
 */
@Injectable()
export class RefundsService {
  private readonly logger = new Logger(RefundsService.name);
  private platformId: string | null = null;

  constructor(
    @Inject(DRIZZLE) private readonly db: Database,
    private readonly dayClose: DayCloseService,
    private readonly audit: AuditLogService,
    private readonly webhooks: PaymentWebhooksService,
  ) {}

  async refund(
    clinicId: string,
    invoiceId: string,
    paymentId: string,
    input: RefundPaymentInput,
    actor: RefundActor,
  ) {
    try {
      return await this.give(clinicId, invoiceId, paymentId, input, actor);
    } catch (err) {
      if (
        err instanceof HttpException &&
        (err.getStatus() === 403 || err.getStatus() === 409)
      ) {
        await this.recordRefused(
          clinicId,
          invoiceId,
          paymentId,
          input,
          actor,
          err,
        );
      }
      throw err;
    }
  }

  private async give(
    clinicId: string,
    invoiceId: string,
    paymentId: string,
    input: RefundPaymentInput,
    actor: RefundActor,
  ) {
    await this.assertMayRefund(clinicId, actor.userId);
    const job = await this.db.transaction(async (tx) => {
      // The invoice, then the drawer: the order payments lock them in.
      const invoice = await this.lockInvoice(tx, { invoiceId, clinicId });
      const payment = invoice && (await this.payment(tx, invoiceId, paymentId));
      if (!invoice || !payment) {
        throw new NotFoundException('Payment not found');
      }
      if (!OVER.includes(invoice.status)) {
        throw new ConflictException({
          code: 'visit_open',
          message: 'Finish or cancel the visit before refunding it',
        });
      }
      if (input.amount > payment.amount - payment.refunded) {
        throw new ConflictException({
          code: 'over_refund',
          message: 'That is more than is left of this payment',
        });
      }

      // Paid in the app, and going back the same way: through the provider.
      if (payment.onlinePaymentId && input.method === payment.method) {
        if (input.amount !== payment.amount || payment.refunded > 0) {
          throw new ConflictException({
            code: 'refund_whole',
            message:
              'Back through the app it goes whole, once; give part of it back in cash',
          });
        }
        const refund = await this.throughGateway(tx, invoice, payment, {
          reason: input.reason,
          actor,
          automatic: false,
        });
        return { refund, onlinePaymentId: payment.onlinePaymentId };
      }
      if (payment.onlinePaymentId && input.method !== 'cash') {
        throw new ConflictException({
          code: 'refund_method',
          message: 'Paid in the app: refund it the same way, or in cash',
        });
      }
      if (input.method !== 'cash' && input.method !== payment.method) {
        throw new ConflictException({
          code: 'refund_method',
          message: 'Refund it the way it was paid, or in cash',
        });
      }
      await assertDayOpen(tx, clinicId);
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
          refundedBy: actor.userId,
        })
        .returning(refundColumns);
      await postToLedger(tx, {
        organisationId: invoice.organisationId,
        clinicId,
        kind: 'refund',
        sourceId: refund!.id,
        occurredAt: refund!.refundedAt,
        createdBy: actor.userId,
        lines: refundLines(
          input.method,
          input.amount,
          invoice.status === 'completed',
        ),
      });
      await this.recordRefund(
        tx,
        invoice,
        payment,
        { ...refund!, method: input.method },
        {
          reason: input.reason,
          actor,
          viaGateway: false,
          automatic: false,
        },
      );
      // Other desks reload.
      await this.touch(tx, invoiceId);
      return { refund: refund!, onlinePaymentId: null };
    });
    if (job.onlinePaymentId) {
      await this.webhooks.sendRefund({
        kind: 'online',
        id: job.onlinePaymentId,
      });
    }
    return job.refund;
  }

  /**
   * Everything paid in the app for these visits, now cancelled, that hasn't
   * gone back: sent back through the provider, each visit in its own
   * transaction. Safe to repeat. Returns how many payments were refunded.
   */
  async refundCancelledVisits(
    appointmentIds: string[],
    actor: RefundActor,
  ): Promise<number> {
    let sent = 0;
    for (const appointmentId of appointmentIds) {
      try {
        const jobs = await this.db.transaction(async (tx) => {
          const invoice = await this.lockInvoice(tx, { appointmentId });
          if (invoice?.status !== 'cancelled') return [];
          const paid = await tx
            .select({ id: invoicePayments.id })
            .from(invoicePayments)
            .innerJoin(
              onlinePayments,
              eq(onlinePayments.id, invoicePayments.onlinePaymentId),
            )
            .where(
              and(
                eq(invoicePayments.invoiceId, invoice.id),
                sql`${onlinePayments.refundStatus} is null`,
              ),
            );
          const jobs: string[] = [];
          for (const { id } of paid) {
            const payment = await this.payment(tx, invoice.id, id);
            // Whole payments only; one part-refunded at the desk is left
            // for the desk.
            if (!payment?.onlinePaymentId || payment.refunded > 0) continue;
            await this.throughGateway(tx, invoice, payment, {
              reason: 'Visit cancelled',
              actor,
              automatic: true,
            });
            jobs.push(payment.onlinePaymentId);
          }
          return jobs;
        });
        for (const id of jobs) {
          await this.webhooks.sendRefund({ kind: 'online', id });
          sent++;
        }
      } catch (err) {
        // Left for the 5-minute sweep to try again.
        this.logger.error(
          `Refund for cancelled visit ${appointmentId} failed: ${String(err)}`,
        );
      }
    }
    return sent;
  }

  /** Cancelled visits with money paid in the app that hasn't gone back (the sweep). */
  async cancelledAwaitingRefund(): Promise<string[]> {
    const rows = await this.db
      .selectDistinct({ id: appointments.id })
      .from(invoicePayments)
      .innerJoin(invoices, eq(invoices.id, invoicePayments.invoiceId))
      .innerJoin(appointments, eq(appointments.id, invoices.appointmentId))
      .innerJoin(
        onlinePayments,
        eq(onlinePayments.id, invoicePayments.onlinePaymentId),
      )
      .where(
        and(
          eq(appointments.status, 'cancelled'),
          sql`${onlinePayments.refundStatus} is null`,
          sql`not exists (select 1 from ${invoiceRefunds}
            where ${invoiceRefunds.paymentId} = ${invoicePayments.id})`,
        ),
      )
      .limit(100);
    return rows.map((r) => r.id);
  }

  // ---- the parts ----

  /**
   * An in-app payment going back whole through the provider: recorded now,
   * in both sets of books, and marked due on the payment; the caller sends
   * it once this commits (PaymentWebhooksService.sendRefund). Not the
   * desk's money, so the drawer and a closed day don't come into it.
   */
  private async throughGateway(
    tx: Tx,
    invoice: RefundInvoice,
    payment: RefundPayment,
    how: { reason: string; actor: RefundActor; automatic: boolean },
  ) {
    const [online] = await tx
      .select({
        status: onlinePayments.status,
        refundStatus: onlinePayments.refundStatus,
        amount: onlinePayments.amount,
        bills: sql<number>`(select count(*) from online_payment_items i
          where i.online_payment_id = "online_payments"."id")`.mapWith(Number),
      })
      .from(onlinePayments)
      .where(eq(onlinePayments.id, payment.onlinePaymentId!))
      .for('update')
      .limit(1);
    // One payment for several bills goes back through the provider all at
    // once or not at all; the desk refunds its part in cash.
    if (
      !online ||
      online.status !== 'approved' ||
      online.refundStatus !== null ||
      online.bills !== 1 ||
      online.amount !== payment.amount
    ) {
      throw new ConflictException({
        code: 'refund_gateway',
        message:
          'This payment can’t go back through the app; refund it in cash',
      });
    }
    const [refund] = await tx
      .insert(invoiceRefunds)
      .values({
        organisationId: invoice.organisationId,
        invoiceId: invoice.id,
        paymentId: payment.id,
        amount: payment.amount,
        method: payment.method,
        reason: how.reason,
        reference: null,
        viaGateway: true,
        automatic: how.automatic,
        refundedBy: how.actor.userId,
      })
      .returning(refundColumns);
    const lines = gatewayRefundLines(
      payment.amount,
      invoice.status === 'completed',
      invoice.organisationId,
    );
    const posting = {
      kind: 'refund' as const,
      sourceId: refund!.id,
      occurredAt: refund!.refundedAt,
      createdBy: how.actor.userId,
    };
    await postToLedger(tx, {
      ...posting,
      organisationId: invoice.organisationId,
      clinicId: invoice.clinicId,
      lines: lines.practice,
    });
    await postToLedger(tx, {
      ...posting,
      organisationId: await this.careconnectId(tx),
      lines: lines.careconnect,
    });
    await tx
      .update(onlinePayments)
      .set({ refundStatus: 'due' })
      .where(eq(onlinePayments.id, payment.onlinePaymentId!));
    await this.recordRefund(tx, invoice, payment, refund!, {
      reason: how.reason,
      actor: how.actor,
      viaGateway: true,
      automatic: how.automatic,
    });
    await this.touch(tx, invoice.id);
    return refund!;
  }

  /** issueRefunds at this branch: the owner, or someone they gave it to. */
  private async assertMayRefund(clinicId: string, userId: string | null) {
    const [staff] = userId
      ? await this.db
          .select({
            role: clinicStaff.role,
            revokedPermissions: clinicStaff.revokedPermissions,
          })
          .from(clinicStaff)
          .where(
            and(
              eq(clinicStaff.clinicId, clinicId),
              eq(clinicStaff.userId, userId),
              eq(clinicStaff.status, 'active'),
            ),
          )
          .limit(1)
      : [];
    if (
      !staff ||
      !staffPermissions(staff.role, staff.revokedPermissions).includes(
        'issueRefunds',
      )
    ) {
      throw new ForbiddenException({
        code: 'refund_not_allowed',
        message: 'You don’t have permission to give refunds; ask the owner',
      });
    }
  }

  private async lockInvoice(
    tx: Tx,
    by: { invoiceId: string; clinicId: string } | { appointmentId: string },
  ): Promise<RefundInvoice | undefined> {
    const [invoice] = await tx
      .select({
        id: invoices.id,
        organisationId: invoices.organisationId,
        clinicId: invoices.clinicId,
        number: invoices.number,
        patientId: appointments.patientId,
        status: appointments.status,
      })
      .from(invoices)
      .innerJoin(appointments, eq(appointments.id, invoices.appointmentId))
      .where(
        'appointmentId' in by
          ? eq(invoices.appointmentId, by.appointmentId)
          : and(
              eq(invoices.id, by.invoiceId),
              eq(invoices.clinicId, by.clinicId),
            ),
      )
      .for('update', { of: invoices })
      .limit(1);
    return invoice;
  }

  private async payment(
    tx: Tx,
    invoiceId: string,
    paymentId: string,
  ): Promise<RefundPayment | undefined> {
    const [payment] = await tx
      .select({
        id: invoicePayments.id,
        number: invoicePayments.number,
        amount: invoicePayments.amount,
        method: invoicePayments.method,
        onlinePaymentId: invoicePayments.onlinePaymentId,
        // Spelt out: drizzle leaves columns unqualified in a one-table
        // select, and "id" in here would be the refund's.
        refunded: sql<number>`(select coalesce(sum(r.amount), 0)
          from invoice_refunds r where r.payment_id = "invoice_payments"."id")`.mapWith(
          Number,
        ),
      })
      .from(invoicePayments)
      .where(
        and(
          eq(invoicePayments.id, paymentId),
          eq(invoicePayments.invoiceId, invoiceId),
        ),
      )
      .limit(1);
    return payment;
  }

  /** The refund in the audit trail, in the transaction that made it. */
  private recordRefund(
    tx: Tx,
    invoice: RefundInvoice,
    payment: RefundPayment,
    refund: { id: string; number: number; amount: number; method?: string },
    how: {
      reason: string;
      actor: RefundActor;
      viaGateway: boolean;
      automatic: boolean;
    },
  ) {
    return this.audit.record(
      {
        actorUserId: how.actor.userId,
        actorRole: how.actor.role,
        ipAddress: how.actor.ipAddress,
        userAgent: how.actor.userAgent,
        action: 'create',
        resourceType: 'refund',
        resourceId: refund.id,
        clinicId: invoice.clinicId,
        patientId: invoice.patientId,
        metadata: {
          amount: refund.amount,
          method: how.viaGateway ? payment.method : refund.method,
          viaGateway: how.viaGateway,
          automatic: how.automatic,
          reason: how.reason,
          refundNumber: refund.number,
          receiptNumber: payment.number,
          invoiceNumber: invoice.number,
        },
      },
      tx,
    );
  }

  /**
   * A refund that was refused, in the audit trail: who tried, how much, and
   * why not. Never in the way of the refusal itself.
   */
  private async recordRefused(
    clinicId: string,
    invoiceId: string,
    paymentId: string,
    input: RefundPaymentInput,
    actor: RefundActor,
    err: HttpException,
  ) {
    try {
      const [found] = await this.db
        .select({
          patientId: appointments.patientId,
          invoiceNumber: invoices.number,
          receiptNumber: invoicePayments.number,
        })
        .from(invoices)
        .innerJoin(appointments, eq(appointments.id, invoices.appointmentId))
        .leftJoin(
          invoicePayments,
          and(
            eq(invoicePayments.id, paymentId),
            eq(invoicePayments.invoiceId, invoices.id),
          ),
        )
        .where(and(eq(invoices.id, invoiceId), eq(invoices.clinicId, clinicId)))
        .limit(1);
      const body = err.getResponse();
      const code =
        typeof body === 'object' && body && 'code' in body
          ? String(body.code)
          : null;
      await this.audit.record({
        actorUserId: actor.userId,
        actorRole: actor.role,
        ipAddress: actor.ipAddress,
        userAgent: actor.userAgent,
        action: 'create',
        resourceType: 'refund_refused',
        resourceId: paymentId,
        clinicId,
        patientId: found?.patientId,
        metadata: {
          amount: input.amount,
          method: input.method,
          reason: input.reason,
          code,
          message: err.message,
          invoiceNumber: found?.invoiceNumber ?? null,
          receiptNumber: found?.receiptNumber ?? null,
        },
      });
    } catch (auditErr) {
      this.logger.error(
        `Refused refund not recorded (payment ${paymentId}): ${String(auditErr)}`,
      );
    }
  }

  private async touch(tx: Tx, invoiceId: string) {
    await tx
      .update(invoices)
      .set({ updatedAt: new Date() })
      .where(eq(invoices.id, invoiceId));
  }

  /** CareConnect's own organisation, whose books hold what's paid in the app. */
  private async careconnectId(tx: Tx): Promise<string> {
    if (this.platformId) return this.platformId;
    const [platform] = await tx
      .select({ id: organisations.id })
      .from(organisations)
      .where(eq(organisations.type, 'platform'))
      .limit(1);
    if (!platform) throw new Error('No platform organisation to post to');
    this.platformId = platform.id;
    return platform.id;
  }
}

const refundColumns = {
  id: invoiceRefunds.id,
  number: invoiceRefunds.number,
  amount: invoiceRefunds.amount,
  refundedAt: invoiceRefunds.refundedAt,
};
