import {
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { PatientPayer } from '@careconnect/shared-types';
import type {
  BillableServiceInput,
  DiscountPresetInput,
  PayerCoverRulesInput,
  SettleInvoiceInput,
  UpdateInvoiceInput,
} from '@careconnect/validation';
import { and, asc, desc, eq, gte, inArray, lt, or, sql } from 'drizzle-orm';
import { DRIZZLE, type Database } from '../../common/database/database.module';
import {
  appointments,
  billableServices,
  clinics,
  discountPresets,
  familyMembers,
  invoiceItems,
  invoicePayments,
  invoices,
  patients,
  payerCoverRules,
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
import {
  coverPercentFor,
  invoiceTotals,
  percentOf,
  type CoverRule,
  type InvoiceTotals,
} from './invoice-totals';

type Tx = Parameters<Parameters<Database['transaction']>[0]>[0];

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

@Injectable()
export class BillingService {
  constructor(@Inject(DRIZZLE) private readonly db: Database) {}

  private async organisationOf(clinicId: string): Promise<string> {
    const [branch] = await this.db
      .select({ organisationId: clinics.organisationId })
      .from(clinics)
      .where(eq(clinics.id, clinicId))
      .limit(1);
    if (!branch) throw new NotFoundException('Clinic not found');
    return branch.organisationId;
  }

  private coverRules(organisationId: string, db: Database | Tx = this.db) {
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
    const [services, discounts, coverRules] = await Promise.all([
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
    ]);
    return { services, discounts, coverRules };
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

    const paidToday = await this.db
      .select({
        paymentId: invoicePayments.id,
        receiptNumber: invoicePayments.number,
        invoiceId: invoicePayments.invoiceId,
        amount: invoicePayments.amount,
        method: invoicePayments.method,
        receivedAt: invoicePayments.receivedAt,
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
      .where(
        and(
          eq(invoices.clinicId, clinicId),
          gte(invoicePayments.receivedAt, dayStart),
          lt(invoicePayments.receivedAt, dayEnd),
        ),
      )
      .orderBy(desc(invoicePayments.receivedAt));

    return {
      toCollect,
      paidToday: paidToday.map(({ tokenPrefix, ...p }) => ({
        ...p,
        token: formatVisitToken(tokenPrefix, p.tokenNumber),
      })),
    };
  }

  /**
   * What a visit still owes: its invoice's balance, or if the desk hasn't
   * opened one, the consultation at the payer's cover. 0 for a free visit.
   */
  async outstanding(appointmentId: string): Promise<number> {
    const [visit] = await this.db
      .select({
        organisationId: clinics.organisationId,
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
    if (!visit) return 0;
    if (visit.invoiceId) {
      return (await this.totalsOf([visit.invoiceId])).get(visit.invoiceId)!
        .balance;
    }
    const rules = await this.coverRules(visit.organisationId);
    return invoiceTotals(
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
    ).balance;
  }

  /** Totals of several invoices, by id. */
  private async totalsOf(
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

  /** An invoice with its lines, payments and sums, as the desk and the receipt show it. */
  async invoice(clinicId: string, invoiceId: string) {
    const [head] = await this.db
      .select({
        id: invoices.id,
        number: invoices.number,
        payer: invoices.payer,
        discountName: invoices.discountName,
        discountPercent: invoices.discountPercent,
        ...visitColumns,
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
      .where(and(eq(invoices.id, invoiceId), eq(invoices.clinicId, clinicId)))
      .limit(1);
    if (!head) throw notFound();

    const [items, payments] = await Promise.all([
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
          receivedAt: invoicePayments.receivedAt,
        })
        .from(invoicePayments)
        .where(eq(invoicePayments.invoiceId, invoiceId))
        .orderBy(asc(invoicePayments.receivedAt)),
    ]);

    const { tokenPrefix, ...visit } = head;
    return {
      ...visit,
      token: formatVisitToken(tokenPrefix, head.tokenNumber),
      // Lines and the payer can change until the patient leaves.
      open: head.status === 'checked_in',
      items: items.map((i) => ({
        ...i,
        cover: percentOf(i.price, i.coverPercent),
      })),
      payments,
      totals: invoiceTotals(
        items,
        head.discountPercent,
        payments.reduce((sum, p) => sum + p.amount, 0),
      ),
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
      const [invoice] = await tx
        .select({
          organisationId: invoices.organisationId,
          payer: invoices.payer,
          status: appointments.status,
        })
        .from(invoices)
        .innerJoin(appointments, eq(appointments.id, invoices.appointmentId))
        .where(and(eq(invoices.id, invoiceId), eq(invoices.clinicId, clinicId)))
        .for('update', { of: invoices })
        .limit(1);
      if (!invoice) throw notFound();
      if (invoice.status !== 'checked_in') {
        throw new ConflictException({
          code: 'invoice_closed',
          message: 'The visit has finished; its invoice can no longer change',
        });
      }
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
   * Takes what's left to pay, if anything, and (once the doctor has
   * finished) ends the visit. An advance payment leaves the patient in the
   * queue. Refused if the balance isn't what the desk saw.
   */
  async settle(
    clinicId: string,
    invoiceId: string,
    input: SettleInvoiceInput,
    callerId: string,
  ) {
    const result = await this.db.transaction(async (tx) => {
      const [invoice] = await tx
        .select({
          organisationId: invoices.organisationId,
          appointmentId: invoices.appointmentId,
          status: appointments.status,
          visitStage: appointments.visitStage,
        })
        .from(invoices)
        .innerJoin(appointments, eq(appointments.id, invoices.appointmentId))
        .where(and(eq(invoices.id, invoiceId), eq(invoices.clinicId, clinicId)))
        .for('update', { of: invoices })
        .limit(1);
      if (!invoice) throw notFound();
      if (invoice.status !== 'checked_in') {
        throw new ConflictException({
          code: 'invoice_closed',
          message: 'The visit has finished; its invoice can no longer change',
        });
      }
      const { balance } = (await this.totalsOf([invoiceId], tx)).get(
        invoiceId,
      )!;
      if (balance !== input.amount) {
        throw new ConflictException({
          code: 'amount_changed',
          message: 'The invoice has changed; check the amount and try again',
        });
      }

      let paymentId: string | null = null;
      if (balance > 0) {
        const [payment] = await tx
          .insert(invoicePayments)
          .values({
            organisationId: invoice.organisationId,
            invoiceId,
            amount: balance,
            method: input.method!,
            cashReceived:
              input.method === 'cash' ? input.cashReceived : undefined,
            receivedBy: callerId,
          })
          .returning({ id: invoicePayments.id });
        paymentId = payment!.id;
      }
      await tx
        .update(invoices)
        .set({ updatedAt: new Date() })
        .where(eq(invoices.id, invoiceId));

      const completed = invoice.visitStage === 'billing';
      if (completed) {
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
      return { paymentId, completed };
    });
    return { ...result, invoice: await this.invoice(clinicId, invoiceId) };
  }
}
