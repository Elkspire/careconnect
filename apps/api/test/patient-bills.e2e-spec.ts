import { randomUUID } from 'node:crypto';
import { and, eq, inArray } from 'drizzle-orm';
import {
  appointments,
  clinics,
  familyMembers,
  insuranceClaims,
  invoicePayments,
  ledgerLines,
  ledgerTransactions,
  notificationLog,
  onlinePayments,
  organisations,
  patients,
} from '../src/common/database/schema';
import {
  createPatient,
  createTestApp,
  freeVisitWindow,
  releaseAppointments,
  SEED,
  type TestApp,
  type TestUser,
  tokens,
} from './support/app';
import {
  clinicDateTime,
  toClinicDateString,
} from '../src/modules/booking/availability';
import { ledgerBalances } from '../src/modules/ledger/ledger';

const CLINIC = `/clinics/${SEED.clinicId}`;

interface Totals {
  subtotal: number;
  cover: number;
  discount: number;
  paid: number;
  balance: number;
}
interface Bill {
  appointmentId: string;
  invoiceId: string | null;
  familyMemberId: string | null;
  personName: string;
  inClinic: boolean;
  sentAt: string | null;
  payer: string;
  totals: Totals;
  waiting: string | null;
  canUseSehatCard: boolean;
}
interface Bills {
  total: number;
  people: Array<{
    familyMemberId: string | null;
    name: string;
    total: number;
    bills: Bill[];
  }>;
  paid: Array<{ paymentId: string; amount: number; online: boolean }>;
  pending: PaymentState | null;
}
interface PaymentState {
  id: string;
  status: string;
  method: string;
  amount: number;
  sandboxRef: string | null;
  cardLast4: string | null;
  bills: Array<{ appointmentId: string; amount: number }>;
}

/**
 * Bills in the patient's app (0070_patient_bills.sql): theirs and their
 * family's, paid one at a time or all at once by JazzCash, Easypaisa or
 * card through CareConnect, bills the desk sends to the app, and Sehat Card.
 */
describe('Patient bills (e2e)', () => {
  let t: TestApp;
  let patient: TestUser;
  let stranger: TestUser;
  let sonId: string;
  let organisationId: string;
  let careconnectId: string;
  let savedRules: Array<{ payer: string; category: string; percent: number }>;

  const desk = (method: 'get' | 'post' | 'put', path: string) =>
    t
      .http()
      [method](`${CLINIC}${path}`)
      .auth(tokens.receptionist(), { type: 'bearer' });
  const me = (method: 'get' | 'post', path: string, who: TestUser = patient) =>
    t
      .http()
      [method](`/patients/me/bills${path}`)
      .auth(who.token, { type: 'bearer' });
  const sandbox = (ref: string, path: string) =>
    t.http().post(`/payments/sandbox/${ref}/${path}`);
  const bills = async () => (await me('get', '').expect(200)).body as Bills;
  const billOf = async (appointmentId: string) =>
    (await bills()).people
      .flatMap((p) => p.bills)
      .find((b) => b.appointmentId === appointmentId);

  beforeAll(async () => {
    t = await createTestApp();
    patient = await createPatient(t, 'Bills Parent');
    stranger = await createPatient(t, 'Bills Stranger');
    const [son] = await t.db
      .insert(familyMembers)
      .values({
        patientId: patient.id,
        fullName: 'Bills Son',
        relationship: 'son',
      })
      .returning({ id: familyMembers.id });
    sonId = son!.id;
    const [clinic] = await t.db
      .select({ organisationId: clinics.organisationId })
      .from(clinics)
      .where(eq(clinics.id, SEED.clinicId));
    organisationId = clinic!.organisationId;
    const [platform] = await t.db
      .select({ id: organisations.id })
      .from(organisations)
      .where(eq(organisations.type, 'platform'));
    careconnectId = platform!.id;
    const settings = await t
      .http()
      .get(`${CLINIC}/billing/settings`)
      .auth(tokens.doctor(), { type: 'bearer' })
      .expect(200);
    savedRules = (settings.body as { coverRules: typeof savedRules })
      .coverRules;
    await t
      .http()
      .put(`${CLINIC}/billing/cover-rules`)
      .auth(tokens.doctor(), { type: 'bearer' })
      .send({
        rules: [
          { payer: 'sehat_card', category: 'consultation', percent: 100 },
        ],
      })
      .expect(200);
  });
  afterEach(() => releaseAppointments(t, [patient.id, stranger.id]));
  afterAll(async () => {
    await t
      .http()
      .put(`${CLINIC}/billing/cover-rules`)
      .auth(tokens.doctor(), { type: 'bearer' })
      .send({ rules: savedRules });
    await t.db
      .delete(appointments)
      .where(inArray(appointments.patientId, [patient.id, stranger.id]));
    await t.close();
  });

  /** A visit today at this fee, checked in; for the son if asked. */
  async function checkedIn(
    fee: number,
    { forSon = false, who = patient } = {},
  ) {
    const noon = clinicDateTime(toClinicDateString(new Date()), '12:00');
    const [row] = await t.db
      .insert(appointments)
      .values({
        patientId: who.id,
        familyMemberId: forSon ? sonId : null,
        practitionerId: SEED.doctorId,
        clinicId: SEED.clinicId,
        ...(await freeVisitWindow(t, noon)),
        status: 'booked',
        fee: String(fee),
      })
      .returning();
    await desk('post', '/check-in')
      .send({ appointmentId: row!.id, payer: 'self_pay' })
      .expect(201);
    return row!.id;
  }
  const toBilling = (appointmentId: string) =>
    t.db
      .update(appointments)
      .set({ visitStage: 'billing' })
      .where(eq(appointments.id, appointmentId));
  const openInvoice = async (appointmentId: string) =>
    (await desk('post', `/appointments/${appointmentId}/invoice`).expect(200))
      .body as { id: string; totals: Totals; payingInApp: string | null };
  /** The desk finishes the visit and sends the balance to the app. */
  async function sentToApp(fee: number, opts: { forSon?: boolean } = {}) {
    const id = await checkedIn(fee, opts);
    const invoice = await openInvoice(id);
    await toBilling(id);
    await desk('post', `/invoices/${invoice.id}/settle`)
      .send({ amount: fee, method: 'app' })
      .expect(200);
    return { appointmentId: id, invoiceId: invoice.id };
  }
  const books = async (orgId: string, partnerId?: string) =>
    ledgerBalances(t.db, orgId, partnerId ? { partnerId } : undefined);

  it('lists what each person owes, the account holder first', async () => {
    const mine = await checkedIn(1500);
    const sons = await checkedIn(800, { forSon: true });
    const list = await bills();
    expect(list.people.map((p) => p.familyMemberId)).toEqual([null, sonId]);
    expect(list.people[0]!.total).toBe(1500);
    expect(list.people[1]).toMatchObject({ name: 'Bills Son', total: 800 });
    expect(list.total).toBe(2300);
    // Not opened at the desk yet: the consultation as it stands.
    expect(list.people[0]!.bills[0]).toMatchObject({
      appointmentId: mine,
      invoiceId: null,
      inClinic: true,
      payer: 'self_pay',
      canUseSehatCard: true,
    });
    expect(list.people[1]!.bills[0]!.appointmentId).toBe(sons);
    // Nobody else sees them.
    const theirs = (await me('get', '', stranger).expect(200)).body as Bills;
    expect(theirs.total).toBe(0);
  });

  it('pays everyone’s bills at once by JazzCash, into CareConnect’s books', async () => {
    const mine = await checkedIn(1500);
    const sons = await checkedIn(800, { forSon: true });
    await toBilling(mine); // the doctor has finished with the parent
    const practiceBefore = await books(organisationId);
    const owedBefore =
      (await books(careconnectId, organisationId)).owed_to_partners ?? 0;

    // Not what the bills say: nothing started.
    await me('post', '/payments')
      .send({
        method: 'jazzcash',
        mobile: '0300 1234567',
        bills: [
          { appointmentId: mine, amount: 1400 },
          { appointmentId: sons, amount: 800 },
        ],
      })
      .expect(409);
    // Someone else's bill can't be paid.
    await me('post', '/payments', stranger)
      .send({
        method: 'jazzcash',
        mobile: '0300 1234567',
        bills: [{ appointmentId: mine, amount: 1500 }],
      })
      .expect(404);

    const started = (
      await me('post', '/payments')
        .send({
          method: 'jazzcash',
          mobile: '0300 1234567',
          bills: [
            { appointmentId: mine, amount: 1500 },
            { appointmentId: sons, amount: 800 },
          ],
        })
        .expect(201)
    ).body as PaymentState;
    expect(started).toMatchObject({ status: 'pending', amount: 2300 });
    expect(started.sandboxRef).toMatch(/^OP-/);

    // While it waits, the desk can't change or take the bills.
    const invoice = await openInvoice(mine);
    expect(invoice.payingInApp).not.toBeNull();
    await desk('post', `/invoices/${invoice.id}/settle`)
      .send({ amount: 1500, method: 'cash', cashReceived: 1500 })
      .expect(409);
    // Nor can it be paid twice.
    await me('post', '/payments')
      .send({
        method: 'easypaisa',
        mobile: '0300 1234567',
        bills: [{ appointmentId: sons, amount: 800 }],
      })
      .expect(409);
    expect((await bills()).pending?.id).toBe(started.id);

    // The sandbox phone shows CareConnect asking, with the number masked.
    const phone = await t
      .http()
      .get(`/payments/sandbox/${started.sandboxRef}`)
      .expect(200);
    expect(phone.body).toMatchObject({
      clinicName: 'CareConnect',
      amount: 2300,
      mobile: '•••• 4567',
    });
    const approved = await sandbox(started.sandboxRef!, 'approve')
      .send({ mpin: '1234' })
      .expect(200);
    expect(approved.body).toEqual({ status: 'approved' });

    const state = (await me('get', `/payments/${started.id}`).expect(200))
      .body as PaymentState;
    expect(state.status).toBe('approved');
    // Both paid; the parent's visit, finished by the doctor, is over.
    expect((await bills()).total).toBe(0);
    const [visit] = await t.db
      .select({ status: appointments.status })
      .from(appointments)
      .where(eq(appointments.id, mine));
    expect(visit!.status).toBe('completed');
    const paid = await t.db
      .select({
        amount: invoicePayments.amount,
        method: invoicePayments.method,
        online: invoicePayments.onlinePaymentId,
      })
      .from(invoicePayments)
      .where(eq(invoicePayments.onlinePaymentId, started.id));
    expect(paid.map((p) => p.amount).sort()).toEqual([1500, 800]);
    expect(paid.every((p) => p.method === 'jazzcash')).toBe(true);

    // The practice is owed by CareConnect, less 1.5% to the provider;
    // CareConnect's books owe the practice the same.
    const practiceAfter = await books(organisationId);
    const moved = (account: string) =>
      (practiceAfter[account as 'patients'] ?? 0) -
      (practiceBefore[account as 'patients'] ?? 0);
    // 1.5% of 1,500 is 22.5, rounded half up.
    expect(moved('due_from_careconnect')).toBe(1477 + 788);
    expect(moved('gateway_fees')).toBe(23 + 12);
    const owedAfter = (await books(careconnectId, organisationId))
      .owed_to_partners;
    expect(owedAfter! - owedBefore).toBe(-(1477 + 788));

    // Not the desk's takings: day close lists it apart.
    const day = (await desk('get', '/day-close').expect(200)).body as {
      paidOnline: number;
    };
    expect(day.paidOnline).toBeGreaterThanOrEqual(2300);
    // Shown as paid, in the app.
    expect((await bills()).paid).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ amount: 1500, online: true }),
      ]),
    );
    // Approving twice changes nothing.
    await sandbox(started.sandboxRef!, 'approve')
      .send({ mpin: '1234' })
      .expect(200);
    expect(
      await t.db
        .select({ id: invoicePayments.id })
        .from(invoicePayments)
        .where(eq(invoicePayments.onlinePaymentId, started.id)),
    ).toHaveLength(2);
  });

  it('leaves the bills owed when the wallet declines, or the patient gives up', async () => {
    const id = await checkedIn(1000);
    const pay = async () =>
      (
        await me('post', '/payments')
          .send({
            method: 'easypaisa',
            mobile: '03001234567',
            bills: [{ appointmentId: id, amount: 1000 }],
          })
          .expect(201)
      ).body as PaymentState;
    const first = await pay();
    await sandbox(first.sandboxRef!, 'approve')
      .send({ mpin: '0000' })
      .expect(200);
    expect(
      (
        (await me('get', `/payments/${first.id}`).expect(200))
          .body as PaymentState
      ).status,
    ).toBe('declined');
    const second = await pay();
    await me('post', `/payments/${second.id}/cancel`).expect(200);
    await me('post', `/payments/${second.id}/cancel`).expect(409);
    const third = await pay();
    // Run out: the desk can take it again.
    await t.db
      .update(onlinePayments)
      .set({ expiresAt: new Date(Date.now() - 1000) })
      .where(eq(onlinePayments.id, third.id));
    expect(
      (
        (await me('get', `/payments/${third.id}`).expect(200))
          .body as PaymentState
      ).status,
    ).toBe('expired');
    expect((await billOf(id))?.totals.balance).toBe(1000);
    expect((await openInvoice(id)).payingInApp).toBeNull();
    // Someone else can't see or cancel it.
    await me('get', `/payments/${third.id}`, stranger).expect(404);
  });

  it('pays by card on the provider’s page, test cards only', async () => {
    const id = await checkedIn(1200);
    const pay = async () =>
      (
        await me('post', '/payments')
          .send({
            method: 'card',
            bills: [{ appointmentId: id, amount: 1200 }],
          })
          .expect(201)
      ).body as PaymentState;
    // A wallet needs a number; a card doesn't take one.
    await me('post', '/payments')
      .send({
        method: 'jazzcash',
        bills: [{ appointmentId: id, amount: 1200 }],
      })
      .expect(400);
    const first = await pay();
    const card = { expiry: '12/30', cvc: '123', otp: '123456' };
    await sandbox(first.sandboxRef!, 'card')
      .send({ ...card, number: '4111 1111 1111 1111' })
      .expect(409);
    await sandbox(first.sandboxRef!, 'card')
      .send({ ...card, number: '4242 4242 4242 4242', otp: '000000' })
      .expect(409);
    // The wallet phone isn't for a card.
    await sandbox(first.sandboxRef!, 'approve')
      .send({ mpin: '1234' })
      .expect(404);
    await sandbox(first.sandboxRef!, 'card')
      .send({ ...card, number: '4000 0000 0000 0002' })
      .expect(200, { status: 'declined' });

    const second = await pay();
    await sandbox(second.sandboxRef!, 'card')
      .send({ ...card, number: '4242424242424242' })
      .expect(200, { status: 'approved' });
    const state = (await me('get', `/payments/${second.id}`).expect(200))
      .body as PaymentState;
    expect(state).toMatchObject({ status: 'approved', cardLast4: '4242' });
    expect(await billOf(id)).toBeUndefined();
  });

  it('lets the desk send a bill to the app, and still take it at the desk', async () => {
    // Only once the doctor has finished.
    const early = await checkedIn(900);
    const earlyInvoice = await openInvoice(early);
    await desk('post', `/invoices/${earlyInvoice.id}/settle`)
      .send({ amount: 900, method: 'app' })
      .expect(409);

    const { appointmentId, invoiceId } = await sentToApp(2000, {
      forSon: true,
    });
    const [visit] = await t.db
      .select({ status: appointments.status })
      .from(appointments)
      .where(eq(appointments.id, appointmentId));
    expect(visit!.status).toBe('completed');
    const bill = await billOf(appointmentId);
    expect(bill).toMatchObject({ familyMemberId: sonId, inClinic: false });
    expect(bill!.totals.balance).toBe(2000);
    expect(bill!.sentAt).not.toBeNull();
    const deskList = (await desk('get', '/billing/desk').expect(200)).body as {
      inApp: Array<{ invoiceId: string; totals: Totals }>;
    };
    expect(deskList.inApp).toContainEqual(
      expect.objectContaining({ invoiceId }),
    );
    // The patient was told, with the amount and nothing else.
    const [message] = await t.db
      .select({ body: notificationLog.message })
      .from(notificationLog)
      .where(
        and(
          eq(notificationLog.relatedAppointmentId, appointmentId),
          eq(notificationLog.eventType, 'billing.bill_sent'),
        ),
      )
      .limit(1);
    expect(message?.body).toContain('Rs 2,000');

    // They come back and pay cash at the desk instead.
    const paid = await desk('post', `/invoices/${invoiceId}/settle`)
      .send({ amount: 2000, method: 'cash', cashReceived: 2000 })
      .expect(200);
    expect((paid.body as { paymentId: string }).paymentId).toBeTruthy();
    expect(await billOf(appointmentId)).toBeUndefined();
  });

  it('puts a sent bill on the Sehat Card after checking the CNIC', async () => {
    const { appointmentId, invoiceId } = await sentToApp(1800);
    const setCnic = (cnic: string | null) =>
      t.db
        .update(patients)
        .set({ nationalId: cnic })
        .where(eq(patients.id, patient.id));
    await setCnic(null);
    await me('post', `/${appointmentId}/sehat-card`).expect(409);
    await setCnic('35202-1234567-0');
    const notEnrolled = await me('post', `/${appointmentId}/sehat-card`).expect(
      409,
    );
    expect((notEnrolled.body as { code: string }).code).toBe('not_enrolled');
    // Not someone else's.
    await me('post', `/${appointmentId}/sehat-card`, stranger).expect(404);

    await setCnic('35202-1234567-1');
    const before = await books(organisationId);
    const used = (await me('post', `/${appointmentId}/sehat-card`).expect(200))
      .body as { covered: number; balance: number; reference: string };
    expect(used).toMatchObject({ covered: 1800, balance: 0 });
    expect(await billOf(appointmentId)).toBeUndefined();

    const [claim] = await t.db
      .select()
      .from(insuranceClaims)
      .where(eq(insuranceClaims.invoiceId, invoiceId));
    expect(claim).toMatchObject({
      payer: 'sehat_card',
      amount: 1800,
      status: 'submitted',
      payerReference: used.reference,
    });
    // The patient no longer owes it: Sehat Card does.
    const after = await books(organisationId);
    expect((after.patients ?? 0) - (before.patients ?? 0)).toBe(-1800);
    expect((after.payers ?? 0) - (before.payers ?? 0)).toBe(1800);
    const [posting] = await t.db
      .select({ id: ledgerTransactions.id })
      .from(ledgerTransactions)
      .where(
        and(
          eq(ledgerTransactions.kind, 'payer_change'),
          eq(ledgerTransactions.sourceId, invoiceId),
        ),
      );
    expect(posting).toBeDefined();
    expect(
      await t.db
        .select({ amount: ledgerLines.amount })
        .from(ledgerLines)
        .where(eq(ledgerLines.transactionId, posting!.id)),
    ).toHaveLength(2);
    // Once is enough.
    await me('post', `/${appointmentId}/sehat-card`).expect(409);
  });

  it('puts a visit still going on on the Sehat Card, claimed when it ends', async () => {
    await t.db
      .update(patients)
      .set({ nationalId: '35202-7654321-3' })
      .where(eq(patients.id, patient.id));
    const id = await checkedIn(1500, { forSon: true });
    await me('post', `/${id}/sehat-card`).expect(200);
    const invoice = await openInvoice(id);
    expect(invoice.totals.balance).toBe(0);
    await toBilling(id);
    await desk('post', `/invoices/${invoice.id}/settle`)
      .send({ amount: 0 })
      .expect(200);
    const [claim] = await t.db
      .select()
      .from(insuranceClaims)
      .where(eq(insuranceClaims.invoiceId, invoice.id));
    expect(claim).toMatchObject({ payer: 'sehat_card', amount: 1500 });
    expect(claim!.payerReference).toMatch(/^SSP-/);
  });

  it('sends a payment made in the app back through the provider, whole, or in cash', async () => {
    const id = await checkedIn(700);
    const started = (
      await me('post', '/payments')
        .send({
          method: 'jazzcash',
          mobile: '03001234567',
          bills: [{ appointmentId: id, amount: 700 }],
        })
        .expect(201)
    ).body as PaymentState;
    await sandbox(started.sandboxRef!, 'approve')
      .send({ mpin: '1234' })
      .expect(200);
    // Cancelled after paying in advance: the practice owes it back.
    await t.db
      .update(appointments)
      .set({ status: 'cancelled' })
      .where(eq(appointments.id, id));
    const [payment] = await t.db
      .select({ id: invoicePayments.id, invoiceId: invoicePayments.invoiceId })
      .from(invoicePayments)
      .where(eq(invoicePayments.onlinePaymentId, started.id));
    // The owner has the Refunds permission; the receptionist doesn't yet.
    const refund = (body: object, token = tokens.doctor()) =>
      t
        .http()
        .post(
          `${CLINIC}/invoices/${payment!.invoiceId}/payments/${payment!.id}/refund`,
        )
        .auth(token, { type: 'bearer' })
        .send({ reason: 'Visit cancelled', ...body });
    await refund({ amount: 700, method: 'jazzcash' }, tokens.receptionist())
      .expect(403)
      .expect((res) =>
        expect(res.body).toMatchObject({ code: 'refund_not_allowed' }),
      );
    // Back through the app it goes whole; part of it goes back in cash.
    await refund({ amount: 300, method: 'jazzcash' })
      .expect(409)
      .expect((res) =>
        expect(res.body).toMatchObject({ code: 'refund_whole' }),
      );
    await refund({ amount: 700, method: 'card', reference: 'X1' })
      .expect(409)
      .expect((res) =>
        expect(res.body).toMatchObject({ code: 'refund_method' }),
      );
    const given = (
      await refund({ amount: 700, method: 'jazzcash' }).expect(201)
    ).body as { id: string };

    const [online] = await t.db
      .select()
      .from(onlinePayments)
      .where(eq(onlinePayments.id, started.id));
    expect(online).toMatchObject({ refundStatus: 'refunded' });
    expect(online!.refundRef).toMatch(/^RF-/);
    // In both sets of books: the practice is owed that much less.
    const lines = await t.db
      .select({
        organisationId: ledgerTransactions.organisationId,
        account: ledgerLines.account,
        amount: ledgerLines.amount,
      })
      .from(ledgerTransactions)
      .innerJoin(
        ledgerLines,
        eq(ledgerLines.transactionId, ledgerTransactions.id),
      )
      .where(
        and(
          eq(ledgerTransactions.kind, 'refund'),
          eq(ledgerTransactions.sourceId, given.id),
        ),
      );
    expect(lines).toEqual(
      expect.arrayContaining([
        { organisationId, account: 'patients', amount: 700 },
        { organisationId, account: 'due_from_careconnect', amount: -700 },
        {
          organisationId: careconnectId,
          account: 'owed_to_partners',
          amount: 700,
        },
        { organisationId: careconnectId, account: 'gateway', amount: -700 },
      ]),
    );
    expect(lines).toHaveLength(4);
    const told = await t.db
      .select({ message: notificationLog.message })
      .from(notificationLog)
      .where(
        and(
          eq(notificationLog.recipientUserId, patient.id),
          eq(notificationLog.eventType, 'billing.payment_refunded'),
        ),
      );
    expect(told.length).toBeGreaterThan(0);
    // Once.
    await refund({ amount: 700, method: 'cash' }).expect(409);
  });

  it('keeps the sandbox pages for references that exist', () =>
    t
      .http()
      .get(`/payments/sandbox/OP-${randomUUID().slice(0, 8)}`)
      .expect(404));
});
