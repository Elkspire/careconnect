import {
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import type {
  PatientPayer,
  PaymentMethod,
  PaymentRequestStatus,
} from '@careconnect/shared-types';
import type {
  BillableServiceInput,
  BillingDetailsInput,
  DiscountPresetInput,
  PayerCoverRulesInput,
  PaymentRequestInput,
  SettleInvoiceInput,
  UpdateInvoiceInput,
} from '@careconnect/validation';
import {
  and,
  asc,
  desc,
  eq,
  gte,
  inArray,
  lt,
  or,
  sql,
  type SQL,
} from 'drizzle-orm';
import { DRIZZLE, type Database } from '../../common/database/database.module';
import {
  appointments,
  authUsers,
  billableServices,
  branchCashDrawers,
  clinics,
  discountPresets,
  familyMembers,
  insuranceClaimEvents,
  insuranceClaims,
  invoiceItems,
  invoicePayments,
  invoiceRefunds,
  invoices,
  onlinePaymentItems,
  onlinePayments,
  patients,
  payerCoverRules,
  paymentRequests,
  practiceBillingDetails,
  practiceVisitTypes,
  practitionerClinic,
  practitioners,
} from '../../common/database/schema';
import {
  clinicDateTime,
  DAY_MS,
  toClinicDateString,
} from '../booking/availability';
// Not from clinic.service: ClinicService depends on this service, and a
// circular import leaves one of them undefined when Nest wires them up.
import { formatVisitToken } from '../clinic/visit-token';
import { postToLedger } from '../ledger/ledger';
import { assertDayOpen, isDayClosed, lockDrawer } from './cash-drawer';
import {
  coverPercentFor,
  invoiceTotals,
  percentOf,
  type CoverRule,
  type InvoiceTotals,
} from './invoice-totals';
import { paymentLines, visitLines } from './ledger-postings';
import {
  ALREADY_SETTLED,
  type GatewayOutcome,
  type Settlement,
  WAITING_WEBHOOKS,
  type WaitingWebhooks,
} from './settlement';
import {
  newProviderRef,
  PAYMENT_REQUEST_TTL_MS,
  WALLET_GATEWAY,
  type WalletGateway,
} from './wallet-gateway';

type Tx = Parameters<Parameters<Database['transaction']>[0]>[0];

/** Where a wallet request has got to. */
export interface RequestState {
  id: string;
  invoiceId: string;
  status: PaymentRequestStatus;
  expiresAt: Date;
  paymentId: string | null;
  /** Declined or failed: why, in the wallet's words. */
  failureReason: string | null;
}

/** An invoice, locked by lockOpenInvoice. */
export interface LockedInvoice {
  id: string;
  organisationId: string;
  clinicId: string;
  appointmentId: string;
  payer: PatientPayer;
  status: string;
  visitStage: string | null;
  sentToPatientAt: Date | null;
}

/** Whether the patient is paying this invoice in the app right now. */
export async function paidInAppNow(db: Database | Tx, invoiceId: string) {
  const [row] = await db
    .select({ expiresAt: onlinePayments.expiresAt })
    .from(onlinePaymentItems)
    .innerJoin(
      onlinePayments,
      eq(onlinePayments.id, onlinePaymentItems.onlinePaymentId),
    )
    .where(
      and(
        eq(onlinePaymentItems.invoiceId, invoiceId),
        eq(onlinePayments.status, 'pending'),
        gte(onlinePayments.expiresAt, new Date()),
      ),
    )
    .limit(1);
  return row ?? null;
}

/** A second service or preset with the same name (any case) in the practice. */
function isUniqueViolation(err: unknown): boolean {
  const e = err as { code?: string; cause?: { code?: string } };
  return e?.code === '23505' || e?.cause?.code === '23505';
}

const duplicateName = () =>
  new ConflictException({
    code: 'duplicate_name',
    message: 'The practice already has one with this name',
  });

const notFound = () => new NotFoundException('Invoice not found');

/** Who the visit is for, the doctor and the token: the invoice's header. */
const visitColumns = {
  appointmentId: appointments.id,
  status: appointments.status,
  visitStage: appointments.visitStage,
  collectPayment: appointments.collectPayment,
  scheduledStart: appointments.scheduledStart,
  tokenPrefix: practitionerClinic.tokenPrefix,
  tokenNumber: appointments.tokenNumber,
  practitionerFullName: practitioners.fullName,
  patientFullName: sql<string>`coalesce(${familyMembers.fullName}, ${patients.fullName})`,
  patientMrn: sql<string>`coalesce(${familyMembers.mrn}, ${patients.mrn})`,
};

/**
 * The visit's consultation fee: as quoted at booking, else the doctor's fee
 * for this kind of visit, else their fee at the branch (which is the lowest
 * of their visit fees, so only a fallback).
 */
const visitFee = sql<
  string | null
>`coalesce(${appointments.fee}, ${practiceVisitTypes.fee}, ${practitionerClinic.consultationFee})`;
/** Who pays for the visit: as picked at check-in, else the patient's usual payer. */
const visitPayer = sql<PatientPayer | null>`coalesce(${appointments.payer},
  case when ${appointments.familyMemberId} is null then ${patients.payer} else ${familyMembers.payer} end)`;
const visitTypeOfAppointment = and(
  eq(practiceVisitTypes.practitionerClinicId, practitionerClinic.id),
  eq(practiceVisitTypes.visitType, appointments.visitType),
);

/** What's already been given back of a payment. */
const refundedOfPayment =
  sql<number>`(select coalesce(sum(${invoiceRefunds.amount}), 0)
  from ${invoiceRefunds} where ${invoiceRefunds.paymentId} = ${invoicePayments.id})`.mapWith(
    Number,
  );

/** How far back the desk is shown cancelled visits that were paid for. */
const REFUND_DAYS = 90;

@Injectable()
export class BillingService {
  constructor(
    @Inject(DRIZZLE) private readonly db: Database,
    @Inject(WALLET_GATEWAY) private readonly gateway: WalletGateway,
    private readonly moduleRef: ModuleRef,
  ) {}

  private async organisationOf(clinicId: string): Promise<string> {
    const [branch] = await this.db
      .select({ organisationId: clinics.organisationId })
      .from(clinics)
      .where(eq(clinics.id, clinicId))
      .limit(1);
    if (!branch) throw new NotFoundException('Clinic not found');
    return branch.organisationId;
  }

  coverRules(organisationId: string, db: Database | Tx = this.db) {
    return db
      .select({
        payer: payerCoverRules.payer,
        category: payerCoverRules.category,
        percent: payerCoverRules.percent,
      })
      .from(payerCoverRules)
      .where(eq(payerCoverRules.organisationId, organisationId));
  }

  // ---- the practice's price list, discounts and cover ----

  /** Everything the desk picks from, and the owner edits. */
  async settings(clinicId: string) {
    const organisationId = await this.organisationOf(clinicId);
    const [services, discounts, coverRules, [details], [drawer]] =
      await Promise.all([
        this.db
          .select({
            id: billableServices.id,
            name: billableServices.name,
            category: billableServices.category,
            price: billableServices.price,
          })
          .from(billableServices)
          .where(eq(billableServices.organisationId, organisationId))
          .orderBy(asc(billableServices.category), asc(billableServices.name)),
        this.db
          .select({
            id: discountPresets.id,
            name: discountPresets.name,
            percent: discountPresets.percent,
          })
          .from(discountPresets)
          .where(eq(discountPresets.organisationId, organisationId))
          .orderBy(asc(discountPresets.percent), asc(discountPresets.name)),
        this.coverRules(organisationId),
        this.db
          .select({ ntn: practiceBillingDetails.ntn })
          .from(practiceBillingDetails)
          .where(eq(practiceBillingDetails.organisationId, organisationId))
          .limit(1),
        this.db
          .select({ openingFloat: branchCashDrawers.openingFloat })
          .from(branchCashDrawers)
          .where(eq(branchCashDrawers.clinicId, clinicId))
          .limit(1),
      ]);
    return {
      services,
      discounts,
      coverRules,
      ntn: details?.ntn ?? null,
      openingFloat: drawer?.openingFloat ?? 0,
    };
  }

  /** The NTN is the practice's; the drawer's float, this branch's. */
  async saveDetails(clinicId: string, input: BillingDetailsInput) {
    const organisationId = await this.organisationOf(clinicId);
    const updatedAt = new Date();
    await this.db.transaction(async (tx) => {
      await tx
        .insert(practiceBillingDetails)
        .values({ organisationId, ntn: input.ntn, updatedAt })
        .onConflictDoUpdate({
          target: practiceBillingDetails.organisationId,
          set: { ntn: input.ntn, updatedAt },
        });
      await tx
        .insert(branchCashDrawers)
        .values({ clinicId, openingFloat: input.openingFloat, updatedAt })
        .onConflictDoUpdate({
          target: branchCashDrawers.clinicId,
          set: { openingFloat: input.openingFloat, updatedAt },
        });
    });
    return { ntn: input.ntn, openingFloat: input.openingFloat };
  }

  async addService(clinicId: string, input: BillableServiceInput) {
    const organisationId = await this.organisationOf(clinicId);
    try {
      const [row] = await this.db
        .insert(billableServices)
        .values({ organisationId, ...input })
        .returning({ id: billableServices.id });
      return row;
    } catch (err) {
      if (isUniqueViolation(err)) throw duplicateName();
      throw err;
    }
  }

  /** A new price applies from now on; invoices keep the price they were given. */
  async updateService(
    clinicId: string,
    serviceId: string,
    input: BillableServiceInput,
  ) {
    const organisationId = await this.organisationOf(clinicId);
    try {
      const [row] = await this.db
        .update(billableServices)
        .set(input)
        .where(
          and(
            eq(billableServices.id, serviceId),
            eq(billableServices.organisationId, organisationId),
          ),
        )
        .returning({ id: billableServices.id });
      if (!row) throw new NotFoundException('Service not found');
      return row;
    } catch (err) {
      if (isUniqueViolation(err)) throw duplicateName();
      throw err;
    }
  }

  async deleteService(clinicId: string, serviceId: string) {
    const organisationId = await this.organisationOf(clinicId);
    const [row] = await this.db
      .delete(billableServices)
      .where(
        and(
          eq(billableServices.id, serviceId),
          eq(billableServices.organisationId, organisationId),
        ),
      )
      .returning({ id: billableServices.id });
    if (!row) throw new NotFoundException('Service not found');
  }

  async addDiscount(clinicId: string, input: DiscountPresetInput) {
    const organisationId = await this.organisationOf(clinicId);
    try {
      const [row] = await this.db
        .insert(discountPresets)
        .values({ organisationId, ...input })
        .returning({ id: discountPresets.id });
      return row;
    } catch (err) {
      if (isUniqueViolation(err)) throw duplicateName();
      throw err;
    }
  }

  async deleteDiscount(clinicId: string, discountId: string) {
    const organisationId = await this.organisationOf(clinicId);
    const [row] = await this.db
      .delete(discountPresets)
      .where(
        and(
          eq(discountPresets.id, discountId),
          eq(discountPresets.organisationId, organisationId),
        ),
      )
      .returning({ id: discountPresets.id });
    if (!row) throw new NotFoundException('Discount not found');
  }

  /** Replaces the whole table. Open invoices keep the cover they were given. */
  async saveCoverRules(clinicId: string, input: PayerCoverRulesInput) {
    const organisationId = await this.organisationOf(clinicId);
    await this.db.transaction(async (tx) => {
      await tx
        .delete(payerCoverRules)
        .where(eq(payerCoverRules.organisationId, organisationId));
      if (input.rules.length > 0) {
        await tx
          .insert(payerCoverRules)
          .values(input.rules.map((r) => ({ organisationId, ...r })));
      }
    });
    return this.coverRules(organisationId);
  }

  // ---- the desk ----

  /**
   * The Billing screen's two lists for the clinic's today: who to collect
   * from (the doctor has finished, or they chose to pay in advance and
   * haven't), and the payments taken.
   */
  async desk(clinicId: string) {
    const organisationId = await this.organisationOf(clinicId);
    const dayStart = clinicDateTime(toClinicDateString(new Date()), '00:00');
    const dayEnd = new Date(dayStart.getTime() + DAY_MS);

    const [visits, rules] = await Promise.all([
      this.db
        .select({
          ...visitColumns,
          invoiceId: invoices.id,
          fee: visitFee,
          payer: visitPayer,
        })
        .from(appointments)
        .innerJoin(patients, eq(patients.id, appointments.patientId))
        .innerJoin(
          practitioners,
          eq(practitioners.id, appointments.practitionerId),
        )
        .leftJoin(
          practitionerClinic,
          and(
            eq(practitionerClinic.practitionerId, appointments.practitionerId),
            eq(practitionerClinic.clinicId, appointments.clinicId),
          ),
        )
        .leftJoin(
          familyMembers,
          eq(familyMembers.id, appointments.familyMemberId),
        )
        .leftJoin(practiceVisitTypes, visitTypeOfAppointment)
        .leftJoin(invoices, eq(invoices.appointmentId, appointments.id))
        .where(
          and(
            eq(appointments.clinicId, clinicId),
            eq(appointments.status, 'checked_in'),
            gte(appointments.scheduledStart, dayStart),
            lt(appointments.scheduledStart, dayEnd),
            or(
              eq(appointments.visitStage, 'billing'),
              eq(appointments.collectPayment, 'advance'),
            ),
          ),
        )
        .orderBy(asc(appointments.stageChangedAt)),
      this.coverRules(organisationId),
    ]);

    const invoiceIds = visits.flatMap((v) =>
      v.invoiceId ? [v.invoiceId] : [],
    );
    const opened = await this.totalsOf(invoiceIds);
    const toCollect = visits
      .map(({ tokenPrefix, fee, payer, invoiceId, ...v }) => ({
        ...v,
        token: formatVisitToken(tokenPrefix, v.tokenNumber),
        invoiceId,
        // Not opened yet: the consultation alone, at the payer's cover.
        totals:
          (invoiceId && opened.get(invoiceId)) ||
          invoiceTotals(
            [
              {
                price: Math.round(Number(fee ?? 0)),
                coverPercent: coverPercentFor(
                  rules,
                  payer ?? 'self_pay',
                  'consultation',
                ),
              },
            ],
            0,
            0,
          ),
      }))
      // Paid in advance and nothing more to pay yet: not until billing.
      .filter((v) => v.visitStage === 'billing' || v.totals.balance > 0)
      // Those the doctor has finished with are waiting to leave: first,
      // in the order they got there; advance payers after them.
      .sort(
        (a, b) =>
          Number(b.visitStage === 'billing') -
          Number(a.visitStage === 'billing'),
      );

    const payments = (which: SQL | undefined) =>
      this.paymentsTaken(and(eq(invoices.clinicId, clinicId), which));
    const [paidToday, toRefund, inApp] = await Promise.all([
      payments(
        and(
          gte(invoicePayments.receivedAt, dayStart),
          lt(invoicePayments.receivedAt, dayEnd),
        ),
      ),
      // Paid in advance, then cancelled: the practice owes it back.
      payments(
        and(
          eq(appointments.status, 'cancelled'),
          gte(
            invoicePayments.receivedAt,
            new Date(dayStart.getTime() - REFUND_DAYS * DAY_MS),
          ),
          sql`${invoicePayments.amount} > ${refundedOfPayment}`,
        ),
      ),
      this.sentAndOwing(clinicId),
    ]);

    return {
      /** Closed for the day: no more payments unless the owner reopens it. */
      dayClosed: await isDayClosed(
        this.db,
        clinicId,
        toClinicDateString(new Date()),
      ),
      toCollect,
      paidToday,
      toRefund,
      /** Sent to the patient's app and not paid yet; the desk can still take it. */
      inApp,
    };
  }

  /** Bills this branch sent to patients' apps that are still owed, oldest first. */
  private async sentAndOwing(clinicId: string) {
    const rows = await this.db
      .select({
        ...visitColumns,
        invoiceId: invoices.id,
        sentToPatientAt: invoices.sentToPatientAt,
      })
      .from(invoices)
      .innerJoin(appointments, eq(appointments.id, invoices.appointmentId))
      .innerJoin(patients, eq(patients.id, appointments.patientId))
      .innerJoin(
        practitioners,
        eq(practitioners.id, appointments.practitionerId),
      )
      .leftJoin(
        practitionerClinic,
        and(
          eq(practitionerClinic.practitionerId, appointments.practitionerId),
          eq(practitionerClinic.clinicId, appointments.clinicId),
        ),
      )
      .leftJoin(
        familyMembers,
        eq(familyMembers.id, appointments.familyMemberId),
      )
      .where(
        and(
          eq(invoices.clinicId, clinicId),
          sql`${invoices.sentToPatientAt} is not null`,
        ),
      )
      .orderBy(asc(invoices.sentToPatientAt));
    const totals = await this.totalsOf(rows.map((r) => r.invoiceId));
    return rows
      .map(({ tokenPrefix, ...r }) => ({
        ...r,
        token: formatVisitToken(tokenPrefix, r.tokenNumber),
        totals: totals.get(r.invoiceId)!,
      }))
      .filter((r) => r.totals.balance > 0);
  }

  /** Payments with whose visit each was for, newest first. */
  private async paymentsTaken(which: SQL | undefined) {
    const rows = await this.db
      .select({
        paymentId: invoicePayments.id,
        receiptNumber: invoicePayments.number,
        invoiceId: invoicePayments.invoiceId,
        amount: invoicePayments.amount,
        method: invoicePayments.method,
        receivedAt: invoicePayments.receivedAt,
        refunded: refundedOfPayment,
        /** Paid by the patient in the app: not in the drawer. */
        online: sql<boolean>`${invoicePayments.onlinePaymentId} is not null`,
        ...visitColumns,
      })
      .from(invoicePayments)
      .innerJoin(invoices, eq(invoices.id, invoicePayments.invoiceId))
      .innerJoin(appointments, eq(appointments.id, invoices.appointmentId))
      .innerJoin(patients, eq(patients.id, appointments.patientId))
      .innerJoin(
        practitioners,
        eq(practitioners.id, appointments.practitionerId),
      )
      .leftJoin(
        practitionerClinic,
        and(
          eq(practitionerClinic.practitionerId, appointments.practitionerId),
          eq(practitionerClinic.clinicId, appointments.clinicId),
        ),
      )
      .leftJoin(
        familyMembers,
        eq(familyMembers.id, appointments.familyMemberId),
      )
      .where(which)
      .orderBy(desc(invoicePayments.receivedAt));
    return rows.map(({ tokenPrefix, ...p }) => ({
      ...p,
      token: formatVisitToken(tokenPrefix, p.tokenNumber),
    }));
  }

  /**
   * What a visit still owes: its invoice's sums, or if the desk hasn't
   * opened one, the consultation at the payer's cover. All 0 for a free
   * visit.
   */
  async owed(appointmentId: string) {
    const [visit] = await this.db
      .select({
        organisationId: clinics.organisationId,
        status: appointments.status,
        fee: visitFee,
        payer: visitPayer,
        invoiceId: invoices.id,
      })
      .from(appointments)
      .innerJoin(clinics, eq(clinics.id, appointments.clinicId))
      .innerJoin(patients, eq(patients.id, appointments.patientId))
      .leftJoin(
        practitionerClinic,
        and(
          eq(practitionerClinic.practitionerId, appointments.practitionerId),
          eq(practitionerClinic.clinicId, appointments.clinicId),
        ),
      )
      .leftJoin(
        familyMembers,
        eq(familyMembers.id, appointments.familyMemberId),
      )
      .leftJoin(practiceVisitTypes, visitTypeOfAppointment)
      .leftJoin(invoices, eq(invoices.appointmentId, appointments.id))
      .where(eq(appointments.id, appointmentId))
      .limit(1);
    if (!visit) return null;
    const { status, invoiceId } = visit;
    if (invoiceId) {
      const totals = (await this.totalsOf([invoiceId])).get(invoiceId)!;
      return { status, invoiceId, totals };
    }
    const rules = await this.coverRules(visit.organisationId);
    const totals = invoiceTotals(
      [
        {
          price: Math.round(Number(visit.fee ?? 0)),
          coverPercent: coverPercentFor(
            rules,
            visit.payer ?? 'self_pay',
            'consultation',
          ),
        },
      ],
      0,
      0,
    );
    return { status, invoiceId, totals };
  }

  /**
   * Finishes a visit from the queue, where no money is taken: refused while
   * the patient still owes any. What the payer owes is claimed and the
   * income recorded, as it is when the visit is finished at Billing.
   * `complete` makes the move, and returns nothing if it couldn't.
   */
  async finishUnpaid<T>(
    clinicId: string,
    appointmentId: string,
    callerId: string,
    complete: (tx: Tx) => Promise<T | undefined>,
  ): Promise<T | undefined> {
    const unpaid = () =>
      new ConflictException({
        code: 'unpaid',
        message: 'Take the payment at Billing before finishing the visit',
      });
    const owed = await this.owed(appointmentId);
    if (!owed || owed.status !== 'checked_in') return undefined;
    if (owed.totals.balance > 0) throw unpaid();
    let { invoiceId } = owed;
    // Covered in full, so the desk never needed to open it; the claim does.
    if (!invoiceId && owed.totals.subtotal > 0) {
      invoiceId = (await this.openInvoice(clinicId, appointmentId, callerId))
        .id;
    }
    return this.db.transaction(async (tx) => {
      if (!invoiceId) return complete(tx);
      const invoice = await this.lockOpenInvoice(tx, clinicId, invoiceId);
      // Something may have been added since.
      const totals = (await this.totalsOf([invoiceId], tx)).get(invoiceId)!;
      if (totals.balance > 0) throw unpaid();
      const done = await complete(tx);
      if (done) {
        await this.recordVisit(tx, invoice, { billToPayer: 0, by: callerId });
      }
      return done;
    });
  }

  /** Totals of several invoices, by id. */
  async totalsOf(
    invoiceIds: string[],
    db: Database | Tx = this.db,
  ): Promise<Map<string, InvoiceTotals>> {
    if (invoiceIds.length === 0) return new Map();
    const [heads, items, payments] = await Promise.all([
      db
        .select({ id: invoices.id, discountPercent: invoices.discountPercent })
        .from(invoices)
        .where(inArray(invoices.id, invoiceIds)),
      db
        .select({
          invoiceId: invoiceItems.invoiceId,
          price: invoiceItems.price,
          coverPercent: invoiceItems.coverPercent,
        })
        .from(invoiceItems)
        .where(inArray(invoiceItems.invoiceId, invoiceIds)),
      db
        .select({
          invoiceId: invoicePayments.invoiceId,
          amount: invoicePayments.amount,
        })
        .from(invoicePayments)
        .where(inArray(invoicePayments.invoiceId, invoiceIds)),
    ]);
    return new Map(
      heads.map((h) => [
        h.id,
        invoiceTotals(
          items.filter((i) => i.invoiceId === h.id),
          h.discountPercent,
          payments
            .filter((p) => p.invoiceId === h.id)
            .reduce((sum, p) => sum + p.amount, 0),
        ),
      ]),
    );
  }

  /**
   * The visit's invoice, opened now if this is the first look: the
   * consultation at the visit's fee, the payer from check-in (or the
   * patient's usual one), the payer's cover from the practice's rules.
   * Only while the patient is in the clinic; a finished visit's invoice
   * can still be read.
   */
  async openInvoice(clinicId: string, appointmentId: string, callerId: string) {
    const [visit] = await this.db
      .select({
        clinicId: appointments.clinicId,
        status: appointments.status,
        fee: visitFee,
        payer: visitPayer,
        practitionerFullName: practitioners.fullName,
        invoiceId: invoices.id,
      })
      .from(appointments)
      .innerJoin(patients, eq(patients.id, appointments.patientId))
      .innerJoin(
        practitioners,
        eq(practitioners.id, appointments.practitionerId),
      )
      .leftJoin(
        practitionerClinic,
        and(
          eq(practitionerClinic.practitionerId, appointments.practitionerId),
          eq(practitionerClinic.clinicId, appointments.clinicId),
        ),
      )
      .leftJoin(
        familyMembers,
        eq(familyMembers.id, appointments.familyMemberId),
      )
      .leftJoin(practiceVisitTypes, visitTypeOfAppointment)
      .leftJoin(invoices, eq(invoices.appointmentId, appointments.id))
      .where(eq(appointments.id, appointmentId))
      .limit(1);
    if (!visit || visit.clinicId !== clinicId) {
      throw new NotFoundException('Appointment not found at this clinic');
    }
    if (visit.invoiceId) return this.invoice(clinicId, visit.invoiceId);
    if (visit.status !== 'checked_in') {
      throw new ConflictException({
        code: 'not_checked_in',
        message: 'Invoices are opened while the patient is in the clinic',
      });
    }

    const organisationId = await this.organisationOf(clinicId);
    const payer = visit.payer ?? 'self_pay';
    const rules = await this.coverRules(organisationId);
    const invoiceId = await this.db.transaction(async (tx) => {
      const [created] = await tx
        .insert(invoices)
        .values({
          organisationId,
          clinicId,
          appointmentId,
          payer,
          createdBy: callerId,
        })
        .onConflictDoNothing({ target: invoices.appointmentId })
        .returning({ id: invoices.id });
      // Another desk opened it a moment ago: theirs stands.
      if (!created) return null;
      await tx.insert(invoiceItems).values({
        invoiceId: created.id,
        isVisitFee: true,
        // The visit fee's line holds the doctor's name; screens and
        // receipts word it ("Consultation — Dr …") in their language.
        description: visit.practitionerFullName,
        category: 'consultation',
        price: Math.round(Number(visit.fee ?? 0)),
        coverPercent: coverPercentFor(rules, payer, 'consultation'),
        addedBy: callerId,
      });
      return created.id;
    });
    if (invoiceId) return this.invoice(clinicId, invoiceId);
    const [theirs] = await this.db
      .select({ id: invoices.id })
      .from(invoices)
      .where(eq(invoices.appointmentId, appointmentId))
      .limit(1);
    if (!theirs) throw notFound();
    return this.invoice(clinicId, theirs.id);
  }

  /**
   * A visit paid for as it was booked, inside that payment's transaction:
   * its invoice opened now (before check-in), the consultation at the fee
   * quoted at booking, the patient paying all of it. The desk finds it at
   * check-in already paid. One there already (a retry) is returned as is.
   */
  async openPrepaidInvoice(
    tx: Tx,
    appointmentId: string,
  ): Promise<LockedInvoice> {
    const [visit] = await tx
      .select({
        clinicId: appointments.clinicId,
        organisationId: clinics.organisationId,
        status: appointments.status,
        visitStage: appointments.visitStage,
        fee: visitFee,
        practitionerFullName: practitioners.fullName,
      })
      .from(appointments)
      .innerJoin(clinics, eq(clinics.id, appointments.clinicId))
      .innerJoin(
        practitioners,
        eq(practitioners.id, appointments.practitionerId),
      )
      .leftJoin(
        practitionerClinic,
        and(
          eq(practitionerClinic.practitionerId, appointments.practitionerId),
          eq(practitionerClinic.clinicId, appointments.clinicId),
        ),
      )
      .leftJoin(practiceVisitTypes, visitTypeOfAppointment)
      .where(eq(appointments.id, appointmentId))
      .limit(1);
    if (!visit) throw new NotFoundException('Appointment not found');
    await tx
      .insert(invoices)
      .values({
        organisationId: visit.organisationId,
        clinicId: visit.clinicId,
        appointmentId,
        payer: 'self_pay',
        createdBy: null,
      })
      .onConflictDoNothing({ target: invoices.appointmentId });
    const [invoice] = await tx
      .select({
        id: invoices.id,
        organisationId: invoices.organisationId,
        clinicId: invoices.clinicId,
        appointmentId: invoices.appointmentId,
        payer: invoices.payer,
        sentToPatientAt: invoices.sentToPatientAt,
      })
      .from(invoices)
      .where(eq(invoices.appointmentId, appointmentId))
      .for('update')
      .limit(1);
    if (!invoice) throw new Error('The prepaid invoice was not saved');
    const [line] = await tx
      .select({ id: invoiceItems.id })
      .from(invoiceItems)
      .where(eq(invoiceItems.invoiceId, invoice.id))
      .limit(1);
    if (!line) {
      await tx.insert(invoiceItems).values({
        invoiceId: invoice.id,
        isVisitFee: true,
        description: visit.practitionerFullName,
        category: 'consultation',
        price: Math.round(Number(visit.fee ?? 0)),
        coverPercent: 0,
        addedBy: null,
      });
    }
    return {
      ...invoice,
      status: visit.status,
      visitStage: visit.visitStage,
    };
  }

  /** An invoice with its lines, payments and sums, as the desk and the receipt show it. */
  async invoice(clinicId: string, invoiceId: string) {
    const [head] = await this.db
      .select({
        id: invoices.id,
        number: invoices.number,
        payer: invoices.payer,
        discountName: invoices.discountName,
        discountPercent: invoices.discountPercent,
        sentToPatientAt: invoices.sentToPatientAt,
        // Who the receipt is from.
        issuerName: clinics.name,
        issuerAddress: clinics.address,
        issuerCity: clinics.city,
        issuerNtn: practiceBillingDetails.ntn,
        ...visitColumns,
      })
      .from(invoices)
      .innerJoin(clinics, eq(clinics.id, invoices.clinicId))
      .leftJoin(
        practiceBillingDetails,
        eq(practiceBillingDetails.organisationId, invoices.organisationId),
      )
      .innerJoin(appointments, eq(appointments.id, invoices.appointmentId))
      .innerJoin(patients, eq(patients.id, appointments.patientId))
      .innerJoin(
        practitioners,
        eq(practitioners.id, appointments.practitionerId),
      )
      .leftJoin(
        practitionerClinic,
        and(
          eq(practitionerClinic.practitionerId, appointments.practitionerId),
          eq(practitionerClinic.clinicId, appointments.clinicId),
        ),
      )
      .leftJoin(
        familyMembers,
        eq(familyMembers.id, appointments.familyMemberId),
      )
      .where(and(eq(invoices.id, invoiceId), eq(invoices.clinicId, clinicId)))
      .limit(1);
    if (!head) throw notFound();

    const [items, payments, refunds] = await Promise.all([
      this.db
        .select({
          id: invoiceItems.id,
          description: invoiceItems.description,
          category: invoiceItems.category,
          price: invoiceItems.price,
          coverPercent: invoiceItems.coverPercent,
          isVisitFee: invoiceItems.isVisitFee,
        })
        .from(invoiceItems)
        .where(eq(invoiceItems.invoiceId, invoiceId))
        .orderBy(desc(invoiceItems.isVisitFee), asc(invoiceItems.createdAt)),
      this.db
        .select({
          id: invoicePayments.id,
          number: invoicePayments.number,
          amount: invoicePayments.amount,
          method: invoicePayments.method,
          cashReceived: invoicePayments.cashReceived,
          reference: invoicePayments.reference,
          receivedAt: invoicePayments.receivedAt,
          online: sql<boolean>`${invoicePayments.onlinePaymentId} is not null`,
        })
        .from(invoicePayments)
        .where(eq(invoicePayments.invoiceId, invoiceId))
        .orderBy(asc(invoicePayments.receivedAt)),
      this.db
        .select({
          id: invoiceRefunds.id,
          paymentId: invoiceRefunds.paymentId,
          number: invoiceRefunds.number,
          amount: invoiceRefunds.amount,
          method: invoiceRefunds.method,
          reference: invoiceRefunds.reference,
          refundedAt: invoiceRefunds.refundedAt,
        })
        .from(invoiceRefunds)
        .where(eq(invoiceRefunds.invoiceId, invoiceId))
        .orderBy(asc(invoiceRefunds.refundedAt)),
    ]);
    await this.expireStaleRequests(this.db, invoiceId);
    const [[pendingRequest], [claim], payingInApp] = await Promise.all([
      this.db
        .select({
          id: paymentRequests.id,
          method: paymentRequests.method,
          mobile: paymentRequests.mobile,
          amount: paymentRequests.amount,
          gateway: paymentRequests.gateway,
          providerRef: paymentRequests.providerRef,
          createdAt: paymentRequests.createdAt,
          expiresAt: paymentRequests.expiresAt,
        })
        .from(paymentRequests)
        .where(
          and(
            eq(paymentRequests.invoiceId, invoiceId),
            eq(paymentRequests.status, 'pending'),
          ),
        )
        .limit(1),
      this.db
        .select({
          number: insuranceClaims.number,
          payer: insuranceClaims.payer,
          amount: insuranceClaims.amount,
          status: insuranceClaims.status,
        })
        .from(insuranceClaims)
        .where(eq(insuranceClaims.invoiceId, invoiceId))
        .limit(1),
      paidInAppNow(this.db, invoiceId),
    ]);

    const {
      tokenPrefix,
      issuerName,
      issuerAddress,
      issuerCity,
      issuerNtn,
      ...visit
    } = head;
    const totals = invoiceTotals(
      items,
      head.discountPercent,
      payments.reduce((sum, p) => sum + p.amount, 0),
    );
    // Billed to the payer at the desk: the patient's share went on the
    // claim, so nothing is left for them to pay.
    const billedToPayer = claim ? Math.max(0, claim.amount - totals.cover) : 0;
    return {
      ...visit,
      issuer: {
        name: issuerName,
        // Most addresses already end with the city.
        address: issuerAddress.toLowerCase().includes(issuerCity.toLowerCase())
          ? issuerAddress
          : `${issuerAddress}, ${issuerCity}`,
        ntn: issuerNtn,
      },
      token: formatVisitToken(tokenPrefix, head.tokenNumber),
      // Lines and the payer can change until the patient leaves.
      open: head.status === 'checked_in',
      items: items.map((i) => ({
        ...i,
        cover: percentOf(i.price, i.coverPercent),
      })),
      payments,
      /** Given back since; `totals` stays as it was paid. */
      refunds,
      /** A JazzCash / Easypaisa request waiting on the patient. */
      pendingRequest: pendingRequest
        ? {
            ...pendingRequest,
            // Only the sandbox has a page to play the patient's phone.
            sandboxRef:
              pendingRequest.gateway === 'sandbox'
                ? pendingRequest.providerRef
                : null,
          }
        : null,
      claim: claim ?? null,
      /** The patient is paying it in the app now: until when. */
      payingInApp: payingInApp?.expiresAt ?? null,
      billedToPayer,
      totals: { ...totals, balance: totals.balance - billedToPayer },
    };
  }

  /**
   * Runs a change to an open invoice with its row locked, so two desks
   * take turns; refuses one that would leave the patient owed money back
   * (CareConnect doesn't do refunds).
   */
  private async changeOpenInvoice(
    clinicId: string,
    invoiceId: string,
    change: (
      tx: Tx,
      invoice: { organisationId: string; payer: PatientPayer },
    ) => Promise<void>,
  ) {
    await this.db.transaction(async (tx) => {
      const invoice = await this.lockOpenInvoice(tx, clinicId, invoiceId);
      await change(tx, invoice);
      const totals = (await this.totalsOf([invoiceId], tx)).get(invoiceId)!;
      if (totals.balance < 0) {
        throw new ConflictException({
          code: 'below_paid',
          message: 'The patient has already paid more than this would come to',
        });
      }
      await tx
        .update(invoices)
        .set({ updatedAt: new Date() })
        .where(eq(invoices.id, invoiceId));
    });
    return this.invoice(clinicId, invoiceId);
  }

  /** Who pays and the discount. A new payer re-prices every line's cover. */
  updateInvoice(
    clinicId: string,
    invoiceId: string,
    input: UpdateInvoiceInput,
  ) {
    return this.changeOpenInvoice(clinicId, invoiceId, async (tx, invoice) => {
      let discount: { name: string; percent: number } | undefined;
      if (input.discountPresetId) {
        [discount] = await tx
          .select({
            name: discountPresets.name,
            percent: discountPresets.percent,
          })
          .from(discountPresets)
          .where(
            and(
              eq(discountPresets.id, input.discountPresetId),
              eq(discountPresets.organisationId, invoice.organisationId),
            ),
          )
          .limit(1);
        if (!discount) throw new NotFoundException('Discount not found');
      }
      await tx
        .update(invoices)
        .set({
          payer: input.payer,
          discountName: discount?.name ?? null,
          discountPercent: discount?.percent ?? 0,
        })
        .where(eq(invoices.id, invoiceId));
      if (input.payer !== invoice.payer) {
        const rules: CoverRule[] = await this.coverRules(
          invoice.organisationId,
          tx,
        );
        const lines = await tx
          .select({ id: invoiceItems.id, category: invoiceItems.category })
          .from(invoiceItems)
          .where(eq(invoiceItems.invoiceId, invoiceId));
        for (const line of lines) {
          await tx
            .update(invoiceItems)
            .set({
              coverPercent: coverPercentFor(rules, input.payer, line.category),
            })
            .where(eq(invoiceItems.id, line.id));
        }
      }
    });
  }

  /** A service off the price list, at today's price and the payer's cover. */
  addItem(
    clinicId: string,
    invoiceId: string,
    serviceId: string,
    callerId: string,
  ) {
    return this.changeOpenInvoice(clinicId, invoiceId, async (tx, invoice) => {
      const [service] = await tx
        .select({
          name: billableServices.name,
          category: billableServices.category,
          price: billableServices.price,
        })
        .from(billableServices)
        .where(
          and(
            eq(billableServices.id, serviceId),
            eq(billableServices.organisationId, invoice.organisationId),
          ),
        )
        .limit(1);
      if (!service) throw new NotFoundException('Service not found');
      const rules = await this.coverRules(invoice.organisationId, tx);
      await tx.insert(invoiceItems).values({
        invoiceId,
        serviceId,
        description: service.name,
        category: service.category,
        price: service.price,
        coverPercent: coverPercentFor(rules, invoice.payer, service.category),
        addedBy: callerId,
      });
    });
  }

  /** Any line but the consultation itself. */
  removeItem(clinicId: string, invoiceId: string, itemId: string) {
    return this.changeOpenInvoice(clinicId, invoiceId, async (tx) => {
      const [removed] = await tx
        .delete(invoiceItems)
        .where(
          and(
            eq(invoiceItems.id, itemId),
            eq(invoiceItems.invoiceId, invoiceId),
            eq(invoiceItems.isVisitFee, false),
          ),
        )
        .returning({ id: invoiceItems.id });
      if (!removed) throw new NotFoundException('Line not found');
    });
  }

  /**
   * The invoice's row, locked for the rest of the transaction so two desks
   * (or a desk and a wallet approval) take turns. Only while the patient is
   * in the clinic (or, with allowSent, a bill sent to their app, to be
   * paid), and not while a wallet request waits on the patient unless that
   * request is what's being settled, nor while they pay it in the app.
   */
  async lockOpenInvoice(
    tx: Tx,
    clinicId: string,
    invoiceId: string,
    { forRequest = false, allowSent = false } = {},
  ): Promise<LockedInvoice> {
    await this.expireStaleRequests(tx, invoiceId);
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
      .where(and(eq(invoices.id, invoiceId), eq(invoices.clinicId, clinicId)))
      .for('update', { of: invoices })
      .limit(1);
    if (!invoice) throw notFound();
    const sent =
      allowSent &&
      invoice.status === 'completed' &&
      invoice.sentToPatientAt !== null;
    if (invoice.status !== 'checked_in' && !sent) {
      throw new ConflictException({
        code: 'invoice_closed',
        message: 'The visit has finished; its invoice can no longer change',
      });
    }
    if (!forRequest) {
      const [pending] = await tx
        .select({ id: paymentRequests.id })
        .from(paymentRequests)
        .where(
          and(
            eq(paymentRequests.invoiceId, invoiceId),
            eq(paymentRequests.status, 'pending'),
          ),
        )
        .limit(1);
      if (pending) {
        throw new ConflictException({
          code: 'payment_pending',
          message:
            'A wallet payment is waiting on the patient; cancel it first',
        });
      }
    }
    if (await paidInAppNow(tx, invoiceId)) {
      throw new ConflictException({
        code: 'paying_in_app',
        message: 'The patient is paying this in the app; try again shortly',
      });
    }
    return invoice;
  }

  /** Requests the patient never answered in time. */
  private async expireStaleRequests(tx: Database | Tx, invoiceId: string) {
    await tx
      .update(paymentRequests)
      .set({
        status: 'expired',
        resolvedAt: sql`${paymentRequests.expiresAt}`,
      })
      .where(
        and(
          eq(paymentRequests.invoiceId, invoiceId),
          eq(paymentRequests.status, 'pending'),
          lt(paymentRequests.expiresAt, new Date()),
        ),
      );
  }

  /**
   * Records a payment against a locked invoice, and in the ledger. Returns
   * the payment's id.
   */
  private async takePayment(
    tx: Tx,
    invoice: LockedInvoice,
    payment: {
      amount: number;
      method: PaymentMethod;
      cashReceived?: number;
      reference?: string;
      receivedBy: string | null;
    },
  ): Promise<string> {
    const [row] = await tx
      .insert(invoicePayments)
      .values({
        organisationId: invoice.organisationId,
        invoiceId: invoice.id,
        ...payment,
      })
      .returning({
        id: invoicePayments.id,
        receivedAt: invoicePayments.receivedAt,
      });
    await postToLedger(tx, {
      organisationId: invoice.organisationId,
      clinicId: invoice.clinicId,
      kind: 'payment',
      sourceId: row!.id,
      occurredAt: row!.receivedAt,
      createdBy: payment.receivedBy,
      lines: paymentLines(payment.method, payment.amount),
    });
    return row!.id;
  }

  /**
   * A visit finishing: the payer's share (and, with billToPayer, what the
   * patient would have paid) becomes a claim, and the visit is earned in
   * the ledger. Its invoice can't change after this.
   */
  private async recordVisit(
    tx: Tx,
    invoice: LockedInvoice,
    { billToPayer, by }: { billToPayer: number; by: string | null },
  ) {
    const totals = (await this.totalsOf([invoice.id], tx)).get(invoice.id)!;
    const claimed = totals.cover + billToPayer;
    if (invoice.payer !== 'self_pay' && claimed > 0) {
      const [claim] = await tx
        .insert(insuranceClaims)
        .values({
          organisationId: invoice.organisationId,
          clinicId: invoice.clinicId,
          invoiceId: invoice.id,
          payer: invoice.payer,
          amount: claimed,
          payerReference: sql`(select ${invoices.payerReference} from ${invoices} where ${invoices.id} = ${invoice.id})`,
          createdBy: by,
        })
        .onConflictDoNothing({ target: insuranceClaims.invoiceId })
        .returning({ id: insuranceClaims.id });
      if (claim) {
        await tx
          .insert(insuranceClaimEvents)
          .values({ claimId: claim.id, status: 'submitted', createdBy: by });
      }
    }
    await postToLedger(tx, {
      organisationId: invoice.organisationId,
      clinicId: invoice.clinicId,
      kind: 'visit',
      sourceId: invoice.id,
      createdBy: by,
      lines: visitLines(totals, invoice.payer, billToPayer),
    });
  }

  /**
   * The visit is paid off and the doctor has finished: it's recorded, and
   * the patient leaves the queue.
   */
  async finishVisit(
    tx: Tx,
    invoice: LockedInvoice,
    finish: { billToPayer: number; by: string | null },
  ) {
    await this.recordVisit(tx, invoice, finish);
    await tx
      .update(appointments)
      .set({ status: 'completed' })
      .where(
        and(
          eq(appointments.id, invoice.appointmentId),
          eq(appointments.status, 'checked_in'),
        ),
      );
  }

  touch(tx: Tx, invoiceId: string) {
    return tx
      .update(invoices)
      .set({ updatedAt: new Date() })
      .where(eq(invoices.id, invoiceId));
  }

  /**
   * Takes what's left to pay, if anything, and (once the doctor has
   * finished) ends the visit. An advance payment leaves the patient in the
   * queue. "claim" bills what's left to the payer instead, at the end of
   * the visit only. Refused if the balance isn't what the desk saw.
   */
  async settle(
    clinicId: string,
    invoiceId: string,
    input: SettleInvoiceInput,
    callerId: string,
  ) {
    const result = await this.db.transaction(async (tx) => {
      // A bill sent to the app can still be paid here, by cash or card.
      const invoice = await this.lockOpenInvoice(tx, clinicId, invoiceId, {
        allowSent: true,
      });
      const { balance } = (await this.totalsOf([invoiceId], tx)).get(
        invoiceId,
      )!;
      if (balance !== input.amount) {
        throw new ConflictException({
          code: 'amount_changed',
          message: 'The invoice has changed; check the amount and try again',
        });
      }
      const alreadyFinished = invoice.status === 'completed';
      const finished = alreadyFinished || invoice.visitStage === 'billing';
      const billToPayer = input.method === 'claim' && balance > 0;
      if (
        billToPayer &&
        (invoice.payer === 'self_pay' || !finished || alreadyFinished)
      ) {
        throw new ConflictException({
          code: 'cannot_claim',
          message:
            'Only a visit with a payer, once the doctor has finished, can be billed to the payer',
        });
      }
      const sendToApp = input.method === 'app' && balance > 0;
      if (sendToApp) {
        if (!finished || alreadyFinished) {
          throw new ConflictException({
            code: 'cannot_send',
            message:
              'A bill is sent to the app once the doctor has finished the visit',
          });
        }
        const [account] = await tx
          .select({ id: authUsers.id })
          .from(appointments)
          .innerJoin(patients, eq(patients.id, appointments.patientId))
          .innerJoin(authUsers, eq(authUsers.id, patients.id))
          .where(
            and(
              eq(appointments.id, invoice.appointmentId),
              sql`${patients.deletedAt} is null`,
            ),
          )
          .limit(1);
        if (!account) {
          throw new ConflictException({
            code: 'no_account',
            message: 'This patient has no CareConnect account',
          });
        }
        await tx
          .update(invoices)
          .set({ sentToPatientAt: new Date(), sentToPatientBy: callerId })
          .where(eq(invoices.id, invoiceId));
      }

      let paymentId: string | null = null;
      if (balance > 0 && !billToPayer && !sendToApp) {
        await assertDayOpen(tx, clinicId);
        paymentId = await this.takePayment(tx, invoice, {
          amount: balance,
          method: input.method as 'cash' | 'card',
          cashReceived:
            input.method === 'cash' ? input.cashReceived : undefined,
          reference: input.method === 'card' ? input.reference : undefined,
          receivedBy: callerId,
        });
      }
      await this.touch(tx, invoiceId);
      if (finished && !alreadyFinished) {
        await this.finishVisit(tx, invoice, {
          billToPayer: billToPayer ? balance : 0,
          by: callerId,
        });
      }
      return { paymentId, completed: finished, sentToPatient: sendToApp };
    });
    return { ...result, invoice: await this.invoice(clinicId, invoiceId) };
  }

  // ---- JazzCash / Easypaisa: request to pay ----

  /**
   * Sends the balance to the patient's wallet as a payment request. The
   * invoice is held as it is until the patient answers (or it expires,
   * or the desk cancels it).
   */
  async requestPayment(
    clinicId: string,
    invoiceId: string,
    input: PaymentRequestInput,
    callerId: string,
  ) {
    if (!this.gateway.enabled) {
      throw new ServiceUnavailableException({
        code: 'wallets_not_set_up',
        message: 'JazzCash and Easypaisa payments are not set up',
      });
    }
    // Ours, sent to the provider as its transaction reference.
    const providerRef = newProviderRef(input.method);
    const { amount, clinicName } = await this.db.transaction(async (tx) => {
      const invoice = await this.lockOpenInvoice(tx, clinicId, invoiceId, {
        allowSent: true,
      });
      const { balance } = (await this.totalsOf([invoiceId], tx)).get(
        invoiceId,
      )!;
      if (balance !== input.amount || balance <= 0) {
        throw new ConflictException({
          code: 'amount_changed',
          message: 'The invoice has changed; check the amount and try again',
        });
      }
      await assertDayOpen(tx, clinicId);
      await tx.insert(paymentRequests).values({
        organisationId: invoice.organisationId,
        clinicId,
        invoiceId,
        method: input.method,
        mobile: input.mobile,
        amount: balance,
        gateway: this.gateway.name,
        providerRef,
        createdBy: callerId,
        expiresAt: new Date(Date.now() + PAYMENT_REQUEST_TTL_MS),
      });
      await this.touch(tx, invoiceId);
      const [clinic] = await tx
        .select({ name: clinics.name })
        .from(clinics)
        .where(eq(clinics.id, clinicId))
        .limit(1);
      return { amount: balance, clinicName: clinic?.name ?? 'CareConnect' };
    });
    // Outside the transaction: a real provider can take a minute while the
    // patient finds their phone. Its answer comes back as a webhook.
    let transactionId: string | null;
    try {
      ({ transactionId } = await this.gateway.requestPayment({
        providerRef,
        method: input.method,
        mobile: input.mobile,
        amount,
        description: clinicName,
      }));
    } catch {
      await this.resolveRequest(providerRef, {
        approved: false,
        failed: true,
        reason: 'The wallet provider could not be reached',
      });
      throw new ServiceUnavailableException({
        code: 'gateway_unreachable',
        message: 'The wallet provider could not be reached; try again',
      });
    }
    await this.moduleRef
      .get<WaitingWebhooks>(WAITING_WEBHOOKS, { strict: false })
      .recordTransactionId(
        'request',
        providerRef,
        this.gateway.name,
        transactionId,
      );
    return this.requestStatus(clinicId, { providerRef });
  }

  /** Where a request has got to; with the invoice once it's paid. */
  async requestStatus(
    clinicId: string,
    by: { id: string } | { providerRef: string },
  ): Promise<RequestState> {
    const [request] = await this.db
      .select({
        id: paymentRequests.id,
        invoiceId: paymentRequests.invoiceId,
        status: paymentRequests.status,
        expiresAt: paymentRequests.expiresAt,
        paymentId: paymentRequests.paymentId,
        failureReason: paymentRequests.failureReason,
      })
      .from(paymentRequests)
      .where(
        and(
          eq(paymentRequests.clinicId, clinicId),
          'id' in by
            ? eq(paymentRequests.id, by.id)
            : eq(paymentRequests.providerRef, by.providerRef),
        ),
      )
      .limit(1);
    if (!request) throw new NotFoundException('Payment request not found');
    if (request.status === 'pending' && request.expiresAt < new Date()) {
      await this.expireStaleRequests(this.db, request.invoiceId);
      return this.requestStatus(clinicId, { id: request.id });
    }
    return request;
  }

  /** The desk gives up waiting (wrong number, the patient will pay cash). */
  async cancelRequest(clinicId: string, requestId: string) {
    const [row] = await this.db
      .update(paymentRequests)
      .set({ status: 'cancelled', resolvedAt: new Date() })
      .where(
        and(
          eq(paymentRequests.id, requestId),
          eq(paymentRequests.clinicId, clinicId),
          eq(paymentRequests.status, 'pending'),
        ),
      )
      .returning({ id: paymentRequests.id });
    if (!row) {
      throw new ConflictException({
        code: 'request_finished',
        message: 'The patient has already answered this request',
      });
    }
    return this.requestStatus(clinicId, { id: requestId });
  }

  /** An answer in its own transaction: the gateway couldn't be reached. */
  async resolveRequest(providerRef: string, outcome: GatewayOutcome) {
    const settled = await this.db.transaction((tx) =>
      this.settleRequest(tx, providerRef, outcome),
    );
    return settled.status;
  }

  /**
   * The gateway's answer to a desk request, inside the webhook's
   * transaction. An approval goes on the bill if the bill still owes it,
   * even after the request expired or was cancelled (the money has moved
   * either way); if the bill doesn't any more, it's marked to go back
   * (refund). A decline after the request closed changes nothing.
   */
  async settleRequest(
    tx: Tx,
    providerRef: string,
    outcome: GatewayOutcome,
  ): Promise<Settlement> {
    const [request] = await tx
      .select()
      .from(paymentRequests)
      .where(eq(paymentRequests.providerRef, providerRef))
      .for('update')
      .limit(1);
    if (!request) throw new NotFoundException('Payment request not found');
    const now = new Date();
    const open = request.status === 'pending' && request.expiresAt >= now;
    const close = (set: Partial<typeof paymentRequests.$inferInsert>) =>
      tx
        .update(paymentRequests)
        .set(set)
        .where(eq(paymentRequests.id, request.id));

    if (!outcome.approved) {
      if (request.status !== 'pending') {
        return {
          status: request.status,
          result: 'ignored',
          refund: false,
          note: 'Already answered',
        };
      }
      if (!open) {
        await close({ status: 'expired', resolvedAt: request.expiresAt });
        return {
          status: 'expired',
          result: 'ignored',
          refund: false,
          note: 'Came after the request expired',
        };
      }
      const status = outcome.failed ? 'failed' : 'declined';
      await close({ status, resolvedAt: now, failureReason: outcome.reason });
      return { status, result: 'applied', refund: false };
    }
    if (request.status === 'approved' || request.refundStatus !== null) {
      return {
        status: request.status,
        result: 'ignored',
        refund: false,
        note: 'Already approved',
      };
    }

    const late = !open;
    let invoice: LockedInvoice | null;
    try {
      invoice = await this.lockOpenInvoice(
        tx,
        request.clinicId,
        request.invoiceId,
        { forRequest: true, allowSent: true },
      );
      const { balance } = (await this.totalsOf([invoice.id], tx)).get(
        invoice.id,
      )!;
      if (balance < request.amount) invoice = null;
    } catch {
      invoice = null; // finished, cancelled, or being paid in the app
    }
    if (!invoice) {
      const status =
        request.status === 'pending'
          ? late
            ? 'expired'
            : 'failed'
          : request.status;
      await close({
        status,
        resolvedAt: request.resolvedAt ?? now,
        failureReason:
          request.status === 'pending'
            ? ALREADY_SETTLED
            : request.failureReason,
        lateAt: late ? now : null,
        refundStatus: 'due',
      });
      return {
        status,
        result: late ? 'late' : 'applied',
        refund: true,
        note: 'The bill no longer owed it: refunding',
      };
    }

    // The money has moved, so it's recorded whatever the day.
    await lockDrawer(tx, invoice.clinicId);
    const paymentId = await this.takePayment(tx, invoice, {
      amount: request.amount,
      method: request.method,
      reference: providerRef,
      receivedBy: request.createdBy,
    });
    await close({
      status: 'approved',
      resolvedAt: now,
      paymentId,
      failureReason: null,
      lateAt: late ? now : null,
    });
    await this.touch(tx, invoice.id);
    if (invoice.status === 'checked_in' && invoice.visitStage === 'billing') {
      const { balance } = (await this.totalsOf([invoice.id], tx)).get(
        invoice.id,
      )!;
      if (balance === 0) {
        await this.finishVisit(tx, invoice, {
          billToPayer: 0,
          by: request.createdBy,
        });
      }
    }
    return {
      status: 'approved',
      result: late ? 'late' : 'applied',
      refund: false,
      note: late
        ? 'Approved after the request closed; the bill still owed it'
        : undefined,
    };
  }

  /** The sandbox's test page: what the patient's phone would show. */
  async sandboxRequest(providerRef: string) {
    const [row] = await this.db
      .select({
        providerRef: paymentRequests.providerRef,
        clinicId: paymentRequests.clinicId,
        clinicName: clinics.name,
        method: paymentRequests.method,
        mobile: paymentRequests.mobile,
        amount: paymentRequests.amount,
        status: paymentRequests.status,
        expiresAt: paymentRequests.expiresAt,
        gateway: paymentRequests.gateway,
      })
      .from(paymentRequests)
      .innerJoin(clinics, eq(clinics.id, paymentRequests.clinicId))
      .where(eq(paymentRequests.providerRef, providerRef))
      .limit(1);
    if (!row || row.gateway !== 'sandbox') {
      throw new NotFoundException('Payment request not found');
    }
    const { clinicId, gateway: _gateway, ...shown } = row;
    const current = await this.requestStatus(clinicId, { providerRef });
    return {
      ...shown,
      status: current.status,
      // Last four digits only: anyone with the link sees this page.
      mobile: `•••• ${row.mobile.slice(-4)}`,
    };
  }
}
