import type { IncomingHttpHeaders } from 'node:http';
import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { and, desc, eq, inArray, isNotNull, isNull, sql } from 'drizzle-orm';
import { DRIZZLE, type Database } from '../../common/database/database.module';
import {
  authUsers,
  clinics,
  appointments,
  invoices,
  onlinePayments,
  patients,
  paymentRequests,
  paymentWebhookEvents,
  type RefundStatus,
} from '../../common/database/schema';
import { NotificationDispatcher } from '../notifications/notification-dispatcher.service';
import {
  EVENT_PREPAID_VISIT_CONFIRMED,
  PrepaidVisitConfirmedEvent,
} from '../notifications/events';
import { toNotificationLocale } from '../notifications/templates';
import { BillingService } from './billing.service';
import { ONLINE_GATEWAY, type OnlinePaymentGateway } from './online-gateway';
import { PatientBillsService } from './patient-bills.service';
import {
  type GatewayEvent,
  newSandboxEventId,
  SandboxWebhookVerifier,
  WEBHOOK_VERIFIERS,
  WebhookPayloadError,
  WebhookSignatureError,
  type WebhookVerifier,
} from './payment-webhooks';
import type { GatewayOutcome, WaitingWebhooks } from './settlement';
import { WALLET_GATEWAY, type WalletGateway } from './wallet-gateway';

type Tx = Parameters<Parameters<Database['transaction']>[0]>[0];
type EventRow = typeof paymentWebhookEvents.$inferSelect;
type WebhookStatus = EventRow['status'];

/** A desk's wallet request or a patient's in-app payment. */
export type PaymentKind = 'request' | 'online';
interface Target {
  kind: PaymentKind;
  id: string;
  providerRef: string;
  amount: number;
  gatewayTxnId: string | null;
}
export interface RefundJob {
  kind: PaymentKind;
  id: string;
}
/** What applying one event did, and what to do once it's committed. */
interface Applied {
  status: WebhookStatus;
  refunds: RefundJob[];
  confirmed: RefundJob[];
  /** Visits paid for as they were booked, booked now. */
  visits?: string[];
}

/**
 * Payment gateways' webhooks: checked, kept once, matched to their payment
 * and applied. See docs/payment-webhooks.md.
 *
 * - A delivery whose provider and event id were seen before is a retry: it
 *   answers as it did the first time and changes nothing.
 * - It's matched by our reference, else the gateway's transaction ID. One
 *   that matches nothing waits (unmatched) until a payment learns that
 *   transaction ID, or an admin matches it by hand.
 * - An approval after the payment closed still goes on the bills if they
 *   owe it; if not, the money goes back through the gateway.
 */
@Injectable()
export class PaymentWebhooksService implements WaitingWebhooks {
  private readonly logger = new Logger(PaymentWebhooksService.name);

  constructor(
    @Inject(DRIZZLE) private readonly db: Database,
    @Inject(WEBHOOK_VERIFIERS)
    private readonly verifiers: Map<string, WebhookVerifier>,
    @Inject(WALLET_GATEWAY) private readonly wallets: WalletGateway,
    @Inject(ONLINE_GATEWAY) private readonly online: OnlinePaymentGateway,
    private readonly billing: BillingService,
    private readonly bills: PatientBillsService,
    private readonly notifications: NotificationDispatcher,
    private readonly config: ConfigService,
    private readonly events: EventEmitter2,
  ) {}

  // ---- receiving ----

  async receive(
    provider: string,
    raw: Buffer | undefined,
    headers: IncomingHttpHeaders,
  ) {
    const verifier = this.verifiers.get(provider);
    if (!verifier) throw new NotFoundException('Unknown payment provider');
    if (!raw?.length) {
      throw new BadRequestException({
        code: 'bad_payload',
        message: 'Empty body',
      });
    }
    let event: GatewayEvent;
    try {
      event = verifier.verify(raw, headers);
    } catch (err) {
      if (err instanceof WebhookSignatureError) {
        this.logger.warn(`Refused a ${provider} webhook: ${err.message}`);
        throw new UnauthorizedException({
          code: 'bad_signature',
          message: 'The signature did not check out',
        });
      }
      if (err instanceof WebhookPayloadError) {
        throw new BadRequestException({
          code: 'bad_payload',
          message: err.message,
        });
      }
      throw err;
    }

    const done = await this.db.transaction(async (tx) => {
      const [row] = await tx
        .insert(paymentWebhookEvents)
        .values({
          provider,
          eventId: event.eventId,
          reference: event.reference,
          transactionId: event.transactionId,
          outcome: event.outcome,
          amount: event.amount,
          reason: event.reason,
          cardLast4: event.cardLast4,
          payload: event.payload,
          status: 'unmatched',
        })
        .onConflictDoNothing()
        .returning();
      if (!row) {
        // A retry: the provider didn't hear our first answer.
        const [seen] = await tx
          .select({ status: paymentWebhookEvents.status })
          .from(paymentWebhookEvents)
          .where(
            and(
              eq(paymentWebhookEvents.provider, provider),
              eq(paymentWebhookEvents.eventId, event.eventId),
            ),
          )
          .limit(1);
        return {
          duplicate: true,
          applied: { status: seen!.status, refunds: [], confirmed: [] },
        };
      }
      const target = await this.find(tx, provider, row);
      return {
        duplicate: false,
        applied: target
          ? await this.applyTo(tx, target, row)
          : await this.leaveUnmatched(tx, row),
      };
    });
    await this.afterCommit(done.applied);
    return {
      received: true,
      duplicate: done.duplicate,
      status: done.applied.status,
    };
  }

  /**
   * A payment just learnt the gateway's transaction ID (the gateway gave it
   * when the payment started): anything that came for that ID first and
   * waited unmatched is applied now.
   */
  async recordTransactionId(
    kind: PaymentKind,
    providerRef: string,
    gateway: string,
    transactionId: string | null,
  ): Promise<void> {
    if (!transactionId) return;
    const applied = await this.db.transaction(async (tx) => {
      if (kind === 'request') {
        await tx
          .update(paymentRequests)
          .set({ gatewayTxnId: transactionId })
          .where(
            and(
              eq(paymentRequests.providerRef, providerRef),
              isNull(paymentRequests.gatewayTxnId),
            ),
          );
      } else {
        await tx
          .update(onlinePayments)
          .set({ gatewayTxnId: transactionId })
          .where(
            and(
              eq(onlinePayments.providerRef, providerRef),
              isNull(onlinePayments.gatewayTxnId),
            ),
          );
      }
      const waiting = await tx
        .select()
        .from(paymentWebhookEvents)
        .where(
          and(
            eq(paymentWebhookEvents.provider, gateway),
            eq(paymentWebhookEvents.transactionId, transactionId),
            eq(paymentWebhookEvents.status, 'unmatched'),
            isNull(paymentWebhookEvents.resolvedAt),
          ),
        )
        .orderBy(paymentWebhookEvents.receivedAt)
        .for('update');
      const all: Applied[] = [];
      for (const row of waiting) {
        const target = await this.find(tx, gateway, row);
        if (target) all.push(await this.applyTo(tx, target, row));
      }
      return all;
    });
    for (const one of applied) await this.afterCommit(one);
  }

  // ---- matching and applying ----

  /** By our reference, else the gateway's transaction ID; on this gateway's payments only. */
  private async find(
    tx: Tx,
    provider: string,
    event: Pick<EventRow, 'reference' | 'transactionId'>,
  ): Promise<Target | null> {
    if (event.reference) {
      const found = await this.byReference(tx, provider, event.reference);
      if (found) return found;
    }
    if (!event.transactionId) return null;
    const [request] = await tx
      .select(requestTarget)
      .from(paymentRequests)
      .where(
        and(
          eq(paymentRequests.gateway, provider),
          eq(paymentRequests.gatewayTxnId, event.transactionId),
        ),
      )
      .limit(1);
    if (request) return { kind: 'request', ...request };
    const [online] = await tx
      .select(onlineTarget)
      .from(onlinePayments)
      .where(
        and(
          eq(onlinePayments.gateway, provider),
          eq(onlinePayments.gatewayTxnId, event.transactionId),
        ),
      )
      .limit(1);
    return online ? { kind: 'online', ...online } : null;
  }

  private async byReference(
    tx: Tx | Database,
    provider: string,
    reference: string,
  ): Promise<Target | null> {
    if (reference.startsWith('OP-')) {
      const [online] = await tx
        .select(onlineTarget)
        .from(onlinePayments)
        .where(
          and(
            eq(onlinePayments.providerRef, reference),
            eq(onlinePayments.gateway, provider),
          ),
        )
        .limit(1);
      return online ? { kind: 'online', ...online } : null;
    }
    const [request] = await tx
      .select(requestTarget)
      .from(paymentRequests)
      .where(
        and(
          eq(paymentRequests.providerRef, reference),
          eq(paymentRequests.gateway, provider),
        ),
      )
      .limit(1);
    return request ? { kind: 'request', ...request } : null;
  }

  private async leaveUnmatched(tx: Tx, row: EventRow): Promise<Applied> {
    await this.mark(tx, row.id, {
      status: 'unmatched',
      note: 'No payment with this reference or transaction ID yet',
    });
    return { status: 'unmatched', refunds: [], confirmed: [] };
  }

  private async applyTo(
    tx: Tx,
    target: Target,
    row: EventRow,
  ): Promise<Applied> {
    const link =
      target.kind === 'request'
        ? { paymentRequestId: target.id }
        : { onlinePaymentId: target.id };
    const mismatch = async (note: string): Promise<Applied> => {
      await this.mark(tx, row.id, { status: 'mismatch', note, ...link });
      return { status: 'mismatch', refunds: [], confirmed: [] };
    };

    if (row.transactionId) {
      if (target.gatewayTxnId && target.gatewayTxnId !== row.transactionId) {
        return mismatch(
          'The transaction ID is not the one the gateway gave this payment',
        );
      }
      if (!target.gatewayTxnId) {
        const taken = await this.find(tx, row.provider, {
          reference: null,
          transactionId: row.transactionId,
        });
        if (taken) {
          return mismatch('Another payment has this transaction ID');
        }
        await this.setTxnId(tx, target, row.transactionId);
      }
    }
    if (row.amount !== null && row.amount !== target.amount) {
      return mismatch(
        `The gateway says Rs ${row.amount}; the payment is for Rs ${target.amount}`,
      );
    }

    if (row.outcome === 'refunded') {
      const confirmed = await this.refundConfirmed(tx, target);
      await this.mark(tx, row.id, {
        status: confirmed ? 'applied' : 'ignored',
        note: confirmed ? 'Refund confirmed' : 'No refund was waiting on this',
        ...link,
      });
      return {
        status: confirmed ? 'applied' : 'ignored',
        refunds: [],
        confirmed: confirmed ? [target] : [],
      };
    }

    const outcome: GatewayOutcome =
      row.outcome === 'approved'
        ? { approved: true, cardLast4: row.cardLast4 }
        : {
            approved: false,
            failed: row.outcome === 'failed',
            reason:
              row.reason ??
              (row.outcome === 'failed'
                ? 'The payment provider could not complete it'
                : 'Declined by the payment provider'),
          };
    const settled =
      target.kind === 'request'
        ? await this.billing.settleRequest(tx, target.providerRef, outcome)
        : await this.bills.settle(tx, target.providerRef, outcome);
    await this.mark(tx, row.id, {
      status: settled.result,
      note: settled.note ?? null,
      ...link,
    });
    return {
      status: settled.result,
      refunds: settled.refund ? [target] : [],
      confirmed: [],
      visits: settled.visit ? [settled.visit] : [],
    };
  }

  private async setTxnId(tx: Tx, target: Target, transactionId: string) {
    if (target.kind === 'request') {
      await tx
        .update(paymentRequests)
        .set({ gatewayTxnId: transactionId })
        .where(eq(paymentRequests.id, target.id));
    } else {
      await tx
        .update(onlinePayments)
        .set({ gatewayTxnId: transactionId })
        .where(eq(onlinePayments.id, target.id));
    }
  }

  private async mark(
    tx: Tx,
    id: string,
    set: Partial<typeof paymentWebhookEvents.$inferInsert>,
  ) {
    await tx
      .update(paymentWebhookEvents)
      .set(set)
      .where(eq(paymentWebhookEvents.id, id));
  }

  /** The gateway says a refund we asked for has gone through. */
  private async refundConfirmed(tx: Tx, target: Target): Promise<boolean> {
    const waiting: RefundStatus[] = ['pending', 'sending', 'failed'];
    const set = { refundStatus: 'refunded' as const, refundedAt: new Date() };
    const rows =
      target.kind === 'request'
        ? await tx
            .update(paymentRequests)
            .set(set)
            .where(
              and(
                eq(paymentRequests.id, target.id),
                inArray(paymentRequests.refundStatus, waiting),
              ),
            )
            .returning({ id: paymentRequests.id })
        : await tx
            .update(onlinePayments)
            .set(set)
            .where(
              and(
                eq(onlinePayments.id, target.id),
                inArray(onlinePayments.refundStatus, waiting),
              ),
            )
            .returning({ id: onlinePayments.id });
    return rows.length > 0;
  }

  private async afterCommit(applied: Applied) {
    for (const job of applied.refunds) await this.sendRefund(job);
    for (const job of applied.confirmed) await this.tellRefunded(job);
    // Awaited: Vercel can freeze the function once the response is sent.
    for (const id of applied.visits ?? []) {
      await this.events.emitAsync(
        EVENT_PREPAID_VISIT_CONFIRMED,
        new PrepaidVisitConfirmedEvent(id),
      );
    }
  }

  // ---- refunds ----

  /**
   * Sends one refund through the gateway that took the money. Claimed
   * first (due or failed → sending), so two callers can't both send it.
   * A gateway that's down leaves it failed, for an admin to retry; an
   * admin can also take back one stuck in sending (the API stopped
   * mid-call), having checked with the gateway that it didn't go.
   */
  async sendRefund(job: RefundJob, { stuckToo = false } = {}): Promise<void> {
    const from: RefundStatus[] = stuckToo
      ? ['due', 'failed', 'sending']
      : ['due', 'failed'];
    const claimed =
      job.kind === 'request'
        ? (
            await this.db
              .update(paymentRequests)
              .set({ refundStatus: 'sending', refundError: null })
              .where(
                and(
                  eq(paymentRequests.id, job.id),
                  inArray(paymentRequests.refundStatus, from),
                ),
              )
              .returning(claimColumns(paymentRequests))
          )[0]
        : (
            await this.db
              .update(onlinePayments)
              .set({ refundStatus: 'sending', refundError: null })
              .where(
                and(
                  eq(onlinePayments.id, job.id),
                  inArray(onlinePayments.refundStatus, from),
                ),
              )
              .returning(claimColumns(onlinePayments))
          )[0];
    if (!claimed) return;
    const gateway = job.kind === 'request' ? this.wallets : this.online;
    const finish = async (set: {
      refundStatus: 'pending' | 'refunded' | 'failed';
      refundRef?: string;
      refundError?: string;
      refundedAt?: Date;
    }) => {
      if (job.kind === 'request') {
        await this.db
          .update(paymentRequests)
          .set(set)
          .where(eq(paymentRequests.id, job.id));
      } else {
        await this.db
          .update(onlinePayments)
          .set(set)
          .where(eq(onlinePayments.id, job.id));
      }
    };
    if (claimed.gateway !== gateway.name || !gateway.enabled) {
      await finish({
        refundStatus: 'failed',
        refundError: `The gateway that took it (${claimed.gateway}) is not set up`,
      });
      return;
    }
    try {
      const result = await gateway.refund({
        providerRef: claimed.providerRef,
        transactionId: claimed.gatewayTxnId,
        amount: claimed.amount,
      });
      await finish(
        result.settled
          ? {
              refundStatus: 'refunded',
              refundRef: result.refundRef,
              refundedAt: new Date(),
            }
          : { refundStatus: 'pending', refundRef: result.refundRef },
      );
      if (result.settled) await this.tellRefunded(job);
    } catch (err) {
      this.logger.warn(
        `Refund of ${claimed.providerRef} failed: ${String(err)}`,
      );
      await finish({
        refundStatus: 'failed',
        refundError: (err instanceof Error ? err.message : String(err)).slice(
          0,
          300,
        ),
      });
    }
  }

  /**
   * Tells the patient their money has gone back. Only someone with a
   * CareConnect account: notifications are kept against one.
   */
  private async tellRefunded(job: RefundJob) {
    const [row] =
      job.kind === 'request'
        ? await this.db
            .select({
              patientId: authUsers.id,
              phone: patients.phone,
              email: sql<
                string | null
              >`coalesce(${patients.email}, ${authUsers.email})`,
              locale: patients.preferredLanguage,
              from: clinics.name,
              clinicId: paymentRequests.clinicId,
              appointmentId: invoices.appointmentId,
              amount: paymentRequests.amount,
              method: paymentRequests.method,
            })
            .from(paymentRequests)
            .innerJoin(invoices, eq(invoices.id, paymentRequests.invoiceId))
            .innerJoin(
              appointments,
              eq(appointments.id, invoices.appointmentId),
            )
            .innerJoin(patients, eq(patients.id, appointments.patientId))
            .innerJoin(authUsers, eq(authUsers.id, patients.id))
            .innerJoin(clinics, eq(clinics.id, paymentRequests.clinicId))
            .where(eq(paymentRequests.id, job.id))
            .limit(1)
        : await this.db
            .select({
              patientId: authUsers.id,
              phone: patients.phone,
              email: sql<
                string | null
              >`coalesce(${patients.email}, ${authUsers.email})`,
              locale: patients.preferredLanguage,
              from: sql<string>`'CareConnect'`,
              clinicId: sql<null>`null`,
              appointmentId: sql<null>`null`,
              amount: onlinePayments.amount,
              method: onlinePayments.method,
            })
            .from(onlinePayments)
            .innerJoin(patients, eq(patients.id, onlinePayments.accountId))
            .innerJoin(authUsers, eq(authUsers.id, patients.id))
            .where(eq(onlinePayments.id, job.id))
            .limit(1);
    if (!row) return;
    const locale = toNotificationLocale(row.locale);
    const origin = this.config.get<string>('WEB_ORIGIN');
    try {
      await this.notifications.dispatch({
        eventType: 'billing.payment_refunded',
        templateKey: 'payment_refunded',
        recipient: {
          userId: row.patientId,
          phone: row.phone ?? undefined,
          email: row.email ?? undefined,
        },
        payload: {
          from: row.from,
          amount: String(row.amount),
          method: row.method,
          url: origin ? `${origin}/${locale}/patient/bills` : '',
        },
        locale,
        clinicId: row.clinicId ?? undefined,
        relatedAppointmentId: row.appointmentId ?? undefined,
      });
    } catch (err) {
      // The money is back either way.
      this.logger.warn(
        `Couldn't tell the patient about a refund: ${String(err)}`,
      );
    }
  }

  // ---- CareConnect admin ----

  /** What needs a person, and the latest deliveries. */
  async overview() {
    const attention = await this.db
      .select(eventColumns)
      .from(paymentWebhookEvents)
      .where(
        and(
          inArray(paymentWebhookEvents.status, ['unmatched', 'mismatch']),
          isNull(paymentWebhookEvents.resolvedAt),
        ),
      )
      .orderBy(desc(paymentWebhookEvents.receivedAt))
      .limit(100);
    const recent = await this.db
      .select(eventColumns)
      .from(paymentWebhookEvents)
      .orderBy(desc(paymentWebhookEvents.receivedAt))
      .limit(50);
    const refundsOf = (kind: PaymentKind) =>
      kind === 'request'
        ? this.db
            .select(
              refundColumns(paymentRequests, sql<string>`${clinics.name}`),
            )
            .from(paymentRequests)
            .innerJoin(clinics, eq(clinics.id, paymentRequests.clinicId))
            .where(isNotNull(paymentRequests.refundStatus))
            .orderBy(desc(paymentRequests.lateAt))
            .limit(50)
        : this.db
            .select(refundColumns(onlinePayments, sql<string>`'CareConnect'`))
            .from(onlinePayments)
            .where(isNotNull(onlinePayments.refundStatus))
            .orderBy(desc(onlinePayments.lateAt))
            .limit(50);
    const [requestRefunds, onlineRefunds] = await Promise.all([
      refundsOf('request'),
      refundsOf('online'),
    ]);
    const refunds = [
      ...requestRefunds.map((r) => ({ kind: 'request' as const, ...r })),
      ...onlineRefunds.map((r) => ({ kind: 'online' as const, ...r })),
    ].sort((a, b) => +(b.lateAt ?? 0) - +(a.lateAt ?? 0));
    return {
      attention,
      refundsToCheck: refunds.filter((r) => r.refundStatus !== 'refunded'),
      refunds,
      recent,
    };
  }

  /** An unmatched webhook, put on a payment by its reference. */
  async match(eventId: string, reference: string, adminId: string) {
    const applied = await this.db.transaction(async (tx) => {
      const [row] = await tx
        .select()
        .from(paymentWebhookEvents)
        .where(eq(paymentWebhookEvents.id, eventId))
        .for('update')
        .limit(1);
      if (!row) throw new NotFoundException('Webhook not found');
      if (row.status !== 'unmatched' || row.resolvedAt) {
        throw new ConflictException({
          code: 'not_unmatched',
          message: 'Only an unmatched webhook can be matched',
        });
      }
      const target = await this.byReference(tx, row.provider, reference);
      if (!target) {
        throw new NotFoundException({
          code: 'payment_not_found',
          message: `No ${row.provider} payment has the reference ${reference}`,
        });
      }
      const result = await this.applyTo(tx, target, row);
      await this.mark(tx, row.id, {
        resolvedAt: new Date(),
        resolvedBy: adminId,
      });
      return result;
    });
    await this.afterCommit(applied);
    return this.event(eventId);
  }

  /** Looked at, and nothing to do (a test, or a payment settled elsewhere). */
  async dismiss(eventId: string, adminId: string) {
    const [row] = await this.db
      .update(paymentWebhookEvents)
      .set({ resolvedAt: new Date(), resolvedBy: adminId })
      .where(
        and(
          eq(paymentWebhookEvents.id, eventId),
          inArray(paymentWebhookEvents.status, ['unmatched', 'mismatch']),
          isNull(paymentWebhookEvents.resolvedAt),
        ),
      )
      .returning({ id: paymentWebhookEvents.id });
    if (!row) {
      await this.event(eventId); // 404 if there's no such webhook
      throw new ConflictException({
        code: 'nothing_to_dismiss',
        message: 'This webhook doesn\u2019t need dismissing',
      });
    }
    return this.event(eventId);
  }

  /** Sends a refund that failed, or never went, again. */
  async retryRefund(kind: PaymentKind, id: string) {
    await this.sendRefund({ kind, id }, { stuckToo: true });
    const [row] =
      kind === 'request'
        ? await this.db
            .select(refundColumns(paymentRequests, sql<string>`''`))
            .from(paymentRequests)
            .where(eq(paymentRequests.id, id))
            .limit(1)
        : await this.db
            .select(refundColumns(onlinePayments, sql<string>`''`))
            .from(onlinePayments)
            .where(eq(onlinePayments.id, id))
            .limit(1);
    if (!row?.refundStatus) throw new NotFoundException('Refund not found');
    const { merchant: _merchant, ...refund } = row;
    return { kind, ...refund };
  }

  private async event(id: string) {
    const [row] = await this.db
      .select(eventColumns)
      .from(paymentWebhookEvents)
      .where(eq(paymentWebhookEvents.id, id))
      .limit(1);
    if (!row) throw new NotFoundException('Webhook not found');
    return row;
  }

  // ---- the sandbox gateway ----

  /**
   * What the sandbox gateway does when its test page is answered: sends
   * a signed webhook, through the same check as a real one. Returns where
   * the payment got to.
   */
  async sandboxDeliver(
    kind: PaymentKind,
    providerRef: string,
    outcome: GatewayOutcome,
  ) {
    const verifier = this.verifiers.get('sandbox');
    if (!(verifier instanceof SandboxWebhookVerifier)) {
      throw new NotFoundException();
    }
    const target = await this.byReference(this.db, 'sandbox', providerRef);
    if (!target || target.kind !== kind) {
      throw new NotFoundException('Payment not found');
    }
    const { raw, headers } = verifier.sign({
      id: newSandboxEventId(),
      type: outcome.approved
        ? 'payment.approved'
        : outcome.failed
          ? 'payment.failed'
          : 'payment.declined',
      reference: providerRef,
      transactionId: target.gatewayTxnId,
      amount: target.amount,
      reason: outcome.approved ? null : outcome.reason,
      cardLast4: outcome.approved ? (outcome.cardLast4 ?? null) : null,
    });
    await this.receive('sandbox', raw, headers);
    const [after] =
      kind === 'request'
        ? await this.db
            .select({ status: paymentRequests.status })
            .from(paymentRequests)
            .where(eq(paymentRequests.id, target.id))
        : await this.db
            .select({ status: onlinePayments.status })
            .from(onlinePayments)
            .where(eq(onlinePayments.id, target.id));
    return after!.status;
  }
}

const requestTarget = {
  id: paymentRequests.id,
  providerRef: paymentRequests.providerRef,
  amount: paymentRequests.amount,
  gatewayTxnId: paymentRequests.gatewayTxnId,
};
const onlineTarget = {
  id: onlinePayments.id,
  providerRef: onlinePayments.providerRef,
  amount: onlinePayments.amount,
  gatewayTxnId: onlinePayments.gatewayTxnId,
};

const eventColumns = {
  id: paymentWebhookEvents.id,
  provider: paymentWebhookEvents.provider,
  eventId: paymentWebhookEvents.eventId,
  reference: paymentWebhookEvents.reference,
  transactionId: paymentWebhookEvents.transactionId,
  outcome: paymentWebhookEvents.outcome,
  amount: paymentWebhookEvents.amount,
  status: paymentWebhookEvents.status,
  note: paymentWebhookEvents.note,
  receivedAt: paymentWebhookEvents.receivedAt,
  resolvedAt: paymentWebhookEvents.resolvedAt,
  paymentRequestId: paymentWebhookEvents.paymentRequestId,
  onlinePaymentId: paymentWebhookEvents.onlinePaymentId,
};

function claimColumns(table: typeof paymentRequests | typeof onlinePayments) {
  return {
    providerRef: table.providerRef,
    gatewayTxnId: table.gatewayTxnId,
    amount: table.amount,
    gateway: table.gateway,
  };
}

function refundColumns(
  table: typeof paymentRequests | typeof onlinePayments,
  merchant: ReturnType<typeof sql<string>>,
) {
  return {
    id: table.id,
    providerRef: table.providerRef,
    gatewayTxnId: table.gatewayTxnId,
    method: table.method,
    amount: table.amount,
    merchant,
    lateAt: table.lateAt,
    refundStatus: table.refundStatus,
    refundRef: table.refundRef,
    refundError: table.refundError,
    refundedAt: table.refundedAt,
  };
}
