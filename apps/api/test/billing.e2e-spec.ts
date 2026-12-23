import { randomUUID } from 'node:crypto';
import { and, eq, inArray, like, sql } from 'drizzle-orm';
import {
  appointments,
  auditLog,
  authUsers,
  invoicePayments,
  notificationLog,
  paymentRequests,
  practiceBillingDetails,
  billableServices,
  clinicStaff,
  branchCashDrawers,
  clinics,
  dayCloses,
  discountPresets,
  insuranceClaimEvents,
  insuranceClaims,
  invoices,
  LEDGER_ACCOUNTS,
  ledgerAccounts,
  ledgerLines,
  ledgerTransactions,
  organisations,
} from '../src/common/database/schema';
import {
  createClinicWithOwner,
  createPatient,
  createUser,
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
import { ledgerBalances, postToLedger } from '../src/modules/ledger/ledger';

const CLINIC = `/clinics/${SEED.clinicId}`;

interface Totals {
  subtotal: number;
  cover: number;
  discount: number;
  total: number;
  paid: number;
  balance: number;
}
interface Invoice {
  id: string;
  number: number;
  payer: string;
  open: boolean;
  discountName: string | null;
  items: Array<{
    id: string;
    description: string;
    price: number;
    cover: number;
    isVisitFee: boolean;
  }>;
  payments: Array<{
    id: string;
    number: number;
    amount: number;
    method: string;
    reference: string | null;
  }>;
  totals: Totals;
  pendingRequest: {
    id: string;
    method: string;
    amount: number;
    sandboxRef: string | null;
  } | null;
  claim: {
    number: number;
    payer: string;
    amount: number;
    status: string;
  } | null;
  billedToPayer: number;
}
interface RequestState {
  id: string;
  status: string;
  paymentId: string | null;
}
interface Claim {
  id: string;
  number: number;
  invoiceId: string;
  payer: string;
  amount: number;
  approvedAmount: number | null;
  status: string;
  payerReference: string | null;
  history: Array<{ status: string; note: string | null }>;
}
interface Desk {
  toCollect: Array<{ appointmentId: string; totals: Totals }>;
  paidToday: Array<{ paymentId: string; amount: number; method: string }>;
}

/**
 * Billing (0053_billing.sql): the owner's price list, discount presets and
 * payer cover; one invoice per visit with the payer's share and a discount
 * taken off; payments at the desk, in advance or once the doctor is done.
 */
describe('Billing (e2e)', () => {
  let t: TestApp;
  let patient: TestUser;
  let otherClinic: { owner: TestUser; clinicId: string };
  let organisationId: string;
  let savedRules: Array<{ payer: string; category: string; percent: number }>;
  const tag = randomUUID().slice(0, 6);

  const owner = () => tokens.doctor();
  const desk = () => tokens.receptionist();
  const call = (
    method: 'get' | 'post' | 'put' | 'delete',
    path: string,
    token = desk(),
  ) => t.http()[method](`${CLINIC}${path}`).auth(token, { type: 'bearer' });
  /** The owner turning the receptionist's Refunds permission on or off (0073). */
  const deskRefunds = (on: boolean) =>
    t.db
      .update(clinicStaff)
      .set({
        revokedPermissions: on
          ? sql`array_remove(${clinicStaff.revokedPermissions}, 'issueRefunds')`
          : sql`array_append(array_remove(${clinicStaff.revokedPermissions}, 'issueRefunds'), 'issueRefunds')`,
      })
      .where(
        and(
          eq(clinicStaff.clinicId, SEED.clinicId),
          eq(clinicStaff.userId, SEED.receptionistId),
        ),
      );

  beforeAll(async () => {
    t = await createTestApp();
    patient = await createPatient(t, 'Billing Patient');
    otherClinic = await createClinicWithOwner(t);
    const settings = await call('get', '/billing/settings').expect(200);
    savedRules = (settings.body as { coverRules: typeof savedRules })
      .coverRules;
    const [clinic] = await t.db
      .select({ organisationId: clinics.organisationId })
      .from(clinics)
      .where(eq(clinics.id, SEED.clinicId));
    organisationId = clinic!.organisationId;
    await deskRefunds(true);
  });
  afterEach(() => releaseAppointments(t, [patient.id]));
  afterAll(async () => {
    await deskRefunds(false);
    await call('put', '/billing/cover-rules', owner()).send({
      rules: savedRules,
    });
    await t.db
      .delete(appointments)
      .where(eq(appointments.patientId, patient.id));
    await t.db
      .delete(billableServices)
      .where(
        and(
          eq(billableServices.organisationId, organisationId),
          like(billableServices.name, `% ${tag}`),
        ),
      );
    await t.db
      .delete(discountPresets)
      .where(
        and(
          eq(discountPresets.organisationId, organisationId),
          like(discountPresets.name, `% ${tag}`),
        ),
      );
    await t.close();
  });

  /** A visit today at Rs 1,500, checked in with these choices. */
  async function checkedIn(
    checkIn: { payer?: string; collectPayment?: string } = {},
  ) {
    const noon = clinicDateTime(toClinicDateString(new Date()), '12:00');
    const [row] = await t.db
      .insert(appointments)
      .values({
        patientId: patient.id,
        practitionerId: SEED.doctorId,
        clinicId: SEED.clinicId,
        ...(await freeVisitWindow(t, noon)),
        status: 'booked',
        fee: '1500',
      })
      .returning();
    await call('post', '/check-in')
      .send({ appointmentId: row!.id, ...checkIn })
      .expect(201);
    return row!.id;
  }
  const open = async (appointmentId: string) =>
    (await call('post', `/appointments/${appointmentId}/invoice`).expect(200))
      .body as Invoice;
  const toBilling = (appointmentId: string) =>
    t.db
      .update(appointments)
      .set({ visitStage: 'billing' })
      .where(eq(appointments.id, appointmentId));
  const addService = async (name: string, price: number, category: string) =>
    (
      (
        await call('post', '/billing/services', owner())
          .send({ name: `${name} ${tag}`, price, category })
          .expect(201)
      ).body as { id: string }
    ).id;

  describe('the practice’s settings', () => {
    it('lets the owner keep a price list, with one of each name', async () => {
      const id = await addService('ECG', 800, 'procedure');
      await call('post', '/billing/services', owner())
        .send({ name: `ecg ${tag}`, price: 900, category: 'procedure' })
        .expect(409);
      await call('put', `/billing/services/${id}`, owner())
        .send({ name: `ECG ${tag}`, price: 850, category: 'procedure' })
        .expect(200);
      const body: unknown = (await call('get', '/billing/settings').expect(200))
        .body;
      expect(
        (body as { services: Array<{ id: string; price: number }> }).services,
      ).toContainEqual(expect.objectContaining({ id, price: 850 }));
      await call('delete', `/billing/services/${id}`, owner()).expect(204);
    });

    it('keeps prices, discounts and cover with the owner', async () => {
      await call('post', '/billing/services')
        .send({ name: `X ${tag}`, price: 1, category: 'other' })
        .expect(403);
      await call('post', '/billing/discounts')
        .send({ name: `X ${tag}`, percent: 10 })
        .expect(403);
      await call('put', '/billing/cover-rules').send({ rules: [] }).expect(403);
    });

    it('refuses a self-pay cover rule and a 0% discount', async () => {
      await call('put', '/billing/cover-rules', owner())
        .send({
          rules: [{ payer: 'self_pay', category: 'lab', percent: 50 }],
        })
        .expect(400);
      await call('post', '/billing/discounts', owner())
        .send({ name: `Zero ${tag}`, percent: 0 })
        .expect(400);
    });

    it('is the practice’s: another practice can’t reach it', () =>
      t
        .http()
        .get(`${CLINIC}/billing/settings`)
        .auth(otherClinic.owner.token, { type: 'bearer' })
        .expect(403));
  });

  describe('an invoice', () => {
    let nebulisation: string;
    let seniorCitizen: string;

    beforeAll(async () => {
      nebulisation = await addService('Nebulisation', 400, 'procedure');
      seniorCitizen = (
        (
          await call('post', '/billing/discounts', owner())
            .send({ name: `Senior ${tag}`, percent: 10 })
            .expect(201)
        ).body as { id: string }
      ).id;
      await call('put', '/billing/cover-rules', owner())
        .send({
          rules: [
            { payer: 'state_life', category: 'consultation', percent: 80 },
            { payer: 'sehat_card', category: 'consultation', percent: 100 },
          ],
        })
        .expect(200);
    });

    it('opens with the consultation at the payer’s cover, once', async () => {
      const id = await checkedIn({ payer: 'state_life' });
      const invoice = await open(id);
      expect(invoice.payer).toBe('state_life');
      expect(invoice.items).toEqual([
        expect.objectContaining({ price: 1500, cover: 1200, isVisitFee: true }),
      ]);
      expect(invoice.totals).toMatchObject({ total: 300, balance: 300 });
      expect(invoice.open).toBe(true);
      // A second look is the same invoice.
      expect((await open(id)).id).toBe(invoice.id);
    });

    it('adds services, takes the discount after cover, and is paid at billing', async () => {
      const id = await checkedIn({ payer: 'state_life' });
      const invoice = await open(id);
      await call('post', `/invoices/${invoice.id}/items`)
        .send({ serviceId: nebulisation })
        .expect(201);
      const body: unknown = (
        await call('put', `/invoices/${invoice.id}`)
          .send({ payer: 'state_life', discountPresetId: seniorCitizen })
          .expect(200)
      ).body;
      // (1500 + 400 - 1200) less 10%.
      expect((body as Invoice).totals).toMatchObject({
        subtotal: 1900,
        cover: 1200,
        discount: 70,
        balance: 630,
      });
      expect((body as Invoice).discountName).toBe(`Senior ${tag}`);

      await toBilling(id);
      let row = (
        (await call('get', '/billing/desk').expect(200)).body as Desk
      ).toCollect.find((v) => v.appointmentId === id);
      expect(row?.totals.balance).toBe(630);

      // Not what the desk saw: nothing taken.
      await call('post', `/invoices/${invoice.id}/settle`)
        .send({ amount: 600, method: 'cash' })
        .expect(409);
      // Less cash handed over than due.
      await call('post', `/invoices/${invoice.id}/settle`)
        .send({ amount: 630, method: 'cash', cashReceived: 500 })
        .expect(400);
      const paid = await call('post', `/invoices/${invoice.id}/settle`)
        .send({ amount: 630, method: 'cash', cashReceived: 1000 })
        .expect(200);
      const result = paid.body as {
        paymentId: string;
        completed: boolean;
        invoice: Invoice;
      };
      expect(result.completed).toBe(true);
      expect(result.invoice.open).toBe(false);
      expect(result.invoice.payments).toEqual([
        expect.objectContaining({ amount: 630 }),
      ]);

      const [visit] = await t.db
        .select({ status: appointments.status })
        .from(appointments)
        .where(eq(appointments.id, id));
      expect(visit?.status).toBe('completed');

      const today = (await call('get', '/billing/desk').expect(200))
        .body as Desk;
      row = today.toCollect.find((v) => v.appointmentId === id);
      expect(row).toBeUndefined();
      expect(today.paidToday).toContainEqual(
        expect.objectContaining({
          paymentId: result.paymentId,
          amount: 630,
          method: 'cash',
        }),
      );

      // Finished: the invoice can be read, not changed.
      await call('post', `/invoices/${invoice.id}/items`)
        .send({ serviceId: nebulisation })
        .expect(409);
      await call('get', `/invoices/${invoice.id}`).expect(200);
    });

    it('takes an advance at check-in, then only what was added', async () => {
      const id = await checkedIn({ collectPayment: 'advance' });
      // Still waiting for the doctor, but on the list to pay.
      let list = ((await call('get', '/billing/desk').expect(200)).body as Desk)
        .toCollect;
      expect(list.find((v) => v.appointmentId === id)?.totals.balance).toBe(
        1500,
      );

      const invoice = await open(id);
      const advance = await call('post', `/invoices/${invoice.id}/settle`)
        .send({ amount: 1500, method: 'card', reference: '004512' })
        .expect(200);
      expect((advance.body as { completed: boolean }).completed).toBe(false);
      list = ((await call('get', '/billing/desk').expect(200)).body as Desk)
        .toCollect;
      expect(list.find((v) => v.appointmentId === id)).toBeUndefined();

      // The consultation can't come off; paying more than the bill can't happen.
      const fee = invoice.items[0]!;
      await call('delete', `/invoices/${invoice.id}/items/${fee.id}`).expect(
        404,
      );
      await call('put', `/invoices/${invoice.id}`)
        .send({ payer: 'sehat_card', discountPresetId: null })
        .expect(409);

      const added = await call('post', `/invoices/${invoice.id}/items`)
        .send({ serviceId: nebulisation })
        .expect(201);
      expect((added.body as Invoice).totals).toMatchObject({
        total: 1900,
        paid: 1500,
        balance: 400,
      });
      await toBilling(id);
      const rest = await call('post', `/invoices/${invoice.id}/settle`)
        .send({ amount: 400, method: 'card' })
        .expect(200);
      const { invoice: settled } = rest.body as { invoice: Invoice };
      expect(settled.payments.map((p) => p.amount)).toEqual([1500, 400]);
      // Receipts are numbered in order.
      expect(settled.payments[1]!.number).toBe(settled.payments[0]!.number + 1);
    });

    it('closes a fully covered visit with nothing to pay', async () => {
      const id = await checkedIn({ payer: 'sehat_card' });
      const invoice = await open(id);
      expect(invoice.totals.balance).toBe(0);
      await toBilling(id);
      await call('post', `/invoices/${invoice.id}/settle`)
        .send({ amount: 0 })
        .expect(200)
        .expect(({ body }) =>
          expect(body).toMatchObject({ paymentId: null, completed: true }),
        );
    });

    it('needs a method when there is something to pay', async () => {
      const id = await checkedIn();
      const invoice = await open(id);
      await call('post', `/invoices/${invoice.id}/settle`)
        .send({ amount: 1500 })
        .expect(400);
    });

    it('is only for the desk at the visit’s branch', async () => {
      const id = await checkedIn();
      const invoice = await open(id);
      await t
        .http()
        .get(`/clinics/${otherClinic.clinicId}/invoices/${invoice.id}`)
        .auth(otherClinic.owner.token, { type: 'bearer' })
        .expect(404);
      await t
        .http()
        .post(`/clinics/${otherClinic.clinicId}/appointments/${id}/invoice`)
        .auth(otherClinic.owner.token, { type: 'bearer' })
        .expect(404);
      await t
        .http()
        .get(`${CLINIC}/invoices/${invoice.id}`)
        .auth(tokens.patient(), { type: 'bearer' })
        .expect(403);
    });

    it('isn’t opened before check-in', async () => {
      const noon = clinicDateTime(toClinicDateString(new Date()), '12:00');
      const [row] = await t.db
        .insert(appointments)
        .values({
          patientId: patient.id,
          practitionerId: SEED.doctorId,
          clinicId: SEED.clinicId,
          ...(await freeVisitWindow(t, noon)),
          status: 'booked',
        })
        .returning();
      await call('post', `/appointments/${row!.id}/invoice`).expect(409);
    });
    describe('paid from a wallet', () => {
      const sandbox = (path: string) =>
        t.http().get(`/payments/sandbox${path}`);
      const phone = (path: string) => t.http().post(`/payments/sandbox${path}`);
      const status = async (appointmentId: string) =>
        (
          await t.db
            .select({ status: appointments.status })
            .from(appointments)
            .where(eq(appointments.id, appointmentId))
        )[0]!.status;
      async function requested(
        invoice: Invoice,
        amount = invoice.totals.balance,
      ) {
        const res = await call(
          'post',
          `/invoices/${invoice.id}/payment-requests`,
        )
          .send({ method: 'jazzcash', mobile: '0300 1234567', amount })
          .expect(201);
        const state = res.body as RequestState;
        const now = (await call('get', `/invoices/${invoice.id}`).expect(200))
          .body as Invoice;
        return { state, ref: now.pendingRequest!.sandboxRef! };
      }

      it('holds the invoice while the patient decides, then pays it', async () => {
        const id = await checkedIn();
        await toBilling(id);
        const invoice = await open(id);
        const { state, ref } = await requested(invoice);
        expect(state.status).toBe('pending');
        expect(ref).toMatch(/^JC-[0-9A-F]{16}$/);

        // Nothing moves while the patient’s phone is ringing.
        await call('post', `/invoices/${invoice.id}/items`)
          .send({ serviceId: nebulisation })
          .expect(409);
        await call('post', `/invoices/${invoice.id}/settle`)
          .send({ amount: 1500, method: 'cash' })
          .expect(409);
        await call('post', `/invoices/${invoice.id}/payment-requests`)
          .send({ method: 'easypaisa', mobile: '03001234567', amount: 1500 })
          .expect(409);

        // The patient's phone sees who's asking and how much, not the number.
        const shown = (await sandbox(`/${ref}`).expect(200)).body as {
          amount: number;
          mobile: string;
          status: string;
        };
        expect(shown).toMatchObject({ amount: 1500, status: 'pending' });
        expect(shown.mobile).toBe('•••• 4567');

        await phone(`/${ref}/approve`).send({ mpin: '12' }).expect(400);
        const approved = await phone(`/${ref}/approve`)
          .send({ mpin: '1234' })
          .expect(200);
        expect(approved.body).toEqual({ status: 'approved' });
        // A second tap changes nothing.
        await phone(`/${ref}/approve`)
          .send({ mpin: '1234' })
          .expect(200)
          .expect(({ body }) => expect(body).toEqual({ status: 'approved' }));

        const after = (
          await call('get', `/payment-requests/${state.id}`).expect(200)
        ).body as RequestState;
        expect(after.status).toBe('approved');
        const paid = (await call('get', `/invoices/${invoice.id}`).expect(200))
          .body as Invoice;
        expect(paid.payments).toEqual([
          expect.objectContaining({
            id: after.paymentId,
            amount: 1500,
            method: 'jazzcash',
            reference: ref,
          }),
        ]);
        expect(paid.pendingRequest).toBeNull();
        expect(paid.open).toBe(false);
        expect(await status(id)).toBe('completed');
      });

      it('takes an advance from a wallet and leaves the visit waiting', async () => {
        const id = await checkedIn({ collectPayment: 'advance' });
        const invoice = await open(id);
        const { ref } = await requested(invoice);
        await phone(`/${ref}/approve`).send({ mpin: '54321' }).expect(200);
        expect(await status(id)).toBe('checked_in');
        const now = (await call('get', `/invoices/${invoice.id}`).expect(200))
          .body as Invoice;
        expect(now.totals.balance).toBe(0);
        expect(now.open).toBe(true);
      });

      it('lets the patient decline, and the desk cancel', async () => {
        const id = await checkedIn();
        await toBilling(id);
        const invoice = await open(id);

        // The sandbox's empty wallet.
        let { state, ref } = await requested(invoice);
        await phone(`/${ref}/approve`)
          .send({ mpin: '0000' })
          .expect(200)
          .expect(({ body }) => expect(body).toEqual({ status: 'declined' }));

        ({ state, ref } = await requested(invoice));
        await phone(`/${ref}/decline`)
          .expect(200)
          .expect(({ body }) => expect(body).toEqual({ status: 'declined' }));

        ({ state, ref } = await requested(invoice));
        await call('post', `/payment-requests/${state.id}/cancel`)
          .expect(200)
          .expect(({ body }) =>
            expect((body as RequestState).status).toBe('cancelled'),
          );
        await call('post', `/payment-requests/${state.id}/cancel`).expect(409);
        let now = (await call('get', `/invoices/${invoice.id}`).expect(200))
          .body as Invoice;
        expect(now.payments).toEqual([]);
        expect(now.open).toBe(true);
        expect(await status(id)).toBe('checked_in');

        // The patient approves it anyway: the money has moved and the bill
        // still owes it, so it goes on the bill, late.
        await phone(`/${ref}/approve`)
          .send({ mpin: '1234' })
          .expect(200)
          .expect(({ body }) => expect(body).toEqual({ status: 'approved' }));
        now = (await call('get', `/invoices/${invoice.id}`).expect(200))
          .body as Invoice;
        expect(now.payments.map((p) => [p.method, p.amount])).toEqual([
          ['jazzcash', invoice.totals.balance],
        ]);
        const [late] = await t.db
          .select({ lateAt: paymentRequests.lateAt })
          .from(paymentRequests)
          .where(eq(paymentRequests.id, state.id));
        expect(late!.lateAt).not.toBeNull();
      });

      it('lets an unanswered request run out', async () => {
        const id = await checkedIn();
        const invoice = await open(id);
        // The phone never answers (a late answer: payment-webhooks e2e).
        const { state } = await requested(invoice);
        await t.db
          .update(paymentRequests)
          .set({ expiresAt: new Date(Date.now() - 1000) })
          .where(eq(paymentRequests.id, state.id));
        await call('get', `/payment-requests/${state.id}`)
          .expect(200)
          .expect(({ body }) =>
            expect((body as RequestState).status).toBe('expired'),
          );
        // The invoice is free again.
        await call('post', `/invoices/${invoice.id}/items`)
          .send({ serviceId: nebulisation })
          .expect(201);
      });

      it('asks only for what the desk saw, from a mobile wallet number', async () => {
        const id = await checkedIn();
        const invoice = await open(id);
        const ask = (body: object) =>
          call('post', `/invoices/${invoice.id}/payment-requests`).send(body);
        await ask({
          method: 'jazzcash',
          mobile: '042 1234567',
          amount: 1500,
        }).expect(400);
        await ask({
          method: 'card',
          mobile: '03001234567',
          amount: 1500,
        }).expect(400);
        await ask({
          method: 'easypaisa',
          mobile: '03001234567',
          amount: 1400,
        }).expect(409);
        await sandbox('/JC-0000000000000000').expect(404);
      });

      it('keeps each practice to its own requests', async () => {
        const id = await checkedIn();
        const invoice = await open(id);
        const { state } = await requested(invoice);
        await t
          .http()
          .get(`/clinics/${otherClinic.clinicId}/payment-requests/${state.id}`)
          .auth(otherClinic.owner.token, { type: 'bearer' })
          .expect(404);
        await t
          .http()
          .get(`${CLINIC}/payment-requests/${state.id}`)
          .auth(otherClinic.owner.token, { type: 'bearer' })
          .expect(403);
        await call('post', `/payment-requests/${state.id}/cancel`).expect(200);
      });
    });

    it('keeps the card machine’s approval code, and only for cards', async () => {
      const id = await checkedIn();
      await toBilling(id);
      const invoice = await open(id);
      await call('post', `/invoices/${invoice.id}/settle`)
        .send({ amount: 1500, method: 'cash', reference: '123456' })
        .expect(400);
      await call('post', `/invoices/${invoice.id}/settle`)
        .send({ amount: 1500, method: 'jazzcash' })
        .expect(400);
      const body: unknown = (
        await call('post', `/invoices/${invoice.id}/settle`)
          .send({ amount: 1500, method: 'card', reference: ' 778899 ' })
          .expect(200)
      ).body;
      expect((body as { invoice: Invoice }).invoice.payments).toEqual([
        expect.objectContaining({ method: 'card', reference: '778899' }),
      ]);
      const [row] = await t.db
        .select({ reference: invoicePayments.reference })
        .from(invoicePayments)
        .where(eq(invoicePayments.invoiceId, invoice.id));
      expect(row?.reference).toBe('778899');
    });

    describe('insurance claims', () => {
      const claims = async () =>
        (await call('get', '/claims').expect(200)).body as Claim[];

      it('claims the payer’s cover when the visit is paid', async () => {
        const id = await checkedIn({ payer: 'state_life' });
        await toBilling(id);
        const invoice = await open(id);
        const body: unknown = (
          await call('post', `/invoices/${invoice.id}/settle`)
            .send({ amount: 300, method: 'cash' })
            .expect(200)
        ).body;
        expect((body as { invoice: Invoice }).invoice.claim).toMatchObject({
          payer: 'state_life',
          amount: 1200,
          status: 'submitted',
        });
        const claim = (await claims()).find((c) => c.invoiceId === invoice.id);
        expect(claim).toMatchObject({ amount: 1200, status: 'submitted' });
        expect(claim!.history).toEqual([
          expect.objectContaining({ status: 'submitted' }),
        ]);
      });

      it('bills the whole balance to the payer instead of the patient', async () => {
        const id = await checkedIn({ payer: 'state_life' });
        const invoice = await open(id);
        // Not before the doctor is done.
        await call('post', `/invoices/${invoice.id}/settle`)
          .send({ amount: 300, method: 'claim' })
          .expect(409);
        await toBilling(id);
        const body: unknown = (
          await call('post', `/invoices/${invoice.id}/settle`)
            .send({ amount: 300, method: 'claim' })
            .expect(200)
        ).body;
        const result = body as {
          paymentId: string | null;
          completed: boolean;
          invoice: Invoice;
        };
        expect(result.completed).toBe(true);
        expect(result.invoice.payments).toEqual([]);
        expect(result.invoice.claim).toMatchObject({ amount: 1500 });
        // Nothing left for the patient: their share is on the claim.
        expect(result.invoice.billedToPayer).toBe(300);
        expect(result.invoice.totals.balance).toBe(0);
      });

      it('won’t bill a patient paying for themselves to a payer', async () => {
        const id = await checkedIn();
        await toBilling(id);
        const invoice = await open(id);
        await call('post', `/invoices/${invoice.id}/settle`)
          .send({ amount: 1500, method: 'claim' })
          .expect(409);
      });

      it('follows a claim through to payment, with its history', async () => {
        const id = await checkedIn({ payer: 'sehat_card' });
        await toBilling(id);
        const invoice = await open(id);
        await call('post', `/invoices/${invoice.id}/settle`)
          .send({ amount: 0 })
          .expect(200);
        const claim = (await claims()).find((c) => c.invoiceId === invoice.id)!;
        expect(claim.amount).toBe(1500);
        const step = (body: object) =>
          call('put', `/claims/${claim.id}`).send(body);

        await step({ status: 'query_raised' }).expect(400);
        await step({
          status: 'query_raised',
          note: 'Need the referral slip',
        }).expect(200);
        await step({ status: 'approved' }).expect(400);
        await step({ status: 'approved', approvedAmount: 2000 }).expect(409);
        await step({
          status: 'approved',
          approvedAmount: 1400,
          payerReference: 'SC-99812',
        }).expect(200);
        const body: unknown = (
          await step({
            status: 'paid',
            approvedAmount: 1400,
          }).expect(200)
        ).body;
        expect(body).toMatchObject({
          status: 'paid',
          approvedAmount: 1400,
          payerReference: 'SC-99812',
        });
        expect((body as Claim).history.map((h) => h.status)).toEqual([
          'submitted',
          'query_raised',
          'approved',
          'paid',
        ]);
        expect((body as Claim).history[1]!.note).toBe('Need the referral slip');
      });

      it('keeps claims within the practice', async () => {
        const [claim] = await claims();
        await t
          .http()
          .get(`/clinics/${otherClinic.clinicId}/claims`)
          .auth(otherClinic.owner.token, { type: 'bearer' })
          .expect(200)
          .expect(({ body }) => expect(body).toEqual([]));
        await t
          .http()
          .put(`/clinics/${otherClinic.clinicId}/claims/${claim!.id}`)
          .auth(otherClinic.owner.token, { type: 'bearer' })
          .send({ status: 'in_review' })
          .expect(404);
        await t
          .http()
          .get(`${CLINIC}/claims`)
          .auth(otherClinic.owner.token, { type: 'bearer' })
          .expect(403);
      });
    });
  });

  describe('receipts and the day close', () => {
    interface Day {
      date: string;
      openingFloat: number;
      cashPayments: number;
      cashRefunds: number;
      expectedCash: number;
      collected: number;
      refunded: number;
      byMethod: Record<string, number>;
      close: {
        countedCash: number;
        expectedCash: number;
        note: string | null;
        closedByName: string | null;
      } | null;
      history: Array<{ date: string; countedCash: number }>;
      notClosed: string[];
    }
    const today = () => toClinicDateString(new Date());
    const day = async (query = '') =>
      (await call('get', `/day-close${query}`).expect(200)).body as Day;
    const details = (body: object, token = owner()) =>
      call('put', '/billing/details', token).send(body);
    const closeDay = (body: object) => call('post', '/day-close').send(body);
    // Closes can't be deleted (0057), so the guard is lifted for it.
    const clearCloses = () =>
      t.db.transaction(async (tx) => {
        await tx.execute(
          sql`alter table day_closes disable trigger day_closes_keep`,
        );
        await tx.delete(dayCloses).where(eq(dayCloses.clinicId, SEED.clinicId));
        await tx.execute(
          sql`alter table day_closes enable trigger day_closes_keep`,
        );
      });
    // The seeded receptionist, who closes the day, has no name of their own.
    const nameDesk = (fullName: string | null) =>
      t.db
        .update(clinicStaff)
        .set({ fullName })
        .where(
          and(
            eq(clinicStaff.clinicId, SEED.clinicId),
            eq(clinicStaff.userId, SEED.receptionistId),
          ),
        );
    const saved: {
      deskName: string | null;
      details?: typeof practiceBillingDetails.$inferSelect;
      drawer?: typeof branchCashDrawers.$inferSelect;
      closes: Array<typeof dayCloses.$inferSelect>;
    } = { deskName: null, closes: [] };

    beforeAll(async () => {
      const [receptionist] = await t.db
        .select({ fullName: clinicStaff.fullName })
        .from(clinicStaff)
        .where(
          and(
            eq(clinicStaff.clinicId, SEED.clinicId),
            eq(clinicStaff.userId, SEED.receptionistId),
          ),
        );
      saved.deskName = receptionist!.fullName;
      await nameDesk('Desk Closer');
      [saved.details] = await t.db
        .select()
        .from(practiceBillingDetails)
        .where(eq(practiceBillingDetails.organisationId, organisationId));
      [saved.drawer] = await t.db
        .select()
        .from(branchCashDrawers)
        .where(eq(branchCashDrawers.clinicId, SEED.clinicId));
      saved.closes = await t.db
        .select()
        .from(dayCloses)
        .where(eq(dayCloses.clinicId, SEED.clinicId));
      await clearCloses();
    });
    afterEach(clearCloses);
    afterAll(async () => {
      await nameDesk(saved.deskName);
      await details({
        ntn: saved.details?.ntn ?? '',
        openingFloat: saved.drawer?.openingFloat ?? 0,
      }).expect(200);
      if (saved.closes.length) {
        await t.db
          .insert(dayCloses)
          .values(saved.closes.map(({ expectedCash: _, ...c }) => c));
      }
    });

    it('prints the practice’s NTN and the branch’s address', async () => {
      await details({ ntn: '12345678', openingFloat: 5000 }).expect(200);
      const invoice = await open(await checkedIn());
      expect(invoice).toMatchObject({
        issuer: {
          ntn: '1234567-8',
          name: expect.any(String) as string,
          address: expect.any(String) as string,
        },
      });
      // A doctor who files as an individual: their CNIC.
      const cnic = await details({
        ntn: '35202 1234567 1',
        openingFloat: 5000,
      }).expect(200);
      expect(cnic.body).toEqual({
        ntn: '35202-1234567-1',
        openingFloat: 5000,
      });
      await details({ ntn: '12345', openingFloat: 0 }).expect(400);
      await details({ ntn: '', openingFloat: 5000 }).expect(200);
      expect(await open(await checkedIn())).toMatchObject({
        issuer: { ntn: null },
      });
      await details({ ntn: '', openingFloat: 0 }, desk()).expect(403);
    });

    it('emails a receipt to the patient, for that invoice’s payments only', async () => {
      const appointmentId = await checkedIn({ collectPayment: 'advance' });
      const invoice = await open(appointmentId);
      const paid = await call('post', `/invoices/${invoice.id}/settle`)
        .send({ amount: 1500, method: 'cash' })
        .expect(200);
      const { paymentId } = paid.body as { paymentId: string };
      // CI has no SMTP server set up, so the send itself fails there (503).
      const res = await call(
        'post',
        `/invoices/${invoice.id}/payments/${paymentId}/send`,
      );
      expect([200, 503]).toContain(res.status);
      if (res.status === 200) {
        expect(res.body).toEqual({
          sentTo: expect.stringMatching(/\*\*\*@example\.com$/) as string,
        });
      } else {
        expect(res.body).toMatchObject({ code: 'receipt_not_sent' });
      }
      const tried = await t.db
        .select({
          channel: notificationLog.channel,
          message: notificationLog.message,
        })
        .from(notificationLog)
        .where(
          and(
            eq(notificationLog.eventType, 'billing.receipt_sent'),
            eq(notificationLog.relatedAppointmentId, appointmentId),
          ),
        );
      expect(tried.map((r) => r.channel)).toEqual(['email']);
      expect(tried[0]!.message).toContain('Rs 1,500');
      await call(
        'post',
        `/invoices/${invoice.id}/payments/${randomUUID()}/send`,
      ).expect(404);
    });

    it('expects the float and the day’s cash, not the other payments', async () => {
      await details({ ntn: '', openingFloat: 5000 }).expect(200);
      const before = await day();
      expect(before.expectedCash).toBe(5000 + before.cashPayments);
      for (const method of ['cash', 'card']) {
        const invoice = await open(
          await checkedIn({ collectPayment: 'advance' }),
        );
        await call('post', `/invoices/${invoice.id}/settle`)
          .send({ amount: 1500, method })
          .expect(200);
        await releaseAppointments(t, [patient.id]);
      }
      const after = await day();
      expect(after.cashPayments).toBe(before.cashPayments + 1500);
      expect(after.expectedCash).toBe(before.expectedCash + 1500);
      expect(after.byMethod.card).toBe(before.byMethod.card! + 1500);
      expect(after.collected).toBe(before.collected + 3000);
    });

    it('closes the day against the count, and stops payments until it’s reopened', async () => {
      const invoice = await open(await checkedIn());
      const { expectedCash } = await day();
      // Not what the desk was looking at.
      await closeDay({
        date: today(),
        expectedCash: expectedCash + 1,
        countedCash: expectedCash,
      })
        .expect(409)
        .expect(({ body }) =>
          expect(body).toMatchObject({ code: 'cash_changed' }),
        );
      const closed = await closeDay({
        date: today(),
        expectedCash,
        countedCash: expectedCash - 500,
        note: 'Change given twice',
      }).expect(201);
      expect((closed.body as Day).close).toMatchObject({
        expectedCash,
        countedCash: expectedCash - 500,
        note: 'Change given twice',
        closedByName: 'Desk Closer',
      });
      // The owner is told at once, whatever the quiet hours.
      const summary = await t.db
        .select({
          channel: notificationLog.channel,
          message: notificationLog.message,
        })
        .from(notificationLog)
        .where(
          and(
            eq(notificationLog.eventType, 'billing.day_closed'),
            eq(notificationLog.recipientUserId, SEED.doctorId),
            like(notificationLog.message, '%Desk Closer%Change given twice%'),
          ),
        );
      expect(summary.map((s) => s.channel)).toEqual(
        expect.arrayContaining(['email', 'in_app']),
      );
      expect(summary[0]!.message).toContain('Rs 500');
      await closeDay({
        date: today(),
        expectedCash,
        countedCash: expectedCash,
      }).expect(409);

      const pay = () =>
        call('post', `/invoices/${invoice.id}/settle`).send({
          amount: 1500,
          method: 'cash',
        });
      await pay()
        .expect(409)
        .expect(({ body }) =>
          expect(body).toMatchObject({ code: 'day_closed' }),
        );
      await call('post', `/invoices/${invoice.id}/payment-requests`)
        .send({ method: 'jazzcash', mobile: '03001234567', amount: 1500 })
        .expect(409);

      // What was closed stays as it was, whatever the float is now.
      await details({ ntn: '', openingFloat: 9000 }).expect(200);
      expect((await day()).expectedCash).toBe(expectedCash);
      await details({ ntn: '', openingFloat: 5000 }).expect(200);

      const reopen = (token: string) =>
        call('post', '/day-close/reopen', token).send({ date: today() });
      await reopen(desk()).expect(403);
      await reopen(owner()).expect(200);
      await reopen(owner()).expect(409);
      await pay().expect(200);
      expect((await day()).expectedCash).toBe(expectedCash + 1500);
      await closeDay({
        date: today(),
        expectedCash: expectedCash + 1500,
        countedCash: expectedCash + 1500,
      }).expect(201);
      // The reopened close is kept.
      expect(
        await t.db
          .select({ reopenedBy: dayCloses.reopenedBy })
          .from(dayCloses)
          .where(eq(dayCloses.clinicId, SEED.clinicId)),
      ).toHaveLength(2);
    });

    it('waits for a wallet payment the patient hasn’t answered', async () => {
      const invoice = await open(await checkedIn());
      const request = await call(
        'post',
        `/invoices/${invoice.id}/payment-requests`,
      )
        .send({ method: 'easypaisa', mobile: '03001234567', amount: 1500 })
        .expect(201);
      const { expectedCash } = await day();
      const count = { date: today(), expectedCash, countedCash: expectedCash };
      await closeDay(count)
        .expect(409)
        .expect(({ body }) =>
          expect(body).toMatchObject({ code: 'requests_waiting' }),
        );
      await call(
        'post',
        `/payment-requests/${(request.body as RequestState).id}/cancel`,
      ).expect(200);
      await closeDay(count).expect(201);
    });

    it('can’t take a payment and close without it at the same moment', async () => {
      const invoice = await open(await checkedIn());
      const { expectedCash } = await day();
      const [paid, closed] = await Promise.all([
        call('post', `/invoices/${invoice.id}/settle`).send({
          amount: 1500,
          method: 'cash',
        }),
        closeDay({ date: today(), expectedCash, countedCash: expectedCash }),
      ]);
      // Whichever was first, the other is refused.
      expect([paid.status, closed.status]).toEqual(
        paid.status === 200 ? [200, 409] : [409, 201],
      );
    });

    it('closes a day that was forgotten, and lists it', async () => {
      const twoDaysAgo = toClinicDateString(
        new Date(Date.now() - 2 * 24 * 60 * 60 * 1000),
      );
      const invoice = await open(await checkedIn());
      await call('post', `/invoices/${invoice.id}/settle`)
        .send({ amount: 1500, method: 'cash' })
        .expect(200);
      await t.db
        .update(invoicePayments)
        .set({ receivedAt: clinicDateTime(twoDaysAgo, '23:30') })
        .where(eq(invoicePayments.invoiceId, invoice.id));
      expect((await day()).notClosed).toContain(twoDaysAgo);
      const past = await day(`?date=${twoDaysAgo}`);
      expect(past.cashPayments).toBeGreaterThanOrEqual(1500);
      const closed = await closeDay({
        date: twoDaysAgo,
        expectedCash: past.expectedCash,
        countedCash: past.expectedCash,
      }).expect(201);
      expect((closed.body as Day).notClosed).not.toContain(twoDaysAgo);
      expect((closed.body as Day).history.map((c) => c.date)).toContain(
        twoDaysAgo,
      );
      const tomorrow = toClinicDateString(
        new Date(Date.now() + 24 * 60 * 60 * 1000),
      );
      await call('get', `/day-close?date=${tomorrow}`).expect(400);
      await call('get', '/day-close?date=2026-02-30').expect(400);
    });

    it('matches the invoices and the ledger to the rupee', async () => {
      /** Today's figures from each: what was paid, the close, the books. */
      const figures = async () => {
        const { byMethod, collected } = await day();
        const rows = await t.db
          .select({
            kind: ledgerTransactions.kind,
            account: ledgerLines.account,
            amount: sql<number>`sum(${ledgerLines.amount})`.mapWith(Number),
          })
          .from(ledgerLines)
          .innerJoin(
            ledgerTransactions,
            eq(ledgerTransactions.id, ledgerLines.transactionId),
          )
          .where(
            and(
              eq(ledgerTransactions.clinicId, SEED.clinicId),
              sql`(${ledgerTransactions.occurredAt} at time zone 'Asia/Karachi')::date = ${today()}::date`,
            ),
          )
          .groupBy(ledgerTransactions.kind, ledgerLines.account);
        const ledger = (kind: string, account: string) =>
          rows.find((r) => r.kind === kind && r.account === account)?.amount ??
          0;
        return { byMethod, collected, ledger };
      };
      const before = await figures();

      const odd = await addService('Odd rupees', 333, 'procedure');
      const paid: Invoice[] = [];
      for (const [method, payer] of [
        ['cash', 'self_pay'],
        ['card', 'state_life'],
        ['claim', 'state_life'],
      ] as const) {
        const id = await checkedIn({ payer });
        const { id: invoiceId } = await open(id);
        const { totals } = (
          await call('post', `/invoices/${invoiceId}/items`)
            .send({ serviceId: odd })
            .expect(201)
        ).body as Invoice;
        await toBilling(id);
        await call('post', `/invoices/${invoiceId}/settle`)
          .send({ amount: totals.balance, method })
          .expect(200);
        paid.push(await open(id));
      }
      const { expectedCash } = await day();
      await closeDay({
        date: today(),
        expectedCash,
        countedCash: expectedCash - 7,
      }).expect(201);

      const after = await figures();
      const sum = (of: (i: Invoice) => number) =>
        paid.reduce((total, i) => total + of(i), 0);
      const grew = (kind: string, account: string) =>
        after.ledger(kind, account) - before.ledger(kind, account);
      for (const method of ['cash', 'card', 'jazzcash', 'easypaisa']) {
        const taken = after.byMethod[method]! - before.byMethod[method]!;
        expect(grew('payment', method)).toBe(taken);
        expect(
          sum((i) =>
            i.payments
              .filter((p) => p.method === method)
              .reduce((total, p) => total + p.amount, 0),
          ),
        ).toBe(taken);
      }
      expect(after.collected - before.collected).toBe(
        sum((i) => i.totals.paid),
      );
      expect(grew('visit', 'service_income')).toBe(
        -sum((i) => i.totals.subtotal),
      );
      expect(grew('visit', 'payers')).toBe(sum((i) => i.claim?.amount ?? 0));
      // Nobody owes anything: each was paid, or billed to the payer.
      expect(grew('visit', 'patients') + grew('payment', 'patients')).toBe(0);
      expect(grew('day_close', 'cash')).toBe(-7);
    });

    it('refunds a cancelled advance from the drawer, and no more than was paid', async () => {
      const refund = (invoice: Invoice, body: object) =>
        call(
          'post',
          `/invoices/${invoice.id}/payments/${invoice.payments[0]!.id}/refund`,
        ).send({ reason: 'Visit cancelled', ...body });
      const code = (expected: string) => (res: { body: object }) =>
        expect(res.body).toMatchObject({ code: expected });
      const toRefund = async () =>
        (
          (await call('get', '/billing/desk').expect(200)).body as {
            toRefund: Array<{ invoiceId: string; refunded: number }>;
          }
        ).toRefund;

      const id = await checkedIn({ collectPayment: 'advance' });
      const { id: invoiceId } = await open(id);
      await call('post', `/invoices/${invoiceId}/settle`)
        .send({ amount: 1500, method: 'cash' })
        .expect(200);
      const invoice = await open(id);
      const before = await day();
      const books = await ledgerBalances(t.db, organisationId);

      // Refunds need their own permission, which the owner gives; a refusal
      // is on the audit trail too.
      await deskRefunds(false);
      await refund(invoice, { amount: 100, method: 'cash' })
        .expect(403)
        .expect(code('refund_not_allowed'));
      const [refused] = await t.db
        .select()
        .from(auditLog)
        .where(
          and(
            eq(auditLog.resourceType, 'refund_refused'),
            eq(auditLog.resourceId, invoice.payments[0]!.id),
          ),
        );
      expect(refused).toMatchObject({
        actorUserId: SEED.receptionistId,
        actorRole: 'receptionist',
        clinicId: SEED.clinicId,
        patientId: patient.id,
      });
      expect(refused!.metadata).toMatchObject({
        amount: 100,
        method: 'cash',
        code: 'refund_not_allowed',
      });
      await deskRefunds(true);

      await refund(invoice, { amount: 1500, method: 'cash' })
        .expect(409)
        .expect(code('visit_open'));
      await t.db
        .update(appointments)
        .set({ status: 'cancelled' })
        .where(eq(appointments.id, id));
      expect((await toRefund()).map((p) => p.invoiceId)).toContain(invoiceId);
      await refund(invoice, { amount: 1501, method: 'cash' })
        .expect(409)
        .expect(code('over_refund'));
      await refund(invoice, { amount: 1500, method: 'card' })
        .expect(409)
        .expect(code('refund_method'));
      await refund(invoice, {
        amount: 1500,
        method: 'cash',
        reason: ' ',
      }).expect(400);

      const given = await refund(invoice, {
        amount: 500,
        method: 'cash',
      }).expect(201);
      const [entry] = await t.db
        .select()
        .from(auditLog)
        .where(
          and(
            eq(auditLog.resourceType, 'refund'),
            eq(auditLog.resourceId, (given.body as { id: string }).id),
          ),
        );
      expect(entry).toMatchObject({
        action: 'create',
        actorUserId: SEED.receptionistId,
        actorRole: 'receptionist',
        clinicId: SEED.clinicId,
        patientId: patient.id,
      });
      expect(entry!.metadata).toMatchObject({
        amount: 500,
        method: 'cash',
        viaGateway: false,
        automatic: false,
        reason: 'Visit cancelled',
        receiptNumber: invoice.payments[0]!.number,
        invoiceNumber: invoice.number,
      });
      expect(
        (await toRefund()).find((p) => p.invoiceId === invoiceId),
      ).toMatchObject({ refunded: 500 });
      // Two desks at once: only one can give back the rest.
      const both = await Promise.all([
        refund(invoice, { amount: 1000, method: 'cash' }),
        refund(invoice, { amount: 1000, method: 'cash' }),
      ]);
      expect(both.map((r) => r.status).sort()).toEqual([201, 409]);
      expect((await toRefund()).map((p) => p.invoiceId)).not.toContain(
        invoiceId,
      );

      const after = await day();
      expect(after.collected).toBe(before.collected);
      expect(after.refunded - before.refunded).toBe(1500);
      expect(after.expectedCash).toBe(before.expectedCash - 1500);
      const now = await ledgerBalances(t.db, organisationId);
      expect(now.cash! - books.cash!).toBe(-1500);
      expect(now.patients! - books.patients!).toBe(1500);
    });

    it('takes a finished visit’s refund off income, and not once the day is closed', async () => {
      const id = await checkedIn();
      await toBilling(id);
      const { id: invoiceId } = await open(id);
      await call('post', `/invoices/${invoiceId}/settle`)
        .send({ amount: 1500, method: 'card' })
        .expect(200);
      const { payments } = await open(id);
      const refund = (amount: number) =>
        call(
          'post',
          `/invoices/${invoiceId}/payments/${payments[0]!.id}/refund`,
        ).send({
          amount,
          method: 'card',
          reason: 'Goodwill',
          reference: 'V12',
        });
      const before = await ledgerBalances(t.db, organisationId);
      const { expectedCash } = await day();
      await refund(400).expect(201);
      const after = await ledgerBalances(t.db, organisationId);
      expect(after.card! - before.card!).toBe(-400);
      expect((after.refunds ?? 0) - (before.refunds ?? 0)).toBe(400);
      // By card, so the drawer is as it was.
      expect((await day()).expectedCash).toBe(expectedCash);

      await closeDay({
        date: today(),
        expectedCash,
        countedCash: expectedCash,
      }).expect(201);
      await refund(100)
        .expect(409)
        .expect(({ body }) =>
          expect(body).toMatchObject({ code: 'day_closed' }),
        );
    });

    it('can’t be edited once closed, even in the database', async () => {
      const id = await checkedIn({ collectPayment: 'advance' });
      const invoice = await open(id);
      await call('post', `/invoices/${invoice.id}/settle`)
        .send({ amount: 1500, method: 'cash' })
        .expect(200);
      const { expectedCash } = await day();
      await closeDay({
        date: today(),
        expectedCash,
        countedCash: expectedCash,
      }).expect(201);

      const refused = { cause: { code: '23001' } };
      const payment = eq(invoicePayments.invoiceId, invoice.id);
      const close = eq(dayCloses.clinicId, SEED.clinicId);
      await expect(
        t.db.update(invoicePayments).set({ amount: 1 }).where(payment),
      ).rejects.toMatchObject(refused);
      await expect(
        t.db.delete(invoicePayments).where(payment),
      ).rejects.toMatchObject(refused);
      await expect(
        t.db.insert(invoicePayments).values({
          organisationId,
          invoiceId: invoice.id,
          amount: 1,
          method: 'cash',
        }),
      ).rejects.toMatchObject(refused);
      // Nor by deleting what the payment hangs off.
      await expect(
        t.db.delete(appointments).where(eq(appointments.id, id)),
      ).rejects.toMatchObject(refused);
      await expect(
        t.db.update(dayCloses).set({ countedCash: 1 }).where(close),
      ).rejects.toMatchObject(refused);
      await expect(t.db.delete(dayCloses).where(close)).rejects.toMatchObject(
        refused,
      );
      expect((await day()).close).toMatchObject({ countedCash: expectedCash });
    });

    it('keeps a doctor whose visits another practice has billed', async () => {
      const doctor = otherClinic.owner;
      const noon = clinicDateTime(today(), '12:00');
      const [visit] = await t.db
        .insert(appointments)
        .values({
          patientId: patient.id,
          practitionerId: doctor.id,
          clinicId: SEED.clinicId,
          scheduledStart: noon,
          scheduledEnd: new Date(noon.getTime() + 15 * 60 * 1000),
          status: 'completed',
          bookedByUserId: patient.id,
        })
        .returning({ id: appointments.id });
      await t.db.insert(invoices).values({
        organisationId,
        clinicId: SEED.clinicId,
        appointmentId: visit!.id,
      });
      const account = (method: 'get' | 'delete', path: string) =>
        t.http()[method](path).auth(doctor.token, { type: 'bearer' });
      const preview = await account('get', '/me/deletion-preview').expect(200);
      expect((preview.body as { billedAt: string[] }).billedAt).toHaveLength(1);
      await account('delete', '/me')
        .expect(409)
        .expect(({ body }) =>
          expect(body).toMatchObject({ code: 'has_billed_visits' }),
        );
      await t.db.delete(appointments).where(eq(appointments.id, visit!.id));
    });

    it('is the branch’s own', () =>
      t
        .http()
        .get(`${CLINIC}/day-close`)
        .auth(otherClinic.owner.token, { type: 'bearer' })
        .expect(403));

    it('puts a drawer that’s short in the ledger, and takes it out on reopening', async () => {
      const short = async () => {
        const all = await ledgerBalances(t.db, organisationId);
        return { cash: all.cash ?? 0, lost: all.cash_over_short ?? 0 };
      };
      const before = await short();
      const { expectedCash } = await day();
      await closeDay({
        date: today(),
        expectedCash,
        countedCash: expectedCash - 500,
      }).expect(201);
      expect(await short()).toEqual({
        cash: before.cash - 500,
        lost: before.lost + 500,
      });
      await call('post', '/day-close/reopen', owner())
        .send({ date: today() })
        .expect(200);
      expect(await short()).toEqual(before);
    });
  });

  describe('the ledger', () => {
    type Tx = Parameters<Parameters<TestApp['db']['transaction']>[0]>[0];

    /** Every ledger transaction this visit caused, and its accounts' net. */
    async function books(appointmentId: string, db: Tx | TestApp['db'] = t.db) {
      const [invoice] = await db
        .select({ id: invoices.id })
        .from(invoices)
        .where(eq(invoices.appointmentId, appointmentId));
      if (!invoice) return { kinds: [], net: {} };
      const payments = await db
        .select({ id: invoicePayments.id })
        .from(invoicePayments)
        .where(eq(invoicePayments.invoiceId, invoice.id));
      const steps = await db
        .select({ id: insuranceClaimEvents.id })
        .from(insuranceClaimEvents)
        .innerJoin(
          insuranceClaims,
          eq(insuranceClaims.id, insuranceClaimEvents.claimId),
        )
        .where(eq(insuranceClaims.invoiceId, invoice.id));
      const rows = await db
        .select({
          id: ledgerTransactions.id,
          kind: ledgerTransactions.kind,
          account: ledgerLines.account,
          amount: ledgerLines.amount,
        })
        .from(ledgerTransactions)
        .innerJoin(
          ledgerLines,
          eq(ledgerLines.transactionId, ledgerTransactions.id),
        )
        .where(
          inArray(ledgerTransactions.sourceId, [
            invoice.id,
            ...payments.map((p) => p.id),
            ...steps.map((s) => s.id),
          ]),
        );
      const net: Record<string, number> = {};
      for (const r of rows) net[r.account] = (net[r.account] ?? 0) + r.amount;
      return {
        kinds: [...new Map(rows.map((r) => [r.id, r.kind])).values()].sort(),
        net: Object.fromEntries(Object.entries(net).filter(([, v]) => v !== 0)),
      };
    }
    const settle = (invoiceId: string, body: object) =>
      call('post', `/invoices/${invoiceId}/settle`).send(body).expect(200);
    const toDone = (appointmentId: string) =>
      call('post', `/appointments/${appointmentId}/stage`).send({
        stage: 'done',
      });
    const claimOf = async (invoiceId: string) =>
      (
        (await call('get', '/claims').expect(200)).body as Array<
          Claim & { invoiceId: string }
        >
      ).find((c) => c.invoiceId === invoiceId);

    /** Runs against the database, then undoes it. */
    async function undone(work: (tx: Tx) => Promise<void>) {
      const undo = new Error('undo');
      await t.db
        .transaction(async (tx) => {
          await work(tx);
          throw undo;
        })
        .catch((err: unknown) => {
          if (err !== undo) throw err;
        });
    }

    it('has the chart of accounts the API posts to', async () => {
      const rows = await t.db
        .select({ code: ledgerAccounts.code })
        .from(ledgerAccounts);
      expect(rows.map((r) => r.code).sort()).toEqual(
        [...LEDGER_ACCOUNTS].sort(),
      );
    });

    it('owes an advance back to the patient, then earns it', async () => {
      const id = await checkedIn({ collectPayment: 'advance' });
      const invoice = await open(id);
      await settle(invoice.id, { amount: 1500, method: 'card' });
      expect(await books(id)).toEqual({
        kinds: ['payment'],
        net: { card: 1500, patients: -1500 },
      });
      await toDone(id).expect(201);
      expect(await books(id)).toEqual({
        kinds: ['payment', 'visit'],
        net: { card: 1500, service_income: -1500 },
      });
    });

    it('claims and earns a fully covered visit finished from the queue', async () => {
      // The desk never opened its invoice: there was nothing to pay.
      const id = await checkedIn({ payer: 'sehat_card' });
      await toDone(id).expect(201);
      const { id: invoiceId, claim } = await open(id);
      expect(claim).toMatchObject({ amount: 1500, status: 'submitted' });
      expect(await books(id)).toEqual({
        kinds: ['visit'],
        net: { payers: 1500, service_income: -1500 },
      });
      expect(await claimOf(invoiceId)).toBeDefined();
      // Done twice: refused, and nothing more posted.
      await toDone(id).expect(409);
      expect((await books(id)).kinds).toEqual(['visit']);
    });

    it('posts nothing for a visit the queue wouldn’t finish', async () => {
      const id = await checkedIn({ payer: 'state_life' });
      await toDone(id)
        .expect(409)
        .expect(({ body }) => expect(body).toMatchObject({ code: 'unpaid' }));
      expect(await books(id)).toEqual({ kinds: [], net: {} });
    });

    it('follows a claim, whichever way it goes', async () => {
      const id = await checkedIn({ payer: 'state_life' });
      await toBilling(id);
      const invoice = await open(id);
      await settle(invoice.id, { amount: 300, method: 'cash' });
      const claim = (await claimOf(invoice.id))!;
      const step = (body: object) =>
        call('put', `/claims/${claim.id}`).send(body).expect(200);
      const earned = { cash: 300, service_income: -1500 };

      await step({ status: 'in_review' });
      expect((await books(id)).net).toEqual({ ...earned, payers: 1200 });
      await step({ status: 'rejected', note: 'Card expired' });
      expect((await books(id)).net).toEqual({
        ...earned,
        claim_shortfall: 1200,
      });
      // Appealed, and paid in part.
      await step({ status: 'approved', approvedAmount: 1000 });
      expect((await books(id)).net).toEqual({
        ...earned,
        payers: 1000,
        claim_shortfall: 200,
      });
      await step({ status: 'paid', approvedAmount: 1000 });
      expect((await books(id)).net).toEqual({
        ...earned,
        bank: 1000,
        claim_shortfall: 200,
      });
    });

    it('is caught up by the migration to the same balances', async () => {
      const discount = (
        (
          await call('post', '/billing/discounts', owner())
            .send({ name: `Ledger ${tag}`, percent: 15 })
            .expect(201)
        ).body as { id: string }
      ).id;
      const id = await checkedIn({ payer: 'state_life' });
      const odd = await addService('Odd', 333, 'procedure');
      const invoice = await open(id);
      await call('post', `/invoices/${invoice.id}/items`)
        .send({ serviceId: odd })
        .expect(201);
      const changed = await call('put', `/invoices/${invoice.id}`)
        .send({ payer: 'state_life', discountPresetId: discount })
        .expect(200);
      await toBilling(id);
      await settle(invoice.id, {
        amount: (changed.body as Invoice).totals.balance,
        method: 'claim',
      });
      const claim = (await claimOf(invoice.id))!;
      await call('put', `/claims/${claim.id}`)
        .send({ status: 'paid', approvedAmount: 1400 })
        .expect(200);

      const posted = await books(id);
      expect(posted.kinds).toEqual(['claim', 'visit']);
      await undone(async (tx) => {
        await tx.execute(
          sql`alter table ledger_transactions disable trigger ledger_transactions_keep`,
        );
        await tx.execute(sql`delete from ledger_transactions`);
        expect((await books(id, tx)).kinds).toEqual([]);
        await tx.execute(sql`select ledger_catch_up()`);
        expect(await books(id, tx)).toEqual(posted);
        await tx.execute(sql`set constraints all immediate`);
      });
      // Nothing left for it to add to what the API has posted itself.
      await undone(async (tx) => {
        await tx.execute(sql`select ledger_catch_up()`);
        expect(await books(id, tx)).toEqual(posted);
      });
    });

    it('can’t be edited, deleted or left off balance', async () => {
      const [row] = await t.db
        .select({ id: ledgerLines.id })
        .from(ledgerLines)
        .limit(1);
      const refused = { cause: { code: '23001' } };
      await expect(
        t.db
          .update(ledgerLines)
          .set({ amount: 1 })
          .where(eq(ledgerLines.id, row!.id)),
      ).rejects.toMatchObject(refused);
      await expect(
        t.db.delete(ledgerLines).where(eq(ledgerLines.id, row!.id)),
      ).rejects.toMatchObject(refused);
      await expect(t.db.delete(ledgerTransactions)).rejects.toMatchObject(
        refused,
      );
      const offBalance = {
        organisationId,
        kind: 'payout' as const,
        sourceId: randomUUID(),
        createdBy: null,
      };
      await expect(
        t.db.transaction(async (tx) => {
          const [made] = await tx
            .insert(ledgerTransactions)
            .values(offBalance)
            .returning();
          await tx.insert(ledgerLines).values([
            { transactionId: made!.id, account: 'bank', amount: 100 },
            { transactionId: made!.id, account: 'cash', amount: -99 },
          ]);
        }),
      ).rejects.toMatchObject({ code: '23514' });
      await expect(
        t.db.transaction((tx) =>
          postToLedger(tx, {
            ...offBalance,
            lines: [{ account: 'bank', amount: 100 }],
          }),
        ),
      ).rejects.toThrow('off balance');
    });

    // What online payments and payouts will do, as docs/ledger.md has it:
    // Rs 2,000 online, 5% commission, 1.5% to the payment provider.
    it('carries an online payment to a payout, in both sets of books', () =>
      undone(async (tx) => {
        const [platform] = await tx
          .select({ id: organisations.id })
          .from(organisations)
          .where(eq(organisations.type, 'platform'));
        const careconnect = platform!.id;
        const start = await ledgerBalances(tx, organisationId);
        const moved = async () => {
          const now = await ledgerBalances(tx, organisationId);
          return Object.fromEntries(
            LEDGER_ACCOUNTS.map(
              (a) => [a, (now[a] ?? 0) - (start[a] ?? 0)] as const,
            ).filter(([, v]) => v !== 0),
          );
        };
        // What CareConnect owes the practice, beyond what it already did
        // (bills patients paid in the app).
        const owedTo = async () =>
          (
            await ledgerBalances(tx, careconnect, {
              partnerId: organisationId,
            })
          ).owed_to_partners ?? 0;
        const owedAtStart = await owedTo();
        const owed = async () => (await owedTo()) - owedAtStart;

        const paid = {
          kind: 'online_payment' as const,
          sourceId: randomUUID(),
          createdBy: null,
        };
        const inPractice = () =>
          postToLedger(tx, {
            ...paid,
            organisationId,
            lines: [
              { account: 'due_from_careconnect', amount: 1870 },
              { account: 'commission', amount: 100 },
              { account: 'gateway_fees', amount: 30 },
              { account: 'patients', amount: -2000 },
            ],
          });
        expect(await inPractice()).toBe(true);
        // The provider's webhook, sent twice.
        expect(await inPractice()).toBe(false);
        await postToLedger(tx, {
          ...paid,
          organisationId: careconnect,
          lines: [
            { account: 'gateway', amount: 1970 },
            {
              account: 'owed_to_partners',
              amount: -1870,
              partnerId: organisationId,
            },
            { account: 'commission_income', amount: -100 },
          ],
        });
        expect(await owed()).toBe(-1870);
        expect((await moved()).due_from_careconnect).toBe(1870);

        await postToLedger(tx, {
          organisationId: careconnect,
          kind: 'gateway_settlement',
          sourceId: randomUUID(),
          createdBy: null,
          lines: [
            { account: 'bank', amount: 1970 },
            { account: 'gateway', amount: -1970 },
          ],
        });
        const payout = {
          kind: 'payout' as const,
          sourceId: randomUUID(),
          createdBy: null,
        };
        await postToLedger(tx, {
          ...payout,
          organisationId: careconnect,
          lines: [
            {
              account: 'owed_to_partners',
              amount: 1870,
              partnerId: organisationId,
            },
            { account: 'bank', amount: -1870 },
          ],
        });
        await postToLedger(tx, {
          ...payout,
          organisationId,
          lines: [
            { account: 'bank', amount: 1870 },
            { account: 'due_from_careconnect', amount: -1870 },
          ],
        });
        await tx.execute(sql`set constraints all immediate`);

        expect(await owed()).toBe(0);
        expect(await moved()).toEqual({
          bank: 1870,
          commission: 100,
          gateway_fees: 30,
          patients: -2000,
        });
      }));
  });

  describe('billing staff', () => {
    let billing: TestUser;
    beforeAll(async () => {
      billing = await createUser();
      await t.db.insert(clinicStaff).values({
        clinicId: SEED.clinicId,
        userId: billing.id,
        role: 'billing',
        status: 'active',
      });
    });
    afterAll(() =>
      t.db.delete(clinicStaff).where(eq(clinicStaff.userId, billing.id)),
    );

    it('take payments, but don’t set prices', async () => {
      await call('get', '/billing/desk', billing.token).expect(200);
      await call('get', '/billing/settings', billing.token).expect(200);
      await call('post', '/billing/services', billing.token)
        .send({ name: `X ${tag}`, price: 1, category: 'other' })
        .expect(403);
      await call('get', '/today', billing.token).expect(403);
    });

    it('sign in with the clinic staff card, and still the others', async () => {
      const [user] = await t.db
        .select({ email: authUsers.email })
        .from(authUsers)
        .where(eq(authUsers.id, billing.id));
      for (const role of ['staff', 'practitioner']) {
        await t
          .http()
          .get('/auth/check-role')
          .query({ email: user!.email, role })
          .expect(200)
          .expect(({ body }) => expect(body).toEqual({ ok: true }));
      }
    });
  });
});
