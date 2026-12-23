import {
  ConflictException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ModuleRef } from '@nestjs/core';
import type {
  OnlinePaymentMethod,
  PatientPayer,
  PaymentRequestStatus,
} from '@careconnect/shared-types';
import type {
  PayBillsInput,
  PrepayVisitInput,
  SandboxCardInput,
} from '@careconnect/validation';
import { and, asc, desc, eq, gte, inArray, or, sql } from 'drizzle-orm';
import { DRIZZLE, type Database } from '../../common/database/database.module';
import {
  appointments,
  authUsers,
  clinics,
  familyMembers,
  insuranceClaimEvents,
  insuranceClaims,
  invoiceItems,
  invoicePayments,
  invoiceRefunds,
  invoices,
  onlinePaymentItems,
  onlinePayments,
  organisations,
  patients,
  practitionerClinic,
  practitioners,
} from '../../common/database/schema';
import { DAY_MS } from '../booking/availability';
import { postToLedger } from '../ledger/ledger';
import { NotificationDispatcher } from '../notifications/notification-dispatcher.service';
import { toNotificationLocale } from '../notifications/templates';
import { BillingService, type LockedInvoice } from './billing.service';
import { coverPercentFor, invoiceTotals } from './invoice-totals';
import { onlinePaymentLines, payerChangeLines } from './ledger-postings';
import {
  newOnlineRef,
  ONLINE_CARD_TTL_MS,
  ONLINE_GATEWAY,
  ONLINE_WALLET_TTL_MS,
  SANDBOX_CARDS,
  SANDBOX_OTP,
  type OnlinePaymentGateway,
} from './online-gateway';
import {
  SEHAT_CARD_GATEWAY,
  type SehatCardGateway,
  type SehatEligibility,
} from './sehat-card';
import {
  ALREADY_SETTLED,
  type GatewayOutcome,
  type Settlement,
  WAITING_WEBHOOKS,
  type WaitingWebhooks,
} from './settlement';
import { SANDBOX_DECLINE_MPIN } from './wallet-gateway';

type Tx = Parameters<Parameters<Database['transaction']>[0]>[0];

/** How far back "Paid recently" goes. */
const PAID_DAYS = 90;

/** Where a payment in the app has got to, as the patient's screen polls it. */
export interface OnlinePaymentState {
  id: string;
  status: PaymentRequestStatus;
  method: OnlinePaymentMethod;
  amount: number;
  expiresAt: Date;
  failureReason: string | null;
  cardLast4: string | null;
  /** In the sandbox: the test page's reference (/sandbox/wallet or /sandbox/card). */
  sandboxRef: string | null;
  bills: { appointmentId: string; amount: number }[];
  /** A visit paid for as it's booked (its bill opens when the money comes). */
  appointmentId: string | null;
  /** The money is going back (or has): see payment_webhooks. */
  refundStatus: string | null;
}

const billNotFound = () => new NotFoundException('Bill not found');

/** Said to the patient when a payment at booking comes after its visit was let go. */
export const VISIT_GONE =
  'The visit was no longer held for this payment, so it is being refunded';
const changed = () =>
  new ConflictException({
    code: 'amount_changed',
    message: 'A bill has changed; check the amounts and try again',
  });

/**
 * The patient's side of billing: what they and their family owe (a visit
 * still going on, or a bill the desk sent to the app), paying one or all of
 * it by JazzCash, Easypaisa or card into CareConnect's payment account, and
 * putting a bill on their Sehat Card.
 */
@Injectable()
export class PatientBillsService {
  private readonly logger = new Logger(PatientBillsService.name);
  private platformId: string | null = null;

  constructor(
    @Inject(DRIZZLE) private readonly db: Database,
    private readonly billing: BillingService,
    @Inject(ONLINE_GATEWAY) private readonly gateway: OnlinePaymentGateway,
    @Inject(SEHAT_CARD_GATEWAY) private readonly sehat: SehatCardGateway,
    private readonly notifications: NotificationDispatcher,
    private readonly config: ConfigService,
    private readonly moduleRef: ModuleRef,
  ) {}

  // ---- what's owed ----

  /**
   * Everything the account holder and their family owe, by person, with
   * what's been paid lately and a payment still waiting on them, if any.
   */
  async list(accountId: string) {
    const visits = await this.db
      .select({
        appointmentId: appointments.id,
        clinicId: appointments.clinicId,
        status: appointments.status,
        familyMemberId: appointments.familyMemberId,
        invoiceId: invoices.id,
      })
      .from(appointments)
      .leftJoin(invoices, eq(invoices.appointmentId, appointments.id))
      .where(
        and(
          eq(appointments.patientId, accountId),
          or(
            eq(appointments.status, 'checked_in'),
            sql`${invoices.sentToPatientAt} is not null`,
          ),
        ),
      )
      .orderBy(asc(appointments.scheduledStart));

    const bills = (await Promise.all(visits.map((v) => this.bill(v)))).filter(
      (b) => b !== null && b.totals.balance > 0,
    );

    const [people, paid, [pending]] = await Promise.all([
      this.db
        .select({
          familyMemberId: familyMembers.id,
          name: familyMembers.fullName,
          relationship: familyMembers.relationship,
        })
        .from(familyMembers)
        .where(eq(familyMembers.patientId, accountId))
        .orderBy(asc(familyMembers.createdAt)),
      this.paidRecently(accountId),
      this.db
        .select({ id: onlinePayments.id })
        .from(onlinePayments)
        .where(
          and(
            eq(onlinePayments.accountId, accountId),
            eq(onlinePayments.status, 'pending'),
            gte(onlinePayments.expiresAt, new Date()),
          ),
        )
        .orderBy(desc(onlinePayments.createdAt))
        .limit(1),
    ]);
    const [me] = await this.db
      .select({ name: patients.fullName })
      .from(patients)
      .where(eq(patients.id, accountId))
      .limit(1);

    const everyone = [
      { familyMemberId: null, name: me?.name ?? '', relationship: null },
      ...people,
    ];
    return {
      total: bills.reduce((sum, b) => sum + b!.totals.balance, 0),
      /** Only those with something to pay, the account holder first. */
      people: everyone
        .map((p) => ({
          ...p,
          bills: bills.filter((b) => b!.familyMemberId === p.familyMemberId),
        }))
        .filter((p) => p.bills.length > 0)
        .map((p) => ({
          ...p,
          total: p.bills.reduce((sum, b) => sum + b!.totals.balance, 0),
        })),
      paid,
      pending: pending ? await this.state(accountId, pending.id) : null,
      sehatCardAvailable: this.sehat.enabled,
      onlineAvailable: this.gateway.enabled,
    };
  }

  /** One visit's bill as the patient sees it; null if there's nothing to pay. */
  private async bill(visit: {
    appointmentId: string;
    clinicId: string;
    status: string;
    familyMemberId: string | null;
    invoiceId: string | null;
  }) {
    const [head] = await this.db
      .select({
        clinicName: clinics.name,
        organisationId: clinics.organisationId,
        practitionerName: practitioners.fullName,
        visitAt: appointments.scheduledStart,
        personName: sql<string>`coalesce(${familyMembers.fullName}, ${patients.fullName})`,
      })
      .from(appointments)
      .innerJoin(clinics, eq(clinics.id, appointments.clinicId))
      .innerJoin(
        practitioners,
        eq(practitioners.id, appointments.practitionerId),
      )
      .innerJoin(patients, eq(patients.id, appointments.patientId))
      .leftJoin(
        familyMembers,
        eq(familyMembers.id, appointments.familyMemberId),
      )
      .where(eq(appointments.id, visit.appointmentId))
      .limit(1);
    if (!head) return null;
    const rules = await this.billing.coverRules(head.organisationId);
    const sehatCovers = (categories: string[]) =>
      categories.some(
        (c) => coverPercentFor(rules, 'sehat_card', c as 'consultation') > 0,
      );
    const common = {
      appointmentId: visit.appointmentId,
      familyMemberId: visit.familyMemberId,
      personName: head.personName,
      clinicName: head.clinicName,
      practitionerName: head.practitionerName,
      visitAt: head.visitAt,
      inClinic: visit.status === 'checked_in',
    };

    if (!visit.invoiceId) {
      // The desk hasn't opened it: the consultation, as it stands.
      const owed = await this.billing.owed(visit.appointmentId);
      if (!owed) return null;
      const payer = await this.visitPayer(visit.appointmentId);
      return {
        ...common,
        invoiceId: null,
        number: null,
        sentAt: null,
        payer,
        items: [
          {
            description: head.practitionerName,
            isVisitFee: true,
            price: owed.totals.subtotal,
            cover: owed.totals.cover,
          },
        ],
        discountName: null,
        totals: owed.totals,
        waiting: null,
        canUseSehatCard: payer === 'self_pay' && sehatCovers(['consultation']),
      };
    }

    const invoice = await this.billing.invoice(visit.clinicId, visit.invoiceId);
    const waiting = invoice.pendingRequest
      ? ('at_desk' as const)
      : invoice.payingInApp
        ? ('in_app' as const)
        : null;
    return {
      ...common,
      invoiceId: invoice.id,
      number: invoice.number,
      sentAt: invoice.sentToPatientAt,
      payer: invoice.payer,
      items: invoice.items.map((i) => ({
        description: i.description,
        isVisitFee: i.isVisitFee,
        price: i.price,
        cover: i.cover,
      })),
      discountName: invoice.discountName,
      totals: invoice.totals,
      waiting,
      canUseSehatCard:
        invoice.payer === 'self_pay' &&
        !invoice.claim &&
        sehatCovers(invoice.items.map((i) => i.category)),
    };
  }

  /** Who pays for a visit with no invoice yet: as picked at check-in, else the person's usual payer. */
  private async visitPayer(appointmentId: string): Promise<PatientPayer> {
    const [row] = await this.db
      .select({
        payer: sql<PatientPayer | null>`coalesce(${appointments.payer},
          case when ${appointments.familyMemberId} is null then ${patients.payer} else ${familyMembers.payer} end)`,
      })
      .from(appointments)
      .innerJoin(patients, eq(patients.id, appointments.patientId))
      .leftJoin(
        familyMembers,
        eq(familyMembers.id, appointments.familyMemberId),
      )
      .where(eq(appointments.id, appointmentId))
      .limit(1);
    return row?.payer ?? 'self_pay';
  }

  /** Payments on the family's visits, at the desk or in the app, newest first. */
  private async paidRecently(accountId: string) {
    return this.db
      .select({
        paymentId: invoicePayments.id,
        receiptNumber: invoicePayments.number,
        amount: invoicePayments.amount,
        method: invoicePayments.method,
        online: sql<boolean>`${invoicePayments.onlinePaymentId} is not null`,
        receivedAt: invoicePayments.receivedAt,
        refunded: sql<number>`(select coalesce(sum(${invoiceRefunds.amount}), 0)
          from ${invoiceRefunds} where ${invoiceRefunds.paymentId} = ${invoicePayments.id})`.mapWith(
          Number,
        ),
        clinicName: clinics.name,
        personName: sql<string>`coalesce(${familyMembers.fullName}, ${patients.fullName})`,
        familyMemberId: appointments.familyMemberId,
      })
      .from(invoicePayments)
      .innerJoin(invoices, eq(invoices.id, invoicePayments.invoiceId))
      .innerJoin(appointments, eq(appointments.id, invoices.appointmentId))
      .innerJoin(clinics, eq(clinics.id, invoices.clinicId))
      .innerJoin(patients, eq(patients.id, appointments.patientId))
      .leftJoin(
        familyMembers,
        eq(familyMembers.id, appointments.familyMemberId),
      )
      .where(
        and(
          eq(appointments.patientId, accountId),
          gte(
            invoicePayments.receivedAt,
            new Date(Date.now() - PAID_DAYS * DAY_MS),
          ),
        ),
      )
      .orderBy(desc(invoicePayments.receivedAt))
      .limit(30);
  }

  /**
   * The family's visits by id, each with its invoice (opened now for a
   * visit still going on). Refused if any isn't theirs.
   */
  private async invoicesFor(accountId: string, appointmentIds: string[]) {
    const rows = await this.db
      .select({
        appointmentId: appointments.id,
        clinicId: appointments.clinicId,
        status: appointments.status,
        invoiceId: invoices.id,
      })
      .from(appointments)
      .leftJoin(invoices, eq(invoices.appointmentId, appointments.id))
      .where(
        and(
          inArray(appointments.id, appointmentIds),
          eq(appointments.patientId, accountId),
        ),
      );
    if (rows.length !== appointmentIds.length) throw billNotFound();
    const result: {
      appointmentId: string;
      clinicId: string;
      invoiceId: string;
    }[] = [];
    for (const row of rows) {
      let invoiceId = row.invoiceId;
      if (!invoiceId) {
        if (row.status !== 'checked_in') throw billNotFound();
        invoiceId = (
          await this.billing.openInvoice(
            row.clinicId,
            row.appointmentId,
            accountId,
          )
        ).id;
      }
      result.push({ ...row, invoiceId });
    }
    // Always locked in the same order, so two payments can't deadlock.
    return result.sort((a, b) => a.invoiceId.localeCompare(b.invoiceId));
  }

  // ---- paying in the app ----

  /**
   * Starts a payment for the bills picked: each at the balance the patient
   * saw. Until it's answered (or runs out) the desk can't change them.
   */
  async pay(accountId: string, input: PayBillsInput) {
    this.assertOnline();
    const wanted = new Map(input.bills.map((b) => [b.appointmentId, b.amount]));
    const bills = await this.invoicesFor(accountId, [...wanted.keys()]);
    const amount = [...wanted.values()].reduce((sum, a) => sum + a, 0);
    return this.begin(accountId, input, amount, null, {
      before: async (tx) => {
        for (const bill of bills) {
          await this.billing.lockOpenInvoice(
            tx,
            bill.clinicId,
            bill.invoiceId,
            { allowSent: true },
          );
        }
        const totals = await this.billing.totalsOf(
          bills.map((b) => b.invoiceId),
          tx,
        );
        for (const bill of bills) {
          const balance = totals.get(bill.invoiceId)!.balance;
          if (balance <= 0 || balance !== wanted.get(bill.appointmentId)) {
            throw changed();
          }
        }
      },
      after: async (tx, paymentId) => {
        await tx.insert(onlinePaymentItems).values(
          bills.map((b) => ({
            onlinePaymentId: paymentId,
            invoiceId: b.invoiceId,
            amount: wanted.get(b.appointmentId)!,
          })),
        );
        for (const bill of bills) await this.billing.touch(tx, bill.invoiceId);
      },
    });
  }

  /**
   * Paying for a visit as it's booked (its doctor asks for that): the
   * visit's fee, while it's still held for the payment. The hold lasts at
   * least as long as the payment can be answered. Approved, the visit is
   * booked (PatientBillsService.settle).
   */
  async prepay(
    accountId: string,
    appointmentId: string,
    input: PrepayVisitInput,
  ) {
    this.assertOnline();
    const [visit] = await this.db
      .select({ fee: appointments.fee })
      .from(appointments)
      .where(
        and(
          eq(appointments.id, appointmentId),
          eq(appointments.patientId, accountId),
        ),
      )
      .limit(1);
    if (!visit) throw new NotFoundException('Appointment not found');
    const amount = Math.round(Number(visit.fee ?? 0));
    return this.begin(accountId, input, amount, appointmentId, {
      before: async (tx, expiresAt) => {
        const now = new Date();
        const [held] = await tx
          .select({
            status: appointments.status,
            paymentDueAt: appointments.paymentDueAt,
          })
          .from(appointments)
          .where(eq(appointments.id, appointmentId))
          .for('update')
          .limit(1);
        if (
          held?.status !== 'awaiting_payment' ||
          !held.paymentDueAt ||
          held.paymentDueAt < now
        ) {
          throw new ConflictException({
            code: 'not_awaiting_payment',
            message: 'This visit is no longer waiting for its payment',
          });
        }
        const [open] = await tx
          .select({ id: onlinePayments.id })
          .from(onlinePayments)
          .where(
            and(
              eq(onlinePayments.appointmentId, appointmentId),
              eq(onlinePayments.status, 'pending'),
              gte(onlinePayments.expiresAt, now),
            ),
          )
          .limit(1);
        if (open) {
          throw new ConflictException({
            code: 'payment_pending',
            message:
              'A payment for this visit is already waiting for an answer',
          });
        }
        if (expiresAt > held.paymentDueAt) {
          await tx
            .update(appointments)
            .set({ paymentDueAt: expiresAt })
            .where(eq(appointments.id, appointmentId));
        }
      },
    });
  }

  /** A visit waiting for its payment at booking, and the payment on it now, for the pay page. */
  async prepayment(accountId: string, appointmentId: string) {
    const [visit] = await this.db
      .select({
        id: appointments.id,
        status: appointments.status,
        paymentDueAt: appointments.paymentDueAt,
        fee: appointments.fee,
        visitType: appointments.visitType,
        scheduledStart: appointments.scheduledStart,
        practitionerFullName: practitioners.fullName,
        clinicName: clinics.name,
        personName: sql<string>`coalesce(${familyMembers.fullName}, ${patients.fullName})`,
      })
      .from(appointments)
      .innerJoin(
        practitioners,
        eq(practitioners.id, appointments.practitionerId),
      )
      .innerJoin(clinics, eq(clinics.id, appointments.clinicId))
      .innerJoin(patients, eq(patients.id, appointments.patientId))
      .leftJoin(
        familyMembers,
        eq(familyMembers.id, appointments.familyMemberId),
      )
      .where(
        and(
          eq(appointments.id, appointmentId),
          eq(appointments.patientId, accountId),
        ),
      )
      .limit(1);
    if (!visit) throw new NotFoundException('Appointment not found');
    const [latest] = await this.db
      .select({ id: onlinePayments.id })
      .from(onlinePayments)
      .where(eq(onlinePayments.appointmentId, appointmentId))
      .orderBy(desc(onlinePayments.createdAt))
      .limit(1);
    return {
      ...visit,
      fee: Math.round(Number(visit.fee ?? 0)),
      onlineAvailable: this.gateway.enabled,
      payment: latest ? await this.state(accountId, latest.id) : null,
    };
  }

  private assertOnline() {
    if (!this.gateway.enabled) {
      throw new ServiceUnavailableException({
        code: 'online_not_set_up',
        message: 'Paying in the app is not set up yet',
      });
    }
  }

  /**
   * Starts an in-app payment: `before` checks and locks what it pays for
   * (in the transaction that records it), `after` links it; then the
   * gateway is asked to collect it.
   */
  private async begin(
    accountId: string,
    input: { method: OnlinePaymentMethod; mobile?: string },
    amount: number,
    appointmentId: string | null,
    write: {
      before: (tx: Tx, expiresAt: Date) => Promise<void>;
      after?: (tx: Tx, paymentId: string) => Promise<void>;
    },
  ) {
    const providerRef = newOnlineRef();
    const mobile = input.method === 'card' ? null : input.mobile!;
    const paymentId = await this.db.transaction(async (tx) => {
      const ttl =
        input.method === 'card' ? ONLINE_CARD_TTL_MS : ONLINE_WALLET_TTL_MS;
      const expiresAt = new Date(Date.now() + ttl);
      await write.before(tx, expiresAt);
      const [row] = await tx
        .insert(onlinePayments)
        .values({
          accountId,
          method: input.method,
          mobile,
          amount,
          gateway: this.gateway.name,
          providerRef,
          expiresAt,
          appointmentId,
        })
        .returning({ id: onlinePayments.id });
      await write.after?.(tx, row!.id);
      return row!.id;
    });

    let redirectUrl: string | null = null;
    let transactionId: string | null = null;
    try {
      ({ redirectUrl, transactionId } = await this.gateway.start({
        providerRef,
        method: input.method,
        mobile,
        amount,
        description: 'CareConnect',
      }));
    } catch {
      await this.resolve(providerRef, {
        approved: false,
        failed: true,
        reason: 'The payment provider could not be reached',
      });
      throw new ServiceUnavailableException({
        code: 'gateway_unreachable',
        message: 'The payment provider could not be reached; try again',
      });
    }
    await this.moduleRef
      .get<WaitingWebhooks>(WAITING_WEBHOOKS, { strict: false })
      .recordTransactionId(
        'online',
        providerRef,
        this.gateway.name,
        transactionId,
      );
    return { ...(await this.state(accountId, paymentId)), redirectUrl };
  }

  /** Where one of the patient's payments has got to. */
  async state(
    accountId: string,
    paymentId: string,
  ): Promise<OnlinePaymentState> {
    const [row] = await this.db
      .select()
      .from(onlinePayments)
      .where(
        and(
          eq(onlinePayments.id, paymentId),
          eq(onlinePayments.accountId, accountId),
        ),
      )
      .limit(1);
    if (!row) throw new NotFoundException('Payment not found');
    if (row.status === 'pending' && row.expiresAt < new Date()) {
      await this.db
        .update(onlinePayments)
        .set({ status: 'expired', resolvedAt: row.expiresAt })
        .where(
          and(
            eq(onlinePayments.id, row.id),
            eq(onlinePayments.status, 'pending'),
          ),
        );
      return this.state(accountId, paymentId);
    }
    const items = await this.db
      .select({
        appointmentId: invoices.appointmentId,
        amount: onlinePaymentItems.amount,
      })
      .from(onlinePaymentItems)
      .innerJoin(invoices, eq(invoices.id, onlinePaymentItems.invoiceId))
      .where(eq(onlinePaymentItems.onlinePaymentId, row.id));
    return {
      id: row.id,
      status: row.status,
      method: row.method as OnlinePaymentMethod,
      amount: row.amount,
      expiresAt: row.expiresAt,
      failureReason: row.failureReason,
      cardLast4: row.cardLast4,
      sandboxRef: row.gateway === 'sandbox' ? row.providerRef : null,
      bills: items,
      appointmentId: row.appointmentId,
      refundStatus: row.refundStatus,
    };
  }

  /** The patient gives up waiting (wrong number, they'll pay another way). */
  async cancel(accountId: string, paymentId: string) {
    const [row] = await this.db
      .update(onlinePayments)
      .set({ status: 'cancelled', resolvedAt: new Date() })
      .where(
        and(
          eq(onlinePayments.id, paymentId),
          eq(onlinePayments.accountId, accountId),
          eq(onlinePayments.status, 'pending'),
        ),
      )
      .returning({ id: onlinePayments.id });
    if (!row) {
      await this.state(accountId, paymentId); // 404 if it isn't theirs
      throw new ConflictException({
        code: 'request_finished',
        message: 'This payment has already been answered',
      });
    }
    return this.state(accountId, paymentId);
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

  /** An answer in its own transaction: the gateway couldn't be reached. */
  async resolve(
    providerRef: string,
    outcome: GatewayOutcome,
  ): Promise<PaymentRequestStatus> {
    const settled = await this.db.transaction((tx) =>
      this.settle(tx, providerRef, outcome),
    );
    return settled.status;
  }

  /**
   * The gateway's answer to an in-app payment, inside the webhook's
   * transaction. Approved, each bill gets its payment, in the practice's
   * books and CareConnect's; a visit whose doctor has finished and is now
   * paid off ends, as at the desk. That holds for an approval that comes
   * after the payment expired or was cancelled, as long as every bill still
   * owes its part; otherwise none of it is applied and it all goes back
   * (refund). Answering twice changes nothing. The money has moved, so it's
   * recorded whatever the day.
   */
  async settle(
    tx: Tx,
    providerRef: string,
    outcome: GatewayOutcome,
  ): Promise<Settlement> {
    const [payment] = await tx
      .select()
      .from(onlinePayments)
      .where(eq(onlinePayments.providerRef, providerRef))
      .for('update')
      .limit(1);
    if (!payment) throw new NotFoundException('Payment not found');
    const now = new Date();
    const open = payment.status === 'pending' && payment.expiresAt >= now;
    const close = (set: Partial<typeof onlinePayments.$inferInsert>) =>
      tx
        .update(onlinePayments)
        .set(set)
        .where(eq(onlinePayments.id, payment.id));

    if (!outcome.approved) {
      if (payment.status !== 'pending') {
        return {
          status: payment.status,
          result: 'ignored',
          refund: false,
          note: 'Already answered',
        };
      }
      if (!open) {
        await close({ status: 'expired', resolvedAt: payment.expiresAt });
        return {
          status: 'expired',
          result: 'ignored',
          refund: false,
          note: 'Came after the payment expired',
        };
      }
      const status = outcome.failed ? 'failed' : 'declined';
      await close({ status, resolvedAt: now, failureReason: outcome.reason });
      return { status, result: 'applied', refund: false };
    }
    if (payment.status === 'approved' || payment.refundStatus !== null) {
      return {
        status: payment.status,
        result: 'ignored',
        refund: false,
        note: 'Already approved',
      };
    }

    const late = !open;
    if (payment.appointmentId) {
      return this.settlePrepayment(tx, payment, outcome, late, close);
    }
    const items = await tx
      .select()
      .from(onlinePaymentItems)
      .where(eq(onlinePaymentItems.onlinePaymentId, payment.id))
      .orderBy(asc(onlinePaymentItems.invoiceId));
    // Each bill, locked in the same order as everywhere else.
    const bills: {
      item: (typeof items)[number];
      invoice: LockedInvoice;
    }[] = [];
    for (const item of items) {
      const [invoice] = await tx
        .select({
          id: invoices.id,
          organisationId: invoices.organisationId,
          clinicId: invoices.clinicId,
          appointmentId: invoices.appointmentId,
          payer: invoices.payer,
          status: appointments.status,
          visitStage: appointments.visitStage,
          sentToPatientAt: invoices.sentToPatientAt,
        })
        .from(invoices)
        .innerJoin(appointments, eq(appointments.id, invoices.appointmentId))
        .where(eq(invoices.id, item.invoiceId))
        .for('update', { of: invoices })
        .limit(1);
      if (invoice) bills.push({ item, invoice });
    }
    const totals = await this.billing.totalsOf(
      bills.map((b) => b.invoice.id),
      tx,
    );
    const owesIt = ({ item, invoice }: (typeof bills)[number]) =>
      (invoice.status === 'checked_in' ||
        (invoice.status === 'completed' && invoice.sentToPatientAt !== null)) &&
      totals.get(invoice.id)!.balance >= item.amount;
    if (
      items.length === 0 ||
      bills.length !== items.length ||
      !bills.every(owesIt)
    ) {
      const status =
        payment.status === 'pending'
          ? late
            ? 'expired'
            : 'failed'
          : payment.status;
      await close({
        status,
        resolvedAt: payment.resolvedAt ?? now,
        failureReason:
          payment.status === 'pending'
            ? ALREADY_SETTLED
            : payment.failureReason,
        lateAt: late ? now : null,
        refundStatus: 'due',
      });
      return {
        status,
        result: late ? 'late' : 'applied',
        refund: true,
        note: 'The bills no longer owed it: refunding',
      };
    }

    for (const { item, invoice } of bills) {
      await this.applyBill(tx, payment, item, invoice);
    }
    await close({
      status: 'approved',
      resolvedAt: now,
      failureReason: null,
      cardLast4: outcome.cardLast4 ?? null,
      lateAt: late ? now : null,
    });
    return {
      status: 'approved',
      result: late ? 'late' : 'applied',
      refund: false,
      note: late
        ? 'Approved after the payment closed; the bills still owed it'
        : undefined,
    };
  }

  /**
   * One bill's share of an approved in-app payment: its payment, in the
   * practice's books and CareConnect's. A visit whose doctor has finished
   * and is now paid off ends, as at the desk.
   */
  private async applyBill(
    tx: Tx,
    payment: typeof onlinePayments.$inferSelect,
    item: { invoiceId: string; amount: number },
    invoice: LockedInvoice,
  ) {
    const careconnect = await this.careconnectId(tx);
    const [row] = await tx
      .insert(invoicePayments)
      .values({
        organisationId: invoice.organisationId,
        invoiceId: invoice.id,
        amount: item.amount,
        method: payment.method,
        reference: payment.providerRef,
        onlinePaymentId: payment.id,
        receivedBy: null,
      })
      .returning({
        id: invoicePayments.id,
        receivedAt: invoicePayments.receivedAt,
      });
    const lines = onlinePaymentLines(item.amount, invoice.organisationId);
    const posting = {
      kind: 'online_payment' as const,
      sourceId: row!.id,
      occurredAt: row!.receivedAt,
      createdBy: null,
    };
    await postToLedger(tx, {
      ...posting,
      organisationId: invoice.organisationId,
      clinicId: invoice.clinicId,
      lines: lines.practice,
    });
    await postToLedger(tx, {
      ...posting,
      organisationId: careconnect,
      lines: lines.careconnect,
    });
    await tx
      .update(onlinePaymentItems)
      .set({ paymentId: row!.id })
      .where(
        and(
          eq(onlinePaymentItems.onlinePaymentId, payment.id),
          eq(onlinePaymentItems.invoiceId, invoice.id),
        ),
      );
    await this.billing.touch(tx, invoice.id);
    if (invoice.status === 'checked_in' && invoice.visitStage === 'billing') {
      const { balance } = (await this.billing.totalsOf([invoice.id], tx)).get(
        invoice.id,
      )!;
      if (balance === 0) {
        await this.billing.finishVisit(tx, invoice, {
          billToPayer: 0,
          by: null,
        });
      }
    }
  }

  /**
   * An approval of a visit's payment at booking. While the visit is still
   * held for it (even if the payment itself had expired: nobody else could
   * take the slot), its bill opens, paid, and the visit is booked, or
   * requested when the clinic accepts bookings first. A visit that's gone
   * (not paid in time, cancelled) gets its money back.
   */
  private async settlePrepayment(
    tx: Tx,
    payment: typeof onlinePayments.$inferSelect,
    outcome: Extract<GatewayOutcome, { approved: true }>,
    late: boolean,
    close: (
      set: Partial<typeof onlinePayments.$inferInsert>,
    ) => Promise<unknown>,
  ): Promise<Settlement> {
    const now = new Date();
    const appointmentId = payment.appointmentId!;
    const [visit] = await tx
      .select({
        status: appointments.status,
        requiresApproval: practitionerClinic.requiresApproval,
      })
      .from(appointments)
      .leftJoin(
        practitionerClinic,
        and(
          eq(practitionerClinic.practitionerId, appointments.practitionerId),
          eq(practitionerClinic.clinicId, appointments.clinicId),
        ),
      )
      .where(eq(appointments.id, appointmentId))
      .for('update', { of: appointments })
      .limit(1);
    if (visit?.status !== 'awaiting_payment') {
      const status =
        payment.status === 'pending'
          ? late
            ? 'expired'
            : 'failed'
          : payment.status;
      await close({
        status,
        resolvedAt: payment.resolvedAt ?? now,
        failureReason:
          payment.status === 'pending' ? VISIT_GONE : payment.failureReason,
        lateAt: late ? now : null,
        refundStatus: 'due',
      });
      return {
        status,
        result: late ? 'late' : 'applied',
        refund: true,
        note: 'The visit was no longer waiting for this payment: refunding',
      };
    }

    const invoice = await this.billing.openPrepaidInvoice(tx, appointmentId);
    const item = { invoiceId: invoice.id, amount: payment.amount };
    await tx
      .insert(onlinePaymentItems)
      .values({ onlinePaymentId: payment.id, ...item })
      .onConflictDoNothing();
    await this.applyBill(tx, payment, item, invoice);
    await tx
      .update(appointments)
      .set({
        status: visit.requiresApproval ? 'requested' : 'booked',
        paymentDueAt: null,
      })
      .where(eq(appointments.id, appointmentId));
    await close({
      status: 'approved',
      resolvedAt: now,
      failureReason: null,
      cardLast4: outcome.cardLast4 ?? null,
      lateAt: late ? now : null,
    });
    return {
      status: 'approved',
      result: late ? 'late' : 'applied',
      refund: false,
      visit: appointmentId,
      note: late
        ? 'Approved after the payment closed; the visit was still held for it'
        : undefined,
    };
  }

  // ---- the sandbox's test pages ----

  /** What the sandbox wallet phone or card page shows. */
  async sandboxPayment(providerRef: string) {
    const [row] = await this.db
      .select()
      .from(onlinePayments)
      .where(eq(onlinePayments.providerRef, providerRef))
      .limit(1);
    if (!row || row.gateway !== 'sandbox')
      throw new NotFoundException('Payment not found');
    const current = await this.state(row.accountId, row.id);
    return {
      providerRef: row.providerRef,
      // The merchant: CareConnect takes it, and pays the practices.
      clinicName: 'CareConnect',
      method: row.method,
      amount: row.amount,
      status: current.status,
      expiresAt: row.expiresAt,
      // Last four digits only: anyone with the link sees this page.
      mobile: row.mobile ? `•••• ${row.mobile.slice(-4)}` : null,
    };
  }

  /**
   * The sandbox wallet phone's answer: any MPIN approves, 0000 is an empty
   * wallet. The sandbox gateway sends it as a webhook.
   */
  async sandboxWallet(
    providerRef: string,
    answer: { mpin: string } | null,
  ): Promise<GatewayOutcome> {
    const shown = await this.sandboxPayment(providerRef);
    if (shown.method === 'card')
      throw new NotFoundException('Payment not found');
    return answer === null
      ? { approved: false, reason: 'The patient declined' }
      : answer.mpin === SANDBOX_DECLINE_MPIN
        ? { approved: false, reason: 'Not enough balance in the wallet' }
        : { approved: true };
  }

  /**
   * The sandbox card page: the provider's test cards only, and the bank's
   * test code. Refuses anything else without answering, as a real page lets
   * you try again. The sandbox gateway sends the answer as a webhook.
   */
  async sandboxCard(
    providerRef: string,
    card: SandboxCardInput | null,
  ): Promise<GatewayOutcome> {
    const shown = await this.sandboxPayment(providerRef);
    if (shown.method !== 'card')
      throw new NotFoundException('Payment not found');
    if (card === null) {
      return {
        approved: false,
        reason: 'The payment was cancelled on the card page',
      };
    }
    const test = SANDBOX_CARDS[card.number];
    if (!test) {
      throw new ConflictException({
        code: 'not_test_card',
        message: 'Use one of the sandbox test cards',
      });
    }
    if (card.otp !== SANDBOX_OTP) {
      throw new ConflictException({
        code: 'bad_otp',
        message: 'That code is wrong',
      });
    }
    return test.approved
      ? { approved: true, cardLast4: card.number.slice(-4) }
      : { approved: false, reason: test.reason };
  }

  // ---- Sehat Card ----

  /**
   * Puts a bill on the household's Sehat Card: checks enrolment by the
   * account holder's CNIC, then the practice's Sehat Card cover comes off.
   * A visit still going on is claimed when it finishes; a bill already sent
   * is claimed now. The patient pays whatever is left, if anything.
   */
  async useSehatCard(accountId: string, appointmentId: string) {
    if (!this.sehat.enabled) {
      throw new ServiceUnavailableException({
        code: 'sehat_not_set_up',
        message: 'Sehat Card checks are not set up yet',
      });
    }
    // Theirs first: someone else's bill is simply not found.
    const [bill] = await this.invoicesFor(accountId, [appointmentId]);
    const [holder] = await this.db
      .select({ cnic: patients.nationalId })
      .from(patients)
      .where(eq(patients.id, accountId))
      .limit(1);
    if (!holder?.cnic) {
      throw new ConflictException({
        code: 'no_cnic',
        message: 'Sehat Card is checked by your CNIC; ask the clinic to add it',
      });
    }
    let answer: SehatEligibility;
    try {
      answer = await this.sehat.checkEligibility(holder.cnic);
    } catch (err) {
      this.logger.warn(`Sehat Card check failed: ${String(err)}`);
      throw new ServiceUnavailableException({
        code: 'sehat_unreachable',
        message: 'Sehat Card could not be reached; try again',
      });
    }
    if (!answer.eligible) {
      throw new ConflictException({
        code: 'not_enrolled',
        message: 'This CNIC is not enrolled in Sehat Card',
      });
    }
    const reference = answer.reference;

    const result = await this.db.transaction(async (tx) => {
      const invoice = await this.billing.lockOpenInvoice(
        tx,
        bill!.clinicId,
        bill!.invoiceId,
        { allowSent: true },
      );
      if (invoice.payer !== 'self_pay') {
        throw new ConflictException({
          code: 'has_payer',
          message: 'This bill already has a payer',
        });
      }
      const rules = await this.billing.coverRules(invoice.organisationId, tx);
      const lines = await tx
        .select({
          id: invoiceItems.id,
          category: invoiceItems.category,
          price: invoiceItems.price,
        })
        .from(invoiceItems)
        .where(eq(invoiceItems.invoiceId, invoice.id));
      const covered = lines.map((l) => ({
        ...l,
        coverPercent: coverPercentFor(rules, 'sehat_card', l.category),
      }));
      if (covered.every((l) => l.coverPercent === 0)) {
        throw new ConflictException({
          code: 'not_covered',
          message: 'This clinic doesn’t take Sehat Card for this bill',
        });
      }
      const before = (await this.billing.totalsOf([invoice.id], tx)).get(
        invoice.id,
      )!;
      const after = invoiceTotals(
        covered,
        // The invoice's discount comes off what's left after the cover.
        (
          await tx
            .select({ percent: invoices.discountPercent })
            .from(invoices)
            .where(eq(invoices.id, invoice.id))
        )[0]!.percent,
        before.paid,
      );
      if (after.balance < 0) {
        throw new ConflictException({
          code: 'below_paid',
          message:
            'You’ve already paid more than this would come to; ask the clinic',
        });
      }
      await tx
        .update(invoices)
        .set({ payer: 'sehat_card', payerReference: reference })
        .where(eq(invoices.id, invoice.id));
      for (const line of covered) {
        await tx
          .update(invoiceItems)
          .set({ coverPercent: line.coverPercent })
          .where(eq(invoiceItems.id, line.id));
      }
      if (invoice.status === 'completed') {
        // The visit is already in the books: claim the cover now, and move
        // what was the patient's to the payer.
        const [claim] = await tx
          .insert(insuranceClaims)
          .values({
            organisationId: invoice.organisationId,
            clinicId: invoice.clinicId,
            invoiceId: invoice.id,
            payer: 'sehat_card',
            amount: after.cover,
            payerReference: reference,
            createdBy: accountId,
          })
          .returning({ id: insuranceClaims.id });
        await tx.insert(insuranceClaimEvents).values({
          claimId: claim!.id,
          status: 'submitted',
          createdBy: accountId,
        });
        await postToLedger(tx, {
          organisationId: invoice.organisationId,
          clinicId: invoice.clinicId,
          kind: 'payer_change',
          sourceId: invoice.id,
          createdBy: accountId,
          lines: payerChangeLines(before, after, 'sehat_card'),
        });
      }
      await this.billing.touch(tx, invoice.id);
      return { covered: after.cover - before.cover, balance: after.balance };
    });
    return { ...result, reference };
  }

  // ---- telling the patient ----

  /** "You have a bill to pay", with the amount and nothing else. */
  async tellBillSent(clinicId: string, invoiceId: string) {
    const [row] = await this.db
      .select({
        patientId: patients.id,
        phone: patients.phone,
        email: sql<
          string | null
        >`coalesce(${patients.email}, ${authUsers.email})`,
        locale: patients.preferredLanguage,
        clinicName: clinics.name,
        appointmentId: invoices.appointmentId,
      })
      .from(invoices)
      .innerJoin(appointments, eq(appointments.id, invoices.appointmentId))
      .innerJoin(patients, eq(patients.id, appointments.patientId))
      .innerJoin(authUsers, eq(authUsers.id, patients.id))
      .innerJoin(clinics, eq(clinics.id, invoices.clinicId))
      .where(and(eq(invoices.id, invoiceId), eq(invoices.clinicId, clinicId)))
      .limit(1);
    if (!row) return;
    const totals = (await this.billing.totalsOf([invoiceId])).get(invoiceId);
    if (!totals || totals.balance <= 0) return;
    const locale = toNotificationLocale(row.locale);
    const origin = this.config.get<string>('WEB_ORIGIN');
    try {
      await this.notifications.dispatch({
        eventType: 'billing.bill_sent',
        templateKey: 'bill_sent',
        recipient: {
          userId: row.patientId,
          phone: row.phone ?? undefined,
          email: row.email ?? undefined,
        },
        payload: {
          clinicName: row.clinicName,
          amount: String(totals.balance),
          url: origin ? `${origin}/${locale}/patient/bills` : '',
        },
        locale,
        clinicId,
        relatedAppointmentId: row.appointmentId,
      });
    } catch (err) {
      // The bill is sent either way; it's on their Bills page.
      this.logger.warn(
        `Couldn't tell the patient about a bill: ${String(err)}`,
      );
    }
  }
}
